/** Renders the song as it's set to play, faster than real time: the stems
 *  decoded as the player decodes them, each through the same effects code
 *  (`StemFx`) at the same beat positions, then the same graph in an
 *  OfflineAudioContext: volume, the reverb send, speed, the pitch shifter,
 *  the loudness gain and the limiter. */
import { MPEGDecoder } from "mpg123-decoder";
import type { StretchNode } from "signalsmith-stretch";
// See shifter.ts: the library loads from its own file.
// oxlint-disable-next-line import/default
import stretchUrl from "signalsmith-stretch?url";
import { ENCODER_DELAY } from "../audio/engine";
import { StemFx, type Clock } from "../audio/dsp/stem-fx";
import { reverbSend, type FxSteps } from "../audio/dsp/steps";
import { impulse } from "../audio/effects";
import { beatAt } from "../beats";
import type { StemName } from "../constants";
import { shiftFor } from "../key";
import { LIVE_STEMS } from "../live-protocol";

export const EXPORT_RATE = 44100;
const BLOCK = 128;
const FETCH_CHUNK = 256 * 1024;
/** Effects run this many samples between breaks for the page. */
const YIELD_SAMPLES = EXPORT_RATE * 4;
/** Where the output peaks at most, as the plan's -1 dBFS. */
export const CEILING = 10 ** (-1 / 20);
/** Room after the song for an echo or the reverb to ring out. */
const TAIL_SECONDS = 2.5;
const REVERB_SECONDS = 2.4;

export interface ExportSettings {
  files: { stems: Record<string, string>; gains: Record<string, number> };
  fx: Record<StemName, FxSteps>;
  volumes: Record<StemName, number>;
  isolated: StemName[];
  speed: number;
  transpose: number;
  keepPitch: boolean;
  loudnessDb: number;
  grid: Float64Array | null;
}

/** A loop's start and end, in song seconds. */
export interface Region {
  start: number;
  end: number;
}

export interface RenderOptions {
  signal?: AbortSignal;
  /** 0…1 as the work goes on. */
  onProgress?: (fraction: number) => void;
}

type Samples = Float32Array<ArrayBuffer>;
type Stereo = [Samples, Samples];

/** The mix as heard: each stem at its volume (silent if another is
 *  isolated), through the limiter, capped at CEILING. With `region`, one
 *  pass of that loop as it sounds going round, echoes and reverb carried
 *  over from its end into its start. */
export async function renderMix(
  settings: ExportSettings,
  region: Region | null,
  { signal, onProgress }: RenderOptions = {},
): Promise<Stereo> {
  const stems = await prepareStems(settings, region, signal, (f) => onProgress?.(f * 0.8));
  const heard = stems.map((s) => ({ ...s, volume: volumeOf(settings, s.name) }));
  const out = await renderGraph(heard, settings, region, true, signal);
  onProgress?.(1);
  capPeak([out]);
  return out;
}

/** Each stem on its own, with its effects, reverb, speed, key and the
 *  loudness gain but not its volume: stems for remixing elsewhere. Scaled
 *  together if any would peak past CEILING, so they still add up. */
export async function renderStems(
  settings: ExportSettings,
  { signal, onProgress }: RenderOptions = {},
): Promise<Record<StemName, Stereo>> {
  const stems = await prepareStems(settings, null, signal, (f) => onProgress?.(f * 0.6));
  const out = {} as Record<StemName, Stereo>;
  for (const [i, stem] of stems.entries()) {
    out[stem.name] = await renderGraph([{ ...stem, volume: 1 }], settings, null, false, signal);
    onProgress?.(0.6 + (0.4 * (i + 1)) / stems.length);
  }
  capPeak(Object.values(out));
  return out;
}

function volumeOf(settings: ExportSettings, name: StemName): number {
  if (settings.isolated.length > 0 && !settings.isolated.includes(name)) return 0;
  return settings.volumes[name] ?? 1;
}

interface PreparedStem {
  name: StemName;
  buffer: AudioBuffer;
  steps: FxSteps;
}

/** Every stem decoded and through its effects, as an AudioBuffer: the whole
 *  song, or a loop's region twice over. */
