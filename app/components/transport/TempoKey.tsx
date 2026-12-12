import { NOTE_NAMES } from "~/lib/key";
import { songKey } from "~/lib/pitch";
import { usePlayerStore } from "~/lib/store";

/** " · 120 BPM · A minor" after the song's length, once its analysis has
 *  arrived. The key is the one picked by hand, if any. */
export function TempoKey() {
  const bpm = usePlayerStore((s) => s.analysis?.bpm);
  const analysisKey = usePlayerStore((s) => s.analysis?.key);
  const override = usePlayerStore((s) => s.keyOverride);
  const key = songKey(analysisKey, override);
  if (!bpm) return null;
  return (
    <>
      {` · ${Math.round(bpm)} BPM`}
      {key && ` · ${NOTE_NAMES[key.tonic]} ${key.mode}`}
    </>
  );
}
