/** One stem's MP3 bytes, held wherever they've arrived, and the frames found
 *  in them. The live stream fills it from the start; a file can also be
 *  fetched from the middle, for a seek past what has arrived, leaving gaps
 *  that later fetches fill in.
 *
 *  Frames are numbered by where they sit in the file. The stems are LAME's
 *  CBR with no tag frame (see mp3-frames.ts), so frame k starts within a
 *  byte of k × (bytes per frame), and a frame found anywhere knows its
 *  number. A run of bytes that starts mid-frame is resynced on the first
 *  header that the next frame's header confirms. */
import { readFrameHeader } from "./mp3-frames";

interface Run {
  start: number;
  end: number;
  /** The next frame boundary to read, or null before one has been found. */
  walk: number | null;
}

export class StemBytes {
  private buf = new Uint8Array(1 << 20);
  private runs: Run[] = [];
  /** Byte offset of each frame found, by frame number; -1 where none yet. */
  private offsets = new Int32Array(1024).fill(-1);
  /** The file's length, once known. */
  total: number | null = null;
  /** Frames in the whole file, once the run that reaches its end is read. */
  endFrame: number | null = null;
  samplesPerFrame = 1152;
  sampleRate = 44100;
  /** Average bytes per frame, from the first header; null before one. */
  frameBytes: number | null = null;

  /** Bytes held from the start, unbroken: the live stream's length. */
  get contiguous(): number {
    const first = this.runs[0];
    return first && first.start === 0 ? first.end : 0;
  }

  /** Stores `chunk` at byte `at` and finds the frames it completes. */
  write(at: number, chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;
    const end = at + chunk.byteLength;
    this.reserve(end);
    this.buf.set(chunk, at);

    // Merge [at, end) with every run it touches.
    let run: Run = { start: at, end, walk: null };
    const kept: Run[] = [];
    for (const r of this.runs) {
      if (r.end < run.start || r.start > run.end) {
        kept.push(r);
        continue;
      }
      // The earliest run's walk carries on through the rest; with none, the
      // merged run resyncs from its start.
      const walk = r.start <= run.start ? r.walk : run.walk;
      run = { start: Math.min(r.start, run.start), end: Math.max(r.end, run.end), walk };
    }
    kept.push(run);
    kept.sort((a, b) => a.start - b.start);
    this.runs = kept;
    this.read(run);
  }

  /** That's the whole file: `length` bytes. */
  setTotal(length: number): void {
    this.total = length;
    for (const r of this.runs) this.read(r);
  }

  /** Frame k's bytes, or null if they haven't all arrived. */
  frame(k: number): Uint8Array | null {
    if (k < 0 || k >= this.offsets.length) return null;
    const at = this.offsets[k]!;
    if (at < 0) return null;
    const info = readFrameHeader(this.buf, at);
    return info ? this.buf.subarray(at, at + info.length) : null;
  }

  has(k: number): boolean {
    return k >= 0 && k < this.offsets.length && this.offsets[k]! >= 0;
  }

  /** Roughly where frame k starts, a little early so a resync can find it. */
  byteOf(k: number): number {
    if (k <= 0 || this.frameBytes === null) return 0;
    return Math.max(0, Math.floor(k * this.frameBytes) - 8);
  }

  /** Whether byte `at` has arrived. */
  holds(at: number): boolean {
    return this.runs.some((r) => r.start <= at && at < r.end);
  }

  /** The first byte at or after `at` that has arrived, or null. */
  nextHeld(at: number): number | null {
    for (const r of this.runs) {
      if (r.end > at) return Math.max(r.start, at);
    }
    return null;
  }

  /** The first byte at or after `at` that hasn't arrived; null if every
   *  byte from there to the end has. */
  gapFrom(at: number): number | null {
    let pos = at;
    for (const r of this.runs) {
      if (r.end <= pos) continue;
      if (r.start > pos) return pos;
      pos = r.end;
    }
    return this.total === null || pos < this.total ? pos : null;
  }

  /** `gapFrom`, wrapping round to the start: null once the whole file is here. */
  nextGap(at: number): number | null {
    return this.gapFrom(at) ?? (at > 0 ? this.gapFrom(0) : null);
  }

  private reserve(size: number): void {
    if (size <= this.buf.byteLength) return;
    const grown = new Uint8Array(Math.max(this.buf.byteLength * 2, size));
    grown.set(this.buf);
    this.buf = grown;
  }

  private record(k: number, at: number): void {
    if (k >= this.offsets.length) {
      const grown = new Int32Array(Math.max(this.offsets.length * 2, k + 1)).fill(-1);
      grown.set(this.offsets);
      this.offsets = grown;
    }
    this.offsets[k] = at;
  }

  /** Walks a run's frames as far as its bytes go. */
  private read(run: Run): void {
    if (run.walk === null) run.walk = this.resync(run);
    while (run.walk !== null) {
      const at = run.walk;
      const info = readFrameHeader(this.buf, at);
      if (at + 4 > run.end) break;
      if (!info) {
        // Damage, or a run that resynced wrongly: find the next real frame.
        run.walk = this.resync({ ...run, start: at + 1 });
        continue;
      }
      if (at + info.length > run.end) break;
      if (this.frameBytes === null) {
        this.samplesPerFrame = info.samples;
        this.sampleRate = info.sampleRate;
        // CBR: the exact average, of which each frame is the floor, plus a
        // padding byte where the remainder adds up to one.
        this.frameBytes = ((info.samples / 8) * info.kbps * 1000) / info.sampleRate;
      }
      const k = Math.round(at / this.frameBytes);
      this.record(k, at);
      run.walk = at + info.length;
    }
    // Walked to the end of the file: the last frame's number is known.
    if (this.total !== null && run.walk === this.total && this.frameBytes !== null) {
      this.endFrame = Math.round(this.total / this.frameBytes);
    }
  }

  /** The first frame boundary in a run: a header whose next frame's header
   *  is there too (or the file ends right after it). Null if none yet. */
  private resync(run: Run): number | null {
    for (let at = run.start; at + 4 <= run.end; at++) {
      const info = readFrameHeader(this.buf, at);
      if (!info) continue;
      const next = at + info.length;
      if (this.total !== null && next === this.total) return at;
      if (next + 4 > run.end) return null; // can't confirm it yet
      const following = readFrameHeader(this.buf, next);
      if (following && following.sampleRate === info.sampleRate) return at;
    }
    return null;
  }
}
