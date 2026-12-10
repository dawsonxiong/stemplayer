import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TASK_ID, stubFinishedJob } from "./fixtures";

const dir = fileURLToPath(new URL("../fixtures/stems/", import.meta.url));
/** The first stretch arrives at once; the rest as if over a very slow link. */
const FAST_BYTES = 30_000;
const SLOW_UNTIL = 100_000;

async function shownSeconds(page: Page): Promise<number> {
  const text = await page.getByText(/^\d+:\d{2} \/ \d+:\d{2}$/).textContent();
  const [m, s] = text!.split(" / ")[0]!.split(":").map(Number);
  return m! * 60 + s!;
}

test("a seek past what has arrived fetches from there instead of waiting", async ({
  page,
  context,
}) => {
  await stubFinishedJob(context);
  const ranges: number[] = [];
  // Registered last, so it answers before the fixture's own route.
  await context.route("https://stems.fixtures.test/*.mp3", async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const body = readFileSync(dir + name);
    const start = Number(
      (await route.request().headerValue("range"))?.match(/^bytes=(\d+)-/)?.[1] ?? 0,
    );
    ranges.push(start);
    const end = start === 0 ? FAST_BYTES - 1 : body.length - 1;
    if (start > 0 && start < SLOW_UNTIL) await new Promise((r) => setTimeout(r, 20_000));
    await route
      .fulfill({
        status: 206,
        body: body.subarray(start, end + 1),
        headers: {
          "content-type": "audio/mpeg",
          "access-control-allow-origin": "*",
          "access-control-expose-headers": "content-range, content-length",
          "content-range": `bytes ${start}-${end}/${body.length}`,
        },
      })
      .catch(() => {}); // the player gave up on it: expected
  });

  await page.goto(`/?t=${TASK_ID}`);
  await page.getByRole("button", { name: "Play" }).click();
  await page.keyboard.press("ArrowRight"); // to ~5 s, ~120 KB in: not here yet
  await expect.poll(() => shownSeconds(page), { timeout: 4_000 }).toBeGreaterThanOrEqual(6);
  expect(ranges.some((start) => start >= SLOW_UNTIL)).toBe(true);
});
