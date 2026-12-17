import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { stubFinishedJob, TASK_ID } from "./fixtures";

const file = fileURLToPath(new URL("../fixtures/stems/drums.mp3", import.meta.url));

test("picking starts a single PUT, and Split waits for it across model changes", async ({
  page,
}) => {
  const tickets: { model?: string; cacheOnly: boolean }[] = [];
  const puts: string[] = [];
  const jobs: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/(wake|warm)/, (r) => r.fulfill({ status: 204 }));
  await page.route("**/api/upload", (r) => {
    const body = r.request().postDataJSON();
    tickets.push(body);
    return r.fulfill({
      json: body.cacheOnly
        ? { miss: true }
        : {
            taskId: "picked",
            uploadUrl: new URL("/test-put", r.request().url()).href,
            createOnly: true,
          },
    });
  });
  await page.route("**/test-put", async (r) => {
    puts.push(r.request().headers()["if-none-match"] ?? "");
    await gate;
    return r.fulfill({ status: 200 });
  });
  await page.route("**/api/live/**", (r) => r.abort());
  await page.route("**/api/separate", (r) => {
    jobs.push(r.request().postDataJSON());
    return r.fulfill({ json: { live: false, status: "processing" } });
  });
  await page.route("**/api/status/**", (r) =>
    r.fulfill({ json: { status: "processing", progress: 10 } }),
  );
  await page.goto("/");
  await page.setInputFiles("input[type=file]", file);
  await expect.poll(() => puts).toEqual(["*"]);
  await page.getByRole("checkbox", { name: "Cleaner vocals (slower)" }).check();
  await expect.poll(() => tickets.length).toBe(2);
  expect(tickets[1]).toMatchObject({ model: "subroformer", cacheOnly: true });
  await page.getByRole("button", { name: "Split" }).click();
  const active = page.locator('ol[aria-label="Progress"] li[data-state="active"]');
  await expect(active).toHaveCount(2);
  await expect(active.nth(1)).toContainText("Starting GPU");
  await expect(page.getByRole("listitem").filter({ hasText: "Separating stems" })).toContainText(
    "~8 s",
  );
  expect(jobs).toHaveLength(0);
  release();
  await expect.poll(() => jobs.length).toBe(1);
  expect(jobs[0]).toMatchObject({ taskId: "picked", model: "subroformer" });
  await expect(active).toHaveCount(1);
  await expect(active).toContainText("Separating stems");
  await expect(page.getByText("Loading stems")).toBeVisible();
  expect(puts).toEqual(["*"]);
  expect(tickets).toHaveLength(2);
});

test("a model change can pick cached stems over a verified original", async ({ page, context }) => {
  await stubFinishedJob(context);
  let lookups = 0;
  let dispatches = 0;
  await page.route("**/api/upload", (r) => {
    lookups++;
    return r.fulfill({
      json:
        r.request().postDataJSON().model === "subroformer"
          ? { taskId: TASK_ID, cached: true }
          : { taskId: "reuse", reused: true },
    });
  });
  await page.route("**/api/separate", (r) => {
    dispatches++;
    return r.abort();
  });
  await page.goto("/");
  await page.setInputFiles("input[type=file]", file);
  await expect.poll(() => lookups).toBe(1);
  await page.getByRole("checkbox", { name: "Cleaner vocals (slower)" }).check();
  await page.getByRole("button", { name: "Split" }).click();
  await expect(page.getByRole("slider", { name: "Vocals", exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("t")).toBe(TASK_ID);
  expect(dispatches).toBe(0);
  expect(lookups).toBe(2);
});
