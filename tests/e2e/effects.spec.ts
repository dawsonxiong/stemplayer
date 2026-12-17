import { expect, test } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

test.beforeEach(async ({ page, context }) => {
  await stubFinishedJob(context);
  await page.goto(`/?t=${TASK_ID}`);
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 30_000 });
});

test("effects mode sets each stem's step of the picked effect", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.getByRole("button", { name: "Play" }).click();
  // A beat loop, so the 10 s song can't end on a slow machine.
  await expect(page.getByText(/ · 120 BPM/)).toBeVisible();
  await page.keyboard.press("l");

  // W picks echo and goes into effects mode.
  await page.keyboard.press("w");
  const picker = page.getByRole("group", { name: "Effect" });
  await expect(picker.getByRole("button", { name: "Echo" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  const vocals = page.getByRole("slider", { name: "Vocals echo" });
  await vocals.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(vocals).toHaveAttribute("aria-valuenow", "2");
  // A stem with the effect off lights none of its LEDs, whatever its level.
  const unlit = await page
    .getByRole("slider", { name: "Bass echo" })
    .locator("span")
    .evaluateAll((leds) => new Set(leds.map((el) => el.getAttribute("style"))).size);
  expect(unlit).toBe(1);
  const readout = page.getByRole("definition").first();
  await expect(readout).toHaveText("2");

  // The filter is bipolar: 0 in the middle, down is a low-pass.
  await picker.getByRole("button", { name: "Filter" }).click();
  const drums = page.getByRole("slider", { name: "Drums filter" });
  await drums.focus();
  await page.keyboard.press("ArrowDown");
  await expect(drums).toHaveAttribute("aria-valuetext", "filter -1");

  // Out of effects mode the sliders are levels again and the effects stop;
  // back in, the steps are as they were.
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("e");
  await expect(page.getByRole("slider", { name: "Vocals", exact: true })).toHaveAttribute(
    "aria-valuenow",
    "100",
  );
  await page.keyboard.press("e");
  await expect(drums).toHaveAttribute("aria-valuetext", "filter -1");
  await page.getByRole("button", { name: "Clear effects" }).click();
  await expect(drums).toHaveAttribute("aria-valuetext", "filter off");
  // Still playing, with nothing thrown by the worklet.
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("effect steps are kept for the next visit", async ({ page }) => {
  await page.keyboard.press("w");
  const vocals = page.getByRole("slider", { name: "Vocals echo" });
  await vocals.focus();
  await page.keyboard.press("ArrowUp");
  await expect(vocals).toHaveAttribute("aria-valuenow", "1");
  await page.reload();
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 30_000 });
  // Effects mode starts off; turning it on brings back echo and its step.
  await page.getByRole("switch", { name: "Effects" }).click();
  await expect(page.getByRole("slider", { name: "Vocals echo" })).toHaveAttribute(
    "aria-valuenow",
    "1",
  );
});

test("Reset everything puts the mix, effects, speed, key and loop back", async ({ page }) => {
  const menuButton = page.getByRole("button", { name: "Song options" });
  const reset = page.getByRole("menuitem", { name: "Reset everything" });
  await menuButton.click();
  await expect(reset).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("group", { name: "Speed" }).getByRole("button", { name: "1.25×" }).click();
  await page.getByRole("button", { name: "Up a semitone" }).click();
  await page.keyboard.press("q");
  const drums = page.getByRole("slider", { name: "Drums filter" });
  await drums.focus();
  await page.keyboard.press("ArrowDown");
  await menuButton.click();
  await expect(reset).toBeEnabled();

  await reset.click();
  await menuButton.click();
  await expect(reset).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("switch", { name: "Effects" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await expect(
    page.getByRole("group", { name: "Speed" }).getByRole("button", { name: "1×" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("switch", { name: "Effects" }).click();
  await expect(drums).toHaveAttribute("aria-valuetext", "filter off");
});
