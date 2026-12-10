import { expect, test, type Page } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

/** Seconds shown by the transport's "m:ss / m:ss" readout. */
async function shownSeconds(page: Page): Promise<number> {
  const text = await page.getByText(/^\d+:\d{2} \/ \d+:\d{2}$/).textContent();
  const [m, s] = text!.split(" / ")[0]!.split(":").map(Number);
  return m! * 60 + s!;
}

test.beforeEach(async ({ page }) => {
  await stubFinishedJob(page);
  await page.goto(`/?t=${TASK_ID}`);
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 30_000 });
});

test("opens a finished song and plays it", async ({ page }) => {
  await expect(page.getByText("Smoke test")).toBeVisible();
  await expect(page.getByText(/\/ 0:10$/)).toBeVisible();

  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.poll(() => shownSeconds(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
});

test("number keys mute and restore a stem", async ({ page }) => {
  const vocals = page.getByRole("slider", { name: "Vocals", exact: true });
  await expect(vocals).toHaveAttribute("aria-valuenow", "100");
  await page.keyboard.press("1");
  await expect(vocals).toHaveAttribute("aria-valuenow", "0");
  await page.keyboard.press("1");
  await expect(vocals).toHaveAttribute("aria-valuenow", "100");
});

test("a loop keeps playback inside it", async ({ page }) => {
  // Polled often, so each press lands just after a whole second ticks over
  // and the out point stays well clear of the next one.
  const often = { timeout: 10_000, intervals: [50] };
  await page.getByRole("button", { name: "Play" }).click();
  await expect.poll(() => shownSeconds(page), often).toBeGreaterThanOrEqual(2);
  await page.keyboard.press("l"); // in point, at ~2 s
  await expect.poll(() => shownSeconds(page), often).toBeGreaterThanOrEqual(4);
  await page.keyboard.press("l"); // out point, at ~4 s

  // Past the out point's time again, playback is still inside the loop.
  await page.waitForTimeout(4_000);
  const at = await shownSeconds(page);
  expect(at).toBeGreaterThanOrEqual(2);
  expect(at).toBeLessThanOrEqual(4);
});