async function prepareStems(
  settings: ExportSettings,
  region: Region | null,
  signal: AbortSignal | undefined,
  onProgress: (fraction: number) => void,
): Promise<PreparedStem[]> {
  const out: PreparedStem[] = [];
  for (const [i, name] of LIVE_STEMS.entries()) {
    const url = settings.files.stems[name];
    if (!url) throw new Error(`No ${name} stem`);
    const decoded = await decodeStem(url, signal);
    const steps = settings.fx[name];
    const gain = settings.files.gains[name];
    const restore = gain && gain > 0 && gain <= 1 ? 1 / gain : 1;

    let buffer: AudioBuffer;
    let timeOf: (sample: number) => number;
    if (region) {
      const from = Math.max(0, Math.round(region.start * EXPORT_RATE));
      const to = Math.min(decoded[0].length, Math.round(region.end * EXPORT_RATE));
      const length = Math.max(1, to - from);
      buffer = new AudioBuffer({
        length: 2 * length,
        numberOfChannels: 2,
        sampleRate: EXPORT_RATE,
      });
      for (let c = 0; c < 2; c++) {
        const part = decoded[c]!.subarray(from, to);
        buffer.copyToChannel(part, c, 0);
        buffer.copyToChannel(part, c, length);
      }
      timeOf = (k) => (from + (k % length)) / EXPORT_RATE;
    } else {
      buffer = new AudioBuffer({
        length: Math.max(1, decoded[0].length),
        numberOfChannels: 2,
        sampleRate: EXPORT_RATE,
      });
      buffer.copyToChannel(decoded[0], 0);
      buffer.copyToChannel(decoded[1], 1);
      timeOf = (k) => k / EXPORT_RATE;
    }
    await runFx(buffer, steps, restore, settings.grid, timeOf, signal);
    out.push({ name, buffer, steps });
    onProgress((i + 1) / LIVE_STEMS.length);
  }
  return out;
}

/** A stem's file decoded as the player decodes it: mpg123 without gapless
 *  info, LAME's and mpg123's delay cut from the start, so sample 0 is the
 *  separated audio's first, the clock the beat grid is on. */
