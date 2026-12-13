import { describe, expect, it } from "vitest";
import { linkCacheKey, parseModel, stemCacheKey } from "./separation-model";

const HASH = "a".repeat(64);

describe("parseModel", () => {
  it("takes the allow-list, and absent as the default", () => {
    expect(parseModel(undefined)).toBe("htdemucs");
    expect(parseModel("htdemucs")).toBe("htdemucs");
    expect(parseModel("subroformer")).toBe("subroformer");
    expect(parseModel("roformer")).toBe("roformer");
  });

  it("refuses anything else", () => {
    for (const value of ["", "Roformer", "demucs", null, 1, ["roformer"], { model: "roformer" }])
      expect(parseModel(value)).toBeNull();
  });
});

describe("cache keys", () => {
  it("keeps the default's keys as they were, so songs split before stay cached", () => {
    expect(stemCacheKey(HASH, "htdemucs")).toBe(`hash:htdemucs-mp3-192:${HASH}`);
    expect(linkCacheKey("youtube", "dQw4w9WgXcQ", "htdemucs")).toBe(
      "link:htdemucs-mp3-192:youtube:dQw4w9WgXcQ",
    );
  });

  it("gives the cleaner mode keys of its own", () => {
    expect(stemCacheKey(HASH, "subroformer")).toBe(
      `hash:sub-perceptual-o10-filter-v1-mp3-192:${HASH}`,
    );
    expect(linkCacheKey("soundcloud", "293", "subroformer")).toBe(
      "link:sub-perceptual-o10-filter-v1-mp3-192:soundcloud:293",
    );
    expect(stemCacheKey(HASH, "roformer")).toBe(`hash:mbr-htdemucs-mp3-192:${HASH}`);
    expect(linkCacheKey("soundcloud", "293", "roformer")).toBe(
      "link:mbr-htdemucs-mp3-192:soundcloud:293",
    );
  });
});
