/** Positions on a song's beat grid (its analysis's `beats`), in beats from
 *  the first: 3.5 is halfway between the fourth beat and the fifth. Before
 *  the first beat and after the last, the grid runs on at the nearest beat's
 *  length, so every time has a position. */
import type { Analysis } from "./analysis-schema";

const times = new WeakMap<Analysis["beats"], Float64Array>();

/** The grid's beat times, or null with too few beats to have a tempo. */
export function beatTimes(analysis: Pick<Analysis, "beats"> | null): Float64Array | null {
  if (!analysis || analysis.beats.length < 2) return null;
  let out = times.get(analysis.beats);
  if (!out) {
    out = Float64Array.from(analysis.beats, ([t]) => t);
    times.set(analysis.beats, out);
  }
  return out;
}

/** The position of `time` on the grid. */
export function beatAt(beats: Float64Array, time: number): number {
  const n = beats.length;
  if (time <= beats[0]!) return (time - beats[0]!) / (beats[1]! - beats[0]!);
  if (time >= beats[n - 1]!)
    return n - 1 + (time - beats[n - 1]!) / (beats[n - 1]! - beats[n - 2]!);
  // The last beat at or before `time`.
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (beats[mid]! <= time) lo = mid;
    else hi = mid;
  }
  return lo + (time - beats[lo]!) / (beats[lo + 1]! - beats[lo]!);
}

/** The time of a position on the grid. */
export function timeAt(beats: Float64Array, position: number): number {
  const n = beats.length;
  if (position <= 0) return beats[0]! + position * (beats[1]! - beats[0]!);
  if (position >= n - 1)
    return beats[n - 1]! + (position - (n - 1)) * (beats[n - 1]! - beats[n - 2]!);
  const i = Math.floor(position);
  return beats[i]! + (position - i) * (beats[i + 1]! - beats[i]!);
}

/** Loop lengths, in beats, that halving and doubling step through. */
export const LOOP_BEATS = [0.5, 1, 2, 4, 8, 16, 32] as const;
export const DEFAULT_LOOP_BEATS = 4;

export type BeatLoop = { from: number; length: number };

/** A loop of `length` beats around `position`: from the beat at or before
 *  it, or for half a beat, the half-beat. */
export function loopAround(position: number, length: number): BeatLoop {
  const unit = Math.min(1, length);
  return { from: Math.floor(position / unit + 1e-9) * unit, length };
}

/** The loop at another length. Longer runs on from the same start; shorter
 *  keeps the stretch of the old loop that `position` is in. */
export function resizeLoop(loop: BeatLoop, length: number, position: number): BeatLoop {
  if (length >= loop.length) return { from: loop.from, length };
  const into = Math.min(Math.max(position - loop.from, 0), loop.length - length);
  return { from: loop.from + Math.floor(into / length + 1e-9) * length, length };
}

/** Half as long, keeping the half that `position` is in. */
export function halveLoop(loop: BeatLoop, position: number): BeatLoop {
  if (loop.length <= LOOP_BEATS[0]) return loop;
  return resizeLoop(loop, loop.length / 2, position);
}

/** Twice as long, from the same start. */
export function doubleLoop(loop: BeatLoop): BeatLoop {
  if (loop.length >= LOOP_BEATS[LOOP_BEATS.length - 1]) return loop;
  return resizeLoop(loop, loop.length * 2, loop.from);
}

/** Where a jump from `from` to around `to` should land: on the beat nearest
 *  `to`, at the same point in the beat as `from`, so the music keeps time. */
export function quantisedJump(beats: Float64Array, from: number, to: number): number {
  const now = beatAt(beats, from);
  const phase = now - Math.floor(now);
  const target = beatAt(beats, to);
  return timeAt(beats, Math.round(target - phase) + phase);
}
