import type { StemName } from "../constants";
import { LIVE_STEMS, type LiveHeader } from "../live-protocol";
import { reverbSend, type FxSteps } from "./dsp/steps";
import { impulse } from "./effects";
import { Shifter } from "./shifter";
import { shiftFor } from "../key";
import type { FromDecoder, ToDecoder } from "./live-decoder.worker";
import type { FromPlayerNode, PlayerOptions, ToPlayer } from "./live-processor";
// Vite bundles the worklet on its own and hands back its URL; the linter
// can't see through the query.
// oxlint-disable-next-line import/default
import processorUrl from "./live-processor.ts?worker&url";
import type { LiveSession } from "./live";
import { workletSupported } from "./live-support";
import { MixRecorder } from "./recorder";

interface StemNode {
  /** The stem's media element; none while it plays live. */
  audio: HTMLAudioElement | null;
  /** Where the stem enters the graph: its element, or the live player's trim. */
  source: AudioNode;
  gain: GainNode;
  analyser: AnalyserNode;
  /** To the shared reverb, after the stem's level. */
  send: GainNode;
}

/** The live player's sample rate, Demucs's. */
const LIVE_RATE = 44100;
/** Seconds decoded per stem before live playback starts, and before it
 *  carries on after running out. The stream's first stretch is ~8 s, so
 *  waiting for more than this costs nothing once it arrives. */
const LIVE_PREBUFFER_SECONDS = 1;
const LIVE_RESUME_SECONDS = 1;
/** LAME's encoder delay plus mpg123's decoder delay, in samples: where the
 *  song's first sample sits in a decoded stem. The worklet player cuts it;
 *  <audio> elements play it, so they're read and set this much later. Kept
 *  in step with DEFAULT_ENCODER_DELAY in live-decoder.worker.ts, which the
 *  main thread can't import without bundling the decoder. */
export const ENCODER_DELAY = 1105;
const MEDIA_DELAY_SECONDS = ENCODER_DELAY / LIVE_RATE;
/** How long a finished song's files may take to start before the <audio>
 *  elements play them instead. */
const FILES_START_MS = 20_000;
/** Seconds of the worklet's reports kept, to tell what's being heard. */
const REPORTS_SECONDS = 2;

/** A report of the worklet's: where it was reading, when. */
interface Report {
  ctxTime: number;
  /** Source samples. */
  pos: number;
  /** Moving on from there, at `rate`. */
  moving: boolean;
  rate: number;
}

/** The stems played by one worklet node with an output per stem
 *  (live-processor.ts), decoded in a worker: from the live stream while a
 *  song separates, or from its finished files. */
interface LivePlayback {
  /** The live stream; null playing from files. */
  session: LiveSession | null;
  worker: Worker;
  /** The worklet's end of the channel to the decoder, until it's handed over. */
  port: MessagePort;
  node: AudioWorkletNode | null;
  trims: GainNode[];
  /** 1 / each stem's stored level, which the worklet undoes before its
   *  effects. */
  restore: number[];
  header: LiveHeader | null;
  /** The worklet's last report: its playhead in source samples, and when. */
  pos: number;
  ctxTime: number;
  playing: boolean;
  buffering: boolean;
  ended: boolean;
  rate: number;
  loop: { start: number; end: number } | null;
  duration: number;
  /** Recent reports, oldest first, for `heardTime`. */
  reports: Report[];
  /** The files, to fall back to <audio> elements if fetching them fails. */
  files: { stems: Record<string, string>; gains: Record<string, number> } | null;
}

