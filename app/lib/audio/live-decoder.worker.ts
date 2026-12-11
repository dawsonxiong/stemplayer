/** Decodes the four stems for the player worklet (live-processor.ts), from
 *  the live stream or from their finished files.
 *
 *  Holds every byte of each stem it's been given (stem-bytes.ts), so it can
 *  decode from anywhere: to start, after a seek, or to carry on from a new
 *  encoding of a stem (a RESET, or a stem that was rescaled) at the frame it
 *  had reached. Decodes ahead of the worklet's playhead, the stem furthest
 *  behind first, and posts planar blocks straight to the worklet over a
 *  MessagePort.
 *
 *  Live, the bytes come from the main thread in order. From files it
 *  fetches them itself: from the start, and from wherever a seek lands
 *  ahead of what has arrived, filling the gaps in afterwards.
 *
 *  Times are in the separated audio's samples: LAME's encoder delay is cut
 *  from the front, so sample 0 is the song's first. */
import { MPEGDecoder } from "mpg123-decoder";
import { StemBytes } from "./stem-bytes";

/** Seconds decoded ahead of the playhead. */
const AHEAD_SECONDS = 10;
/** Frames per decode call: ~0.4 s, small enough to start quickly. */
const BATCH_FRAMES = 16;
/** Frames decoded and thrown away before a frame decoded out of order, to
 *  fill the bit reservoir. Measured: from 2 frames back, a decoder that was
 *  elsewhere matches a fresh one to 5e-8. */
const PRIME_FRAMES = 2;
/** The most one turn of decoding takes before letting messages in. */
const SLICE_MS = 8;
/** A fetch further than this short of a frame that's wanted is restarted
 *  at it: ~2.7 s of a 192 kbps stem, about what a slow link brings in the
 *  time a new request takes to answer. */
const REFETCH_BYTES = 64 * 1024;
const FETCH_RETRIES = 3;
/** LAME's encoder delay plus mpg123's decoder delay, for lameenc stems. */
export const DEFAULT_ENCODER_DELAY = 1105;

export type ToDecoder =
  | { type: "init"; port: MessagePort; delay?: number }
  /** Fetch each stem from its file. */
  | { type: "files"; urls: string[] }
  /** More of a stem, in order. */
  | { type: "bytes"; stem: number; bytes: Uint8Array }
  /** That's all of this stem. */
  | { type: "end"; stem: number }
  /** What follows is a fresh encoding of this stem, from its start. Decoding
   *  carries on from the frame it had reached, its samples scaled by
   *  `gainNorm` to match the level of the rest. */
  | { type: "replace"; stem: number; gainNorm: number };

/** To the main thread, playing from files. */
export type FromDecoder =
  /** A stem's file length, and the seconds it holds. */
  | { type: "length"; stem: number; bytes: number; seconds: number }
  | { type: "failed"; stem: number; message: string };

/** To the worklet. */
export type DecodedBlock = {
  type: "block";
  stem: number;
  start: number;
  gen: number;
  l: Float32Array;
  r: Float32Array;
};
export type DecodedEnd = { type: "eof"; stem: number; end: number; gen: number };

/** From the worklet. */
export type FromPlayer =
  | { type: "playhead"; pos: number }
  | { type: "seek"; sample: number; gen: number };

interface Fetch {
  controller: AbortController;
  /** Next byte it will write. */
  pos: number;
  /** Where it stops: the next byte already held, or the end. */
  until: number;
}

interface Stem {
  store: StemBytes;
  decoder: MPEGDecoder | null;
  /** Next frame to feed. */
  next: number;
  /** Samples still to throw away from what comes out. */
  skip: number;
  /** Sample index (song time) of the next sample out. */
  frontier: number;
  gainNorm: number;
  eofSent: boolean;
  url: string | null;
  fetch: Fetch | null;
  failures: number;
}

const scope = self as unknown as {
  postMessage(message: FromDecoder): void;
  onmessage: ((event: MessageEvent<ToDecoder>) => void) | null;
};

const stems: Stem[] = [0, 1, 2, 3].map(() => ({
  store: new StemBytes(),
  decoder: null,
  next: 0,
  skip: 0,
  frontier: 0,
  gainNorm: 1,
  eofSent: false,
  url: null,
  fetch: null,
  failures: 0,
}));

