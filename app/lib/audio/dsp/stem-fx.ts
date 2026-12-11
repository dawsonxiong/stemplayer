/** One stem's effects, run on its samples in the worklet player: crush,
 *  filter, gate, pump, then echo, and a soft clip when any are on. Every
 *  setting glides over ~10 ms, so steps never click. At step 0 an effect
 *  passes samples through untouched, and a stem with none on skips them all.
 *  Reverb isn't here: it's one ConvolverNode the stems send to.
 *
 *  Plain classes, no Web Audio, so they also run offline and in tests. */
import {
  crushSettings,
  echoSettings,
  filterSettings,
  gateSettings,
  pumpSettings,
  type FxSteps,
} from "./steps";

/** Where the music is, for the synced effects: the beat at the first sample
 *  of the block (3.5 is halfway through the fourth), and how far each
 *  output sample moves it. 0 while paused. */
export interface Clock {
  beat: number;
  beatsPerSample: number;
}

const GLIDE_SECONDS = 0.01;
const EDGE_SECONDS = 0.003;
const SILENT = 1e-5;

/** One-pole glide toward a target. */
class Smooth {
  value: number;
  target: number;
  constructor(
    value: number,
    private k: number,
  ) {
    this.value = value;
    this.target = value;
  }
  next(): number {
    this.value += (this.target - this.value) * this.k;
    return this.value;
  }
  get settled(): boolean {
    return Math.abs(this.target - this.value) < 1e-6;
  }
  snap(): void {
    this.value = this.target;
  }
}

/** A state-variable filter (topology-preserving transform), so its cutoff
 *  can move every few samples without zipper noise or blowing up. */
export class Filter {
  private mode: "lp" | "hp" = "lp";
  private wantMode: "lp" | "hp" = "lp";
  private on = false;
  private wet: Smooth;
  private logHz: Smooth;
  private q: Smooth;
  private s = new Float64Array(4); // L s1, L s2, R s1, R s2
  private g = 0;
  private r2 = 0;
  private h = 0;

  constructor(private rate: number) {
    const k = 1 - Math.exp(-1 / (GLIDE_SECONDS * rate));
    this.wet = new Smooth(0, k);
    this.logHz = new Smooth(Math.log2(12000), k);
    this.q = new Smooth(0.707, k);
  }

  set(step: number): void {
    const f = filterSettings(step);
    this.on = f.type !== "off";
    if (f.type === "off") {
      this.wet.target = 0;
      return;
    }
    this.wantMode = f.type;
    this.q.target = f.q;
    this.logHz.target = Math.log2(f.hz);
    // Low-pass to high-pass fades the filter out, switches, and fades back.
    this.wet.target = f.type === this.mode ? 1 : 0;
  }

  get idle(): boolean {
    // Not while it's waiting to switch between low- and high-pass.
    return !this.on && this.wet.value < SILENT;
  }

  private coefficients(): void {
    const hz = Math.min(2 ** this.logHz.value, this.rate * 0.45);
    this.g = Math.tan((Math.PI * hz) / this.rate);
    const r = 1 / (2 * this.q.value);
    this.r2 = 2 * r;
    this.h = 1 / (1 + this.r2 * this.g + this.g * this.g);
  }

  process(L: Float32Array, R: Float32Array, n: number): void {
    if (this.wantMode !== this.mode && this.wet.value < 1e-3) {
      // Faded out: switch, starting from fully open so it glides in.
      this.mode = this.wantMode;
      this.s.fill(0);
      this.logHz.value = this.mode === "lp" ? Math.log2(18000) : Math.log2(20);
      this.wet.target = 1;
    }
    if (this.idle) {
      this.wet.snap();
      this.s.fill(0);
      return;
    }
    const s = this.s;
    const hp = this.mode === "hp";
    for (let i = 0; i < n; i++) {
      if ((i & 15) === 0) this.coefficients();
      this.logHz.next();
      this.q.next();
      const w = this.wet.next();
      for (let c = 0; c < 2; c++) {
        const buf = c === 0 ? L : R;
        const o = c * 2;
        const x = buf[i]!;
        const yh = (x - (this.r2 + this.g) * s[o]! - s[o + 1]!) * this.h;
        const yb = this.g * yh + s[o]!;
        s[o] = this.g * yh + yb;
        const yl = this.g * yb + s[o + 1]!;
        s[o + 1] = this.g * yb + yl;
        buf[i] = x + w * ((hp ? yh : yl) - x);
      }
    }
  }
}

/** Repeats in time: the delay is a number of beats, so it follows the tempo
 *  and the speed. A new delay time crossfades from the old one over 50 ms.
 *  Turning it off stops feeding it, and the repeats die away. */
export class Echo {
  private bufL: Float32Array;
  private bufR: Float32Array;
  private w = 0;
  private send: Smooth;
  private feedback: Smooth;
  private wet: Smooth;
  private beats = 0.5;
  private delay: number;
  private nextDelay: number;
  private fade = 1;
  private fadeStep: number;
  private tail = 0;
  private sleeping = true;