type Navigator_ = Navigator & { audioSession?: { type: string } };

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private stems: Map<StemName, StemNode> = new Map();
  private masterGain: GainNode | null = null;
  /** The song's loudness match (its analysis's gainDb), after the volume. */
  private loudnessGain: GainNode | null = null;
  private loudnessDb = 0;
  /** After the master volume, before the speakers and the recorder. */
  private limiter: DynamicsCompressorNode | null = null;
  /** Where the stems meet, ahead of the effects. */
  private bus: GainNode | null = null;
  /** One reverb every stem sends to. */
  private reverb: ConvolverNode | null = null;
  /** Each stem's effects, kept for a new worklet node. */
  private fxSteps: Map<StemName, FxSteps> = new Map();
  /** The song's beat times, for the synced effects. */
  private grid: Float64Array | null = null;
  /** Between the stems and the master; lives as long as the context. */
  private shifter: Shifter | null = null;
  private pitch = { transpose: 0, keepPitch: false };
  private speed = 1;
  /** Each stem's recent analyser readings, to show the LEDs as late as the
   *  shifter makes the sound. */
  private levelHistory: Map<StemName, { t: number; data: Uint8Array }[]> = new Map();
  /** Each stem's own level; isolation silences on top without losing it. */
  private levels: Map<StemName, number> = new Map();
  private isolated: Set<StemName> = new Set();
  /** Undoes the level each stem was stored at (1 / its gain), so they add up
   *  to the song again. Stems are stored 6 dB down to keep loud ones from
   *  clipping. Live stems do it in their trims instead. */
  private restore: Map<StemName, number> = new Map();
  private _recorder: MixRecorder | null = null;
  /** Survives the gain node, which only exists once a track has been loaded. */
  private _masterVolume = 1;
  private loopTimer: ReturnType<typeof setInterval> | null = null;
  /** Live playback asks for its sample rate when it creates the context. */
  private preferredRate: number | undefined;
  private worklet: Promise<void> | null = null;
  private live: LivePlayback | null = null;
  /** "live": the worklet player, from the stream. "files": the worklet
   *  player, from the finished files. "media": four audio elements, the
   *  fallback where the worklet player can't run. */
  mode: "media" | "live" | "files" = "media";
  /** Called when playback reaches the end of the track. */
  /** The song's stem files and their stored gains, once known: what export
   *  renders from. */
  private _files: { stems: Record<string, string>; gains: Record<string, number> } | null = null;
  onEnded: (() => void) | null = null;
  /** Called when live playback runs out of audio, and when it carries on. */
  onBuffering: ((buffering: boolean) => void) | null = null;

  private getContext(): AudioContext {
    if (!this.ctx) {
      // At the worklet player's rate wherever it can run, live or not: the
      // context is made once, the player only plays without resampling at
      // its own rate, and iOS needs 44.1 kHz to play through the silent switch.
      this.preferredRate ??= workletSupported() ? LIVE_RATE : undefined;
      try {
        this.ctx = new AudioContext(
          this.preferredRate ? { sampleRate: this.preferredRate } : undefined,
        );
      } catch {
        // A rate it won't run at: the live player resamples anyway.
        this.ctx = new AudioContext();
      }
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this._masterVolume;
      // Stems play at their true level, and a loud song's can pass full
      // scale on their own (drums at +4.3 dBFS, soloed). This catches only
      // what would otherwise clip: nothing at or below 0 dBFS is touched.
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = 0;
      this.limiter.knee.value = 0;
      this.limiter.ratio.value = 20;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.1;
      this.loudnessGain = this.ctx.createGain();
      this.loudnessGain.gain.value = 10 ** (this.loudnessDb / 20);
      this.shifter = new Shifter(this.ctx, this.masterGain);
      this.applyPitch();
      this.masterGain.connect(this.loudnessGain);
      this.loudnessGain.connect(this.limiter);
      this.limiter.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  /** Readies live playback. Call in the click that starts a split: iOS only
   *  lets audio start in a gesture, and plays through the silent switch only
   *  as a "playback" session. */
  prime(): void {
    this.preferredRate ??= LIVE_RATE;
    const ctx = this.getContext();
    // Safari's is "interrupted" rather than "suspended" when it won't start.
    if (ctx.state !== "running") void ctx.resume();
    try {
      const session = (navigator as Navigator_).audioSession;
      if (session) session.type = "playback";
    } catch {
      // Not settable here; the ringer switch may mute it.
    }
    this.worklet ??= ctx.audioWorklet.addModule(processorUrl).catch((err: unknown) => {
      this.worklet = null;
      throw err;
    });
  }

  /** Loads a finished song: through the worklet player where it runs, so
   *  the stems stay sample-locked and loops wrap to the sample; else, or if
   *  that fails to start, through <audio> elements. */
  async load(
    urls: Record<string, string>,
    gains: Record<string, number> = {},
    { keepMix = false } = {},
  ): Promise<void> {
    this._files = { stems: urls, gains };
    if (workletSupported()) {
      try {
        await this.loadFiles(urls, gains, { keepMix });
        return;
      } catch (err) {
        if (err instanceof ReplacedError) throw err;
        console.warn("The worklet player couldn't start; playing the files instead", err);
      }
    }
    await this.loadStems(urls, gains, { keepMix });
  }

  /** The <audio> element player: the fallback. */
  async loadStems(
    urls: Record<string, string>,
    gains: Record<string, number> = {},
    { keepMix = false } = {},
  ): Promise<void> {
    this.dispose({ keepMix });
    this.restore = new Map(
      Object.keys(urls).map((name) => {
        const gain = gains[name];
        return [name as StemName, gain && gain > 0 && gain <= 1 ? 1 / gain : 1];
      }),
    );

    const ctx = this.getContext();
    this.setUpBus(ctx);

    const entries = await Promise.all(
      Object.entries(urls).map(async ([name, url]) => {
        const audio = new Audio();
        audio.crossOrigin = "anonymous";
        audio.preload = "auto";
        // Speed changes pitch too, like a turntable.
        audio.preservesPitch = false;
        audio.src = url;

        // "canplay" not "canplaythrough" — the latter never fires reliably in
        // Safari and would hang the load forever. The element keeps buffering.
        await new Promise<void>((resolve, reject) => {
          audio.addEventListener("canplay", () => resolve(), { once: true });
          audio.addEventListener(
            "error",
            () =>
              reject(
                new Error(
                  `Could not load ${name} stem: ${audio.error?.message ?? "unknown error"}`,
                ),
              ),
            { once: true },
          );
        });

        return [name as StemName, audio] as const;
      }),
    );

    // Stems share a length, so the first one speaks for the track.
    entries[0]?.[1].addEventListener("ended", () => {
      this._recorder?.pause();
      this.onEnded?.();
    });

    for (const [name, audio] of entries) {
      const source = ctx.createMediaElementSource(audio);
      this.addStem(ctx, name, source, audio);
    }

    // A take in progress carries on across a switch from live playback.
    if (!keepMix || !this._recorder) this._recorder = new MixRecorder(ctx, this.limiter!);
  }

  /** The bus the stems meet on, and the reverb beside it. */
  private setUpBus(ctx: AudioContext): void {
    this.bus = ctx.createGain();
    this.bus.connect(this.shifter!.input);
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = impulse(ctx, 2.4);
    this.reverb.connect(this.shifter!.input);
  }

  private addStem(
    ctx: AudioContext,
    name: StemName,
    source: AudioNode,
    audio: HTMLAudioElement | null,
  ): void {
    const gain = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(gain);
    gain.connect(analyser);
    analyser.connect(this.bus!);
    const send = ctx.createGain();
    send.gain.value = reverbSend(this.fxSteps.get(name)?.reverb ?? 0);
    gain.connect(send);
    send.connect(this.reverb!);
    this.stems.set(name, { audio, source, gain, analyser, send });
    this.applyGain(name);
  }

  /** Plays a song while it's still being separated, from its live stream.
   *  Resolves once enough of every stem is decoded to start, and with
   *  `autoplay` it has started by then. Rejects if the stream fails before
   *  a byte arrives, or another song is loaded first. */
  async loadLive(session: LiveSession, { autoplay }: { autoplay: boolean }): Promise<void> {
    // Its files come with "ready" (completeLive).
    this._files = null;
    const live = this.newPlayer(session);
    const tell = (message: ToDecoder, transfer: Transferable[] = []) =>
      live.worker.postMessage(message, transfer);

    session.listen({
      header: (header) => {
        live.header = header;
        // Stored 6 dB down: the worklet turns each stem back up.
        const restore = header.gain > 0 && header.gain <= 1 ? 1 / header.gain : 1;
        live.trims.forEach((_, i) => this.setRestore(live, i, restore));
        live.duration = header.durationHint ?? 0;
      },
      data: (stem, bytes) => tell({ type: "bytes", stem, bytes }, [bytes.buffer]),
      reset: () => LIVE_STEMS.forEach((_, stem) => tell({ type: "replace", stem, gainNorm: 1 })),
      ended: (stem) => {
        tell({ type: "end", stem });
        this.settleDuration(live);
      },
    });

    // Nothing came at all: let the finished files win instead.
    const failed = session.settled.then(() => {
      if (session.received.every((r) => r === 0)) throw new Error(session.failure ?? "ended");
    });
    await this.startPlayer(live, autoplay, failed);
    performance.mark("live:start");
  }

  /** Plays a finished song's files through the worklet player, which the
   *  decoder worker fetches itself: from the start, and from wherever a seek
   *  lands ahead of what has arrived. Resolves once it can play. */
  async loadFiles(
    urls: Record<string, string>,
    gains: Record<string, number> = {},
    { keepMix = false } = {},
  ): Promise<void> {
    const missing = LIVE_STEMS.filter((name) => !urls[name]);
    if (missing.length > 0) throw new Error(`No ${missing.join(", ")} stem`);
    const live = this.newPlayer(null, { keepMix });
    live.files = { stems: urls, gains };
    // Each stem's stored level, undone in the worklet.
    LIVE_STEMS.forEach((name, i) => {
      const gain = gains[name];
      this.setRestore(live, i, gain && gain > 0 && gain <= 1 ? 1 / gain : 1);
    });

    // Each stem's length comes with its first response; the longest is the song's.
    const seconds: (number | null)[] = LIVE_STEMS.map(() => null);
    let started = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ready = new Promise<void>((resolve, reject) => {
      live.worker.onmessage = (event: MessageEvent<FromDecoder>) => {
        const m = event.data;
        if (m.type === "length") {
          seconds[m.stem] = m.seconds;
          if (seconds.every((s) => s !== null)) {
            live.duration = Math.max(...(seconds as number[]));
            resolve();
          }
        } else if (m.type === "failed") {
          const err = new Error(`Couldn't fetch ${LIVE_STEMS[m.stem]}: ${m.message}`);
          // Once playing, the <audio> elements carry on; before, `load` falls back.
          if (started) void this.toMedia(live, err);
          else reject(err);
        }
      };
      timer = setTimeout(
        () => reject(new Error("The files took too long to start")),
        FILES_START_MS,
      );
    });
    // Rejections after it started are handled above.
    ready.catch(() => {});

    try {
      live.worker.postMessage({
        type: "files",
        urls: LIVE_STEMS.map((name) => urls[name]!),
      } satisfies ToDecoder);
      await this.startPlayer(
        live,
        false,
        ready.then(() => new Promise<void>(() => {})),
      );
      await ready;
      started = true;
    } finally {
      clearTimeout(timer);
    }
    if (this.live !== live) throw new ReplacedError();
  }

  /** A worklet player's graph, before its node: the decoder worker, a trim
   *  per stem, the stems' gains and analysers, and the recorder. */
  private newPlayer(session: LiveSession | null, { keepMix = false } = {}): LivePlayback {
    this.dispose({ keepMix });
    this.restore = new Map();
    const ctx = this.getContext();
    this.setUpBus(ctx);

    const worker = new Worker(new URL("./live-decoder.worker.ts", import.meta.url), {
      type: "module",
    });
    const channel = new MessageChannel();
    worker.postMessage(
      { type: "init", port: channel.port1, delay: ENCODER_DELAY } satisfies ToDecoder,
      [channel.port1],
    );

    const trims = LIVE_STEMS.map(() => ctx.createGain());
    const live: LivePlayback = {
      session,
      worker,
      port: channel.port2,
      node: null,
      trims,
      restore: LIVE_STEMS.map(() => 1),
      header: null,
      pos: 0,
      ctxTime: ctx.currentTime,
      playing: false,
      buffering: false,
      ended: false,
      rate: 1,
      loop: null,
      duration: 0,
      reports: [],
      files: null,
    };
    this.live = live;
    this.mode = session ? "live" : "files";
    LIVE_STEMS.forEach((name, i) => this.addStem(ctx, name, trims[i]!, null));
    // A take in progress carries on across a switch to the same song's files.
    if (!keepMix || !this._recorder) this._recorder = new MixRecorder(ctx, this.limiter!);
    return live;
  }

  /** Starts a player's worklet node. Resolves once enough of every stem is
   *  decoded to start; rejects if `failed` does first, or another song is
   *  loaded. */
  private async startPlayer(
    live: LivePlayback,
    autoplay: boolean,
    failed: Promise<unknown>,
  ): Promise<void> {
    if (!this.worklet) this.prime();
    await this.worklet;
    if (this.live !== live) throw new ReplacedError();

    const options: PlayerOptions = {
      prebuffer: LIVE_PREBUFFER_SECONDS * LIVE_RATE,
      resume: LIVE_RESUME_SECONDS * LIVE_RATE,
      autoplay,
      sourceRate: LIVE_RATE,
    };
    const node = new AudioWorkletNode(this.getContext(), "live-player", {
      numberOfInputs: 0,
      numberOfOutputs: LIVE_STEMS.length,
      outputChannelCount: LIVE_STEMS.map(() => 2),
      processorOptions: options,
    });
    live.node = node;
    this.toPlayer({ type: "port", port: live.port }, [live.port]);
    live.trims.forEach((trim, i) => node.connect(trim, i));
    // What was set before the node existed.
    live.restore.forEach((gain, stem) => this.toPlayer({ type: "restore", stem, gain }));
    LIVE_STEMS.forEach((name, stem) => {
      const steps = this.fxSteps.get(name);
      if (steps) this.toPlayer({ type: "fx", stem, steps });
    });
    this.toPlayer({ type: "grid", beats: this.grid });

    await new Promise<void>((resolve, reject) => {
      node.port.onmessage = (event: MessageEvent<FromPlayerNode>) => {
        const m = event.data;
        if (m.type === "primed") {
          // Its state report follows; say so now, for whoever's waiting.
          live.playing = autoplay;
          resolve();
        } else this.fromPlayer(live, m);
      };
      failed.then(() => {}, reject);
      // A song opened without a tap (a link, a reload) has a context the
      // browser won't run until one, and the node only primes while it runs.
      // Don't wait: Play starts the context, and the node buffers until
      // enough is decoded, as it does after running out.
      if (!autoplay) {
        const ctx = this.getContext();
        if (ctx.state !== "running") resolve();
      }
    });
    if (this.live !== live) throw new ReplacedError();
    node.port.onmessage = (event: MessageEvent<FromPlayerNode>) =>
      this.fromPlayer(live, event.data);
  }

  /** Fetching a stem's file failed mid-song: carry on from <audio> elements
   *  at the same place, with the same mix. */
  private async toMedia(live: LivePlayback, err: Error): Promise<void> {
    if (this.live !== live || !live.files) return;
    console.warn("Lost a stem's file; playing through <audio> elements instead", err);
    await this.switchTo(() =>
      this.loadStems(live.files!.stems, live.files!.gains, { keepMix: true }),
    );
  }

  private fromPlayer(live: LivePlayback, m: FromPlayerNode): void {
    if (this.live !== live) return;
    if (m.type === "ended") {
      live.ended = true;
      live.playing = false;
      live.pos = m.pos;
      this._recorder?.pause();
      this.onEnded?.();
      return;
    }
    if (m.type !== "state") return;
    const wasBuffering = live.buffering;
    live.pos = m.pos;
    live.ctxTime = m.ctxTime;
    live.playing = m.playing;
    live.buffering = m.buffering;
    this.report(live, m.ctxTime, m.pos, m.playing && !m.buffering);
    if (m.buffering !== wasBuffering) {
      // A take holds while there's nothing to hear, as it does when paused.
      if (m.buffering) this._recorder?.pause();
      else if (m.playing) this._recorder?.resume();
      this.onBuffering?.(m.buffering);
    }
  }

  private toPlayer(message: ToPlayer, transfer: Transferable[] = []): void {
    this.live?.node?.port.postMessage(message, transfer);
  }

  private setRestore(live: LivePlayback, stem: number, gain: number): void {
    live.restore[stem] = gain;
    if (live === this.live) this.toPlayer({ type: "restore", stem, gain });
  }

  /** Duration from what's arrived, once every stem has. */
  private settleDuration(live: LivePlayback, bytes?: number[]): void {
    const { session, header } = live;
    if (!session || !header) return;
    const lengths =
      bytes ?? LIVE_STEMS.map((_, i) => (session.complete(i) ? session.received[i] : 0));
    if (lengths.some((n) => n === 0)) return;
    live.duration = Math.max(...lengths) / (header.bitrate * 125);
  }

  /** The job is done and its files are in R2. A stem that streamed whole is
   *  its file already. One whose stream stopped short carries on from its
   *  file where the stream stopped, and a stem encoded again (rescaled, or a
   *  stream that turns out to differ from the file) carries on from the new
   *  encoding at the frame decoding had reached. Playback carries on
   *  throughout. Rejects if a file can't be had, for the caller to fall
   *  back to `handOver`. */
  async completeLive(load: { stems: Record<string, string>; gains?: Record<string, number> }) {
    this._files = { stems: load.stems, gains: load.gains ?? {} };
    const live = this.live;
    if (!live || !live.session) return;
    const { session, worker } = live;
    // END goes before the upload, so it's normally here already.
    if (!session.done) await Promise.race([session.settled, sleep(3000)]);
    session.close();
    const header = live.header;
    if (!header) throw new Error("No live header");
    const tell = (message: ToDecoder, transfer: Transferable[] = []) =>
      worker.postMessage(message, transfer);

    const lengths = await Promise.all(
      LIVE_STEMS.map(async (name, i) => {
        const url = load.stems[name];
        if (!url) throw new Error(`No ${name} stem`);
        const gain = load.gains?.[name] ?? header.gain;
        const rescaled = session.end?.rescaled.includes(name) || gain < header.gain - 1e-6;
        if (!rescaled && session.complete(i)) return session.received[i];
        if (!rescaled) {
          const filled = await this.fillFrom(live, i, url, session.received[i], session.tail(i));
          if (filled !== null) return filled;
        }
        // Another encoding: take it from where decoding has got to.
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`${name} stem ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (this.live !== live) return bytes.byteLength;
        tell({ type: "replace", stem: i, gainNorm: header.gain / gain });
        tell({ type: "bytes", stem: i, bytes }, [bytes.buffer]);
        tell({ type: "end", stem: i });
        return bytes.byteLength;
      }),
    );
    if (this.live === live) this.settleDuration(live, lengths);
  }

  /** Streams the rest of a stem's file into its decoder, from byte `from`.
   *  The bytes just before must match `tail`, what the stream ended with,
   *  or the file is another encoding: then null, having sent nothing. */
  private async fillFrom(
    live: LivePlayback,
    stem: number,
    url: string,
    from: number,
    tail: Uint8Array,
  ): Promise<number | null> {
    const start = from - tail.byteLength;
    // no-store: Chrome holds a fetch of a URL an <audio> element is loading.
    const res = await fetch(url, {
      cache: "no-store",
      headers: start > 0 ? { Range: `bytes=${start}-` } : {},
    });
    if (!res.ok || !res.body) throw new Error(`stem fill ${res.status}`);
    // A server that ignores the range sends it all.
    let skip = res.status === 206 ? 0 : start;
    let checked = 0;
    let total = from;
    const reader = res.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let chunk = value;
      if (skip > 0) {
        const drop = Math.min(skip, chunk.byteLength);
        skip -= drop;
        chunk = chunk.subarray(drop);
      }
      while (checked < tail.byteLength && chunk.byteLength > 0) {
        if (chunk[0] !== tail[checked]) {
          await reader.cancel();
          return null;
        }
        checked++;
        chunk = chunk.subarray(1);
      }
      if (chunk.byteLength === 0) continue;
      if (this.live !== live) {
        await reader.cancel();
        return total;
      }
      const bytes = chunk.slice();
      total += bytes.byteLength;
      live.worker.postMessage({ type: "bytes", stem, bytes } satisfies ToDecoder, [bytes.buffer]);
    }
    if (checked < tail.byteLength) return null;
    live.worker.postMessage({ type: "end", stem } satisfies ToDecoder);
    return total;
  }

  /** Switches from live playback to the finished files, at the same place
   *  and with the same mix: the fallback when the stream can't be completed. */
  async handOver(load: { stems: Record<string, string>; gains?: Record<string, number> }) {
    this._files = { stems: load.stems, gains: load.gains ?? {} };
    await this.switchTo(() => this.load(load.stems, load.gains, { keepMix: true }));
  }

  /** Loads the same song another way, carrying on at the same place, speed
   *  and loop, playing or not. */
  private async switchTo(loadIt: () => Promise<void>): Promise<void> {
    const live = this.live;
    const at = this.currentTime;
    const playing = this.isPlaying;
    const rate = live?.rate ?? 1;
    const loop = live?.loop ?? null;
    await loadIt();
    this.setSpeed(rate);
    if (loop) this.setLoop(loop.start / LIVE_RATE, loop.end / LIVE_RATE);
    this.seek(at);
    if (playing) this.play();
  }

  play(): void {
    const ctx = this.getContext();
    if (ctx.state !== "running") void ctx.resume();

    if (this.live) {
      // As a media element does, play from the end starts over.
      if (this.live.ended) this.seek(0);
      this.live.playing = true;
      this.toPlayer({ type: "play" });
    }
    for (const [, stem] of this.stems) {
      void stem.audio?.play();
    }
    // A take only runs while the song does, so it never records silence.
    this._recorder?.resume();
  }

  pause(): void {
    if (this.live) {
      this.live.pos = this.currentTime * LIVE_RATE;
      this.live.playing = false;
      if (this.ctx) this.report(this.live, this.ctx.currentTime, this.live.pos, false);
      this.toPlayer({ type: "pause" });
    }
    for (const [, stem] of this.stems) {
      stem.audio?.pause();
    }
    this._recorder?.pause();
  }

  seek(time: number): void {
    if (this.live && this.ctx) {
      this.live.pos = time * LIVE_RATE;
      this.live.ctxTime = this.ctx.currentTime;
      this.live.ended = false;
      this.report(this.live, this.ctx.currentTime, this.live.pos, this.live.playing);
      this.toPlayer({ type: "seek", sample: time * LIVE_RATE });
    }
    for (const [, stem] of this.stems) {
      if (stem.audio) stem.audio.currentTime = time + MEDIA_DELAY_SECONDS;
    }
  }

  setVolume(stemName: StemName, value: number): void {
    this.levels.set(stemName, value);
    this.applyGain(stemName);
  }

  /** Plays only these stems; an empty list plays them all again. */
  setIsolated(stems: StemName[]): void {
    this.isolated = new Set(stems);
    for (const name of this.stems.keys()) this.applyGain(name);
  }

  private applyGain(stemName: StemName): void {
    const stem = this.stems.get(stemName);
    if (!stem) return;
    const muted = this.isolated.size > 0 && !this.isolated.has(stemName);
    const value = muted ? 0 : (this.levels.get(stemName) ?? 1) * (this.restore.get(stemName) ?? 1);
    const ctx = this.getContext();
    stem.gain.gain.linearRampToValueAtTime(value, ctx.currentTime + 0.02);
  }

  setSpeed(rate: number): void {
    this.speed = rate;
    this.applyPitch();
    if (this.live) {
      // Where it is now, at the old rate, before the new one takes over.
      if (this.ctx) {
        this.live.pos = this.currentTime * LIVE_RATE;
        this.live.ctxTime = this.ctx.currentTime;
      }
      this.live.rate = rate;
      if (this.ctx) {
        this.report(this.live, this.ctx.currentTime, this.live.pos, this.live.playing);
      }
      this.toPlayer({ type: "rate", rate });
    }
    for (const [, stem] of this.stems) if (stem.audio) stem.audio.playbackRate = rate;
  }

  /** A stem's effects: in the worklet player, and its reverb send. The
   *  <audio> fallback has only the reverb. */
  setStemFx(stem: StemName, steps: FxSteps): void {
    this.fxSteps.set(stem, steps);
    this.toPlayer({ type: "fx", stem: LIVE_STEMS.indexOf(stem), steps });
    const node = this.stems.get(stem);
    if (node && this.ctx) {
      const send = node.send.gain;
      const now = this.ctx.currentTime;
      send.cancelScheduledValues(now);
      send.setValueAtTime(send.value, now);
      send.linearRampToValueAtTime(reverbSend(steps.reverb), now + 0.02);
    }
  }

  /** Whether every effect can play, not just the reverb. */
  get fxSupported(): boolean {
    return this.mode !== "media";
  }

  /** The song's beat times, which the synced effects follow. */
  setGrid(beats: Float64Array | null): void {
    this.grid = beats;
    this.toPlayer({ type: "grid", beats });
  }

  /** The loop's in point, set before its out point is: live playback keeps
   *  what it decodes from here, so the loop can jump back without waiting.
   *  Null forgets it. */
  setLoopIn(time: number | null): void {
    this.toPlayer({ type: "retain", from: time === null ? null : time * LIVE_RATE });
  }

  /** Jump back to `start` whenever playback reaches `end`. A timer rather than
   *  rAF: rAF stops in background tabs, while timers in audible tabs keep
   *  running. Live playback loops in the worklet, to the sample. Pass nulls
   *  to clear. */
  setLoop(start: number | null, end: number | null): void {
    if (this.loopTimer !== null) clearInterval(this.loopTimer);
    this.loopTimer = null;
    if (this.live) {
      if (start === null || end === null) {
        this.live.loop = null;
        this.toPlayer({ type: "loop", start: null, end: null });
        this.toPlayer({ type: "retain", from: null });
      } else {
        this.live.loop = { start: start * LIVE_RATE, end: end * LIVE_RATE };
        this.toPlayer({ type: "loop", ...this.live.loop });
      }
      return;
    }
    if (start === null || end === null) return;
    this.loopTimer = setInterval(() => {
      if (this.currentTime >= end) this.seek(start);
    }, 20);
  }

  setMasterVolume(value: number): void {
    // Remember it either way: the rocker can be used before a track is loaded,
    // and the gain node does not exist until then.
    this._masterVolume = value;
    if (!this.masterGain || !this.ctx) return;
    this.masterGain.gain.linearRampToValueAtTime(value, this.ctx.currentTime + 0.02);
  }

  /** Turns the whole song up or down by `db`: its analysis's gain to bring
   *  it to -14 LUFS, or 0 to play it as it is. Glides over 0.3 s, since it
   *  can arrive mid-song. */
  setLoudnessGain(db: number): void {
    this.loudnessDb = db;
    if (!this.loudnessGain || !this.ctx) return;
    const gain = this.loudnessGain.gain;
    const now = this.ctx.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(10 ** (db / 20), now + 0.3);
  }

  getAnalyserData(stemName: StemName): Uint8Array {
    const stem = this.stems.get(stemName);
    if (!stem) return new Uint8Array(0);
    const data = new Uint8Array(stem.analyser.frequencyBinCount);
    stem.analyser.getByteFrequencyData(data);
    // The analysers hear the stems before the shifter does: hold their
    // readings back as long as it holds the sound back.
    const delay = this.shifter?.latency ?? 0;
    if (delay <= 0) return data;
    const now = performance.now() / 1000;
    const history = this.levelHistory.get(stemName) ?? [];
    this.levelHistory.set(stemName, history);
    history.push({ t: now, data });
    while (history.length > 1 && history[1]!.t <= now - delay) history.shift();
    return history[0]!.data;
  }

  /** Transposes by `transpose` semitones, and with `keepPitch` takes back
   *  off what the speed adds. */
  setPitch(transpose: number, keepPitch: boolean): void {
    this.pitch = { transpose, keepPitch };
    this.applyPitch();
  }

  /** Resolves once the shifter is in the path, for tests and the clock. */
  pitchReady(): Promise<void> {
    return this.shifter?.ready() ?? Promise.resolve();
  }

  private applyPitch(): void {
    this.shifter?.set(shiftFor(this.pitch.transpose, this.speed, this.pitch.keepPitch));
  }

  get files(): { stems: Record<string, string>; gains: Record<string, number> } | null {
    return this._files;
  }

  get loudnessGainDb(): number {
    return this.loudnessDb;
  }

  get beatGrid(): Float64Array | null {
    return this.grid;
  }

  get recorder(): MixRecorder | null {
    return this._recorder;
  }

  get currentTime(): number {
    const live = this.live;
    if (live) {
      let pos = live.pos;
      if (live.playing && !live.buffering && this.ctx) {
        // Carried on from the worklet's last report, at most a little way.
        const since = Math.min(0.25, Math.max(0, this.ctx.currentTime - live.ctxTime));
        pos += since * live.rate * LIVE_RATE;
        if (live.loop && pos >= live.loop.end) pos -= live.loop.end - live.loop.start;
      }
      const t = pos / LIVE_RATE;
      return live.duration > 0 ? Math.min(t, live.duration) : t;
    }
    const first = this.stems.values().next().value;
    return Math.max(0, (first?.audio?.currentTime ?? 0) - MEDIA_DELAY_SECONDS);
  }

  /** Where the song is as it reaches the speakers: `currentTime` less the
   *  output's latency, which Bluetooth can make 0.15–0.3 s. For what's shown
   *  and for marking a point in time; `currentTime` is where it's read,
   *  which seeking, pausing and speed changes carry on from. */
  get heardTime(): number {
    const live = this.live;
    const ctx = this.ctx;
    if (!live) {
      // The <audio> elements: their clock already allows for the output, so
      // only the shifter's hold-back is left to take off while they play.
      const first = this.stems.values().next().value;
      const playing = first?.audio && !first.audio.paused;
      const held = playing ? (this.shifter?.latency ?? 0) * this.speed : 0;
      return Math.max(0, this.currentTime - held);
    }
    if (!ctx || !live.playing || live.buffering) return this.currentTime;
    const latency = (ctx.outputLatency || ctx.baseLatency || 0) + (this.shifter?.latency ?? 0);
    const at = ctx.currentTime - latency;
    const reports = live.reports;
    let r: Report | undefined;
    for (let i = reports.length - 1; i >= 0; i--) {
      if (reports[i]!.ctxTime <= at) {
        r = reports[i];
        break;
      }
    }
    r ??= reports[0];
    if (!r) return this.currentTime;
    let pos = r.pos;
    if (r.moving) {
      pos += Math.min(0.25, Math.max(0, at - r.ctxTime)) * r.rate * LIVE_RATE;
      if (live.loop && pos >= live.loop.end) pos -= live.loop.end - live.loop.start;
    }
    const t = pos / LIVE_RATE;
    return live.duration > 0 ? Math.min(t, live.duration) : t;
  }

  /** Notes where the worklet was reading at `ctxTime`, for `heardTime`. */
  private report(live: LivePlayback, ctxTime: number, pos: number, moving: boolean): void {
    const reports = live.reports;
    reports.push({ ctxTime, pos, moving, rate: live.rate });
    while (reports.length > 2 && reports[0]!.ctxTime < ctxTime - REPORTS_SECONDS) reports.shift();
  }

  get duration(): number {
    if (this.live) return this.live.duration;
    const first = this.stems.values().next().value;
    const duration = first?.audio?.duration ?? 0;
    return Number.isFinite(duration) ? Math.max(0, duration - MEDIA_DELAY_SECONDS) : 0;
  }

  get isPlaying(): boolean {
    if (this.live) return this.live.playing;
    const first = this.stems.values().next().value;
    return first?.audio ? !first.audio.paused : false;
  }

  /** Seconds of every stem that have arrived, while playing live. */
  get loaded(): number {
    return this.live?.session?.loaded ?? this.duration;
  }

  get destination(): AudioNode | null {
    return this.masterGain;
  }

  get audioContext(): AudioContext | null {
    return this.ctx;
  }

  /** `keepMix` keeps the levels, isolation and the take in progress, for a
   *  switch to the same song's files. */
  dispose({ keepMix = false } = {}): void {
    this.setLoop(null, null);
    this.bus?.disconnect();
    this.bus = null;
    this.reverb?.disconnect();
    this.reverb = null;
    if (!keepMix) {
      // A new track starts at full mix, as the store does. New audio elements
      // start at normal speed on their own.
      this.levels.clear();
      this.isolated.clear();
      this._recorder = null;
      this.fxSteps.clear();
      this.grid = null;
      this.levelHistory.clear();
    }
    for (const [, stem] of this.stems) {
      if (stem.audio) {
        stem.audio.pause();
        stem.audio.src = "";
      }
      stem.source.disconnect();
      stem.gain.disconnect();
      stem.analyser.disconnect();
      stem.send.disconnect();
    }
    this.stems.clear();
    const live = this.live;
    if (live) {
      this.live = null;
      live.session?.close();
      live.worker.onmessage = null;
      live.worker.terminate();
      if (live.node) {
        live.node.port.onmessage = null;
        live.node.disconnect();
      }
      for (const trim of live.trims) trim.disconnect();
      if (live.buffering) this.onBuffering?.(false);
    }
    this.mode = "media";
  }
}

/** Another song was loaded while this one was loading. */
class ReplacedError extends Error {
  constructor() {
    super("Replaced by another song");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
