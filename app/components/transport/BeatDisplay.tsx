import { barBeatAt } from "~/lib/analysis";
import { usePlayerStore } from "~/lib/store";

/** Bar and beat (e.g. "12.3") and the tempo, once the song's beats are known. */
export function BeatDisplay() {
  const analysis = usePlayerStore((s) => s.analysis);
  const currentTime = usePlayerStore((s) => s.currentTime);
  if (!analysis?.bpm) return null;
  const at = barBeatAt(analysis, currentTime);

  return (
    <span
      className="hidden shrink-0 text-caption text-ink-muted tabular-nums sm:inline"
      title={analysis.key ? `${analysis.key.name} · ${analysis.key.camelot}` : undefined}
    >
      {at ? `${at.bar}.${at.beat}` : "–"} · {Math.round(analysis.bpm)} BPM
    </span>
  );
}
