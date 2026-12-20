import { expect, test, type BrowserContext } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

const title = "Test artist – Test song";

// Hold just the request the loading state must precede.
async function hold(context: BrowserContext, url: string) {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await context.route(url, async (route) => {
    await wait;
    await route.fallback();
  });
  return release;
}

test("a pasted share shows the artist and song while the audio loads", async ({
  page,
  context,
}) => {
  await stubFinishedJob(context, title);
  const release = await hold(context, "https://stems.fixtures.test/*.mp3");
  await page.goto("/");
  const url = new URL(`/?live=0&t=${TASK_ID}`, page.url());
  await page.getByRole("textbox", { name: /Song link/ }).fill(url.href);
  await page.getByRole("button", { name: "Open" }).click();
  await expect(page.getByText("Test song", { exact: true })).toBeVisible();
  await expect(page.getByText("Test artist", { exact: true })).toBeVisible();
  await expect(page.getByText("Loading stems…")).toBeVisible();
  release();
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
});

test("a cached music link shows its title before the stem URLs arrive", async ({
  page,
  context,
}) => {
  await stubFinishedJob(context, title);
  await page.route("**/api/link", (route) =>
    route.fulfill({ json: { taskId: TASK_ID, cached: true, title } }),
  );
  const release = await hold(context, `**/api/stems/${TASK_ID}`);
  await page.goto("/");
  await page.getByRole("textbox", { name: /Song link/ }).fill("https://youtu.be/dQw4w9WgXcQ");
  await page.getByRole("button", { name: "Split" }).click();
  await expect(page.getByText("Test song", { exact: true })).toBeVisible();
  release();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
});

test("a year-old song reopens from recent songs", async ({ page, context }) => {
  await stubFinishedJob(context);
  await page.addInitScript((taskId) => {
    localStorage.setItem(
      "stemplayer:history",
      JSON.stringify([
        { taskId, title: "Smoke test", duration: 10, addedAt: Date.now() - 365 * 86_400_000 },
      ]),
    );
  }, TASK_ID);
  await page.goto("/");
  await page.getByRole("button", { name: /^Smoke test/ }).click();
  await expect(page.getByRole("slider", { name: "Vocals", exact: true })).toBeVisible();
});
