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
    <div className="animate-enter transport-dock flex items-center lg:w-full gap-2 rounded-panel border border-line bg-raised px-2 py-1.5">
      <PlayPauseButton audioEngine={audioEngine} />
      <Scrubber audioEngine={audioEngine} />
      <TimeDisplay />
      {/* Side by side with no gap: two small icons, not two wide stops.
          Their touch areas overlap a little; each still gets 28 px of its own. */}
      <div className="flex shrink-0 items-center">
        <LoopButton audioEngine={audioEngine} />
        <RecordButton audioEngine={audioEngine} />
      </div>
    </div>
  );
}
