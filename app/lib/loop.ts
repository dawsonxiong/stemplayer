import type { AudioEngine } from "./audio/engine";
import {
  DEFAULT_LOOP_BEATS,
  beatAt,
  beatTimes,
  doubleLoop,
  halveLoop,
  loopAround,
  resizeLoop as resized,
  timeAt,
  type BeatLoop,
} from "./beats";
import { usePlayerStore } from "./store";

const MIN_LOOP_SECONDS = 0.25;

export function clearLoop(audioEngine: AudioEngine | null) {
  const store = usePlayerStore.getState();
  store.setLoop({ start: null, end: null });
  store.setBeatLoop(null);
  audioEngine?.setLoop(null, null);
}

/** A loop by hand: one press sets the in point, the next sets the out point,
 *  the third clears. Shift+L, or L for a song with no beat grid. */
export function cycleLoop(audioEngine: AudioEngine | null) {
  if (!audioEngine) return;
  const { loop, setLoop, setBeatLoop } = usePlayerStore.getState();
  // What was heard when the key went down, not what the player has read ahead.
  const now = audioEngine.heardTime;

  if (loop.start === null) {
    setLoop({ start: now, end: null });
    setBeatLoop(null);
    audioEngine.setLoopIn(now);
  } else if (loop.end === null && now - loop.start >= MIN_LOOP_SECONDS) {
    setLoop({ end: now });
    audioEngine.setLoop(loop.start, now);
    audioEngine.seek(loop.start);
  } else {
    clearLoop(audioEngine);
  }
}

/** Plays `loop` on the song's grid. Playback stays where it is if it's in
 *  the loop; otherwise it moves in by whole loops, keeping time. */
function playBeatLoop(audioEngine: AudioEngine, beats: Float64Array, loop: BeatLoop) {
  const store = usePlayerStore.getState();
  const start = timeAt(beats, loop.from);
  const end = Math.min(timeAt(beats, loop.from + loop.length), audioEngine.duration || Infinity);
  if (end - start < 0.05) return;
  store.setLoop({ start, end });
  store.setBeatLoop(loop);
  audioEngine.setLoopIn(start);
  audioEngine.setLoop(start, end);
  // The player reads ahead of what's heard, so after halving it can already
  // be past the new end.
  const at = audioEngine.currentTime;
  if (at < start || at >= end) {
    const length = end - start;
    audioEngine.seek(start + ((((at - start) % length) + length) % length));
  }
}

/** A loop from beat `from`, `length` beats long: a section's. */
export function loopBeats(audioEngine: AudioEngine | null, from: number, length: number) {
  if (!audioEngine) return;
  const beats = beatTimes(usePlayerStore.getState().analysis);
  if (beats) playBeatLoop(audioEngine, beats, { from, length });
}

/** L, or a tap on the loop button: a 4-beat loop from the beat just heard,
 *  or clears the loop there is. A loop by hand for a song with no grid. */
export function toggleLoop(audioEngine: AudioEngine | null) {
  if (!audioEngine) return;
  const store = usePlayerStore.getState();
  const beats = beatTimes(store.analysis);
  if (!beats) return cycleLoop(audioEngine);
  if (store.loop.start !== null) return clearLoop(audioEngine);
  const position = beatAt(beats, audioEngine.heardTime);
  playBeatLoop(audioEngine, beats, loopAround(position, DEFAULT_LOOP_BEATS));
}

/** A beat loop `length` beats long: the loop there is, resized, or a new one
 *  from the beat just heard. The Loop row's buttons. */
export function setLoopLength(audioEngine: AudioEngine | null, length: number) {
  if (!audioEngine) return;
  const store = usePlayerStore.getState();
  const beats = beatTimes(store.analysis);
  if (!beats) return;
  const position = beatAt(beats, audioEngine.heardTime);
  const loop = store.beatLoop;
  playBeatLoop(
    audioEngine,
    beats,
    loop ? resized(loop, length, position) : loopAround(position, length),
  );
}

/** , and .: the beat loop half or twice as long.
 *  Halving keeps the half being heard; doubling runs on from the same start. */
export function resizeLoop(audioEngine: AudioEngine | null, change: "halve" | "double") {
  if (!audioEngine) return;
  const store = usePlayerStore.getState();
  const beats = beatTimes(store.analysis);
  const loop = store.beatLoop;
  if (!beats || !loop) return;
  const next =
    change === "halve" ? halveLoop(loop, beatAt(beats, audioEngine.heardTime)) : doubleLoop(loop);
  if (next !== loop) playBeatLoop(audioEngine, beats, next);
}
