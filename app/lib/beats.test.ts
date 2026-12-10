import { describe, expect, it } from "vitest";
import {
  beatAt,
  beatTimes,
  doubleLoop,
  halveLoop,
  loopAround,
  quantisedJump,
  resizeLoop,
  timeAt,
} from "./beats";

// 120 BPM from 0.5 s, then 100 BPM from beat 8.
const grid = [
  ...Array.from({ length: 8 }, (_, i) => 0.5 + i * 0.5),
  ...Array.from({ length: 8 }, (_, i) => 4.5 + i * 0.6),
];
const beats = beatTimes({ beats: grid.map((t, i) => [t, i % 4 === 0]) })!;

describe("positions", () => {
  it("round-trips times and positions, across a tempo change", () => {
    for (const t of [0.5, 0.75, 3.9, 4.5, 4.8, 8.7]) {
      expect(timeAt(beats, beatAt(beats, t))).toBeCloseTo(t, 9);
    }
    expect(beatAt(beats, 0.75)).toBeCloseTo(0.5);
    expect(beatAt(beats, 4.8)).toBeCloseTo(8.5);
  });

  it("runs the grid on past both ends", () => {
    expect(beatAt(beats, 0)).toBeCloseTo(-1);
    expect(timeAt(beats, 17)).toBeCloseTo(4.5 + 9 * 0.6);
  });

  it("needs two beats", () => {
    expect(beatTimes({ beats: [] })).toBeNull();
    expect(beatTimes(null)).toBeNull();
  });
});

describe("loops", () => {
  it("start on the beat at or before the playhead", () => {
    expect(loopAround(5.7, 4)).toEqual({ from: 5, length: 4 });
    expect(loopAround(5, 4)).toEqual({ from: 5, length: 4 });
    expect(loopAround(5.7, 0.5)).toEqual({ from: 5.5, length: 0.5 });
  });

  it("halve to the half the playhead is in", () => {
    expect(halveLoop({ from: 4, length: 4 }, 4.5)).toEqual({ from: 4, length: 2 });
    expect(halveLoop({ from: 4, length: 4 }, 7.2)).toEqual({ from: 6, length: 2 });
    expect(halveLoop({ from: 4, length: 0.5 }, 4.2)).toEqual({ from: 4, length: 0.5 });
  });

  it("shrink to the stretch the playhead is in", () => {
    expect(resizeLoop({ from: 4, length: 16 }, 4, 13.2)).toEqual({ from: 12, length: 4 });
    expect(resizeLoop({ from: 4, length: 16 }, 0.5, 4.7)).toEqual({ from: 4.5, length: 0.5 });
    // Read ahead past the end: the last stretch.
    expect(resizeLoop({ from: 4, length: 8 }, 2, 12.1)).toEqual({ from: 10, length: 2 });
  });

  it("double from the same start, up to 32 beats", () => {
    expect(doubleLoop({ from: 4, length: 4 })).toEqual({ from: 4, length: 8 });
    expect(doubleLoop({ from: 4, length: 32 })).toEqual({ from: 4, length: 32 });
  });
});

it("jumps land on a beat, in the same place in it", () => {
  // From a quarter into beat 1, to near beat 6: a quarter into beat 6.
  expect(quantisedJump(beats, 1.125, 3.6)).toBeCloseTo(3.625);
  // A bar on, across the tempo change: beat 10.5.
  expect(quantisedJump(beats, timeAt(beats, 6.5), timeAt(beats, 10.4))).toBeCloseTo(
    4.5 + 2.5 * 0.6,
  );
});
