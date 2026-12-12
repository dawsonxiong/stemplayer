import { useCallback, useRef } from "react";
import { useSliderDrag } from "~/hooks/useSliderDrag";
import type { AudioEngine } from "~/lib/audio/engine";
import { LED_PALETTE, STEMS, type StemName } from "~/lib/constants";
import { toggleIsolated } from "~/lib/mix";
import { setFxStep, setStemLevel } from "~/lib/effects";
import { FX_LABELS, FX_RANGE, fxLeds } from "~/lib/audio/dsp/steps";
import { usePlayerStore } from "~/lib/store";

interface SliderProps {
  stemName: StemName;
  audioEngine: AudioEngine | null;
}

const LED_COUNT = LED_PALETTE.length;
const KEY_STEP = 1 / LED_COUNT;

const FX_COLOURS = {
  1: "var(--color-led-cyan)",
  [-1]: "var(--color-led-magenta)",
};

/** A flat copy of one groove: four LEDs that fill from the hub outward, lit in
 *  the same cyan-to-magenta ramp. It is also the keyboard and screen reader
 *  route to the mix, which the 3D canvas cannot offer. In effects mode it
 *  sets and shows the stem's step of the selected effect instead. */
export function Slider({ stemName, audioEngine }: SliderProps) {
  const sliderRef = useRef<HTMLDivElement>(null);
  const volume = usePlayerStore((s) => s.volumes[stemName]);
  const isOn = usePlayerStore((s) => s.isOn);
  const isolated = usePlayerStore((s) => s.isolated);
  const effectsMode = usePlayerStore((s) => s.effectsMode);
  const fxTarget = usePlayerStore((s) => s.fxTarget);
  const fxStep = usePlayerStore((s) => s.fx[stemName][s.fxTarget]);
  const stem = STEMS[stemName];
  const isIsolated = isolated.includes(stemName);
  // Another stem is playing on its own, so this one is silent for now.
  const silenced = isolated.length > 0 && !isIsolated;

  const { handlePointerDown, handlePointerMove, handlePointerUp } = useSliderDrag(
    stemName,
    audioEngine,
    sliderRef,
  );

  const setLevel = useCallback(
    (value: number) => setStemLevel(audioEngine, stemName, value),
    [stemName, audioEngine],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (effectsMode) {
        const { min, max } = FX_RANGE[fxTarget];
        let step: number | null = null;
        if (e.key === "ArrowUp" || e.key === "ArrowRight") step = fxStep + 1;
        if (e.key === "ArrowDown" || e.key === "ArrowLeft") step = fxStep - 1;
        if (e.key === "Home") step = min;
        if (e.key === "End") step = max;
        if (e.key === "0" || e.key === "Delete" || e.key === "Backspace") step = 0;
        if (step === null) return;
        e.preventDefault();
        e.stopPropagation();
        setFxStep(audioEngine, stemName, step);
        return;
      }
      let next: number | null = null;
      if (e.key === "ArrowUp" || e.key === "ArrowRight") next = volume + KEY_STEP;
      if (e.key === "ArrowDown" || e.key === "ArrowLeft") next = volume - KEY_STEP;
      if (e.key === "Home") next = 0;
      if (e.key === "End") next = 1;
      if (next === null) return;
      e.preventDefault();
      // Arrows also seek page-wide; here they belong to the slider.
      e.stopPropagation();
      setLevel(next);
    },
    [volume, setLevel, effectsMode, fxTarget, fxStep, audioEngine, stemName],
  );

  // Off or silenced reads as empty, like the device's dark LEDs. The stored
  // level is kept, so powering on or clearing isolation restores the mix.
  const level = isOn && !silenced ? volume : 0;
  // Same quantising as the shader: whole LEDs, never half-lit.
  const lit = Math.ceil(level * LED_COUNT - 0.0001);
  const leds = effectsMode ? fxLeds(fxTarget, fxStep, LED_COUNT) : null;
  const fxName = FX_LABELS[fxTarget].toLowerCase();
  const signed = (n: number) => (n > 0 && FX_RANGE[fxTarget].min < 0 ? `+${n}` : String(n));

  return (
    <div className="flex flex-col items-center gap-2">
      <div
        ref={sliderRef}
        role="slider"
        tabIndex={isOn ? 0 : -1}
        aria-label={effectsMode ? `${stem.label} ${fxName}` : stem.label}
        aria-orientation="vertical"
        aria-valuemin={effectsMode ? FX_RANGE[fxTarget].min : 0}
        aria-valuemax={effectsMode ? FX_RANGE[fxTarget].max : 100}
        aria-valuenow={effectsMode ? fxStep : Math.round(volume * 100)}
        aria-valuetext={
          effectsMode
            ? fxStep === 0
              ? `${fxName} off`
              : `${fxName} ${signed(fxStep)}`
            : `${Math.round(volume * 100)}%${silenced ? ", silent while another stem plays alone" : ""}`
        }
        aria-disabled={!isOn}
        className="touch-target flex cursor-pointer flex-col-reverse items-center gap-1.5 rounded-full bg-well px-1.5 py-2 select-none"
        style={{
          touchAction: "none",
          pointerEvents: isOn ? "auto" : "none",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
      >
        {LED_PALETTE.map((ramp, i) => {
          // In effects mode an effect that's off lights none.
          const on = effectsMode ? !!leds && isOn && i >= leds.lo && i <= leds.hi : i < lit;
          const colour = leds ? FX_COLOURS[leds.sign] : ramp;
          return (
            <span
              key={ramp}
              aria-hidden="true"
              className="h-3 w-3 rounded-full"
              style={{
                backgroundColor: on ? colour : "var(--color-well)",
                // A visible fall when the power goes off.
                transition: isOn ? "none" : "background-color 300ms ease-out",
              }}
            />
          );
        })}
      </div>

      {/* Tap to play this stem on its own, as holding a groove's rim does on
          the device. Several can play alone together. */}
      <button
        type="button"
        onClick={() => toggleIsolated(audioEngine, stemName)}
        disabled={!isOn}
        aria-pressed={isIsolated}
        aria-label={`Isolate ${stem.label.toLowerCase()}`}
        title={`Isolate ${stem.label.toLowerCase()}`}
        className={`touch-target rounded-full px-2 py-0.5 text-micro uppercase transition-colors ${
          isIsolated
            ? "bg-cyan-ink text-page"
            : level > 0.02
              ? "text-ink hover:bg-well"
              : "text-ink-muted hover:bg-well"
        }`}
      >
        {stem.label}
      </button>
    </div>
  );
}
