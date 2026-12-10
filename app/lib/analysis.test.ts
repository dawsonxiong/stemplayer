import { describe, expect, it } from "vitest";
import { barBeatAt, overviewLevels } from "./analysis";

describe("barBeatAt", () => {
  const beats: [number, boolean][] = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4].map((t, i) => [
    t,
    i % 4 === 0,
  ]);

  it("counts bars and beats from 1", () => {
    expect(barBeatAt({ beats }, 0.5)).toEqual({ bar: 1, beat: 1 });
    expect(barBeatAt({ beats }, 1.9)).toEqual({ bar: 1, beat: 3 });
    expect(barBeatAt({ beats }, 2.5)).toEqual({ bar: 2, beat: 1 });
    expect(barBeatAt({ beats }, 100)).toEqual({ bar: 2, beat: 4 });
  });

  it("is null before the first beat or without beats", () => {
    expect(barBeatAt({ beats }, 0.2)).toBeNull();
    expect(barBeatAt({ beats: [] }, 3)).toBeNull();
  });
});

it("decodes overview levels", () => {
  expect(Array.from(overviewLevels(btoa(String.fromCharCode(0, 255, 51))))).toEqual([
    0,
    1,
    expect.closeTo(0.2, 5),
  ]);
});