  constructor(private rate: number) {
    const k = 1 - Math.exp(-1 / (GLIDE_SECONDS * rate));
    // Two seconds: a whole beat at 60 BPM, at half speed.
    this.bufL = new Float32Array(Math.ceil(rate * 2) + 1);
    this.bufR = new Float32Array(this.bufL.length);
    this.send = new Smooth(0, k);
    this.feedback = new Smooth(0, k);
    this.wet = new Smooth(0, k);
    this.delay = this.nextDelay = rate * 0.25;
    this.fadeStep = 1 / (0.05 * rate);
  }

  set(step: number): void {
    if (step === 0) {
      this.send.target = 0;
      return;
    }
    const e = echoSettings(step);
    if (this.sleeping) {
      this.bufL.fill(0);
      this.bufR.fill(0);
      this.sleeping = false;
    }
    this.beats = e.beats;
    this.send.target = 1;
    this.feedback.target = e.feedback;
    this.wet.target = e.wet;
  }

  get idle(): boolean {
    return this.sleeping;
  }

  process(L: Float32Array, R: Float32Array, n: number, clock: Clock): void {
    if (this.sleeping) return;
    if (clock.beatsPerSample > 0) {
      const want = Math.min(this.bufL.length - 2, Math.max(16, this.beats / clock.beatsPerSample));
      if (Math.abs(want - this.nextDelay) > Math.max(1, want * 0.005)) {
        if (this.fade >= 1) {
          this.delay = this.nextDelay;
          this.fade = 0;
        }
        this.nextDelay = want;
      }
    }
    const size = this.bufL.length;
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const send = this.send.next();
      const fb = this.feedback.next();
      const wet = this.wet.next();
      if (this.fade < 1) this.fade = Math.min(1, this.fade + this.fadeStep);
      const tl = mixTap(this.bufL, this.w, this.delay, this.nextDelay, this.fade, size);
      const tr = mixTap(this.bufR, this.w, this.delay, this.nextDelay, this.fade, size);
      const xl = L[i]!;
      const xr = R[i]!;
      this.bufL[this.w] = send * xl + fb * tl;
      this.bufR[this.w] = send * xr + fb * tr;
      this.w = this.w + 1 === size ? 0 : this.w + 1;
      L[i] = xl + wet * tl;
      R[i] = xr + wet * tr;
      peak = Math.max(peak, Math.abs(tl), Math.abs(tr));
    }
    // Off and quiet for a quarter second: stop until it's turned on again.
    if (this.send.target === 0 && this.send.value < SILENT && peak < SILENT) {
      this.tail += n;
      if (this.tail > this.rate * 0.25) this.sleeping = true;
    } else {
      this.tail = 0;
    }
  }
}

function tap(buf: Float32Array, w: number, delay: number, size: number): number {
  let p = w - delay;
  if (p < 0) p += size;
  const i = Math.floor(p);
  const t = p - i;
  const a = buf[i]!;
  const b = buf[i + 1 === size ? 0 : i + 1]!;
  return a + (b - a) * t;
}

function mixTap(
  buf: Float32Array,
  w: number,
  from: number,
  to: number,
  fade: number,
  size: number,
): number {
  if (fade >= 1) return tap(buf, w, to, size);
  return tap(buf, w, from, size) * (1 - fade) + tap(buf, w, to, size) * fade;
}

/** Chops the stem in time with the beat, with 3 ms edges. */
export class Gate {
  private amount: Smooth;
  private env = 1;
  private edge: number;
  private chops = 2;
  private open = 0.75;

  constructor(rate: number) {
    this.amount = new Smooth(0, 1 - Math.exp(-1 / (GLIDE_SECONDS * rate)));
    this.edge = 1 / (EDGE_SECONDS * rate);
  }

  set(step: number): void {
    if (step === 0) {
      this.amount.target = 0;
      return;
    }
    const g = gateSettings(step);
    this.chops = g.chops;
    this.open = g.open;
    this.amount.target = 1;
  }

  get idle(): boolean {
    return this.amount.target === 0 && this.amount.value < SILENT;
  }

  process(L: Float32Array, R: Float32Array, n: number, clock: Clock): void {
    if (this.idle) {
      this.amount.snap();
      this.env = 1;
      return;
    }
    let beat = clock.beat;
    for (let i = 0; i < n; i++) {
      const slot = beat * this.chops;
      const want = slot - Math.floor(slot) < this.open ? 1 : 0;
      this.env += Math.max(-this.edge, Math.min(this.edge, want - this.env));
      const gain = 1 - this.amount.next() * (1 - this.env);
      L[i] = L[i]! * gain;
      R[i] = R[i]! * gain;
      beat += clock.beatsPerSample;
    }
  }
}

