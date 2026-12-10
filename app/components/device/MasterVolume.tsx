import { useCallback } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { usePlayerStore } from "~/lib/store";
import { ControlRow, SliderRow } from "~/components/ui/ControlRow";
import { Segmented } from "~/components/ui/Segmented";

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
