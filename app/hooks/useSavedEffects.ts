import { useEffect } from "react";
import { FX_NAMES, NO_FX, clampStep, type FxName, type FxSteps } from "~/lib/audio/dsp/steps";
import { STEMS, type StemName } from "~/lib/constants";
import { usePlayerStore } from "~/lib/store";

const KEY = "stemplayer:effects";
const STEM_NAMES = Object.keys(STEMS) as StemName[];

interface Saved {
  fx: Record<StemName, FxSteps>;
  fxTarget: FxName;
}

/** Each stem's effect steps from storage, checked step by step, so a bad or
 *  old entry can't play anything out of range. */
export function readSavedEffects(raw: string | null): Saved | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Saved>;
    const fx = {} as Record<StemName, FxSteps>;
    for (const stem of STEM_NAMES) {
      const steps = { ...NO_FX };
      for (const name of FX_NAMES) {
        const n = Number(parsed.fx?.[stem]?.[name]);
        steps[name] = Number.isFinite(n) ? clampStep(name, Math.round(n)) : 0;
      }
      fx[stem] = steps;
    }
    const fxTarget = FX_NAMES.includes(parsed.fxTarget as FxName)
      ? (parsed.fxTarget as FxName)
      : "filter";
    return { fx, fxTarget };
  } catch {
    return null;
  }
}

/** The effect steps set on the grooves, and the effect picked, are kept
 *  between visits. They play only once effects mode is on, as always. */
export function useSavedEffects() {
  useEffect(() => {
    const saved = readSavedEffects(localStorage.getItem(KEY));
    if (saved) usePlayerStore.setState(saved);
    return usePlayerStore.subscribe((s, prev) => {
      if (s.fx === prev.fx && s.fxTarget === prev.fxTarget) return;
      localStorage.setItem(KEY, JSON.stringify({ fx: s.fx, fxTarget: s.fxTarget }));
    });
  }, []);
}
