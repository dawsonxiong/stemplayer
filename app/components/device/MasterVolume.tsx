import { useCallback } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { usePlayerStore } from "~/lib/store";
import { ControlRow, SliderRow } from "~/components/ui/ControlRow";
import { Segmented } from "~/components/ui/Segmented";
import { MIX_PRESET_NAMES, applyMixPreset, currentMixPreset } from "~/lib/mix";
import { LOOP_BEATS } from "~/lib/beats";
import { setLoopLength } from "~/lib/loop";
import { ALL_KEYS, camelot, keyId, parseKeyId, shortName, transposeKey } from "~/lib/key";
import {
  TRANSPOSE_RANGE,
  setKeyOverride,
  songKey,
  stepTranspose,
  toggleKeepPitch,
} from "~/lib/pitch";

interface MasterVolumeProps {
  audioEngine: AudioEngine | null;
}

/** Output level. The device's side rocker steps it too. */
export function MasterVolume({ audioEngine }: MasterVolumeProps) {
  const masterVolume = usePlayerStore((s) => s.masterVolume);

  const handleChange = useCallback(
    (value: number) => {
      usePlayerStore.getState().setMasterVolume(value);
      audioEngine?.setMasterVolume(value);
    },
    [audioEngine],
  );

  return (
    <SliderRow
      label="Volume"
      value={masterVolume}
      min={0}
      max={1}
      format={(v) => `${Math.round(v * 100)}%`}
      onChange={handleChange}
    />
  );
}

const LOUDNESS = ["Match", "As mixed"] as const;

/** Every song at about the same loudness (-14 LUFS, from its analysis), or
 *  as loud as it was mastered. */
export function LoudnessControl() {
  const matchLoudness = usePlayerStore((s) => s.matchLoudness);
  return (
    <ControlRow label="Loudness">
      <Segmented
        label="Loudness"
        options={LOUDNESS}
        value={matchLoudness ? "Match" : "As mixed"}
        onChange={(v) => usePlayerStore.getState().setMatchLoudness(v === "Match")}
      />
    </ControlRow>
  );
}

/** All, Karaoke, Acapella, Rhythm: the stem levels a tap (or 5–8) away.
 *  None is lit once the mix is anything else. */
export function MixPresets({ audioEngine }: MasterVolumeProps) {
  const preset = usePlayerStore((s) => currentMixPreset(s.volumes, s.isolated));
  return (
    <ControlRow label="Mix">
      <Segmented
        label="Mix"
        options={MIX_PRESET_NAMES}
        value={preset}
        onChange={(name) => applyMixPreset(audioEngine, name)}
      />
    </ControlRow>
  );
}

/** A loop of ½ to 32 beats on the song's grid, set or resized from here or
 *  with L , and . — shown once the grid has arrived. */
export function LoopLength({ audioEngine }: MasterVolumeProps) {
  const hasGrid = usePlayerStore((s) => (s.analysis?.beats.length ?? 0) >= 2);
  const length = usePlayerStore((s) => s.beatLoop?.length ?? null);
  if (!hasGrid) return null;
  return (
    <ControlRow label="Loop">
      <Segmented
        label="Loop beats"
        options={LOOP_BEATS}
        value={(length as (typeof LOOP_BEATS)[number] | null) ?? null}
        format={(beats) => (beats === 0.5 ? "½" : String(beats))}
        onChange={(beats) => setLoopLength(audioEngine, beats)}
      />
    </ControlRow>
  );
}

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");

/** Transpose, -6 to +6 semitones, showing where it takes the song's key, and
 *  whether speed changes keep the pitch. Tapping the key picks the song's
 *  key by hand when the analysis got it wrong. */
export function KeyControl() {
  const transpose = usePlayerStore((s) => s.transpose);
  const keepPitch = usePlayerStore((s) => s.keepPitch);
  const analysisKey = usePlayerStore((s) => s.analysis?.key);
  const override = usePlayerStore((s) => s.keyOverride);
  const taskId = usePlayerStore((s) => s.taskId);
  const key = songKey(analysisKey, override);
  const shifted = key && transposeKey(key, transpose);

  let reading: string;
  if (!key) reading = transpose === 0 ? "Original" : `${signed(transpose)} semitones`;
  else if (transpose === 0) reading = `${shortName(key)} · ${camelot(key)}`;
  else
    reading = `${shortName(key)} → ${shortName(shifted!)} · ${camelot(key)} → ${camelot(shifted!)}`;

  return (
    <ControlRow label="Key">
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="btn-icon text-body text-ink-muted"
          onClick={() => stepTranspose(-1)}
          disabled={transpose <= -TRANSPOSE_RANGE}
          aria-label="Down a semitone"
          title="Down a semitone (-)"
        >
          −
        </button>
        <label className="relative min-w-0 flex-1 cursor-pointer text-center text-caption text-ink tabular-nums">
          <span aria-live="polite">{reading}</span>
          {transpose !== 0 && <span className="text-ink-muted"> ({signed(transpose)})</span>}
          {/* Over the reading, unseen: picking the song's key by hand. */}
          <select
            aria-label="The song's key"
            className="absolute inset-0 cursor-pointer opacity-0"
            value={override ? keyId(override) : ""}
            onChange={(e) => setKeyOverride(taskId, parseKeyId(e.target.value))}
          >
            <option value="">
              {analysisKey ? `As analysed (${shortName(analysisKey)})` : "Not known"}
            </option>
            {ALL_KEYS.map((k) => (
              <option key={keyId(k)} value={keyId(k)}>
                {shortName(k)} · {camelot(k)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn-icon text-body text-ink-muted"
          onClick={() => stepTranspose(1)}
          disabled={transpose >= TRANSPOSE_RANGE}
          aria-label="Up a semitone"
          title="Up a semitone (=)"
        >
          +
        </button>
        <button
          type="button"
          onClick={toggleKeepPitch}
          aria-pressed={keepPitch}
          title="Speed changes keep the pitch (K)"
          className={`shrink-0 rounded-full border border-line px-2.5 py-1 text-caption transition-colors ${keepPitch ? "text-ink inset-ring inset-ring-ink" : "text-ink-muted hover:text-ink"}`}
        >
          Keep pitch
        </button>
      </div>
    </ControlRow>
  );
}
