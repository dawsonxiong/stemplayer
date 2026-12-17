import { expect, test, type Page } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

/** The loudest frequency coming out of the page, from a tap on what reaches
 *  the speakers (TAP). Strings, since the tests have no DOM types. */
async function peakHz(page: Page): Promise<number> {
  return page.evaluate(`new Promise((resolve) => setTimeout(() => {
    const tap = window.__tap;
    const bins = new Float32Array(tap.frequencyBinCount);
    tap.getFloatFrequencyData(bins);
    let best = 1;
    for (let i = 2; i < 400; i++) if (bins[i] > bins[best]) best = i;
    // The peak's centre, from its neighbours.
    const [a, b, c] = [bins[best - 1], bins[best], bins[best + 1]];
    const shift = (0.5 * (a - c)) / (a - 2 * b + c);
    resolve(((best + shift) * tap.context.sampleRate) / tap.fftSize);
  }, 1200))`);
}

const TAP = `
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest instanceof AudioDestinationNode) {
      window.__tap ??= this.context.createAnalyser();
      window.__tap.fftSize = 32768;
      window.__tap.smoothingTimeConstant = 0;
      connect.call(this, window.__tap);
    }
    return connect.call(this, dest, ...rest);
  };
`;

/** The Key row's reading, not the picker's options with the same text. */
const reading = (page: Page, text: RegExp) =>
  page.locator('[aria-live="polite"]').filter({ hasText: text });

test.beforeEach(async ({ page, context }) => {
  await page.addInitScript({ content: TAP });
  await stubFinishedJob(context);
  await page.goto(`/?t=${TASK_ID}`);
  await expect(page.getByText(/· 120 BPM/)).toBeVisible({ timeout: 30_000 });
});

test("transposes the song and shows where it takes the key", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.getByRole("button", { name: "Play" }).click();
  await page.keyboard.press("Shift+L");
  await page.waitForTimeout(6000);
  await page.keyboard.press("Shift+L"); // a 6 s loop, so it plays on
  // The bass alone: a 55 Hz line.
  await page.keyboard.press("Shift+Digit3");
  expect(await peakHz(page)).toBeCloseTo(55, 0);

  for (let i = 0; i < 6; i++) await page.keyboard.press("=");
  await expect(reading(page, /^A maj → E♭ maj · 11B → 5B$/)).toBeVisible();
  // Six semitones up.
  expect(Math.abs((await peakHz(page)) - 55 * 2 ** 0.5)).toBeLessThan(1.5);

  for (let i = 0; i < 6; i++) await page.keyboard.press("-");
  await expect(reading(page, /^A maj · 11B$/)).toBeVisible();

  // 1.5×: up a fifth like a turntable, then back down with keep pitch.
  await page.keyboard.press("]");
  await page.keyboard.press("]");
  expect(Math.abs((await peakHz(page)) - 82.5)).toBeLessThan(1.5);
  await page.getByRole("button", { name: "Keep pitch" }).click();
  await expect(page.getByRole("button", { name: "Keep pitch" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(Math.abs((await peakHz(page)) - 55)).toBeLessThan(1.5);
  // 0.75× keeps it too.
  for (let i = 0; i < 3; i++) await page.keyboard.press("[");
  expect(Math.abs((await peakHz(page)) - 55)).toBeLessThan(1.5);

  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("picks the song's key by hand and remembers it", async ({ page }) => {
  await page.getByLabel("The song's key").selectOption({ label: "D min · 7A" });
  await expect(reading(page, /^D min · 7A$/)).toBeVisible();
  await page.reload();
  await expect(reading(page, /^D min · 7A$/)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("The song's key").selectOption({ index: 0 });
  await expect(reading(page, /^A maj · 11B$/)).toBeVisible();
});
