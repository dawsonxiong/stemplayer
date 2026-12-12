import type { AudioEngine } from "~/lib/audio/engine";
import { hasChanges, resetAll } from "~/lib/reset";
import { usePlayerStore } from "~/lib/store";

/** Undoes every change to how the song plays, in one press. */
export function ResetEverything({ audioEngine }: { audioEngine: AudioEngine | null }) {
  const changed = usePlayerStore(hasChanges);
  return (
    <button
      type="button"
      className="btn-secondary"
      onClick={() => resetAll(audioEngine)}
      disabled={!changed}
      title="Every stem at full, effects off, 1× speed, the song's key, no loop"
    >
      Reset everything
    </button>
  );
}
