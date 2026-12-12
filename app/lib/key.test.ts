import { describe, expect, it } from "vitest";
import { camelot, parseKeyId, keyId, shiftFor, shortName, transposeKey, ALL_KEYS } from "./key";

describe("keys", () => {
  it("names them as the analysis does", () => {
    expect(camelot({ tonic: 0, mode: "major" })).toBe("8B");
    expect(camelot({ tonic: 9, mode: "minor" })).toBe("8A");
    expect(camelot({ tonic: 10, mode: "minor" })).toBe("3A");
    expect(shortName({ tonic: 10, mode: "minor" })).toBe("B♭ min");
  });

  it("transposes round the circle", () => {
    expect(transposeKey({ tonic: 9, mode: "minor" }, 1)).toEqual({ tonic: 10, mode: "minor" });
    expect(transposeKey({ tonic: 1, mode: "major" }, -3)).toEqual({ tonic: 10, mode: "major" });
  });

  it("round-trips every key's id", () => {
    expect(ALL_KEYS).toHaveLength(24);
    for (const key of ALL_KEYS) expect(parseKeyId(keyId(key))).toEqual(key);
    expect(parseKeyId("13M")).toBeNull();
  });

  it("takes speed's pitch back off when keeping pitch", () => {
    expect(shiftFor(2, 1.5, false)).toBe(2);
    expect(shiftFor(0, 2, true)).toBeCloseTo(-12);
    expect(shiftFor(1, 0.75, true)).toBeCloseTo(1 + 4.98, 2);
  });
});
