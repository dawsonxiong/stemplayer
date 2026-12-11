/** The per-stem effects, as whole steps the way the device sets them: a
 *  groove dragged in effects mode picks a step, and each step maps to fixed
 *  settings. Shared by the worklet (stem-fx.ts), the store and the LEDs. */

export const FX_NAMES = ["filter", "echo", "gate", "crush", "pump", "reverb"] as const;
export type FxName = (typeof FX_NAMES)[number];
export type FxSteps = Record<FxName, number>;

export const FX_LABELS: Record<FxName, string> = {
  filter: "Filter",
  echo: "Echo",
  gate: "Gate",
  crush: "Crush",
  pump: "Pump",
  reverb: "Reverb",
};

/** Bipolar effects run from min to max through 0, which is off. */
export const FX_RANGE: Record<FxName, { min: number; max: number }> = {
  filter: { min: -6, max: 6 },
  echo: { min: 0, max: 7 },
  gate: { min: 0, max: 7 },
  crush: { min: -6, max: 6 },
  pump: { min: -7, max: 7 },
  reverb: { min: 0, max: 7 },
};

/** The ones timed by the beat grid. */
export const SYNCED_FX: readonly FxName[] = ["echo", "gate", "pump"];

export const NO_FX: FxSteps = { filter: 0, echo: 0, gate: 0, crush: 0, pump: 0, reverb: 0 };

export const isBipolar = (fx: FxName) => FX_RANGE[fx].min < 0;

export const hasFx = (steps: FxSteps) => FX_NAMES.some((fx) => steps[fx] !== 0);

export function clampStep(fx: FxName, step: number): number {
  const { min, max } = FX_RANGE[fx];
  return Math.max(min, Math.min(max, Math.round(step)));
}

/** The step at a groove position, 0 at the hub to 1 at the rim. Bipolar
 *  effects have 0 in the middle. */
export function stepFromLevel(fx: FxName, level: number): number {
  const v = Math.max(0, Math.min(1, level));
  const { max } = FX_RANGE[fx];
  return clampStep(fx, isBipolar(fx) ? (v * 2 - 1) * max : v * max);
}

/** Which of the five LEDs a step lights, hub (0) to rim (4), and in which
 *  colour: +1 cyan, -1 magenta, 0 the neutral middle of a bipolar effect at
 *  0. Null lights none. Bipolar effects light the middle LED and up to two
 *  more toward the rim (positive) or the hub (negative). */
export function fxLeds(
  fx: FxName,
  step: number,
  count = 5,
): { lo: number; hi: number; sign: -1 | 0 | 1 } | null {
  const { max } = FX_RANGE[fx];
  if (isBipolar(fx)) {
    const mid = (count - 1) / 2;
    if (step === 0) return { lo: mid, hi: mid, sign: 0 };
    const k = Math.ceil((Math.abs(step) / max) * mid);
    return step > 0 ? { lo: mid, hi: mid + k, sign: 1 } : { lo: mid - k, hi: mid, sign: -1 };
  }
  const n = Math.ceil((step / max) * count - 1e-9);
  return n <= 0 ? null : { lo: 0, hi: n - 1, sign: 1 };
}

// What each step sounds like.

/** Below 0 a low-pass closing from 12 kHz, above 0 a high-pass opening from
 *  75 Hz, an octave a step, with more resonance the further it goes. */
export function filterSettings(step: number): { type: "lp" | "hp" | "off"; hz: number; q: number } {
  if (step === 0) return { type: "off", hz: 0, q: 0.707 };
  const n = Math.abs(step);
  const q = 0.707 + 0.3 * n;
  return step > 0 ? { type: "hp", hz: 75 * 2 ** n, q } : { type: "lp", hz: 12000 / 2 ** n, q };
}

/** Repeats a quarter of a beat to a whole beat apart, longer and wetter
 *  with each step. */
export function echoSettings(step: number): { beats: number; feedback: number; wet: number } {
  const table: [number, number, number][] = [
    [0.25, 0.25, 0.3],
    [0.25, 0.4, 0.35],
    [0.5, 0.35, 0.35],
    [0.5, 0.5, 0.4],
    [0.75, 0.45, 0.4],
    [1, 0.5, 0.45],
    [1, 0.65, 0.5],
  ];
  const [beats, feedback, wet] = table[Math.max(1, Math.min(7, step)) - 1]!;
  return { beats, feedback, wet };
}

/** Chops the stem 2, 4 or 8 times a beat, each open for less of its slot. */
export function gateSettings(step: number): { chops: number; open: number } {
  const table: [number, number][] = [
    [2, 0.75],
    [2, 0.6],
    [4, 0.75],
    [4, 0.55],
    [8, 0.7],
    [8, 0.5],
    [8, 0.35],
  ];
  const [chops, open] = table[Math.max(1, Math.min(7, step)) - 1]!;
  return { chops, open };
}

/** Above 0, fewer bits; below 0, a lower sample rate (each sample held). */
export function crushSettings(step: number): { bits: number; hold: number } {
  if (step > 0) return { bits: [10, 8, 7, 6, 5, 4][Math.min(6, step) - 1]!, hold: 1 };
  if (step < 0) return { bits: 0, hold: [2, 3, 4, 6, 8, 12][Math.min(6, -step) - 1]! };
  return { bits: 0, hold: 1 };
}

/** Ducks on every beat, like a sidechained compressor; below 0 on the
 *  off-beat instead. */
export function pumpSettings(step: number): { depth: number; offbeat: boolean } {
  return { depth: step === 0 ? 0 : 0.25 + 0.1 * Math.abs(step), offbeat: step < 0 };
}

/** How much of the stem goes to the shared reverb. */
export const reverbSend = (step: number) => (Math.max(0, Math.min(7, step)) / 7) * 0.7;