let port: MessagePort | null = null;
let delay = DEFAULT_ENCODER_DELAY;
let playhead = 0;
let gen = 0;
let pumping = false;
let scheduled = false;

/** Decode this stem from song sample `sample` on. The decoder is kept: fed
 *  from PRIME_FRAMES early, it comes out as a fresh one would. */
function prime(s: Stem, sample: number): void {
  const spf = s.store.samplesPerFrame;
  const frame = Math.floor((Math.max(0, sample) + delay) / spf);
  const from = Math.max(0, frame - PRIME_FRAMES);
  s.next = from;
  s.skip = (frame - from) * spf;
  // Frame k holds decoded samples [k·spf, (k+1)·spf), which are song
  // samples less the delay. Anything before the song's start is cut.
  s.frontier = frame * spf - delay;
  s.eofSent = false;
}

function decodeSome(i: number, s: Stem, decoder: MPEGDecoder): void {
  const frames: Uint8Array[] = [];
  for (let k = s.next; k < s.next + BATCH_FRAMES; k++) {
    const f = s.store.frame(k);
    if (!f) break;
    frames.push(f);
  }
  if (frames.length === 0) return;
  const out = decoder.decodeFrames(frames);
  s.next += frames.length;
  let [l, r] = out.channelData;
  let n = out.samplesDecoded;
  if (!l || !r || n === 0) return;
  // The prime frames, then whatever precedes the song's first sample.
  const drop = Math.min(n, s.skip + Math.max(0, -s.frontier));
  if (drop > 0) {
    const fromSkip = Math.min(s.skip, drop);
    s.skip -= fromSkip;
    s.frontier += drop - fromSkip;
    n -= drop;
    l = l.subarray(drop);
    r = r.subarray(drop);
  }
  if (n === 0) return;
  if (s.gainNorm !== 1) {
    for (let k = 0; k < n; k++) {
      l[k] *= s.gainNorm;
      r[k] *= s.gainNorm;
    }
  }
  const block: DecodedBlock = { type: "block", stem: i, start: s.frontier, gen, l, r };
  port?.postMessage(block, [l.buffer, r.buffer]);
  s.frontier += n;
}

/** Whether there's nothing more of this stem to decode. */
function finished(s: Stem): boolean {
  const end = s.store.endFrame;
  return end !== null && s.next >= end;
}

function pump(): void {
  if (pumping || !port) return;
  pumping = true;
  const began = performance.now();
  try {
    for (;;) {
      let best = -1;
      stems.forEach((s, i) => {
        if (!s.decoder) return;
        if (finished(s)) {
          if (!s.eofSent) {
            s.eofSent = true;
            const end: DecodedEnd = { type: "eof", stem: i, end: s.frontier, gen };
            port?.postMessage(end);
          }
          return;
        }
        if (s.frontier >= playhead + AHEAD_SECONDS * s.store.sampleRate) return;
        if (!s.store.has(s.next)) {
          demand(i, s);
          return;
        }
        if (best < 0 || s.frontier < stems[best].frontier) best = i;
      });
      if (best < 0) break;
      decodeSome(best, stems[best], stems[best].decoder!);
      if (performance.now() - began > SLICE_MS) {
        if (!scheduled) {
          scheduled = true;
          setTimeout(() => {
            scheduled = false;
            pump();
          }, 0);
        }
        break;
      }
    }
  } finally {
    pumping = false;
  }
}

/** Decoding wants frame `s.next`: make sure a fetch is bringing it. */
function demand(i: number, s: Stem): void {
  if (!s.url) return; // live: the stream brings it
  // The first byte of it, or of what follows it, that hasn't arrived.
  const start = s.store.gapFrom(s.store.byteOf(s.next));
  if (start === null) return;
  const f = s.fetch;
  // A fetch already on its way there.
  if (f && f.pos <= start && start - f.pos < REFETCH_BYTES && start < f.until) return;
  startFetch(i, s, start);
}

