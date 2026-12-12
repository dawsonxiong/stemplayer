import { expect, test, type Page } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

/** Audio as a browser allows it before anyone taps the page: Playwright's
 *  Chromium counts every page as tapped, so its context would start at once.
 *  This one stays suspended until a pointer press. */
const NO_AUTOPLAY = `
  const AC = AudioContext;
  let tapped = false;
  addEventListener("pointerdown", () => (tapped = true), true);
  window.AudioContext = class extends AC {
    constructor(...args) {
      super(...args);
      window.__ctx = this;
      void this.suspend();
      const resume = this.resume.bind(this);
      this.resume = () => (tapped ? resume() : Promise.resolve());
    }
  };
`;

async function shownSeconds(page: Page): Promise<number> {
  const text = await page.getByText(/^\d+:\d{2} \/ \d+:\d{2}$/).textContent();
  const [m, s] = text!.split(" / ")[0]!.split(":").map(Number);
  return m! * 60 + s!;
}

test("a song opened from its link loads before any tap, and plays on one", async ({
  page,
  context,
}) => {
  let fellBack = false;
  page.on("console", (msg) => {
    if (/worklet player couldn't start|<audio> elements instead/.test(msg.text())) fellBack = true;
  });
  await page.addInitScript({ content: NO_AUTOPLAY });
  await stubFinishedJob(context);
  await page.goto(`/?t=${TASK_ID}`);
  // Its context can't start yet; loading mustn't wait for it to.
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate("window.__ctx.state")).not.toBe("running");

  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.poll(() => shownSeconds(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  expect(fellBack).toBe(false);
});
