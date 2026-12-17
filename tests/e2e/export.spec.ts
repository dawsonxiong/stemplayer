import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { TASK_ID, stubFinishedJob } from "./fixtures";

const RATE = 44100;
const SONG_SECONDS = 10;

interface Wav {
  channels: number;
  rate: number;
  frames: number;
  peak: number;
  rms: number;
}

function readWav(bytes: Uint8Array): Wav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
  const channels = view.getUint16(22, true);
  const rate = view.getUint32(24, true);
  const dataBytes = view.getUint32(40, true);
  const count = dataBytes / 2;
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const v = view.getInt16(44 + 2 * i, true) / 32768;
    peak = Math.max(peak, Math.abs(v));
    sum += v * v;
  }
  return { channels, rate, frames: count / channels, peak, rms: Math.sqrt(sum / count) };
}

/** The stored files of a ZIP, by name. */
function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  const out = new Map<string, Uint8Array>();
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const local = view.getUint32(at + 42, true);
    const dataAt = local + 30 + view.getUint16(local + 26, true);
    out.set(name, bytes.subarray(dataAt, dataAt + size));
    at += 46 + nameLength;
  }
  return out;
}

async function open(page: Page): Promise<void> {
  await stubFinishedJob(page.context());
  await page.goto(`/?t=${TASK_ID}`);
  await expect(page.getByText(/· 120 BPM/)).toBeVisible({ timeout: 30_000 });
}

/** The song's ⋯ menu's export item, the menu opened to show it. */
async function exportItem(page: Page, kind: "Mix" | "Loop" | "Stems") {
  const menu = page.getByRole("menu", { name: "Song options" });
  if (!(await menu.isVisible())) await page.getByRole("button", { name: "Song options" }).click();
  return menu.getByRole("menuitem", { name: `Export ${kind.toLowerCase()}` });
}

async function exportAs(
  page: Page,
  kind: "Mix" | "Loop" | "Stems",
): Promise<{ name: string; bytes: Uint8Array }> {
  const download = page.waitForEvent("download", { timeout: 60_000 });
  await (await exportItem(page, kind)).click();
  const file = await download;
  const path = await file.path();
  return { name: file.suggestedFilename(), bytes: new Uint8Array(readFileSync(path)) };
}

test("the mix exports as a WAV of the whole song, under the ceiling", async ({ page }) => {
  await open(page);
  const { name, bytes } = await exportAs(page, "Mix");
  expect(name).toBe("Smoke test - mix.wav");
  const wav = readWav(bytes);
  expect(wav.channels).toBe(2);
  expect(wav.rate).toBe(RATE);
  expect(Math.abs(wav.frames - SONG_SECONDS * RATE)).toBeLessThan(RATE * 0.05);
  expect(wav.rms).toBeGreaterThan(0.01);
  // -1 dBFS, and a step of dither.
  expect(wav.peak).toBeLessThanOrEqual(10 ** (-1 / 20) + 2 / 32768);
});

test("faster playback exports a shorter song, and a muted mix a silent one", async ({ page }) => {
  await open(page);
  await page.getByRole("group", { name: "Speed" }).getByRole("button", { name: "1.25×" }).click();
  const fast = readWav((await exportAs(page, "Mix")).bytes);
  expect(Math.abs(fast.frames - (SONG_SECONDS / 1.25) * RATE)).toBeLessThan(RATE * 0.05);

  for (const key of ["1", "2", "3", "4"]) await page.keyboard.press(key);
  const muted = readWav((await exportAs(page, "Mix")).bytes);
  expect(muted.rms).toBeLessThan(0.001);
});

test("a loop exports as one pass of it", async ({ page }) => {
  await open(page);
  await expect(await exportItem(page, "Loop")).toBeDisabled();
  await page.keyboard.press("Escape");
  // 4 beats at 120 BPM: 2 s.
  await page.keyboard.press("l");
  await expect(await exportItem(page, "Loop")).toBeEnabled();
  const { name, bytes } = await exportAs(page, "Loop");
  expect(name).toBe("Smoke test - loop.wav");
  const wav = readWav(bytes);
  expect(Math.abs(wav.frames - 2 * RATE)).toBeLessThan(RATE * 0.02);
  expect(wav.rms).toBeGreaterThan(0.01);
});

test("stems export as four WAVs in a ZIP, shifted in key", async ({ page }) => {
  await open(page);
  await page.keyboard.press("=");
  const { name, bytes } = await exportAs(page, "Stems");
  expect(name).toBe("Smoke test - stems.zip");
  const files = unzip(bytes);
  expect([...files.keys()]).toEqual(
    ["vocals", "drums", "bass", "other"].map((s) => `Smoke test - ${s}.wav`),
  );
  for (const data of files.values()) {
    const wav = readWav(data);
    // The shifter's latency is trimmed: each is the song's length.
    expect(Math.abs(wav.frames - SONG_SECONDS * RATE)).toBeLessThan(RATE * 0.05);
    expect(wav.rms).toBeGreaterThan(0.001);
  }
});

/** Seconds to the first sample of a WAV's left channel past half its peak. */
function firstHit(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const channels = view.getUint16(22, true);
  const frames = view.getUint32(40, true) / 2 / channels;
  let peak = 0;
  for (let i = 0; i < frames; i++)
    peak = Math.max(peak, Math.abs(view.getInt16(44 + 2 * channels * i, true)));
  for (let i = 0; i < frames; i++) {
    if (Math.abs(view.getInt16(44 + 2 * channels * i, true)) > peak / 2) return i / RATE;
  }
  return Infinity;
}

test("a key change doesn't move the beat: the shifter's delay is cut", async ({ page }) => {
  await open(page);
  const drums = "Smoke test - drums.wav";
  const plain = firstHit(unzip((await exportAs(page, "Stems")).bytes).get(drums)!);
  await page.keyboard.press("=");
  await page.keyboard.press("=");
  const shifted = firstHit(unzip((await exportAs(page, "Stems")).bytes).get(drums)!);
  expect(plain).toBeLessThan(SONG_SECONDS);
  expect(Math.abs(shifted - plain)).toBeLessThan(0.01);
});

test("effects are in the export, with room for the echo to ring out", async ({ page }) => {
  await open(page);
  const before = readWav((await exportAs(page, "Mix")).bytes);
  await page.keyboard.press("w");
  const vocals = page.getByRole("slider", { name: "Vocals echo" });
  await vocals.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowUp");
  await expect(vocals).toHaveAttribute("aria-valuenow", "4");
  const after = readWav((await exportAs(page, "Mix")).bytes);
  expect(Math.abs(after.frames - (SONG_SECONDS + 2.5) * RATE)).toBeLessThan(RATE * 0.05);
  expect(Math.abs(after.rms - before.rms)).toBeGreaterThan(0.001);
});
