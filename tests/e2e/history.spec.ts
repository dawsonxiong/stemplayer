import { expect, test } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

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
