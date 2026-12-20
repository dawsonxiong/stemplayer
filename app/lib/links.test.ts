import { describe, expect, it } from "vitest";
import { parseLink } from "./links";
import { sharedTaskId } from "./task-id";

describe("sharedTaskId", () => {
  const origin = "https://stemplayer.test";
  const id = "00000000-0000-4000-8000-000000000001";

  it.each([
    `https://example.org/?t=${id}`,
    `${origin}/other?t=${id}`,
    `${origin}/?t=../file`,
    "hello",
  ])("ignores %s", (text) => expect(sharedTaskId(text, origin)).toBeNull());
});

describe("parseLink", () => {
  it.each([
    ["https://www.youtube.com/watch?v=abcdefghijk", { provider: "youtube", id: "abcdefghijk" }],
    ["https://youtu.be/abcdefghijk?si=xyz", { provider: "youtube", id: "abcdefghijk" }],
    ["https://music.youtube.com/watch?v=abcdefghijk", { provider: "youtube", id: "abcdefghijk" }],
    [
      "https://open.spotify.com/track/0123456789abcdefABCDEF",
      { provider: "spotify", id: "0123456789abcdefABCDEF" },
    ],
    ["spotify:track:0123456789abcdefABCDEF", { provider: "spotify", id: "0123456789abcdefABCDEF" }],
    [
      "https://soundcloud.com/some-artist/some-track",
      { provider: "soundcloud", id: "some-artist/some-track" },
    ],
  ])("reads %s as one track", (text, expected) => {
    expect(parseLink(text)).toMatchObject({ kind: "track", ...expected });
  });

  it.each([
    "https://open.spotify.com/album/0123456789abcdefABCDEF",
    "https://soundcloud.com/some-artist/sets/some-set",
    "spotify:playlist:0123456789abcdefABCDEF",
  ])("reads %s as a collection", (text) => {
    expect(parseLink(text)).toMatchObject({ kind: "collection" });
  });

  it.each(["hello", "https://example.com/watch?v=abcdefghijk", "https://soundcloud.com/discover"])(
    "refuses %s",
    (text) => {
      expect(parseLink(text)).toBeNull();
    },
  );
});
