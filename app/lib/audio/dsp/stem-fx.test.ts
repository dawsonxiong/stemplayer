import { describe, expect, it } from "vitest";
import { StemFx, type Clock } from "./stem-fx";
import {
  FX_NAMES,
  NO_FX,
  filterSettings,
  fxLeds,
  stepFromLevel,
  type FxName,
  type FxSteps,
} from "./steps";

const RATE = 44100;
const N = 128;
// 120 BPM at 1×.
const clockAt = (sample: number): Clock => ({
  beat: (sample / RATE) * 2,
  beatsPerSample: 2 / RATE,
});

function noise(seconds: number, seed = 1): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  let s = seed;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = (s / 2 ** 32 - 0.5) * 0.5;
  }
  return out;
}

/** Runs a stereo signal through `fx` in blocks, changing steps at `changes`. */
function run(
  fx: StemFx,
  input: Float32Array,
  changes: [number, Partial<FxSteps>][] = [],
): [Float32Array, Float32Array] {
  const L = input.slice();
  const R = input.slice();
  let steps = { ...NO_FX };
  for (let at = 0; at < L.length; at += N) {
    for (const [when, change] of changes) {
      if (when >= at && when < at + N) {
        steps = { ...steps, ...change };
        fx.set(steps);
      }
    }
    const n = Math.min(N, L.length - at);
    fx.process(L.subarray(at, at + n), R.subarray(at, at + n), n, clockAt(at));
  }
  return [L, R];
}

describe("steps", () => {
  it("map a groove's position to steps, 0 in the middle for bipolar ones", () => {
    expect(stepFromLevel("filter", 0.5)).toBe(0);
    expect(stepFromLevel("filter", 0)).toBe(-6);
    expect(stepFromLevel("filter", 1)).toBe(6);
    expect(stepFromLevel("echo", 0)).toBe(0);
    expect(stepFromLevel("echo", 1)).toBe(7);
  });

  it("light out from the middle of four LEDs, or fill from the hub", () => {
    expect(fxLeds("filter", 0, 4)).toBeNull();
    expect(fxLeds("filter", 1, 4)).toEqual({ lo: 2, hi: 2, sign: 1 });
    expect(fxLeds("filter", 6, 4)).toEqual({ lo: 2, hi: 3, sign: 1 });
    expect(fxLeds("filter", -3, 4)).toEqual({ lo: 1, hi: 1, sign: -1 });
    expect(fxLeds("filter", -4, 4)).toEqual({ lo: 0, hi: 1, sign: -1 });
    expect(fxLeds("echo", 0, 4)).toBeNull();
    expect(fxLeds("echo", 1, 4)).toEqual({ lo: 0, hi: 0, sign: 1 });
    expect(fxLeds("echo", 7, 4)).toEqual({ lo: 0, hi: 3, sign: 1 });
  });

  it("move the filter an octave a step", () => {
    expect(filterSettings(1)).toMatchObject({ type: "hp", hz: 150 });
    expect(filterSettings(-2)).toMatchObject({ type: "lp", hz: 3000 });
  });
});

describe("StemFx", () => {
  it("passes samples through untouched at 0, after undoing the stored level", () => {
    const input = noise(0.5);
    const fx = new StemFx(RATE);
    fx.restore = 2;
    fx.set(NO_FX);
    const [L] = run(fx, input);
    for (let i = 0; i < input.length; i++) expect(L[i]).toBe(Math.fround(input[i]! * 2));
  });

  it("goes back to bit-exact once an effect is turned off and has faded", () => {
    // Echo's repeats take a few seconds to die away.
    const input = noise(4);
    for (const name of FX_NAMES.filter((f) => f !== "reverb")) {
      const fx = new StemFx(RATE);
      const [L] = run(fx, input, [
        [0, { [name]: 3 } as Partial<FxSteps>],
        [RATE * 0.2, { [name]: 0 } as Partial<FxSteps>],
      ]);
      const tail = Math.round(RATE * 3.5);
      for (let i = tail; i < input.length; i++) {
        if (L[i] !== input[i]) throw new Error(`${name} still changes sample ${i}`);
      }
    }
  });

  it("never jumps between samples when a step changes", () => {
    // A steady tone, so any click shows as a big sample-to-sample step.
    const tone = new Float32Array(RATE);
    for (let i = 0; i < tone.length; i++) tone[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / RATE);
    const smooth = (tone[1]! - tone[0]!) * 1.5;
    const cases: [FxName, number[]][] = [
      ["filter", [-6, 6, -3, 0]],
      ["crush", [6, -6, 0]],
      ["gate", [7, 1, 0]],
      ["pump", [7, -7, 0]],
      ["echo", [1, 7, 3, 0]],
    ];
    for (const [name, steps] of cases) {
      const fx = new StemFx(RATE);
      const changes = steps.map(
        (s, i) =>
          [Math.round(RATE * 0.1 * (i + 1)) + 37, { [name]: s }] as [number, Partial<FxSteps>],
      );
      const [L] = run(fx, tone, changes);
      let worst = 0;
      // Crush and gate change the waveform on purpose; look only where a
      // step changes, at the change itself.
      for (const [at] of changes) {
        for (let i = at - 2; i < at + 4; i++) worst = Math.max(worst, Math.abs(L[i + 1]! - L[i]!));
      }
      expect(worst, name).toBeLessThan(name === "crush" ? 0.2 : smooth + 0.05);
    }
  });

  it("filters: the low-pass cuts highs, the high-pass cuts lows", () => {
    const sine = (hz: number) => {
      const out = new Float32Array(RATE);
      for (let i = 0; i < out.length; i++) out[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE);
      return out;
    };
    const rms = (x: Float32Array) =>
      Math.sqrt(x.subarray(RATE / 2).reduce((a, b) => a + b * b, 0) / (RATE / 2));
    const db = (hz: number, step: number) => {
      const input = sine(hz);
      const [L] = run(new StemFx(RATE), input, [[0, { filter: step }]]);
      return 20 * Math.log10(rms(L) / rms(input));
    };
    expect(db(4000, -6)).toBeLessThan(-30); // 187 Hz low-pass
    expect(db(55, -6)).toBeGreaterThan(-3);
    expect(db(55, 6)).toBeLessThan(-40); // 4.8 kHz high-pass
    expect(db(10000, 6)).toBeGreaterThan(-3);
  });

  it("gates in time: open early in each half-beat, shut late in it", () => {
    const ones = new Float32Array(RATE).fill(0.5);
    const fx = new StemFx(RATE);
    const [L] = run(fx, ones, [[0, { gate: 1 }]]);
    // 120 BPM, 2 chops a beat: slots of 0.25 s, open for 75%.
    const at = (s: number) => L[Math.round(s * RATE)]!;
    expect(at(0.5 + 0.1)).toBeCloseTo(0.5, 3);
    expect(at(0.5 + 0.22)).toBeCloseTo(0, 3);
  });

  it("echoes a beat later at step 6", () => {
    const click = new Float32Array(RATE * 2);
    click[1000] = 0.5;
    const fx = new StemFx(RATE);
    const [L] = run(fx, click, [[0, { echo: 6 }]]);
    // A beat at 120 BPM is 22050 samples.
    let best = 0;
    for (let i = 1100; i < click.length; i++) if (Math.abs(L[i]!) > Math.abs(L[best]!)) best = i;
    expect(Math.abs(best - (1000 + 22050))).toBeLessThan(3);
  });
});
