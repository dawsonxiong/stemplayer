import { describe, expect, it } from "vitest";
import { artistSecond, swapArtist, titleSides, youTubeTitle } from "./title";

describe("titleSides", () => {
  it("keeps the brackets that end a title apart", () => {
    expect(titleSides("Awesome - Kanye West (BEST VERSION)")).toEqual({
      left: "Awesome",
      right: "Kanye West",
      extra: " (BEST VERSION)",
    });
    expect(titleSides("Rick Astley - Never Gonna Give You Up (Official Video) [4K]")).toEqual({
      left: "Rick Astley",
      right: "Never Gonna Give You Up",
      extra: " (Official Video) [4K]",
    });
  });

  it("has no sides without a dash between words", () => {
    expect(titleSides("Blinding Lights")).toBeNull();
    expect(titleSides("Jay-Z Song")).toBeNull();
    expect(titleSides("Song - (Live)")).toBeNull();
  });
});

describe("artistSecond", () => {
  const sides = { left: "Awesome", right: "Kanye West" };

  it("goes by the channel first", () => {
    expect(artistSecond(sides, "Kanye West - Topic", [])).toBe(true);
    expect(artistSecond({ left: "Kanye West", right: "Awesome" }, "Kanye West", [])).toBe(false);
  });

  it("then by the artists a search found", () => {
    const found = ["Kanye West", "Kanye West", "JAŸ-Z"];
    expect(artistSecond(sides, "ace", found)).toBe(true);
    expect(artistSecond({ left: "Kanye West", right: "Awesome" }, "ace", found)).toBe(false);
  });

  it("matches an artist with others after it, and accents loosely", () => {
    expect(artistSecond({ left: "Song", right: "Beyonce feat. Jay-Z" }, null, ["Beyoncé"])).toBe(
      true,
    );
  });

  it("keeps the usual order when nothing says", () => {
    expect(artistSecond(sides, null, [])).toBe(false);
    expect(artistSecond(sides, null, ["Someone Else"])).toBe(false);
  });
});

describe("youTubeTitle", () => {
  it("turns a song-first title round, brackets last", () => {
    expect(youTubeTitle("Awesome - Kanye West (BEST VERSION)", "ace", true)).toBe(
      "Kanye West – Awesome (BEST VERSION)",
    );
  });

  it("leaves an artist-first title as it was", () => {
    expect(
      youTubeTitle("Rick Astley - Never Gonna Give You Up (Official Video)", "Rick Astley"),
    ).toBe("Rick Astley – Never Gonna Give You Up (Official Video)");
  });
});

describe("swapArtist", () => {
  it("turns a stored name round and back", () => {
    const swapped = swapArtist("Awesome – Kanye West (BEST VERSION)");
    expect(swapped).toBe("Kanye West – Awesome (BEST VERSION)");
    expect(swapArtist(swapped!)).toBe("Awesome – Kanye West (BEST VERSION)");
  });

  it("has nothing to swap without an artist", () => {
    expect(swapArtist("Awesome")).toBeNull();
  });
});
