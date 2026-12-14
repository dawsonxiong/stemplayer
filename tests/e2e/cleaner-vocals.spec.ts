import { expect, test, type Page } from "@playwright/test";

const LINK = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const TASK = "00000000-0000-4000-8000-000000000001";

/** Stubs the API a link split goes through, and records what the page sent. */
async function stubSplit(page: Page) {
  const sent: Record<string, unknown[]> = { link: [], separate: [], warm: [] };
  await page.route("**/api/wake", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/warm**", (route) => {
    sent.warm.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/link", (route) => {
    sent.link.push(route.request().postDataJSON());
    return route.fulfill({ json: { taskId: TASK, title: "Test song" } });
  });
  await page.route("**/api/separate", (route) => {
    sent.separate.push(route.request().postDataJSON());
    return route.fulfill({ json: { status: "processing", live: false } });
  });
  // Still separating, for as long as the test looks.
  await page.route("**/api/status/**", (route) =>
    route.fulfill({ json: { status: "processing", progress: 10 } }),
  );
  await page.route("**/api/live/**", (route) => route.abort());
  return sent;
}

test("the Cleaner vocals box sends its model with Split, and is remembered", async ({ page }) => {
  const sent = await stubSplit(page);
  await page.goto("/");

  const box = page.getByRole("checkbox", { name: "Cleaner vocals (slower)" });
  await expect(box).not.toBeChecked();
  await expect(box).toHaveAccessibleDescription(/all four stems/);

  await page.getByRole("textbox", { name: /Song link/ }).fill(LINK);
  // By keyboard: focused, then Space.
  await box.focus();
  await page.keyboard.press("Space");
  await expect(box).toBeChecked();
  // A GPU readies the cleaner mode for the song waiting.
  await expect.poll(() => sent.warm).toContainEqual(expect.stringContaining("model=subroformer"));

  await page.getByRole("button", { name: "Split" }).click();
  await expect.poll(() => sent.separate.length).toBe(1);
  expect(sent.link[0]).toEqual({ url: LINK, model: "subroformer" });
  expect(sent.separate[0]).toMatchObject({ taskId: TASK, model: "subroformer" });

  // Kept for this browser.
  await page.goto("/");
  await expect(box).toBeChecked();
  await box.uncheck();
  await page.getByRole("textbox", { name: /Song link/ }).fill(LINK);
  await page.getByRole("button", { name: "Split" }).click();
  await expect.poll(() => sent.separate.length).toBe(2);
  expect(sent.link[1]).toEqual({ url: LINK });
  expect(sent.separate[1]).toMatchObject({ taskId: TASK, model: "htdemucs" });
});
