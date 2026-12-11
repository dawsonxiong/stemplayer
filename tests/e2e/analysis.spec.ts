import { expect, test } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

test.beforeEach(async ({ page, context }) => {
  await stubFinishedJob(context);
  await page.goto(`/?t=${TASK_ID}`);
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 30_000 });
});

test("shows the tempo and counts bars and beats while playing", async ({ page }) => {
  const beat = page.getByText(/ · 120 BPM$/);
  await expect(beat).toBeVisible();
  await page.getByRole("button", { name: "Play" }).click();
  // Bar 2 starts at 2 s: four beats of the fixture's 120 BPM.
  await expect(beat).toHaveText(/^[2-9]\.[1-4] · 120 BPM$/, { timeout: 10_000 });
});

test("draws the song's overview in the scrubber", async ({ page }) => {
  await expect(
    page.getByRole("slider", { name: "Seek" }).locator("svg path").first(),
  ).toBeVisible();
});

test("matches loudness by default, and remembers turning it off", async ({ page }) => {
  const group = page.getByRole("group", { name: "Loudness" });
  await expect(group.getByRole("button", { name: "Match" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await group.getByRole("button", { name: "As mixed" }).click();
  await page.reload();
  await expect(
    page.getByRole("group", { name: "Loudness" }).getByRole("button", { name: "As mixed" }),
  ).toHaveAttribute("aria-pressed", "true");
});
