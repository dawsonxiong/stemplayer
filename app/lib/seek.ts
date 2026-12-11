import type { AudioEngine } from "./audio/engine";
import { beatAt, beatTimes, quantisedJump, timeAt } from "./beats";
import { usePlayerStore } from "./store";

function seek(audioEngine: AudioEngine, time: number): number {
  const clamped = Math.max(0, Math.min(audioEngine.duration, time));
  audioEngine.seek(clamped);
  usePlayerStore.getState().setCurrentTime(clamped);
  return clamped;
}

/** A seek from the scrubber. While playing on a beat grid it lands on the
 *  beat nearest `time`, at the same point in the beat as now, so the music
 *  keeps time across the jump. */
export function seekNear(audioEngine: AudioEngine, time: number): number {
  const store = usePlayerStore.getState();
  const beats = beatTimes(store.analysis);
  if (!beats || !store.isPlaying) return seek(audioEngine, time);
  return seek(audioEngine, quantisedJump(beats, audioEngine.currentTime, time));
}

/** Shift+← and Shift+→: a bar back or on, in time. Five seconds without a
 *  grid, as ← and → are. */
export function jumpBar(audioEngine: AudioEngine, direction: -1 | 1): number {
  const { analysis } = usePlayerStore.getState();
  const beats = beatTimes(analysis);
  const at = audioEngine.currentTime;
  if (!beats || !analysis) return seek(audioEngine, at + direction * 5);
  return seek(audioEngine, timeAt(beats, beatAt(beats, at) + direction * analysis.beatsPerBar));
}
