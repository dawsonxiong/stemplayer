import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

export const TASK_ID = "smoke-test-task";
const STEM_HOST = "https://stems.fixtures.test";
const STEMS = ["vocals", "drums", "bass", "other"] as const;
const dir = fileURLToPath(new URL("../fixtures/stems/", import.meta.url));

/** Serves a finished job from tests/fixtures/stems (made by
 *  scripts/make-test-stems.py) instead of R2 and the API. */
export async function stubFinishedJob(page: Page): Promise<void> {
  await page.route(/\/api\/(wake|warm)/, (route) => route.fulfill({ status: 204 }));

  await page.route(`**/api/stems/${TASK_ID}`, (route) =>
    route.fulfill({
      json: {
        stems: Object.fromEntries(STEMS.map((s) => [s, `${STEM_HOST}/${s}.mp3`])),
        title: "Smoke test",
        createdAt: Date.now(),
        matchedVideo: null,
        // Stored 6 dB down, as production stores them.
        gains: Object.fromEntries(STEMS.map((s) => [s, 0.5])),
      },
    }),
  );

  await page.route(`${STEM_HOST}/*.mp3`, (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    route.fulfill({
      body: readFileSync(dir + name),
      headers: { "content-type": "audio/mpeg", "access-control-allow-origin": "*" },
    });
  });
}
