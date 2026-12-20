import { useCallback, useRef } from "react";
import { STEMS, type StemName } from "~/lib/constants";
import { audibleLevels, setPower, setStemIsolated } from "~/lib/mix";
import { setStemLevel } from "~/lib/effects";
import { usePlayerStore } from "~/lib/store";
import { useAnimationFrame } from "~/hooks/useAnimationFrame";
import type { AudioEngine } from "~/lib/audio/engine";
import { DeviceScene } from "./DeviceScene";
import { Slider } from "./Slider";

interface DeviceProps {
  audioEngine: AudioEngine | null;
}

const stemNames = Object.keys(STEMS) as StemName[];

export function Device({ audioEngine }: DeviceProps) {
  const status = usePlayerStore((s) => s.status);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const volumes = usePlayerStore((s) => s.volumes);
  const isolated = usePlayerStore((s) => s.isolated);
  // Each stem's loudness, written in place every frame and read by the 3D
  // scene's own frame loop. Held in a ref, not state: setting state here
  // re-rendered the whole 3D tree 60 times a second while a song played.
  const amplitudes = useRef<Record<StemName, number>>({
    vocals: 0,
    drums: 0,
    bass: 0,
    other: 0,
  }).current;

  useAnimationFrame(
    useCallback(() => {
      if (!audioEngine) return;
      for (const name of stemNames) {
        const data = audioEngine.getAnalyserData(name);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        amplitudes[name] = data.length ? sum / data.length / 255 : 0;
      }
    }, [audioEngine, amplitudes]),
    isPlaying && status === "ready",
  );

  const handleStemVolume = useCallback(
    (stem: StemName, value: number) => setStemLevel(audioEngine, stem, value),
    [audioEngine],
  );

  const handleTogglePlay = useCallback(() => {
    const store = usePlayerStore.getState();
    if (!audioEngine || store.status !== "ready" || !store.isOn) return;
    if (audioEngine.isPlaying) {
      audioEngine.pause();
      store.setPlaying(false);
    } else {
      audioEngine.play();
      store.setPlaying(true);
    }
  }, [audioEngine]);

  const handleVolumeStep = useCallback(
    (delta: number) => {
      const store = usePlayerStore.getState();
      const next = Math.min(1, Math.max(0, store.masterVolume + delta));
      store.setMasterVolume(next);
      audioEngine?.setMasterVolume(next);
    },
    [audioEngine],
  );

  // Holding a groove's rim plays that stem alone until it's let go.
  const handleHoldStem = useCallback(
    (stem: StemName, held: boolean) => setStemIsolated(audioEngine, stem, held),
    [audioEngine],
  );

  const handleTogglePower = useCallback(
    () => setPower(audioEngine, !usePlayerStore.getState().isOn),
    [audioEngine],
  );

  return (
    <div className="flex w-full flex-col items-center gap-8 short-screen:gap-3">
      <DeviceScene
        volumes={audibleLevels(volumes, isolated)}
        amplitudes={amplitudes}
        onStemVolume={handleStemVolume}
        onTogglePlay={handleTogglePlay}
        onVolumeStep={handleVolumeStep}
        onTogglePower={handleTogglePower}
        onHoldStem={handleHoldStem}
      />

      {status === "ready" && (
        <div
          role="group"
          aria-label="Stem levels"
          className="relative z-10 flex w-full max-w-72 justify-between"
        >
          {stemNames.map((name) => (
            <Slider key={name} stemName={name} audioEngine={audioEngine} />
          ))}
        </div>
      )}
    </div>
  );
}
