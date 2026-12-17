import { useEffect, useRef, useState } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { MixRecorder } from "~/lib/audio/recorder";
import type { StemName } from "~/lib/constants";
import { EXPORT_RATE, renderMix, renderStems, type ExportSettings } from "~/lib/export/render";
import { encodeWav } from "~/lib/export/wav";
import { zipParts } from "~/lib/export/zip";
import { usePlayerStore } from "~/lib/store";

export type ExportKind = "mix" | "loop" | "stems";

const LABELS: Record<ExportKind, string> = { mix: "mix", loop: "loop", stems: "stems" };
/** Past this, a phone may run out of memory rendering the song. */
const LONG_SECONDS = 6 * 60;

export type SongExport = ReturnType<typeof useSongExport>;

/** Saves the song as it's set to play, rendered faster than real time:
 *  the mix, the loop, or the four stems. The song's menu starts one;
 *  <ExportStatus> shows how it's going. */
export function useSongExport(audioEngine: AudioEngine | null) {
  const [busy, setBusy] = useState<{ kind: ExportKind; progress: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const loop = usePlayerStore((s) => s.loop);
  const hasLoop = loop.start !== null && loop.end !== null && loop.end > loop.start;

  useEffect(() => () => abort.current?.abort(), []);

  async function run(kind: ExportKind) {
    const files = audioEngine?.files;
    if (!audioEngine || !files) {
      setError("The song's files aren't ready yet.");
      return;
    }
    const s = usePlayerStore.getState();
    const settings: ExportSettings = {
      files,
      fx: s.fx,
      volumes: s.volumes,
      isolated: s.isolated,
      speed: s.speed,
      transpose: s.transpose,
      keepPitch: s.keepPitch,
      loudnessDb: audioEngine.loudnessGainDb,
      grid: audioEngine.beatGrid,
    };
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setBusy({ kind, progress: 0 });
    const onProgress = (progress: number) => setBusy({ kind, progress });
    const name = fileName(s.trackTitle);
    try {
      if (kind === "stems") {
        const stems = await renderStems(settings, { signal: controller.signal, onProgress });
        const entries = (Object.entries(stems) as [StemName, Float32Array[]][]).map(
          ([stem, channels]) => ({
            name: `${name} - ${stem}.wav`,
            data: encodeWav(channels, EXPORT_RATE),
          }),
        );
        save(new Blob(zipParts(entries), { type: "application/zip" }), `${name} - stems.zip`);
      } else {
        const set = usePlayerStore.getState().loop;
        const region =
          kind === "loop" && set.start !== null && set.end !== null
            ? { start: set.start, end: set.end }
            : null;
        const mix = await renderMix(settings, region, { signal: controller.signal, onProgress });
        const wav = encodeWav(mix, EXPORT_RATE);
        save(new Blob([wav], { type: "audio/wav" }), `${name} - ${kind}.wav`);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        console.error("Export failed", err);
        setError("Couldn't export the song. Try again, or record it instead.");
      }
    } finally {
      if (abort.current === controller) abort.current = null;
      setBusy(null);
    }
  }

  return {
    run: (kind: ExportKind) => void run(kind),
    cancel: () => abort.current?.abort(),
    dismiss: () => setError(null),
    busy,
    error,
    hasLoop,
  };
}

/** One line under the song's details while it renders, or if it failed. */
export function ExportStatus({ exporter }: { exporter: SongExport }) {
  const duration = usePlayerStore((s) => s.duration);
  const touch = typeof navigator !== "undefined" && navigator.maxTouchPoints > 0;
  const { busy, error } = exporter;
  if (!busy && !error) return null;

  return (
    <p
      aria-live="polite"
      className={`panel-in flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-caption lg:justify-start ${error ? "text-magenta-ink" : "text-ink-muted"}`}
    >
      {busy ? (
        <>
          <span className="tabular-nums">
            Exporting the {LABELS[busy.kind]} · {Math.round(busy.progress * 100)}%
          </span>
          {touch && duration > LONG_SECONDS && (
            <span>A song this long may be too big for a phone.</span>
          )}
          <button
            type="button"
            onClick={exporter.cancel}
            className="touch-target text-ink underline underline-offset-4 hover:text-ink-muted"
          >
            Cancel
          </button>
        </>
      ) : (
        <>
          <span role="alert">{error}</span>
          <button
            type="button"
            onClick={exporter.dismiss}
            className="touch-target text-ink underline underline-offset-4 hover:text-ink-muted"
          >
            Dismiss
          </button>
        </>
      )}
    </p>
  );
}

/** The song's title as a safe file name. */
function fileName(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|]+/g, "-").trim();
  return cleaned || "stem player";
}

function save(blob: Blob, filename: string): void {
  MixRecorder.download(blob, filename);
}
