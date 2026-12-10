import { readFileSync } from "node:fs";
import { MPEGDecoder } from "mpg123-decoder";
import { expect, it } from "vitest";
import { Mp3FrameIndex } from "./mp3-frames";

// The decoder worker keeps one decoder per stem across seeks, feeding it from
// two frames before where it lands and throwing those away. That must come
// out as a fresh decode of the whole stem would.
it("a decoder that was elsewhere decodes from 2 frames back as a fresh one does", async () => {
  const bytes = new Uint8Array(readFileSync("tests/fixtures/stems/drums.mp3"));
  const index = new Mp3FrameIndex();
  index.scan(bytes, bytes.length);
  const frames = index.offsets.map((_, k) => bytes.subarray(...index.range(k, k + 1)));
  const spf = index.samplesPerFrame;

  const fresh = new MPEGDecoder({ enableGapless: false });
  await fresh.ready;
  const whole = fresh.decodeFrames(frames).channelData;

  const reused = new MPEGDecoder({ enableGapless: false });
  await reused.ready;
  reused.decodeFrames(frames.slice(0, 300)); // playing well past where it jumps to
  for (const k of [100, 40, 250]) {
    const out = reused.decodeFrames(frames.slice(k - 2, k + 20)).channelData;
    for (const ch of [0, 1]) {
      const got = out[ch]!.subarray(2 * spf);
      const want = whole[ch]!.subarray(k * spf, (k + 20) * spf);
      expect(got.length).toBe(want.length);
      let err = 0;
      for (let i = 0; i < want.length; i++) err = Math.max(err, Math.abs(got[i]! - want[i]!));
      expect(err).toBeLessThan(1e-6);
    }
  }
  fresh.free();
  reused.free();
});
