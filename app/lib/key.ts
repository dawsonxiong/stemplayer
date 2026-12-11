/** Keys: naming them, and where a transpose takes them. The analysis gives
 *  the song's (modal/analysis.py), with the same names and Camelot numbers. */
import type { SongKey } from "./analysis-schema";

export const NOTE_NAMES = ["C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];

export type Key = Pick<SongKey, "tonic" | "mode">;

/** The Camelot wheel's name for a key: C major is 8B, A minor 8A. */
export function camelot({ tonic, mode }: Key): string {
  const majorTonic = mode === "major" ? tonic : (tonic + 3) % 12;
  return `${((7 * majorTonic + 7) % 12) + 1}${mode === "major" ? "B" : "A"}`;
}

/** "A min", "B♭ maj". */
export function shortName({ tonic, mode }: Key): string {
  return `${NOTE_NAMES[tonic]} ${mode === "major" ? "maj" : "min"}`;
}

export function transposeKey(key: Key, semitones: number): Key {
  return { tonic: (((key.tonic + semitones) % 12) + 12) % 12, mode: key.mode };
}

/** Every key, majors then minors, for picking the song's by hand. */
export const ALL_KEYS: Key[] = (["major", "minor"] as const).flatMap((mode) =>
  NOTE_NAMES.map((_, tonic) => ({ tonic, mode })),
);

export const keyId = ({ tonic, mode }: Key) => `${tonic}${mode === "major" ? "M" : "m"}`;

export function parseKeyId(id: string): Key | null {
  const m = /^(\d{1,2})([Mm])$/.exec(id);
  if (!m) return null;
  const tonic = Number(m[1]);
  return tonic < 12 ? { tonic, mode: m[2] === "M" ? "major" : "minor" } : null;
}

/** Semitones to shift so speed doesn't change pitch: what playing at `rate`
 *  raises it by, taken back off. */
export function shiftFor(transpose: number, rate: number, keepPitch: boolean): number {
  return transpose - (keepPitch ? 12 * Math.log2(rate) : 0);
}
