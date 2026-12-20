/** What modal/analysis.py measures in a song, stored beside its stems as
 *  stems/<taskId>/analysis.json. Keep the two in step. Times are seconds of
 *  the separated audio, which is the worklet player's clock. */

/** Version 6 separates the phrases around a chorus. Older analyses
 * remain playable during the background upgrade. */
export const ANALYSIS_VERSION = 6;
/** modal/analysis.py's OVERVIEW_CURVE. */
export const OVERVIEW_CURVE = 0.75;

/** On the job record: whether analysis.json is there yet. A job from before
 *  analysis has none, and is backfilled through POST /api/analyze/<taskId>. */
export type AnalysisStatus = "pending" | "ready" | "error";

export type SongKey = {
  /** Pitch class, C = 0. */
  tonic: number;
  mode: "major" | "minor";
  /** e.g. "B♭ minor". */
  name: string;
  /** e.g. "3A". */
  camelot: string;
  /** The best key's correlation less the runner-up's; near 0 is a toss-up. */
  confidence: number;
};

export const SECTION_LABELS = [
  "start",
  "intro",
  "verse",
  "prechorus",
  "chorus",
  "postchorus",
  "break",
  "instrumental",
  "outro",
  "end",
] as const;
export type SectionLabel = (typeof SECTION_LABELS)[number];

/** A part of the song, from one bar line to another. "start" and "end" are
 *  the silence before and after the music. */
export type Section = { start: number; end: number; label: SectionLabel; bars: number };

export type Analysis = {
  version: number;
  duration: number;
  /** [time, isDownbeat]: four to a bar, empty when no beat was found. */
  beats: [number, boolean][];
  /** Bar lines, from the first to the last before the end. */
  bars: number[];
  bpm: number | null;
  beatsPerBar: number;
  /** How much the low end favours beat 1; under ~0.15 the one may be off. */
  downbeatConfidence: number | null;
  key: SongKey | null;
  loudness: {
    lufs: number;
    peakDb: number;
    /** To -14 LUFS, kept so the peak stays at or under -1 dBFS. */
    gainDb: number;
  } | null;
  /** The song's parts, end to end; empty with no beat grid. Absent from
   *  version 1. */
  sections?: Section[];
  /** Per stem, base64 of one byte per slice of the song: amplitude against
   *  the 99th percentile of all stems' slices (capped at 1), raised to
   *  OVERVIEW_CURVE, times 255. */
  overview: Record<string, string>;
  /** Parts that failed, and why; they're null above. */
  errors?: Record<string, string>;
};

export function isAnalysis(value: unknown): value is Analysis {
  const a = value as Analysis | null;
  return (
    typeof a === "object" &&
    a !== null &&
    typeof a.version === "number" &&
    Array.isArray(a.beats) &&
    Array.isArray(a.bars) &&
    typeof a.overview === "object"
  );
}
