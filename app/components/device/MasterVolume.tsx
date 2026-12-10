import { useCallback } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { usePlayerStore } from "~/lib/store";
import { ControlRow, SliderRow } from "~/components/ui/ControlRow";
import { Segmented } from "~/components/ui/Segmented";
import { MIX_PRESET_NAMES, applyMixPreset, currentMixPreset } from "~/lib/mix";
import { LOOP_BEATS } from "~/lib/beats";
import { setLoopLength } from "~/lib/loop";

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
