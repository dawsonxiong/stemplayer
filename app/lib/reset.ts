import type { AudioEngine } from "./audio/engine";
import { hasFx } from "./audio/dsp/steps";
import { STEMS, type StemName } from "./constants";
import { clearFx, toggleEffects } from "./effects";
import { clearLoop } from "./loop";
import { setSpeed } from "./mix";
import { setTranspose } from "./pitch";
import { usePlayerStore, type PlayerState } from "./store";

const STEM_NAMES = Object.keys(STEMS) as StemName[];

/** Whether the song plays any differently from how it was split. Output
 *  volume, keep pitch and the colourway are settings, not changes. */
export function hasChanges(s: PlayerState): boolean {
  return (
    STEM_NAMES.some((stem) => s.volumes[stem] !== 1 || hasFx(s.fx[stem])) ||
    s.isolated.length > 0 ||
    s.effectsMode ||
    s.speed !== 1 ||
    s.transpose !== 0 ||
    s.loop.start !== null
  );
}

/** Every stem back to full, effects cleared and off, normal speed and key,
 *  no loop. */
export function resetAll(audioEngine: AudioEngine | null) {
  const store = usePlayerStore.getState();
  for (const stem of STEM_NAMES) {
    store.setVolume(stem, 1);
    audioEngine?.setVolume(stem, 1);
  }
  store.setIsolated([]);
  audioEngine?.setIsolated([]);
  clearFx(audioEngine);
  if (usePlayerStore.getState().effectsMode) toggleEffects(audioEngine);
  setSpeed(audioEngine, 1);
  setTranspose(0);
  clearLoop(audioEngine);
}