/** Fewer bits, or a lower sample rate. */
export class Crush {
  private amount: Smooth;
  private bits = 0;
  private hold = 1;
  private held = 0;
  private hl = 0;
  private hr = 0;

  constructor(rate: number) {
    this.amount = new Smooth(0, 1 - Math.exp(-1 / (GLIDE_SECONDS * rate)));
  }

  set(step: number): void {
    if (step === 0) {
      this.amount.target = 0;
      return;
    }
    const c = crushSettings(step);
    this.bits = c.bits;
    this.hold = c.hold;
    this.amount.target = 1;
  }

  get idle(): boolean {
    return this.amount.target === 0 && this.amount.value < SILENT;
  }

  process(L: Float32Array, R: Float32Array, n: number): void {
    if (this.idle) {
      this.amount.snap();
      return;
    }
    const levels = this.bits > 0 ? 2 ** (this.bits - 1) : 0;
    for (let i = 0; i < n; i++) {
      const a = this.amount.next();
      let yl = L[i]!;
      let yr = R[i]!;
      if (this.hold > 1) {
        if (this.held === 0) {
          this.hl = yl;
          this.hr = yr;
        }
        this.held = (this.held + 1) % this.hold;
        yl = this.hl;
        yr = this.hr;
      }
      if (levels > 0) {
        yl = Math.round(yl * levels) / levels;
        yr = Math.round(yr * levels) / levels;
      }
      L[i] = L[i]! + a * (yl - L[i]!);
      R[i] = R[i]! + a * (yr - R[i]!);
    }
  }
}

/** Ducks on the beat and swells back, like a kick sidechaining the stem. */
export class Pump {
  private depth: Smooth;
  private offbeat = false;
  private gain = 1;
  private slew: number;

  constructor(rate: number) {
    this.depth = new Smooth(0, 1 - Math.exp(-1 / (GLIDE_SECONDS * rate)));
    this.slew = 1 / (EDGE_SECONDS * rate);
  }

  set(step: number): void {
    const p = pumpSettings(step);
    this.depth.target = p.depth;
    if (step !== 0) this.offbeat = p.offbeat;
  }

  get idle(): boolean {
    return this.depth.target === 0 && this.depth.value < SILENT && Math.abs(1 - this.gain) < SILENT;
  }

  process(L: Float32Array, R: Float32Array, n: number, clock: Clock): void {
    if (this.idle) {
      this.depth.snap();
      this.gain = 1;
      return;
    }
    let beat = clock.beat + (this.offbeat ? 0.5 : 0);
    for (let i = 0; i < n; i++) {
      const phase = beat - Math.floor(beat);
      // Down at once, back up over 60% of the beat.
      const duck = phase < 0.6 ? (1 - phase / 0.6) ** 2 : 0;
      const want = 1 - this.depth.next() * duck;
      this.gain += Math.max(-this.slew, Math.min(this.slew, want - this.gain));
      L[i] = L[i]! * this.gain;
      R[i] = R[i]! * this.gain;
      beat += clock.beatsPerSample;
    }
  }
}

/** Leaves the signal alone below 0.8 and bends it under 1 above, so a
 *  resonant filter or stacked echoes don't hard-clip. */
export function softClip(buf: Float32Array, n: number): void {
  for (let i = 0; i < n; i++) {
    const x = buf[i]!;
    const a = Math.abs(x);
    if (a > 0.8) buf[i] = Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
  }
}

/** A stem's whole chain, and its stored level undone first, so the soft
 *  clip and the crush see the stem as loud as it really is. */
export class StemFx {
  private filter: Filter;
  private echo: Echo;
  private gate: Gate;
  private crush: Crush;
  private pump: Pump;
  private steps: FxSteps | null = null;
  restore = 1;

  constructor(rate: number) {
    this.filter = new Filter(rate);
    this.echo = new Echo(rate);
    this.gate = new Gate(rate);
    this.crush = new Crush(rate);
    this.pump = new Pump(rate);
  }

  set(steps: FxSteps): void {
    this.steps = steps;
    this.filter.set(steps.filter);
    this.echo.set(steps.echo);
    this.gate.set(steps.gate);
    this.crush.set(steps.crush);
    this.pump.set(steps.pump);
  }

  get idle(): boolean {
    return (
      this.filter.idle && this.echo.idle && this.gate.idle && this.crush.idle && this.pump.idle
    );
  }

  process(L: Float32Array, R: Float32Array, n: number, clock: Clock): void {
    if (this.restore !== 1) {
      for (let i = 0; i < n; i++) {
        L[i] = L[i]! * this.restore;
        R[i] = R[i]! * this.restore;
      }
    }
    if (!this.steps || this.idle) return;
    this.crush.process(L, R, n);
    this.filter.process(L, R, n);
    this.gate.process(L, R, n, clock);
    this.pump.process(L, R, n, clock);
    this.echo.process(L, R, n, clock);
    softClip(L, n);
    softClip(R, n);
  }
}
