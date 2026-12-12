import { POLL_INTERVAL_MS, POLL_MAX_INTERVAL_MS, POLL_TIMEOUT_MS } from "./constants";
import { DEFAULT_MODEL, type SeparationModel } from "./separation-model";

/** How long to keep asking for stems the server still calls unfinished. Only
 *  a job record from before they moved to R2 can lag the status poll: KV
 *  serves a read from an edge cache for up to a minute. */
const STEMS_RETRY_MS = 60_000;

/** An error whose message is written for the person using the app (a size
 *  limit, the hourly cap) rather than for a developer. Most are about the song
 *  and would only happen again, so trying again is offered only when
 *  `retryable` says it might go differently. */
export class UserFacingError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

/** The task, or its stems, no longer exist: expired, or never finished. */
export class TrackNotFoundError extends Error {}

/** Client errors carry a message meant for the user; server errors do not. */
async function failure(res: Response, fallback: string): Promise<Error> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  // 424: a site the song was looked up on failed, which may pass.
  if (res.status < 500 && body.error) return new UserFacingError(body.error, res.status === 424);
  return new Error(body.error || `${fallback} (${res.status})`);
}

const hashes = new WeakMap<File, Promise<string>>();

/** SHA-256 of the file's bytes, so a song split before is recognised. Worked
 *  out once per file, and started as soon as it's picked (see UploadZone), so
 *  a big WAV's isn't waited for after Split. */
export function hashFile(file: File): Promise<string> {
  let hash = hashes.get(file);
  if (!hash) {
    hash = file.arrayBuffer().then(async (bytes) => {
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    });
    // Picked and never split: nobody else will look at a failure. Forget it,
    // so trying the same file again hashes it again.
    hash.catch(() => hashes.delete(file));
    hashes.set(file, hash);
  }
  return hash;
}

/** Either a fresh task to upload into, or the finished task for the same song. */
export type UploadTicket = { taskId: string; uploadUrl: string } | { taskId: string; cached: true };

export async function requestUploadUrl(
  file: File,
  hash: string | null,
  model: SeparationModel = DEFAULT_MODEL,
) {
  const res = await fetch("/api/upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: file.name,
      contentType: file.type,
      fileSize: file.size,
      hash,
      // Its cache lookup is for this model's stems.
      ...(model !== DEFAULT_MODEL && { model }),
    }),
  });
  if (!res.ok) throw await failure(res, "Upload request failed");
  return res.json() as Promise<UploadTicket>;
}

/** A task for a song link, or the finished task for the same song. Its title
 *  is null when the site wouldn't say; the job fills it in later. */
export type LinkTicket =
  | { taskId: string; title: string | null }
  | { taskId: string; cached: true };

export async function requestLinkTask(url: string, model: SeparationModel = DEFAULT_MODEL) {
  const res = await fetch("/api/link", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(model === DEFAULT_MODEL ? { url } : { url, model }),
  });
  if (!res.ok) throw await failure(res, "Link request failed");
  return res.json() as Promise<LinkTicket>;
}

