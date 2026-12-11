import { describe, expect, it } from "vitest";
import { Mp3FrameIndex, readFrameHeader } from "./mp3-frames";

/** An MPEG-1 Layer III header at 192 kbps, 44.1 kHz, without CRC. */
function header(padding = 0): number[] {
  // 0xFFFB: sync, MPEG-1, Layer III, no CRC. 0xB0: bitrate index 11 (192),
  // rate index 0 (44.1 kHz), padding bit.
  return [0xff, 0xfb, 0xb0 | (padding << 1), 0x00];
}

/** A whole frame: the header, then zeros to its length. */
function frame(padding = 0): number[] {
  const length = Math.floor((144 * 192_000) / 44_100) + padding; // 626 or 627
  return [...header(padding), ...new Array<number>(length - 4).fill(0)];
}

describe("readFrameHeader", () => {
  it("reads a 192 kbps 44.1 kHz frame", () => {
    expect(readFrameHeader(new Uint8Array(header()), 0)).toEqual({
      length: 626,
      kbps: 192,
      samples: 1152,
      sampleRate: 44100,
    });
  });

  it("adds the padding byte", () => {
    expect(readFrameHeader(new Uint8Array(header(1)), 0)?.length).toBe(627);
  });

  it("rejects what isn't a Layer III header", () => {
    expect(readFrameHeader(new Uint8Array([0x49, 0x44, 0x33, 0x04]), 0)).toBeNull(); // "ID3"
    expect(readFrameHeader(new Uint8Array([0xff, 0xfd, 0xb0, 0x00]), 0)).toBeNull(); // Layer II
    expect(readFrameHeader(new Uint8Array([0xff, 0xfb, 0xf0, 0x00]), 0)).toBeNull(); // bad bitrate
    expect(readFrameHeader(new Uint8Array([0xff, 0xfb]), 0)).toBeNull(); // too short
  });
});

describe("Mp3FrameIndex", () => {
  it("skips leading junk and indexes whole frames only", () => {
    const bytes = new Uint8Array([1, 2, 3, ...frame(), ...frame(1), ...frame().slice(0, 100)]);
    const index = new Mp3FrameIndex();
    index.scan(bytes, bytes.length);
    expect(index.offsets).toEqual([3, 3 + 626]);
    expect(index.end).toBe(3 + 626 + 627);
    expect(index.range(0, 1)).toEqual([3, 629]);
    expect(index.range(1, 2)).toEqual([629, 1256]);
  });

  it("picks up where it left off as bytes arrive", () => {
    const all = new Uint8Array([...frame(), ...frame(), ...frame()]);
    const index = new Mp3FrameIndex();
    index.scan(all, 1000);
    expect(index.count).toBe(1);
    index.scan(all, all.length);
    expect(index.offsets).toEqual([0, 626, 1252]);
    expect(index.samplesPerFrame).toBe(1152);
    expect(index.sampleRate).toBe(44100);
  });
});
