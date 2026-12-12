import { describe, expect, it } from "vitest";
import { encodeWav } from "./wav";

describe("encodeWav", () => {
  const silence = () => 0.5; // no dither: both draws cancel
  it("writes a 16-bit stereo PCM header", () => {
    const wav = encodeWav([new Float32Array(10), new Float32Array(10)], 44100, silence);
    const view = new DataView(wav.buffer);
    const text = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
    expect(text(0)).toBe("RIFF");
    expect(text(8)).toBe("WAVE");
    expect(text(36)).toBe("data");
    expect(view.getUint32(4, true)).toBe(36 + 40);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(28, true)).toBe(44100 * 4);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(40);
    expect(wav.length).toBe(84);
  });

  it("interleaves the channels and clips past full scale", () => {
    const wav = encodeWav([Float32Array.of(0.5, 2), Float32Array.of(-0.5, -2)], 8000, silence);
    const view = new DataView(wav.buffer);
    expect([0, 1, 2, 3].map((i) => view.getInt16(44 + 2 * i, true))).toEqual([
      Math.round(0.5 * 32767),
      Math.round(-0.5 * 32767),
      32767,
      -32768,
    ]);
  });

  it("dithers by at most a step either way", () => {
    let k = 0;
    const draws = [1, 0, 0, 1];
    const wav = encodeWav([Float32Array.of(0, 0)], 8000, () => draws[k++ % 4]!);
    const view = new DataView(wav.buffer);
    expect([view.getInt16(44, true), view.getInt16(46, true)]).toEqual([1, -1]);
  });
});
