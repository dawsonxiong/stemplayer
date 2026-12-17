import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { LIVE_STEMS, LiveFrame, encodeFrame } from "../../app/lib/live-protocol";

const LINK = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const TASK = "00000000-0000-4000-8000-000000000002";
const STEM_HOST = "https://stems.fixtures.test";
const dir = fileURLToPath(new URL("../fixtures/stems/", import.meta.url));
const mp3 = Object.fromEntries(LIVE_STEMS.map((s) => [s, readFileSync(`${dir}${s}.mp3`)]));
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/** The whole live stream at once, as the relay sends it: the header, each
 *  stem's MP3 complete, then the end. */
function liveStream(): Buffer {
  const frames = [
    encodeFrame(
      LiveFrame.HEADER,
      0,
      0,
      json({
        stems: [...LIVE_STEMS],
        samplerate: 44100,
        channels: 2,
        bitrate: 192,
        gain: 0.5,
        durationHint: 10,
        title: "Live song",
      }),
    ),
    ...LIVE_STEMS.flatMap((stem, i) => [
      encodeFrame(LiveFrame.DATA, i, 0, mp3[stem]),
      encodeFrame(LiveFrame.STEM_END, i, mp3[stem]!.byteLength),
    ]),
    encodeFrame(
      LiveFrame.END,
      0,
      0,
      json({
        gains: Object.fromEntries(LIVE_STEMS.map((s) => [s, 0.5])),
        rescaled: [],
        bytes: Object.fromEntries(LIVE_STEMS.map((s) => [s, mp3[s]!.byteLength])),
      }),
    ),
  ];
  return Buffer.concat(frames);
}

test("a song that played live gets its analysis once its files arrive, without a reload", async ({
  page,
  context,
}) => {
  let finished = false;
  const analyzeAsked: string[] = [];
  await context.route("**/api/wake", (route) => route.fulfill({ status: 204 }));
  await context.route("**/api/warm**", (route) =>
    route.fulfill({ status: 204, headers: { "X-Warm-Requested": "1" } }),
  );
  let found!: () => void;
  const lookup = new Promise<void>((resolve) => {
    found = resolve;
  });
  await context.route("**/api/link", async (route) => {
    await lookup;
    return route.fulfill({ json: { taskId: TASK, title: "Live song" } });
  });
  await context.route("**/api/separate", (route) =>
    route.fulfill({ json: { status: "processing", live: true } }),
  );
  let release!: () => void;
  const separating = new Promise<void>((resolve) => {
    release = resolve;
  });
  await context.route(`**/api/live/${TASK}**`, async (route) => {
    await separating;
    return route.fulfill({
      body: liveStream(),
      headers: { "content-type": "application/octet-stream" },
    });
  });
  // Separating until the test says it's finished, then ready with its files.
  await context.route(`**/api/status/${TASK}**`, async (route) => {
    if (!finished) {
      await new Promise((r) => setTimeout(r, 300));
      return route.fulfill({ json: { status: "processing", progress: 50 } });
    }
    return route.fulfill({
      json: {
        status: "ready",
        load: {
          stems: Object.fromEntries(LIVE_STEMS.map((s) => [s, `${STEM_HOST}/${s}.mp3`])),
          title: "Live song",
          createdAt: Date.now(),
          matchedVideo: null,
          gains: Object.fromEntries(LIVE_STEMS.map((s) => [s, 0.5])),
        },
      },
    });
  });
  // As the Worker answers: no analysis for a job that isn't finished.
  await context.route(`**/api/analyze/${TASK}**`, (route) => {
    analyzeAsked.push(finished ? "finished" : "separating");
    return finished
      ? route.fulfill({ json: { analysis: "ready", url: `${STEM_HOST}/analysis.json` } })
      : route.fulfill({ status: 404, json: { error: "Not found" } });
  });
  await context.route(`${STEM_HOST}/analysis.json`, (route) =>
    route.fulfill({
      body: readFileSync(`${dir}analysis.json`),
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    }),
  );
  await context.route(`${STEM_HOST}/*.mp3`, (route) =>
    route.fulfill({
      body: mp3[new URL(route.request().url()).pathname.slice(1, -4)],
      headers: { "content-type": "audio/mpeg", "access-control-allow-origin": "*" },
    }),
  );

  await page.goto("/");
  await page.getByRole("textbox", { name: /Song link/ }).fill(LINK);
  await page.getByRole("button", { name: "Split" }).click();

  const active = page.locator('ol[aria-label="Progress"] li[data-state="active"]');
  await expect(active).toContainText(["Getting song", "Starting GPU"]);
  found();
  await expect(active).toContainText(["Separating stems", "Starting playback"]);
  await expect(active.first()).toContainText("~5 s");
  release();

  // Playing from the stream while the job is still separating.
  await expect
    .poll(() => page.evaluate(() => performance.getEntriesByType("mark").map((m) => m.name)), {
      timeout: 30_000,
    })
    .toContain("live:start");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(page.getByText(/120 BPM/)).toHaveCount(0);

  const finishing = page.getByText("Finishing separation…");
  await expect(finishing).toBeVisible();
  finished = true;
  await expect(page.getByText(/· 120 BPM · A major$/)).toBeVisible({ timeout: 15_000 });
  await expect(finishing).toHaveCount(0);
  expect(analyzeAsked).toContain("finished");
});
