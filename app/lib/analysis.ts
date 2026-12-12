/** Getting a song's analysis (app/lib/analysis-schema.ts) into the browser.
 *  It's made on Modal after the stems, so it can arrive a few seconds after
 *  the song starts, or for a song split before there was one, half a minute
 *  later. Nothing waits for it. */
import { ANALYSIS_VERSION, isAnalysis, type Analysis } from "./analysis-schema";

const POLL_MS = 1500;
/** A backfill is a cold CPU container, four MP3s to decode and the analysis. */
const PENDING_GIVE_UP_MS = 120_000;

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

/** The song's analysis, or null if it has none and won't (too old, or the
 *  analysis failed). Asks for one to be made when it's missing. */
export async function fetchAnalysis(taskId: string, signal: AbortSignal): Promise<Analysis | null> {
  const res = await fetch(`/api/analyze/${taskId}`, { method: "POST", signal });
  if (!res.ok) return null;
  const { analysis, url } = (await res.json()) as { analysis: string; url: string | null };
  if (!url || analysis === "error") return null;

  const deadline = Date.now() + PENDING_GIVE_UP_MS;
  let failures = 0;
  while (Date.now() < deadline) {
    const file = await fetch(url, { signal, cache: "no-store" }).catch((err: unknown) => {
      if (signal.aborted) throw err;
      return null;
    });
    if (file?.ok) {
      const data: unknown = await file.json();
      return isAnalysis(data) && data.version <= ANALYSIS_VERSION ? data : null;
    }
    // 404 is "not written yet"; anything else, a few times over, is giving up.
    if (file?.status !== 404 && ++failures >= 3) return null;
    await wait(POLL_MS, signal);
  }
  return null;
}

/** A newer analysis of a song analysed before the current version (one
 *  from before sections), or null if none comes. The old one keeps playing
 *  meanwhile; the new one replaces it in R2 when it's written. */
export async function upgradeAnalysis(
  taskId: string,
  signal: AbortSignal,
): Promise<Analysis | null> {
  const res = await fetch(`/api/analyze/${taskId}?upgrade=1`, { method: "POST", signal });
  if (!res.ok) return null;
  const { url } = (await res.json()) as { url: string | null };
  if (!url) return null;
  const deadline = Date.now() + PENDING_GIVE_UP_MS;
  while (Date.now() < deadline) {
    await wait(POLL_MS, signal);
    const file = await fetch(url, { signal, cache: "no-store" }).catch((err: unknown) => {
      if (signal.aborted) throw err;
      return null;
    });
    if (!file?.ok) continue;
    const data: unknown = await file.json();
    if (isAnalysis(data) && data.version >= ANALYSIS_VERSION) return data;
  }
  return null;
}

/** The beat a time falls in: its bar (from 1) and beat in the bar (from 1),
 *  or null before the first beat or with no grid. */
export function barBeatAt(
  analysis: Pick<Analysis, "beats">,
  time: number,
): { bar: number; beat: number } | null {
  const { beats } = analysis;
  if (beats.length === 0 || time < beats[0]![0]) return null;
  // The last beat at or before `time`.
  let lo = 0;
  let hi = beats.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (beats[mid]![0] <= time) lo = mid;
    else hi = mid - 1;
  }
  let bar = 0;
  let beat = 0;
  for (let i = 0; i <= lo; i++) {
    if (beats[i]![1]) {
      bar++;
      beat = 1;
    } else beat++;
  }
  return { bar: Math.max(1, bar), beat: Math.max(1, beat) };
}

/** An overview's levels, 0–1, for one stem. */
export function overviewLevels(base64: string): Float32Array {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return Float32Array.from(bytes, (b) => b / 255);
}
