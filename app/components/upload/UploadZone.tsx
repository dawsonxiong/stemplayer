import { useCallback, useEffect, useId, useRef, useState } from "react";
import { type PickedUpload, uploadPicked, warmGpu } from "~/lib/api";
import { DEFAULT_MODEL } from "~/lib/separation-model";
import { preferredModel, setCleanerVocals, useCleanerVocals } from "~/lib/separation-pref";
import { usePlayerStore } from "~/lib/store";
import { MAX_FILE_SIZE_MB, MAX_DURATION_MINUTES, ACCEPTED_FORMATS } from "~/lib/constants";
import { COLLECTION_LINK, parseLink, UNSUPPORTED_LINK } from "~/lib/links";

interface UploadZoneProps {
  onFileSelected: (file: File) => void;
  onLinkSubmitted: (url: string) => void;
}

export function UploadZone({ onFileSelected, onLinkSubmitted }: UploadZoneProps) {
  const status = usePlayerStore((s) => s.status);
  const [isDragOver, setIsDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  // A song waits here until Split is pressed: one chosen file, or the link.
  const [file, setFile] = useState<File | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // The latest file picked, so one still being checked when another song is
  // picked doesn't land over it.
  const picked = useRef<File | null>(null);
  // The file uploading since it was picked, until Split takes it. Replaced
  // before then, its upload is stopped.
  const uploading = useRef<{ file: File; upload: PickedUpload } | null>(null);
  const errorId = useId();
  const cleanerHintId = useId();
  const cleaner = useCleanerVocals();

  /** A link replaces a chosen file; there's only ever one song waiting. */
  const stageLink = useCallback((url: string) => {
    picked.current = null;
    setError(null);
    setLink(url);
    if (url.trim()) {
      setFile(null);
      uploading.current?.upload.cancel();
      uploading.current = null;
    }
    // A GPU takes seconds to start: start one while Split is still to press.
    // Not for an album or playlist, which Split turns away.
    const parsed = parseLink(url.trim());
    if (parsed && parsed.kind !== "collection")
      warmGpu({ youtube: parsed.provider !== "soundcloud", model: preferredModel() });
  }, []);

  const split = useCallback(() => {
    if (file) {
      uploading.current = null;
      setFile(null);
      onFileSelected(file);
      return;
    }
    const url = link.trim();
    if (!url) return;
    setError(null);
    const parsed = parseLink(url);
    if (!parsed || parsed.kind === "collection") {
      setError(parsed ? COLLECTION_LINK : UNSUPPORTED_LINK);
      return;
    }
    setLink("");
    onLinkSubmitted(url);
  }, [file, link, onFileSelected, onLinkSubmitted]);

  const stageFile = useCallback(async (chosen: File) => {
    picked.current = chosen;
    setError(null);

    if (
      !ACCEPTED_FORMATS.includes(chosen.type) &&
      !chosen.name.match(/\.(mp3|wav|flac|ogg|aac|m4a)$/i)
    ) {
      setError("That file isn’t a supported format. Choose an MP3, WAV, FLAC, OGG, AAC or M4A.");
      return;
    }

    if (chosen.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
      setError(
        `That file is over ${MAX_FILE_SIZE_MB}MB. Choose a smaller file or a compressed format like MP3.`,
      );
      return;
    }

    try {
      const duration = await getAudioDuration(chosen);
      if (picked.current !== chosen) return;
      if (duration > MAX_DURATION_MINUTES * 60) {
        setError(
          `That song is over ${MAX_DURATION_MINUTES} minutes. Trim it or choose a shorter one.`,
        );
        return;
      }
    } catch {
      // Let the server handle it
    }

    if (picked.current !== chosen) return;
    setFile(chosen);
    setLink("");
    const model = preferredModel();
    warmGpu({ model });
    // Upload now rather than on Split, which then usually finds it done.
    if (uploading.current?.file !== chosen) uploading.current?.upload.cancel();
    uploading.current = { file: chosen, upload: uploadPicked(chosen, model) };
  }, []);

  /** "Cleaner vocals": kept for this browser, and for a song already picked,
   *  its upload starts again for the other model's cache, and a GPU readies
   *  that model. */
  const toggleCleaner = useCallback(
    (on: boolean) => {
      setCleanerVocals(on);
      const model = on ? "roformer" : DEFAULT_MODEL;
      if (file) {
        warmGpu({ model });
        uploading.current = { file, upload: uploadPicked(file, model) };
        return;
      }
      const parsed = parseLink(link.trim());
      if (parsed && parsed.kind !== "collection")
        warmGpu({ youtube: parsed.provider !== "soundcloud", model });
    },
    [file, link],
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const picked = e.target.files?.[0];
      if (picked) stageFile(picked);
      e.target.value = "";
    },
    [stageFile],
  );

  // A failed split offers its own way back here, so the form waits for idle.
  const accepting = status === "idle";

  // The whole window is the drop target, so a song dropped on the device or
  // beside it counts too, not only one dropped on the button.
  useEffect(() => {
    if (!accepting) return;
    // dragenter and dragleave fire for every child crossed; count them so
    // moving over the page doesn't flicker the drop state off.
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;

    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setIsDragOver(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setIsDragOver(false);
    };
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setIsDragOver(false);
      const dropped = e.dataTransfer?.files[0];
      if (dropped) stageFile(dropped);
    };

    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
      setIsDragOver(false);
    };
  }, [accepting, stageFile]);

  // Like a dropped file, a song link pasted anywhere on the page is taken,
  // not only one pasted into the field. Pastes into other fields are theirs.
  useEffect(() => {
    if (!accepting) return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable]")) return;
      const text = e.clipboardData?.getData("text/plain").trim() ?? "";
      if (!parseLink(text)) return;
      e.preventDefault();
      stageLink(text);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [accepting, stageLink]);

  if (!accepting) return null;

  const chooseFile = () => inputRef.current?.click();
  const removeFile = () => {
    setFile(null);
    uploading.current?.upload.cancel();
    uploading.current = null;
  };

  return (
    // Choosing, dropping or pasting only picks the song; Split starts it.
    // One field takes either: a file button at its start, a link in the
    // rest, and once a file is chosen, the file itself.
    <form
      className="flex w-full flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        split();
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.flac,.ogg,.aac,.m4a"
        className="hidden"
        onChange={handleChange}
      />
      <div className="flex w-full items-stretch gap-2">
        <div
          className={`link-field flex min-w-0 flex-1 items-center rounded-full border transition-colors ${isDragOver ? "border-cyan-ink" : "border-line-strong focus-within:border-ink"}`}
        >
          {file ? (
            <>
              <button
                type="button"
                onClick={chooseFile}
                aria-label={`${file.name}. Choose a different song`}
                title="Choose a different song"
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 self-stretch rounded-l-full pr-2 pl-4 text-body text-ink transition-colors hover:text-ink-muted"
              >
                <MusicIcon />
                <span className="truncate">{file.name}</span>
              </button>
              <button
                type="button"
                onClick={removeFile}
                aria-label={`Remove ${file.name}`}
                title="Remove"
                className="mr-1.5 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-raised hover:text-ink"
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </>
          ) : (
            <>
              {/* Ends at a hairline, so the button and the link read as two
                  ways into one field. */}
              <button
                type="button"
                onClick={chooseFile}
                aria-describedby={error ? errorId : undefined}
                className={`flex shrink-0 cursor-pointer items-center gap-2 self-stretch rounded-l-full border-r border-line pr-3.5 pl-4 text-body transition-colors hover:bg-raised ${isDragOver ? "text-cyan-ink" : "text-ink"}`}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                File
              </button>
              <input
                type="text"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                value={link}
                onChange={(e) => stageLink(e.target.value)}
                placeholder={isDragOver ? "Drop to choose it" : "Paste a link"}
                aria-label="Song link from YouTube, SoundCloud, Spotify or Apple Music"
                aria-describedby={error ? errorId : undefined}
                className="min-w-0 flex-1 bg-transparent py-3 pr-4 pl-3.5 text-body text-ink placeholder:text-ink-muted"
              />
            </>
          )}
        </div>
        {/* Outlined until there's a song to split, rather than a faded fill
            that reads as broken. */}
        <button
          type="submit"
          disabled={!file && !link.trim()}
          className="btn-primary shrink-0 cursor-pointer justify-center border border-transparent px-6 disabled:cursor-not-allowed disabled:border-line-strong disabled:bg-transparent disabled:text-ink-muted"
        >
          Split
        </button>
      </div>

      {/* The hint, then the mode, under the field: centred on phones, from
          its start on wide screens, as the field's text is. */}
      <div className="flex flex-col items-center gap-2 px-4 lg:items-start">
        {/* An error takes the hint's place, right under what it's about.
            Each link error names the sites itself, so the hint isn't missed. */}
        {error ? (
          <p
            id={errorId}
            role="alert"
            className="text-center text-caption text-balance text-magenta-ink lg:text-left"
          >
            {error}
          </p>
        ) : (
          <p aria-hidden="true" className="text-center text-caption text-ink-muted lg:text-left">
            <span translate="no" className="whitespace-nowrap">
              YouTube, SoundCloud, Spotify or Apple Music,
            </span>{" "}
            <span className="whitespace-nowrap">up to {MAX_DURATION_MINUTES} minutes.</span>
          </p>
        )}
        {/* Read at Split, so ticking it after picking a song still counts. */}
        <label className="touch-target flex shrink-0 cursor-pointer items-center gap-2 text-caption text-ink-muted transition-colors hover:text-ink">
          <input
            type="checkbox"
            checked={cleaner}
            onChange={(e) => toggleCleaner(e.target.checked)}
            aria-describedby={cleanerHintId}
            className="size-4 cursor-pointer accent-ink"
          />
          Cleaner vocals (slower)
        </label>
        {/* Outside the label, which would read it as part of the name. */}
        <span id={cleanerHintId} className="sr-only">
          Separates the vocals with a second model. They come out clearer, and a song takes a few
          seconds longer.
        </span>
      </div>
    </form>
  );
}

function MusicIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

function getAudioDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    const url = URL.createObjectURL(file);
    audio.src = url;
    audio.addEventListener(
      "loadedmetadata",
      () => {
        URL.revokeObjectURL(url);
        resolve(audio.duration);
      },
      { once: true },
    );
    audio.addEventListener(
      "error",
      () => {
        URL.revokeObjectURL(url);
        reject(new Error("Could not read audio metadata"));
      },
      { once: true },
    );
  });
}
