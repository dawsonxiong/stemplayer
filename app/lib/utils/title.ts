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

/** "Artist – Title" for a YouTube video, from its title and channel. A title
 *  that already names the artist ("Artist - Song") keeps it; otherwise the
 *  channel is the artist, cleaned of YouTube's " - Topic" and "VEVO". */
export function youTubeTitle(title: string, channel: string | null): string {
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
