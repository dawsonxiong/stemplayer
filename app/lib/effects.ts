import type { AudioEngine } from "./audio/engine";
import { NO_FX, clampStep, hasFx, stepFromLevel, type FxName } from "./audio/dsp/steps";
import { STEMS, type StemName } from "./constants";
import { usePlayerStore } from "./store";

const STEM_NAMES = Object.keys(STEMS) as StemName[];

/** E, or the Effects switch: the grooves set effects, or levels again.
 *  Effects play only while it's on; their steps are kept for next time. */
export function toggleEffects(audioEngine?: AudioEngine | null) {
  usePlayerStore.getState().toggleEffectsMode();
  sendFx(audioEngine ?? null);
}

/** Picks the effect the grooves set, and goes into effects mode for it. */
export function selectFx(fx: FxName, audioEngine?: AudioEngine | null) {
  const store = usePlayerStore.getState();
  store.setFxTarget(fx);
  if (!store.effectsMode) toggleEffects(audioEngine);
}

/** The engine plays the stored steps in effects mode, and none outside it. */
function sendFx(audioEngine: AudioEngine | null) {
  const { effectsMode, fx } = usePlayerStore.getState();
  for (const stem of STEM_NAMES) audioEngine?.setStemFx(stem, effectsMode ? fx[stem] : NO_FX);
}

/** Sets one stem's step of the selected effect. */
export function setFxStep(audioEngine: AudioEngine | null, stem: StemName, step: number) {
  const store = usePlayerStore.getState();
  const fx = store.fxTarget;
  const value = clampStep(fx, step);
  if (store.fx[stem][fx] === value) return;
  const steps = { ...store.fx[stem], [fx]: value };
  store.setStemFx(stem, steps);
  audioEngine?.setStemFx(stem, steps);
  if ("vibrate" in navigator) navigator.vibrate(3);
}

/** A groove or slider moved to `level` (0 hub, 1 rim): the stem's volume,
 *  or in effects mode the selected effect's step. */
export function setStemLevel(audioEngine: AudioEngine | null, stem: StemName, level: number) {
  const store = usePlayerStore.getState();
  if (store.effectsMode) {
    setFxStep(audioEngine, stem, stepFromLevel(store.fxTarget, level));
    return;
  }
  const v = Math.max(0, Math.min(1, level));
  store.setVolume(stem, v);
  audioEngine?.setVolume(stem, v);
}

/** Every stem's effects off. */
export function clearFx(audioEngine: AudioEngine | null) {
  const store = usePlayerStore.getState();
  for (const stem of STEM_NAMES) {
    if (!hasFx(store.fx[stem])) continue;
    store.setStemFx(stem, NO_FX);
    audioEngine?.setStemFx(stem, NO_FX);
  }
}
