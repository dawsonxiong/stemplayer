import { useEffect, useId, useRef, useState } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { MixRecorder } from "~/lib/audio/recorder";
import type { StemName } from "~/lib/constants";
import { EXPORT_RATE, renderMix, renderStems, type ExportSettings } from "~/lib/export/render";
import { encodeWav } from "~/lib/export/wav";
import { zipParts } from "~/lib/export/zip";
import { usePlayerStore } from "~/lib/store";

type Kind = "mix" | "loop" | "stems";

const LABELS: Record<Kind, string> = { mix: "Mix", loop: "Loop", stems: "Stems" };
const TITLES: Record<Kind, string> = {
  mix: "The whole song as you hear it, as a WAV file",
  loop: "One pass of the loop, ready to repeat, as a WAV file",
  stems: "Each stem with its effects, key and speed, as four WAV files in a ZIP",
};
/** Past this, a phone may run out of memory rendering the song. */
const LONG_SECONDS = 6 * 60;

/** Saves the song as it's set to play, rendered faster than real time:
 *  the mix, the loop, or the four stems. */
export function ExportMenu({ audioEngine }: { audioEngine: AudioEngine | null }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<{ kind: Kind; progress: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const panelId = useId();
  const loop = usePlayerStore((s) => s.loop);
  const duration = usePlayerStore((s) => s.duration);
  const hasLoop = loop.start !== null && loop.end !== null && loop.end > loop.start;
  const touch = typeof navigator !== "undefined" && navigator.maxTouchPoints > 0;

  useEffect(() => () => abort.current?.abort(), []);

  async function run(kind: Kind) {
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
        const region = kind === "loop" && hasLoop ? { start: loop.start!, end: loop.end! } : null;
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

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        className="btn-secondary aria-expanded:bg-raised"
        title="Save the song as WAV files"
      >
        Export
      </button>

      {open && (
        <div id={panelId} className="panel-in order-last flex w-full basis-full flex-col gap-2">
          <div role="group" aria-label="Export" className="flex flex-wrap items-center gap-2">
            {(["mix", "loop", "stems"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                className="btn-secondary"
                onClick={() => void run(kind)}
                disabled={busy !== null || (kind === "loop" && !hasLoop)}
                title={kind === "loop" && !hasLoop ? "Set a loop first" : TITLES[kind]}
              >
                {busy?.kind === kind
                  ? `${LABELS[kind]} ${Math.round(busy.progress * 100)}%`
                  : LABELS[kind]}
              </button>
            ))}
            {busy && (
              <button
                type="button"
                className="text-caption text-ink-muted underline"
                onClick={() => abort.current?.abort()}
              >
                Cancel
              </button>
            )}
          </div>
          <p className="text-caption text-ink-muted" aria-live="polite">
            {busy
              ? `Rendering the ${busy.kind}…`
              : touch && duration > LONG_SECONDS
                ? "A song this long may be too big for a phone to export."
                : "WAV files with your effects, key, speed and mix."}
          </p>
          {error && (
            <p role="alert" className="text-caption text-magenta-ink">
              {error}
            </p>
          )}
        </div>
      )}
    </>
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
