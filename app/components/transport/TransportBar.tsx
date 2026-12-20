import type { AudioEngine } from "~/lib/audio/engine";
import { usePlayerStore } from "~/lib/store";
import { LoopButton } from "./LoopButton";
import { PlayPauseButton } from "./PlayPauseButton";
import { RecordButton } from "./RecordButton";
import { Scrubber } from "./Scrubber";
import { TimeDisplay } from "./TimeDisplay";

interface TransportBarProps {
  audioEngine: AudioEngine | null;
}

export function TransportBar({ audioEngine }: TransportBarProps) {
  const status = usePlayerStore((s) => s.status);

  if (status !== "ready") return null;

  return (
    <div className="transport-dock">
      <div className="animate-enter mx-auto flex max-w-sm items-center gap-2 rounded-panel border border-line bg-raised px-2 py-1.5 lg:max-w-none">
        <PlayPauseButton audioEngine={audioEngine} />
        <Scrubber audioEngine={audioEngine} />
        <TimeDisplay />
        {/* Each 28px button extends 8px on either side for touch. */}
        <div className="flex shrink-0 items-center pointer-coarse:gap-4">
          <LoopButton audioEngine={audioEngine} />
          <RecordButton audioEngine={audioEngine} />
        </div>
      </div>
    </div>
  );
}