export async function uploadFileToR2(
  uploadUrl: string,
  file: File,
  onProgress?: (progress: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const xhr = new XMLHttpRequest();

  await new Promise<void>((resolve, reject) => {
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable && onProgress) {
        onProgress((e.loaded / e.total) * 100);
      }
    });
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Upload failed: ${xhr.status}`));
    });
    xhr.addEventListener("error", () => reject(new Error("Upload failed")));
    xhr.addEventListener("abort", () => reject(new Error("Upload cancelled")));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.open("PUT", uploadUrl);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.send(file);
  });
}

/** A song uploading since it was picked, before Split was pressed. */
export type PickedUpload = {
  /** The model its task, or the cached stems it found, are for. */
  model: SeparationModel;
  /** The task it went into, or the finished task for the same song. */
  done: Promise<{ taskId: string; cached: boolean }>;
  /** How far the upload has got, 0–100, and who to tell as it goes on. */
  progress: number;
  onProgress?: (progress: number) => void;
  cancel: () => void;
};

const pickedUploads = new WeakMap<File, PickedUpload>();

/** Uploads a picked song straight away, so that by the time Split is pressed
 *  it's usually in R2 already. Once per file and model: Split picks up the
 *  upload the pick started. A failed one is forgotten, so Split starts it
 *  again, and one for the other model is stopped, since its cache lookup
 *  was for the wrong stems. */
export function uploadPicked(file: File, model: SeparationModel = DEFAULT_MODEL): PickedUpload {
  const existing = pickedUploads.get(file);
  if (existing?.model === model) return existing;
  existing?.cancel();

  const controller = new AbortController();
  const upload: PickedUpload = {
    model,
    progress: 0,
    cancel: () => {
      controller.abort();
      forgetPicked(file);
    },
    done: (async () => {
      // A failed hash only costs the cache hit, never the upload.
      const hash = await hashFile(file).catch(() => null);
      const ticket = await requestUploadUrl(file, hash, model);
      if (!("uploadUrl" in ticket)) return { taskId: ticket.taskId, cached: true };
      await uploadFileToR2(
        ticket.uploadUrl,
        file,
        (progress) => {
          upload.progress = progress;
          upload.onProgress?.(progress);
        },
        controller.signal,
      );
      return { taskId: ticket.taskId, cached: false };
    })(),
  };
  upload.done.catch(() => pickedUploads.get(file) === upload && forgetPicked(file));
  pickedUploads.set(file, upload);
  return upload;
}

/** Drops a file's upload, so the next uploadPicked starts a new one: after
 *  Split has taken its task (a retry needs a task of its own) or a failure. */
export function forgetPicked(file: File): void {
  pickedUploads.delete(file);
}

/** Starts the GPU job, separating with `model`. With `live`, asks for the
 *  stems to stream as they encode; the answer says whether they will. */
export async function triggerSeparation(
  taskId: string,
  { live = false, model = DEFAULT_MODEL }: { live?: boolean; model?: SeparationModel } = {},
) {
  const res = await fetch("/api/separate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ taskId, ...(live && { live }), model }),
  });
  if (!res.ok) throw await failure(res, "Failed to start separation");
  return res.json() as Promise<{ status: string; live?: boolean }>;
}

/** What loading a finished job's stems takes, from /api/stems or from the
 *  status poll that saw it finish. */
export type StemsToLoad = {
  stems: Record<string, string>;
  title: string;
  createdAt: number | null;
  /** For a Spotify or Apple Music song, the YouTube video it was found as. */
  matchedVideo: { id: string; title: string } | null;
  /** What each stem was stored at; missing means 1. */
  gains?: Record<string, number>;
};

interface JobStatus {
  status: "uploaded" | "processing" | "ready" | "error";
  /** With "ready": the stems to load, so there's no second request. */
  load?: StemsToLoad;
  progress?: number;
  error?: string;
  userError?: string;
  retryable?: boolean;
}

export async function pollStatus(
  taskId: string,
  onProgress?: (progress: number) => void,
): Promise<JobStatus> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let since = "";
  let failures = 0;

  while (Date.now() < deadline) {
    // The Worker holds this until the job moves on from `since`, so a change
    // arrives as it happens rather than at the next poll.
    const asked = Date.now();
    const res = await fetch(
      `/api/status/${taskId}${since ? `?since=${encodeURIComponent(since)}` : ""}`,
    ).catch(() => null);
    // Job records are strongly consistent, so a 404 is gone for good.
    if (res?.status === 404) throw new TrackNotFoundError("Task not found");
    // One failed check (a dropped connection, a storage hiccup) shouldn't
    // end a run that's going fine; several in a row should.
    if (!res?.ok) {
      if (++failures >= 3) throw new Error(`Status check failed (${res?.status ?? "network"})`);
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      continue;
    }
    failures = 0;
    const data = (await res.json()) as JobStatus;

    if (data.status === "ready") return data;
    if (data.status === "error") {
      if (data.userError) throw new UserFacingError(data.userError, data.retryable === true);
      throw new Error(data.error || "Separation failed");
    }
    if (typeof data.progress === "number") onProgress?.(data.progress);

    const state = `${data.status}:${data.progress ?? ""}`;
    // A Worker that answered at once with nothing new didn't wait (one from
    // before it could): fall back to polling rather than spin.
    if (state === since && Date.now() - asked < POLL_INTERVAL_MS) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    }
    since = state;
  }

  throw new UserFacingError("Separating took too long. Try a shorter song.");
}

export async function fetchStemUrls(taskId: string) {
  let res = await fetch(`/api/stems/${taskId}`);
  // 409: this read is behind the status poll that just saw "ready", which
  // only a job record still in KV can be. Give it as long as KV caches a read.
  const deadline = Date.now() + STEMS_RETRY_MS;
  let interval = POLL_INTERVAL_MS;
  while (res.status === 409 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    interval = Math.min(interval * 1.25, POLL_MAX_INTERVAL_MS);
    res = await fetch(`/api/stems/${taskId}`);
  }
  if (res.status === 404) throw new TrackNotFoundError("Stems not found");
  if (!res.ok) throw new Error(`Failed to fetch stem URLs (${res.status})`);
  return res.json() as Promise<StemsToLoad>;
}

const WARM_EVERY_MS = 45_000;
// Per model: ticking the cleaner mode readies its RoFormer even just after a
// default warm-up.
const lastWarm = new Map<SeparationModel, number>();
let lastYouTubeWarm = 0;

/** Starts a GPU for a song that's been picked but not yet split, so it's up
 *  sooner. Every 45 s at most, as the Modal API does: a link field calls this
 *  as it's typed, and a container stays up a minute after it's warmed.
 *  With `youtube`, a song that downloads from YouTube (a YouTube, Spotify or
 *  Apple Music link) also starts the downloaders that stand in when YouTube
 *  refuses the first. */
export function warmGpu({
  youtube = false,
  model = DEFAULT_MODEL,
}: { youtube?: boolean; model?: SeparationModel } = {}): void {
  const now = Date.now();
  const gpu = now - (lastWarm.get(model) ?? 0) >= WARM_EVERY_MS;
  const standIns = youtube && now - lastYouTubeWarm >= WARM_EVERY_MS;
  if (!gpu && !standIns) return;
  if (gpu) lastWarm.set(model, now);
  if (standIns) lastYouTubeWarm = now;
  const params = new URLSearchParams();
  if (standIns) params.set("youtube", "1");
  if (model !== DEFAULT_MODEL) params.set("model", model);
  const query = params.toString() ? `?${params}` : "";
  void fetch(`/api/warm${query}`, { method: "POST" }).catch(() => {});
}
