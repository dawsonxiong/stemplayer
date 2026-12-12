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
  await context.route(/\/api\/(wake|warm)/, (route) => route.fulfill({ status: 204 }));
  await context.route("**/api/link", (route) =>
    route.fulfill({ json: { taskId: TASK, title: "Live song" } }),
  );
  await context.route("**/api/separate", (route) =>
    route.fulfill({ json: { status: "processing", live: true } }),
  );
  // After the link's step has been shown (MIN_LOOKUP_MS), as a real stream
  // would be: a GPU takes longer than that to send anything.
  await context.route(`**/api/live/${TASK}**`, async (route) => {
    await new Promise((r) => setTimeout(r, 2000));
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

  // Playing from the stream while the job is still separating.
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  await expect(page.getByText(/120 BPM/)).toHaveCount(0);

  finished = true;
  await expect(page.getByText(/· 120 BPM · A major$/)).toBeVisible({ timeout: 15_000 });
  expect(analyzeAsked).toContain("finished");
});