export async function decodeStem(url: string, signal?: AbortSignal): Promise<Stereo> {
  // no-store: a fetch of a URL an <audio> element is loading waits for it.
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) throw new Error(`Couldn't fetch a stem (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const decoder = new MPEGDecoder({ enableGapless: false });
  await decoder.ready;
  const left: Float32Array[] = [];
  const right: Float32Array[] = [];
  let total = 0;
  try {
    for (let at = 0; at < bytes.length; at += FETCH_CHUNK) {
      signal?.throwIfAborted();
      const out = decoder.decode(bytes.subarray(at, at + FETCH_CHUNK));
      const [l, r] = out.channelData;
      if (l && out.samplesDecoded > 0) {
        left.push(l.slice(0, out.samplesDecoded));
        right.push((r ?? l).slice(0, out.samplesDecoded));
        total += out.samplesDecoded;
      }
      await breather();
    }
  } finally {
    decoder.free();
  }
  const length = Math.max(0, total - ENCODER_DELAY);
  return [join(left, ENCODER_DELAY, length), join(right, ENCODER_DELAY, length)];
}

function join(chunks: Float32Array[], skip: number, length: number): Samples {
  const out = new Float32Array(length);
  let at = -skip;
  for (const chunk of chunks) {
    if (at + chunk.length > 0) {
      const from = Math.max(0, -at);
      out.set(chunk.subarray(from, Math.min(chunk.length, length - at)), Math.max(0, at));
    }
    at += chunk.length;
    if (at >= length) break;
  }
  return out;
}

/** The stem's stored level undone and its effects run in place, block by
 *  block, each block's beat from `timeOf` its first sample, as the worklet
 *  player does. */
async function runFx(
  buffer: AudioBuffer,
  steps: FxSteps,
  restore: number,
  grid: Float64Array | null,
  timeOf: (sample: number) => number,
  signal: AbortSignal | undefined,
): Promise<void> {
  const fx = new StemFx(EXPORT_RATE);
  fx.restore = restore;
  fx.set(steps);
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(1);
  for (let at = 0; at < buffer.length; at += BLOCK) {
    const n = Math.min(BLOCK, buffer.length - at);
    fx.process(L.subarray(at, at + n), R.subarray(at, at + n), n, clockAt(grid, timeOf(at)));
    if (at % YIELD_SAMPLES < BLOCK) {
      signal?.throwIfAborted();
      await breather();
    }
  }
}

/** The beat at `time` and how far one source sample moves it. */
export function clockAt(grid: Float64Array | null, time: number): Clock {
  const perSample = 1 / EXPORT_RATE;
  if (!grid) return { beat: time * 2, beatsPerSample: perSample * 2 };
  const beat = beatAt(grid, time);
  const ahead = beatAt(grid, time + 0.01);
  return { beat, beatsPerSample: (perSample * (ahead - beat)) / 0.01 };
}

/** The stems through the playback graph, offline. For a region, the second
 *  of its two passes. */
async function renderGraph(
  stems: (PreparedStem & { volume: number })[],
  settings: ExportSettings,
  region: Region | null,
  limit: boolean,
  signal: AbortSignal | undefined,
): Promise<Stereo> {
  signal?.throwIfAborted();
  const speed = settings.speed;
  const sourceLength = stems[0]!.buffer.length;
  const rings = stems.some((s) => s.steps.echo !== 0 || s.steps.reverb !== 0);
  const wanted = region
    ? Math.round(sourceLength / 2 / speed)
    : Math.ceil(sourceLength / speed) + (rings ? Math.round(TAIL_SECONDS * EXPORT_RATE) : 0);
  const skip = region ? Math.round(sourceLength / 2 / speed) : 0;
  const semitones = shiftFor(settings.transpose, speed, settings.keepPitch);
  // The shifter's latency isn't known until it's made: allow a second.
  const spare = semitones !== 0 ? EXPORT_RATE : 0;
  const ctx = new OfflineAudioContext(2, skip + wanted + spare, EXPORT_RATE);

  const into = ctx.createGain();
  const reverb = ctx.createConvolver();
  reverb.buffer = impulse(ctx, REVERB_SECONDS);
  reverb.connect(into);
  for (const stem of stems) {
    const source = ctx.createBufferSource();
    source.buffer = stem.buffer;
    source.playbackRate.value = speed;
    const gain = ctx.createGain();
    gain.gain.value = stem.volume;
    const send = ctx.createGain();
    send.gain.value = reverbSend(stem.steps.reverb);
    source.connect(gain);
    gain.connect(into);
    gain.connect(send);
    send.connect(reverb);
    source.start(0);
  }

  const loudness = ctx.createGain();
  loudness.gain.value = 10 ** (settings.loudnessDb / 20);
  let latency = 0;
  if (semitones !== 0) {
    const stretch = await stretchNode(ctx, semitones);
    latency = Math.round(stretch.latencySeconds * EXPORT_RATE);
    into.connect(stretch.node);
    stretch.node.connect(loudness);
  } else {
    into.connect(loudness);
  }
  if (limit) {
    // The player's limiter: touches nothing at or below full scale.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = 0;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    loudness.connect(limiter);
    limiter.connect(ctx.destination);
  } else {
    loudness.connect(ctx.destination);
  }

  const rendered = await ctx.startRendering();
  signal?.throwIfAborted();
  const from = Math.min(rendered.length, skip + latency);
  const to = Math.min(rendered.length, from + wanted);
  return [rendered.getChannelData(0).slice(from, to), rendered.getChannelData(1).slice(from, to)];
}

/** Signalsmith Stretch, as the player's shifter uses it, in `ctx`. */
async function stretchNode(
  ctx: BaseAudioContext,
  semitones: number,
): Promise<{ node: StretchNode; latencySeconds: number }> {
  const { default: SignalsmithStretch } = (await import(
    /* @vite-ignore */ stretchUrl
  )) as typeof import("signalsmith-stretch");
  (SignalsmithStretch as unknown as { moduleUrl: string }).moduleUrl = stretchUrl;
  const node = await SignalsmithStretch(ctx as AudioContext, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  });
  await node.schedule({ active: true, semitones, formantCompensation: false });
  return { node, latencySeconds: await node.latency() };
}

/** Scales every one of `outputs` by the same amount if any peaks past
 *  CEILING. */
export function capPeak(outputs: Float32Array[][]): void {
  let peak = 0;
  for (const channels of outputs) {
    for (const data of channels) {
      for (let i = 0; i < data.length; i++) {
        const a = Math.abs(data[i]!);
        if (a > peak) peak = a;
      }
    }
  }
  if (peak <= CEILING) return;
  const scale = CEILING / peak;
  for (const channels of outputs) {
    for (const data of channels) {
      for (let i = 0; i < data.length; i++) data[i] = data[i]! * scale;
    }
  }
}

function breather(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
