import { MATCHED_PROVIDERS } from "~/lib/links";
import { usePlayerStore, type Source, type Stage } from "~/lib/store";

/** `label` reads as under way, `done` as finished. `estimate` is a rough
 *  time, shown while the step is still to come or running, so a long wait
 *  doesn't read as a stall. */
type Step = { id: Stage; label: string; done: string; estimate: string };

// Approximate durations for a four-minute song (docs/handoff.md).
// These overlap. The playback buffer can fill before separation finishes.
const ESTIMATE = {
  upload: "~5\u00a0s",
  start: "~5\u00a0s",
  separate: "~5\u00a0s",
  cleaner: "~8\u00a0s",
  load: "~1\u00a0s",
  lookup: "~1\u00a0s",
  fetch: "~5\u00a0s",
};

const UPLOAD_STEPS: Step[] = [
  { id: "upload", label: "Uploading", done: "Uploaded", estimate: ESTIMATE.upload },
  { id: "start", label: "Starting GPU", done: "GPU started", estimate: ESTIMATE.start },
  {
    id: "separate",
    label: "Separating stems",
    done: "Stems separated",
    estimate: ESTIMATE.separate,
  },
  { id: "load", label: "Loading stems", done: "Stems loaded", estimate: ESTIMATE.load },
];

/** A link has nothing to upload. It's looked up first, which checks the song
 *  exists and gets its title, then the GPU job fetches it once it's running,
 *  finding Spotify and Apple Music songs on YouTube first. */
function stepsFor(source: Source, reused: boolean): Step[] {
  if (reused) return reusedSteps(source);
  if (source === "file") return UPLOAD_STEPS;
  const matched = MATCHED_PROVIDERS.includes(source);
  // Everything but the upload is shared with a file's steps.
  const [, start, separate, load] = UPLOAD_STEPS;
  return [
    { id: "lookup", label: "Getting song", done: "Song found", estimate: ESTIMATE.lookup },
    start,
    {
      id: "fetch",
      label: matched ? "Finding on YouTube" : "Downloading audio",
      done: matched ? "Found on YouTube" : "Audio downloaded",
      estimate: ESTIMATE.fetch,
    },
    separate,
    load,
  ];
}

/** A song split before (by anyone, with the same model) has its stems
 *  already, so there's no GPU run: it's recognised, then loaded. */
function reusedSteps(source: Source): Step[] {
  const load = UPLOAD_STEPS[3];
  return [
    source === "file"
      ? { id: "upload", label: "Reading song", done: "Song recognised", estimate: "" }
      : { id: "lookup", label: "Getting song", done: "Song found", estimate: "" },
    { ...load, estimate: "" },
  ];
}

type StepState = "done" | "active" | "failed" | "pending";

const LED_CLASS: Record<StepState, string> = {
  done: "bg-led-cyan",
  active: "bg-led-magenta",
  failed: "bg-magenta-ink",
  pending: "bg-well",
};

const LABEL_CLASS: Record<StepState, string> = {
  done: "text-ink",
  active: "text-ink",
  failed: "text-magenta-ink",
  // Muted, not faded: still 5:1 against the page.
  pending: "text-ink-muted",
};

/** The four stages a song goes through, each lit like one of the device's
 *  LEDs as it finishes. Stays up on failure to show which stage broke. */
export function ProcessingSteps() {
  const status = usePlayerStore((s) => s.status);
  const stage = usePlayerStore((s) => s.stage);
  const progress = usePlayerStore((s) => s.processingProgress);
  const source = usePlayerStore((s) => s.source);

  const cleaner = usePlayerStore((s) => s.cleanerSplit);
  const reused = usePlayerStore((s) => s.reused);
  const warming = usePlayerStore((s) => s.warming);
  const startingLive = usePlayerStore((s) => s.startingLive);

  const failed = status === "error";
  if (!stage || (status !== "uploading" && status !== "processing" && !failed)) return null;

  const steps = stepsFor(source ?? "file", reused).map((step) => {
    if (step.id === "separate" && cleaner) return { ...step, estimate: ESTIMATE.cleaner };
    if (step.id === "load" && startingLive && !failed)
      return { ...step, label: "Starting playback", estimate: "" };
    return step;
  });
  const concurrent = (step: Step) =>
    !failed &&
    ((step.id === "start" && warming && (stage === "upload" || stage === "lookup")) ||
      (step.id === "load" && startingLive && stage === "separate"));
  const current = steps.findIndex((s) => s.id === stage);

  return (
    <div className="animate-enter w-full">
      <p aria-live="polite" className="sr-only">
        {failed
          ? `${steps[current]?.label} failed`
          : steps
              .filter((step) => step.id === stage || concurrent(step))
              .map((step) => step.label)
              .join(", ")}
      </p>
      <ol aria-label="Progress" className="flex w-full flex-col">
        {steps.map((step, i) => {
          const state: StepState =
            i < current
              ? "done"
              : i > current && !concurrent(step)
                ? "pending"
                : failed
                  ? "failed"
                  : "active";
          // Done steps need nothing; the upload counts up its own progress,
          // unless the song was split before and nothing is uploading.
          // After a failure the rest won't run, so they get no estimate.
          const detail =
            state === "failed"
              ? "Failed"
              : state === "done" || failed
                ? null
                : state === "active" && step.id === "upload" && !reused
                  ? `${Math.round(progress)}%`
                  : step.estimate;

          return (
            <li
              key={step.id}
              aria-current={i === current && !failed ? "step" : undefined}
              data-state={state}
              className="relative flex items-center gap-3 py-1.5"
            >
              {/* The rail joining this LED to the next one. */}
              {i < steps.length - 1 && (
                <span
                  aria-hidden="true"
                  className="absolute top-[calc(50%+6px)] left-[4px] h-[calc(100%-12px)] w-px bg-well"
                >
                  {/* Fills top to bottom once this stage is done. */}
                  <span
                    className="absolute inset-0 origin-top bg-ink transition-transform duration-300 ease-out motion-reduce:transition-none"
                    style={{ transform: `scaleY(${i < current ? 1 : 0})` }}
                  />
                </span>
              )}
              <span
                aria-hidden="true"
                className={`relative h-[9px] w-[9px] shrink-0 rounded-full transition-colors duration-300 ease-out motion-reduce:transition-none ${LED_CLASS[state]} ${state === "active" ? "animate-pulse" : ""}`}
              />
              <span
                className={`text-body transition-[color,opacity] duration-300 ease-out motion-reduce:transition-none ${LABEL_CLASS[state]}`}
              >
                {state === "done" ? step.done : step.label}
                {state === "pending" && <span className="sr-only">, waiting</span>}
              </span>
              {detail && (
                <span
                  className={`ml-auto text-caption tabular-nums ${failed ? "text-magenta-ink" : "text-ink-muted"}`}
                >
                  {detail}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
