import { expect, test, type Page } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

/** The player's time, to the hundredth: the scrubber's aria-valuenow is
 *  whole seconds, so read the store through the time readout instead. */
async function shownSeconds(page: Page): Promise<number> {
  const text = await page.getByText(/^\d+:\d{2} \/ \d+:\d{2}$/).textContent();
  const [m, s] = text!.split(" / ")[0]!.split(":").map(Number);
  return m! * 60 + s!;
}

test.beforeEach(async ({ page, context }) => {
  await stubFinishedJob(context);
  await page.goto(`/?t=${TASK_ID}`);
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 30_000 });
  // The beat grid has arrived.
  await expect(page.getByText(/ · 120 BPM$/)).toBeVisible();
});

test("L loops 4 beats, and , and . halve and double it", async ({ page }) => {
  await page.getByRole("button", { name: "Play" }).click();
  await expect.poll(() => shownSeconds(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  await page.keyboard.press("l");
  const length = page.getByRole("group", { name: "Loop beats" });
  const pressed = (beats: string) =>
    expect(length.getByRole("button", { name: beats, exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  await pressed("4");
  await expect(page.getByRole("button", { name: "Clear loop" })).toBeVisible();

  // Four beats of 120 BPM is a 2 s bar: it wraps, and stays within ~a bar.
  const seen: number[] = [];
  for (let i = 0; i < 12; i++) {
    seen.push(await shownSeconds(page));
    await page.waitForTimeout(500);
  }
  expect(seen.some((t, i) => i > 0 && t < seen[i - 1]!)).toBe(true);
  expect(Math.max(...seen) - Math.min(...seen)).toBeLessThanOrEqual(2);

  await page.keyboard.press(",");
  await pressed("2");
  await page.keyboard.press(".");
  await page.keyboard.press(".");
  await pressed("8");
  await length.getByRole("button", { name: "½" }).click();
  await pressed("½");

  await page.keyboard.press("l");
  await expect(length.getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Loop 4 beats" })).toBeVisible();
});

test("Shift+L sets a loop by hand", async ({ page }) => {
  await page.getByRole("button", { name: "Play" }).click();
  await page.keyboard.press("Shift+L");
  await expect(page.getByRole("button", { name: "Set loop end" })).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Loop beats" }).getByRole("button", { pressed: true }),
  ).toHaveCount(0);
});

test("Shift+arrows jump a bar", async ({ page }) => {
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  // Two bars of 2 s from the start.
  await expect.poll(() => shownSeconds(page)).toBe(3);
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(() => shownSeconds(page)).toBe(1);
});

test("5–8 set the mix presets", async ({ page }) => {
  const mix = page.getByRole("group", { name: "Mix" });
  const vocals = page.getByRole("slider", { name: "Vocals", exact: true });
  const drums = page.getByRole("slider", { name: "Drums", exact: true });
  await expect(mix.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("6");
  await expect(vocals).toHaveAttribute("aria-valuenow", "0");
  await expect(mix.getByRole("button", { name: "Karaoke" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.keyboard.press("7");
  await expect(vocals).toHaveAttribute("aria-valuenow", "100");
  await expect(drums).toHaveAttribute("aria-valuenow", "0");

  await mix.getByRole("button", { name: "All" }).click();
  await expect(drums).toHaveAttribute("aria-valuenow", "100");
  // A mix of its own lights none. (Vocals off would be karaoke.)
  await page.keyboard.press("2");
  await expect(mix.getByRole("button", { pressed: true })).toHaveCount(0);
});
