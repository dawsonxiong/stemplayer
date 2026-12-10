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
  await page.getByRole("button", { name: "Play" }).click();
  await expect.poll(() => shownSeconds(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  await page.keyboard.press("l"); // in point
  await expect.poll(() => shownSeconds(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(4);
  // The time shown can trail playback where frames are slow (CI renders
  // WebGL in software), so the out point is wherever this press lands.
  const out = await shownSeconds(page);
  await page.keyboard.press("l"); // out point

  // Over twice the loop's length: it wraps back at least once, and never
  // runs on far past where it was set.
  const seen: number[] = [];
  for (let i = 0; i < 16; i++) {
    seen.push(await shownSeconds(page));
    await page.waitForTimeout(500);
  }
  expect(seen.some((t, i) => i > 0 && t < seen[i - 1]!)).toBe(true);
  expect(Math.max(...seen)).toBeLessThanOrEqual(out + 2);
  expect(Math.min(...seen)).toBeGreaterThanOrEqual(1);
});
