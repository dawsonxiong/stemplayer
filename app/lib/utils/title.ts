/** A readable song title from an uploaded filename: no extension, and
 *  underscores or dashes used as spaces become spaces. */
export function titleFromFilename(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_]+/g, " ")
    .replace(/\s+-\s+|(?<=\S)-{2,}(?=\S)/g, " – ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const SEPARATOR = /\s+[-–—]\s+/;

/** A title's two sides around its first dash, with the brackets that end it
 *  ("(Official Video)") apart: they describe the song, whichever side that is. */
export function titleSides(title: string): { left: string; right: string; extra: string } | null {
  const match = SEPARATOR.exec(title);
  if (!match) return null;
  const left = title.slice(0, match.index).trim();
  const rest = title.slice(match.index + match[0].length);
  const extra = rest.match(/(?:\s*[([][^()[\]]*[)\]])+\s*$/)?.[0] ?? "";
  const right = rest.slice(0, rest.length - extra.length).trim();
  if (!left || !right) return null;
  return { left, right, extra: extra.trimEnd() };
}

const comparable = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Whether `side` is `artist`, alone or with others after ("Kanye West feat. …"). */
function names(side: string, artist: string): boolean {
  const s = comparable(side);
  const a = comparable(artist);
  return a !== "" && (s === a || s.startsWith(`${a} `));
}

/** Whether the channel's name is the second side (true), the first
 *  (false), or neither (null). */
export function channelSays(
  sides: { left: string; right: string },
  channel: string | null,
): boolean | null {
  if (!channel) return null;
  const artist = channel.replace(/\s+-\s+topic$/i, "");
  if (names(sides.left, artist)) return false;
  if (names(sides.right, artist)) return true;
  return null;
}

/** Whether a "Song - Artist" title has its artist second, judged by the
 *  channel and then by the artists a catalogue search for both sides found.
 *  When neither says, it's the usual "Artist - Song". */
export function artistSecond(
  sides: { left: string; right: string },
  channel: string | null,
  artists: string[],
): boolean {
  const said = channelSays(sides, channel);
  if (said !== null) return said;
  const count = (side: string) => artists.filter((a) => names(side, a)).length;
  return count(sides.right) > count(sides.left);
}

/** "Artist – Title" for a YouTube video, from its title and channel. A title
 *  that already names the artist ("Artist - Song") keeps it, turned round when
 *  the artist is second ("Song - Artist"); otherwise the channel is the
 *  artist, cleaned of YouTube's " - Topic" and "VEVO". */
export function youTubeTitle(title: string, channel: string | null, swap = false): string {
  const sides = swap ? titleSides(title) : null;
  if (sides) return `${sides.right} – ${sides.left}${sides.extra}`;
  if (SEPARATOR.test(title)) return title.replace(SEPARATOR, " – ");
  let artist = channel?.replace(/\s+-\s+topic$/i, "").trim();
  // "RickAstleyVEVO" → "Rick Astley".
  if (artist && /vevo$/i.test(artist)) {
    artist = artist
      .replace(/vevo$/i, "")
      .replace(/(?<=[a-z])(?=[A-Z])/g, " ")
      .trim();
  }
  if (!artist || title.toLowerCase().includes(artist.toLowerCase())) return title;
  return `${artist} – ${title}`;
}

/** "Artist – Title" for a SoundCloud track, whose oEmbed title is
 *  "Title by Artist". */
export function soundCloudTitle(title: string, author: string | null): string {
  const by = author && ` by ${author}`;
  if (by && title.endsWith(by)) return `${author} – ${title.slice(0, -by.length)}`;
  if (SEPARATOR.test(title) || !author) return title;
  return `${author} – ${title}`;
}

/** A stored "Artist – Title" split for display. Titles without an artist
 *  come back whole. */
export function splitArtist(full: string): { artist: string | null; title: string } {
  const at = full.indexOf(" – ");
  if (at <= 0) return { artist: null, title: full };
  return { artist: full.slice(0, at), title: full.slice(at + 3) };
}

/** "Artist – Title" turned round, for a name stored the wrong way: the
 *  brackets that end it stay at the end. */
export function swapArtist(full: string): string | null {
  const sides = titleSides(full);
  return sides && `${sides.right} – ${sides.left}${sides.extra}`;
}
