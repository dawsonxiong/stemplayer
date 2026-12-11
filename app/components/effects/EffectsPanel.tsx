import { useId } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { usePlayerStore } from "~/lib/store";
import { STEMS, type StemName } from "~/lib/constants";
import { clearFx, selectFx, toggleEffects } from "~/lib/effects";
import { FX_LABELS, FX_NAMES, FX_RANGE, SYNCED_FX, hasFx, isBipolar } from "~/lib/audio/dsp/steps";
import { Segmented } from "~/components/ui/Segmented";

interface EffectsPanelProps {
  audioEngine: AudioEngine | null;
}

const STEM_NAMES = Object.keys(STEMS) as StemName[];

/** Keys that pick each effect, in order: Q W R T Y U (E is effects mode). */
export const FX_KEYS = ["q", "w", "r", "t", "y", "u"] as const;

/** Effects mode: the grooves set each stem's step of the effect picked here,
 *  as on the device. The panel picks the effect, reads out every stem's
 *  step, and clears them all. */
export function EffectsPanel({ audioEngine }: EffectsPanelProps) {
  const effectsMode = usePlayerStore((s) => s.effectsMode);
  const fxTarget = usePlayerStore((s) => s.fxTarget);
  const fx = usePlayerStore((s) => s.fx);
  const status = usePlayerStore((s) => s.status);
  const hasGrid = usePlayerStore((s) => (s.analysis?.beats.length ?? 0) >= 2);
  const panelId = useId();

  if (status !== "ready") return null;

  const active = STEM_NAMES.filter((stem) => hasFx(fx[stem])).length;
  const bipolar = isBipolar(fxTarget);
  const name = FX_LABELS[fxTarget].toLowerCase();
  const signed = (n: number) => (n > 0 && bipolar ? `+${n}` : n === 0 ? "off" : String(n));
  const onlyReverb = audioEngine ? !audioEngine.fxSupported : false;

  return (
    // A plain section under a hairline rather than a box of its own: the
    // transport bar is the column's one panel.
    <div className="panel-in flex w-full flex-col border-t border-line pt-3">
      <button
        type="button"
        onClick={() => toggleEffects(audioEngine)}
        role="switch"
        aria-checked={effectsMode}
        // The controls only exist in effects mode.
        aria-controls={effectsMode ? panelId : undefined}
        className="group flex items-center gap-2.5 py-1.5 text-body text-ink"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <circle cx="5.5" cy="17.5" r="2.5" />
          <circle cx="17.5" cy="5.5" r="2.5" />
          <path d="M8 17.5h8a4 4 0 0 0 0-8H8a4 4 0 0 1 0-8h8" />
        </svg>
        Effects
        {/* Effects set outside effects mode keep playing: say so. */}
        {!effectsMode && active > 0 && (
          <span className="ml-auto text-caption text-ink-muted">
            {active === 1 ? "1 stem" : `${active} stems`}
          </span>
        )}
        <span
          aria-hidden="true"
          className={`${!effectsMode && active > 0 ? "" : "ml-auto"} flex h-[18px] w-8 items-center rounded-full p-0.5 transition-colors ${effectsMode ? "bg-ink" : "bg-well group-hover:bg-line-strong"}`}
        >
          <span
            className={`size-3.5 rounded-full bg-page transition-transform duration-200 ${effectsMode ? "translate-x-3.5" : ""}`}
          />
        </span>
      </button>

      {effectsMode && (
        <div id={panelId} className="flex flex-col gap-3 pt-2">
          <Segmented
            label="Effect"
            options={FX_NAMES}
            value={fxTarget}
            format={(fxName) => FX_LABELS[fxName]}
            onChange={selectFx}
          />
          <p className="text-caption text-ink-muted">
            Drag a groove to set its stem&rsquo;s {name}
            {bipolar
              ? `, ${FX_RANGE[fxTarget].min} to +${FX_RANGE[fxTarget].max}: the middle is off.`
              : `, 1 to ${FX_RANGE[fxTarget].max}: the hub is off.`}
            {SYNCED_FX.includes(fxTarget) && !hasGrid && " No beat grid yet, so it keeps 120 BPM."}
            {onlyReverb && fxTarget !== "reverb" && " This browser plays only the reverb."}
          </p>
          <dl aria-label={`Each stem's ${name}`} className="grid grid-cols-4 gap-2">
            {STEM_NAMES.map((stem) => (
              <div key={stem} className="flex flex-col items-center gap-0.5">
                <dt className="text-micro text-ink-muted uppercase">{STEMS[stem].label}</dt>
                <dd
                  className={`text-caption tabular-nums ${fx[stem][fxTarget] === 0 ? "text-ink-muted" : "text-ink"}`}
                >
                  {signed(fx[stem][fxTarget])}
                </dd>
              </div>
            ))}
          </dl>
          <button
            type="button"
            className="btn-secondary self-start"
            onClick={() => clearFx(audioEngine)}
            disabled={active === 0}
          >
            Clear all
          </button>
        </div>
      )}
    </div>
  );
}
