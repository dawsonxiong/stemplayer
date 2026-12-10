import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Mp3FrameIndex } from "./mp3-frames";
import { StemBytes } from "./stem-bytes";

// A lameenc stem, as production makes them (scripts/make-test-stems.py).
const file = new Uint8Array(readFileSync("tests/fixtures/stems/drums.mp3"));
const truth = new Mp3FrameIndex();
truth.scan(file, file.length);

function frameBytes(store: StemBytes, k: number): number[] | null {
  const f = store.frame(k);
  return f ? [...f] : null;
}

function expectFrame(store: StemBytes, k: number): void {
  expect(frameBytes(store, k)).toEqual([...file.subarray(...truth.range(k, k + 1))]);
}

describe("StemBytes", () => {
  it("finds every frame of a stream that arrives in order, in any chunks", () => {
    const store = new StemBytes();
    for (let at = 0; at < file.length; at += 1000) store.write(at, file.subarray(at, at + 1000));
    store.setTotal(file.length);
    for (let k = 0; k < truth.count; k++) expectFrame(store, k);
    expect(store.endFrame).toBe(truth.count);
    expect(store.contiguous).toBe(file.length);
    expect(store.nextGap(0)).toBeNull();
  });

  it("numbers frames fetched from the middle by where they sit", () => {
    const store = new StemBytes();
    store.write(0, file.subarray(0, 5000)); // learns the frame size
    const k = 200;
    const from = store.byteOf(k);
    store.write(from, file.subarray(from, from + 20_000));
    for (let j = k; j < k + 25; j++) expectFrame(store, j);
    expect(store.has(50)).toBe(false);
    expect(store.nextGap(0)).toBe(5000);
    expect(store.nextGap(from)).toBe(from + 20_000);
  });

  it("resyncs a run that starts mid-frame", () => {
    const store = new StemBytes();
    store.write(0, file.subarray(0, 2000));
    const from = truth.offsets[300]! + 123; // inside frame 300
    store.write(from, file.subarray(from, from + 10_000));
    expect(store.has(300)).toBe(false);
    expectFrame(store, 301);
    expectFrame(store, 310);
  });

  it("joins runs once the gap between them fills", () => {
    const store = new StemBytes();
    store.write(0, file.subarray(0, 3000));
    store.write(40_000, file.subarray(40_000, 60_000));
    store.write(3000, file.subarray(3000, 40_000));
    store.setTotal(file.length);
    expect(store.contiguous).toBe(60_000);
    for (let k = 0; k < 90; k++) expectFrame(store, k);
    expect(store.nextHeld(70_000)).toBeNull();
    expect(store.nextGap(10_000)).toBe(60_000);
  });

  it("knows the last frame once the end arrives, even before the middle", () => {
    const store = new StemBytes();
    store.write(0, file.subarray(0, 4000));
    store.setTotal(file.length);
    const from = file.length - 8000;
    store.write(from, file.subarray(from));
    expect(store.endFrame).toBe(truth.count);
    expectFrame(store, truth.count - 1);
  });
});
