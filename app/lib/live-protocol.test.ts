import { describe, expect, it } from "vitest";
import {
  FRAME_HEAD_BYTES,
  FrameReader,
  LiveFrame,
  decodeFrame,
  encodeFrame,
} from "./live-protocol";

describe("live framing", () => {
  it("round-trips a frame", () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const bytes = encodeFrame(LiveFrame.DATA, 2, 123_456, payload);
    expect(bytes.byteLength).toBe(FRAME_HEAD_BYTES + 5);
    const frame = decodeFrame(bytes);
    expect(frame).toMatchObject({ type: LiveFrame.DATA, stem: 2, value: 123_456 });
    expect([...frame!.payload]).toEqual([1, 2, 3, 4, 5]);
  });

  it("refuses a frame whose length doesn't match", () => {
    const bytes = encodeFrame(LiveFrame.DATA, 0, 0, new Uint8Array(8));
    expect(decodeFrame(bytes.subarray(0, bytes.byteLength - 1))).toBeNull();
    expect(decodeFrame(new Uint8Array(3))).toBeNull();
  });

  it("reassembles frames split anywhere in a stream", () => {
    const frames = [
      encodeFrame(LiveFrame.HEADER, 0, 0, new TextEncoder().encode('{"x":1}')),
      encodeFrame(LiveFrame.DATA, 1, 0, new Uint8Array(100_000).fill(7)),
      encodeFrame(LiveFrame.STEM_END, 1, 100_000),
    ];
    const stream = new Uint8Array(frames.reduce((n, f) => n + f.byteLength, 0));
    let at = 0;
    for (const f of frames) {
      stream.set(f, at);
      at += f.byteLength;
    }

    const reader = new FrameReader();
    const out = [];
    for (let i = 0; i < stream.byteLength; i += 997) {
      out.push(...reader.push(stream.subarray(i, i + 997)));
    }
    expect(out.map((f) => [f.type, f.stem, f.value, f.payload.byteLength])).toEqual([
      [LiveFrame.HEADER, 0, 0, 7],
      [LiveFrame.DATA, 1, 0, 100_000],
      [LiveFrame.STEM_END, 1, 100_000, 0],
    ]);
    expect(out[1]!.payload.every((b) => b === 7)).toBe(true);
  });
});
