import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BrowserContext } from "@playwright/test";

export const TASK_ID = "00000000-0000-4000-8000-000000000001";
const STEM_HOST = "https://stems.fixtures.test";
const STEMS = ["vocals", "drums", "bass", "other"] as const;
const dir = fileURLToPath(new URL("../fixtures/stems/", import.meta.url));

/** Serves a finished job from tests/fixtures/stems (made by
 *  scripts/make-test-stems.py) instead of R2 and the API. On the context,
 *  so the decoder worker's fetches are served too. */
export async function stubFinishedJob(page: BrowserContext, title = "Smoke test"): Promise<void> {
  await page.route(/\/api\/(wake|warm)/, (route) => route.fulfill({ status: 204 }));

  await page.route(`**/api/stems/${TASK_ID}`, (route) =>
    route.fulfill({
      json: {
        stems: Object.fromEntries(STEMS.map((s) => [s, `${STEM_HOST}/${s}.mp3`])),
        title,
        createdAt: Date.now(),
        matchedVideo: null,
        // Stored 6 dB down, as production stores them.
        gains: Object.fromEntries(STEMS.map((s) => [s, 0.5])),
      },
    }),
  );

  // Its analysis (scripts/make-test-analysis.py), already made.
  await page.route(`**/api/analyze/${TASK_ID}`, (route) =>
    route.fulfill({ json: { analysis: "ready", url: `${STEM_HOST}/analysis.json` } }),
  );
  await page.route(`${STEM_HOST}/analysis.json`, (route) =>
    route.fulfill({
      body: readFileSync(dir + "analysis.json"),
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    }),
  );

  // As R2 serves them: byte ranges, which <audio> needs to seek (without
  // them Chrome starts the file again from 0) and the player uses too.
  await page.route(`${STEM_HOST}/*.mp3`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const body = readFileSync(dir + name);
    const headers = {
      "content-type": "audio/mpeg",
      "accept-ranges": "bytes",
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "content-range, content-length",
    };
    const range = (await route.request().headerValue("range"))?.match(/^bytes=(\d+)-(\d*)$/);
    if (!range) return route.fulfill({ body, headers });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    return route.fulfill({
      status: 206,
      body: body.subarray(start, end + 1),
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${body.length}` },
    });
  });
}
