import { expect, test } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

test.beforeEach(async ({ page, context }) => {
  await stubFinishedJob(context);
  await page.goto(`/?t=${TASK_ID}`);
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 30_000 });
});

test("shows the tempo and key beside the song's length", async ({ page }) => {
  await expect(page.getByText(/^0:10 · .* · 120 BPM · A major$/)).toBeVisible();
  // Not crowding the transport bar.
  await expect(page.locator(".rounded-panel").getByText(/BPM/)).toHaveCount(0);
});

test("draws the song's overview in the scrubber", async ({ page }) => {
  await expect(
    page.getByRole("slider", { name: "Seek" }).locator("svg path").first(),
  ).toBeVisible();
});
