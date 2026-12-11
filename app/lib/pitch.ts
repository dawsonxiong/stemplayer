import type { SongKey } from "./analysis-schema";
import { keyId, parseKeyId, type Key } from "./key";
import { usePlayerStore } from "./store";

/** Semitones either way. */
export const TRANSPOSE_RANGE = 6;

/** - and =, or the Key row's buttons. The audio follows the store
 *  (usePitch). */
export function setTranspose(semitones: number) {
  const n = Math.max(-TRANSPOSE_RANGE, Math.min(TRANSPOSE_RANGE, Math.round(semitones)));
  usePlayerStore.getState().setTranspose(n);
}

export function stepTranspose(direction: -1 | 1) {
  setTranspose(usePlayerStore.getState().transpose + direction);
}

/** K: speed changes keep the pitch, or move it like a turntable. */
export function toggleKeepPitch() {
  const store = usePlayerStore.getState();
  store.setKeepPitch(!store.keepPitch);
}

const overrideKey = (taskId: string) => `stemplayer:key:${taskId}`;

/** The song's key: picked by hand, or as analysed. */
export function songKey(analysisKey: SongKey | null | undefined, override: Key | null): Key | null {
  return override ?? (analysisKey ? { tonic: analysisKey.tonic, mode: analysisKey.mode } : null);
}

/** A key picked by hand for a song, kept for it in this browser; null goes
 *  back to the analysed one. */
export function setKeyOverride(taskId: string | null, key: Key | null) {
  usePlayerStore.getState().setKeyOverride(key);
  if (!taskId) return;
  try {
    if (key) localStorage.setItem(overrideKey(taskId), keyId(key));
    else localStorage.removeItem(overrideKey(taskId));
  } catch {
    // Private mode: it lasts as long as the song is open.
  }
}

export function storedKeyOverride(taskId: string): Key | null {
  try {
    return parseKeyId(localStorage.getItem(overrideKey(taskId)) ?? "");
  } catch {
    return null;
  }
}