/** Fetches stem bytes from `from` up to the next byte already held. */
function startFetch(i: number, s: Stem, from: number): void {
  s.fetch?.controller.abort();
  const until = s.store.nextHeld(from) ?? s.store.total ?? Infinity;
  const fetch: Fetch = { controller: new AbortController(), pos: from, until };
  s.fetch = fetch;
  void run(i, s, fetch).catch((err: unknown) => {
    if (fetch.controller.signal.aborted || s.fetch !== fetch) return;
    s.fetch = null;
    if (++s.failures > FETCH_RETRIES) {
      scope.postMessage({ type: "failed", stem: i, message: String(err) });
      return;
    }
    setTimeout(() => pump(), 250 * 2 ** s.failures);
  });
}

async function run(i: number, s: Stem, f: Fetch): Promise<void> {
  const range = Number.isFinite(f.until) ? `bytes=${f.pos}-${f.until - 1}` : `bytes=${f.pos}-`;
  const res = await fetch(s.url!, {
    // no-store: Chrome holds a fetch of a URL an <audio> element is loading.
    cache: "no-store",
    headers: f.pos > 0 || Number.isFinite(f.until) ? { Range: range } : {},
    signal: f.controller.signal,
  });
  if (!res.ok || !res.body) throw new Error(`stem ${i}: ${res.status}`);
  // A server that ignores the range sends it all, from the start.
  let skip = res.status === 206 ? 0 : f.pos;
  if (s.store.total === null) {
    const total = totalLength(res);
    if (total !== null) {
      s.store.setTotal(total);
      const seconds =
        (Math.round(total / (s.store.frameBytes ?? 626.9387755)) * s.store.samplesPerFrame -
          delay) /
        s.store.sampleRate;
      scope.postMessage({ type: "length", stem: i, bytes: total, seconds });
    }
  }
  const reader = res.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (s.fetch !== f) {
      await reader.cancel();
      return;
    }
    let chunk = value;
    if (skip > 0) {
      const drop = Math.min(skip, chunk.byteLength);
      skip -= drop;
      chunk = chunk.subarray(drop);
    }
    if (chunk.byteLength === 0) continue;
    if (f.pos + chunk.byteLength > f.until) chunk = chunk.subarray(0, f.until - f.pos);
    s.store.write(f.pos, chunk);
    f.pos += chunk.byteLength;
    s.failures = 0;
    pump();
    if (f.pos >= f.until) {
      await reader.cancel();
      break;
    }
  }
  if (s.fetch !== f) return;
  s.fetch = null;
  // Then the next gap, after this one or from the start: the whole file
  // arrives in the end, the part around the playhead first.
  const gap = s.store.nextGap(f.pos);
  if (gap !== null) startFetch(i, s, gap);
  pump();
}

function totalLength(res: Response): number | null {
  const range = res.headers.get("content-range");
  const whole = range?.match(/\/(\d+)$/);
  if (whole) return Number(whole[1]);
  const length = res.headers.get("content-length");
  return res.status === 200 && length ? Number(length) : null;
}

function fromPlayer(event: MessageEvent<FromPlayer>): void {
  const m = event.data;
  if (m.type === "playhead") {
    playhead = m.pos;
  } else if (m.type === "seek") {
    gen = m.gen;
    for (const s of stems) prime(s, m.sample);
  }
  pump();
}

scope.onmessage = (event) => {
  const m = event.data;
  if (m.type === "init") {
    port = m.port;
    port.onmessage = fromPlayer;
    delay = m.delay ?? DEFAULT_ENCODER_DELAY;
    for (const s of stems) {
      prime(s, 0);
      const decoder = new MPEGDecoder({ enableGapless: false });
      void decoder.ready.then(() => {
        s.decoder = decoder;
        pump();
      });
    }
  } else if (m.type === "files") {
    m.urls.forEach((url, i) => {
      const s = stems[i]!;
      s.url = url;
      startFetch(i, s, 0);
    });
  } else if (m.type === "bytes") {
    const s = stems[m.stem]!;
    s.store.write(s.store.contiguous, m.bytes);
  } else if (m.type === "end") {
    const s = stems[m.stem]!;
    s.store.setTotal(s.store.contiguous);
  } else if (m.type === "replace") {
    const s = stems[m.stem]!;
    Object.assign(s, { store: new StemBytes(), gainNorm: m.gainNorm });
    prime(s, s.frontier);
  }
  pump();
};
