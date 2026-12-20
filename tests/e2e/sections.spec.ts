import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

const STEM_HOST = "https://stems.fixtures.test";
const v1 = JSON.parse(
  readFileSync(fileURLToPath(new URL("../fixtures/stems/analysis.json", import.meta.url)), "utf8"),
) as Record<string, unknown>;
// The 10 s fixture is five 2 s bars at 120 BPM: too short for analysis.py
// to cut, so its sections are given here, one a bar.
const v6 = {
  ...v1,
  version: 6,
  sections: [
    { start: 0, end: 2, label: "intro", bars: 1 },
    { start: 2, end: 4, label: "verse", bars: 1 },
    { start: 4, end: 6, label: "chorus", bars: 1 },
    { start: 6, end: 8, label: "verse", bars: 1 },
    { start: 8, end: 10, label: "chorus", bars: 1 },
  ],
};

test("a song analysed before sections gets them, and they can be jumped and looped", async ({
  page,
  context,
}) => {
  await stubFinishedJob(context);
  // Version 1 until the page asks for it to be redone.
  let upgraded = false;
  await context.route(`${STEM_HOST}/analysis.json`, (route) =>
    route.fulfill({
      json: upgraded ? v6 : { ...v1, version: 1 },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await context.route(`**/api/analyze/${TASK_ID}?upgrade=1`, (route) => {
    upgraded = true;
    return route.fulfill({ json: { analysis: "pending", url: `${STEM_HOST}/analysis.json` } });
  });
  await page.goto(`/?t=${TASK_ID}`);
  await expect(page.getByText(/· 120 BPM/)).toBeVisible({ timeout: 30_000 });

  const reading = page
    .getByRole("button", { name: "Next section" })
    .locator("xpath=..")
    .locator("[aria-live]");
  await expect(reading).toHaveText("Intro", { timeout: 15_000 });
  expect(upgraded).toBe(true);

  await page.keyboard.press("k");
  await expect(reading).toHaveText("Verse 1");
  await page.keyboard.press("k");
  await expect(reading).toHaveText("Chorus 1");
  await page.keyboard.press("j");
  await expect(reading).toHaveText("Verse 1");
  await page.keyboard.press("k");
  await page.keyboard.press("k");
  await expect(reading).toHaveText("Verse 2");

  const loop = page.getByRole("button", { name: "Loop it" });
  await loop.click();
  await expect(loop).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Play" }).click();
  // Inside the 6–8 s loop however long it plays.
  await page.waitForTimeout(3000);
  const shown = await page.getByText(/^\d+:\d{2} \/ \d+:\d{2}$/).textContent();
  const seconds = Number(shown!.split(" / ")[0]!.split(":")[1]);
  expect(seconds).toBeGreaterThanOrEqual(6);
  expect(seconds).toBeLessThan(8);
  await loop.click();
  await expect(loop).toHaveAttribute("aria-pressed", "false");
});

test("version 5 sections stay usable until the revised boundaries arrive", async ({
  page,
  context,
}) => {
  await stubFinishedJob(context);
  const v5 = {
    ...v1,
    version: 5,
    sections: [
      { start: 0, end: 6, label: "verse", bars: 3 },
      { start: 6, end: 10, label: "outro", bars: 2 },
    ],
  };
  const withTransitions = {
    ...v6,
    sections: [
      { start: 0, end: 2, label: "verse", bars: 1 },
      { start: 2, end: 4, label: "prechorus", bars: 1 },
      { start: 4, end: 6, label: "chorus", bars: 1 },
      { start: 6, end: 8, label: "postchorus", bars: 1 },
      { start: 8, end: 10, label: "outro", bars: 1 },
    ],
  };
  let revised = false;
  await context.route(`${STEM_HOST}/analysis.json`, (route) =>
    route.fulfill({
      json: revised ? withTransitions : v5,
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await context.route(`**/api/analyze/${TASK_ID}?upgrade=1`, (route) =>
    route.fulfill({ json: { analysis: "pending", url: `${STEM_HOST}/analysis.json` } }),
  );
  await page.goto(`/?t=${TASK_ID}`);
  const reading = page
    .getByRole("button", { name: "Next section" })
    .locator("xpath=..")
    .locator("[aria-live]");
  await expect(reading).toHaveText("Verse", { timeout: 30_000 });
  await page.keyboard.press("k");
  await expect(reading).toHaveText("Outro");
  revised = true;
  await expect(reading).toHaveText("Post-chorus", { timeout: 15_000 });
  await page.keyboard.press("j");
  await expect(reading).toHaveText("Chorus");
  await page.keyboard.press("j");
  await expect(reading).toHaveText("Pre-chorus");
  await page.keyboard.press("k");
  await expect(reading).toHaveText("Chorus");
  await page.getByRole("button", { name: "Loop it" }).click();
  await expect(page.getByRole("button", { name: "Loop it" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});
