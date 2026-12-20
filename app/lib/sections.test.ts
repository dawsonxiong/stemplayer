import { describe, expect, it } from "vitest";
import type { Section } from "./analysis-schema";
import { landingFor, playableSections, sectionIndexAt, sectionName } from "./sections";

const S = (start: number, end: number, label: Section["label"]): Section => ({
  start,
  end,
  label,
  bars: Math.round((end - start) / 2),
});
const SECTIONS = [
  S(0, 1, "start"),
  S(1, 9, "intro"),
  S(9, 25, "verse"),
  S(25, 41, "chorus"),
  S(41, 57, "verse"),
  S(57, 73, "chorus"),
  S(73, 75, "end"),
];
// 120 BPM from 1 s: a beat every half second.
const BEATS = Float64Array.from({ length: 150 }, (_, i) => 1 + i * 0.5);

describe("sections", () => {
  const playable = playableSections({ sections: SECTIONS });

  it("leaves out the silence at the ends", () => {
    expect(playable.map((s) => s.label)).toEqual(["intro", "verse", "chorus", "verse", "chorus"]);
    expect(playableSections(null)).toEqual([]);
  });

  it("finds the section a time is in", () => {
    expect(sectionIndexAt(playable, 0.5)).toBe(-1);
    expect(sectionIndexAt(playable, 9)).toBe(1);
    expect(sectionIndexAt(playable, 40.9)).toBe(2);
  });

  it("numbers names that repeat", () => {
    expect(sectionName(playable, 0)).toBe("Intro");
    expect(sectionName(playable, 3)).toBe("Verse 2");
    expect(sectionName(playable, 4)).toBe("Chorus 2");
  });

  it("numbers the phrases around a chorus independently", () => {
    const phrases = [
      S(0, 8, "prechorus"),
      S(8, 24, "chorus"),
      S(24, 32, "postchorus"),
      S(32, 40, "prechorus"),
    ];
    expect(phrases.map((_, i) => sectionName(phrases, i))).toEqual([
      "Pre-chorus 1",
      "Chorus",
      "Post-chorus",
      "Pre-chorus 2",
    ]);
  });

  it("lands at the same point in the bar while playing", () => {
    // 1.5 beats into a bar (bars start at 1, 3, 5... s): lands 0.75 s in.
    expect(landingFor(BEATS, playable[2]!, 3.75, true, 4)).toBeCloseTo(25.75);
    expect(landingFor(BEATS, playable[2]!, 3.75, false, 4)).toBe(25);
    expect(landingFor(null, playable[2]!, 3.75, true, 4)).toBe(25);
  });
});
