import { env } from "cloudflare:workers";
import { updateJob } from "~/lib/jobs.server";
import { STEMS } from "~/lib/constants";
import { secretMatches } from "~/lib/utils/secret";
import { DEFAULT_MODEL, parseModel, type SeparationModel } from "~/lib/separation-model";
import { SHA256, linkCacheKey, stemCacheKey } from "~/lib/stem-cache";
import type { Provider } from "~/lib/links";
import type { AnalysisStatus } from "~/lib/analysis-schema";

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const STEM_NAMES = new Set(Object.keys(STEMS));
const ANALYSIS_STATUSES = new Set<unknown>(["pending", "ready", "error"]);

export async function POST(request: Request) {
  if (!secretMatches(request.headers.get("x-webhook-secret"), env.WEBHOOK_SECRET)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const {
    task_id,
    status,
    progress,
    stems,
    error,
    user_error,
    retryable,
    title,
    matched_youtube_id,
    matched_title,
    input_sha256,
    stem_gains,
    analysis: analysisField,
  } = (await request.json()) as {
    task_id: string;
    /** Absent from a report about the analysis alone. */
    status?: string;
    progress?: number;
    stems?: Record<string, string>;
    error?: string;
    /** Why it failed, worded for the person, when it was the song and not
     *  the system: a video too long, private or blocked. */
    user_error?: string;
    /** Whether trying the same song again might work, for a user_error. */
    retryable?: boolean;
    /** The fetched song's title, for when the link lookup couldn't give one. */
    title?: string;
    /** For a Spotify or Apple Music song, the YouTube video found for it. */
    matched_youtube_id?: string;
    matched_title?: string;
    /** Hash of the audio the job downloaded, for recognising re-uploads. */
    input_sha256?: string;
    /** What each stem was stored at, which the player undoes. */
    stem_gains?: Record<string, number>;
    /** Whether stems/<task_id>/analysis.json is written yet. */
    analysis?: AnalysisStatus;
  };
  const analysis = ANALYSIS_STATUSES.has(analysisField) ? analysisField : undefined;

  // The analysis finishing, after "ready" or (for an old song) long after.
  if (status === undefined) {
    if (!analysis) return Response.json({ error: "Nothing to update" }, { status: 400 });
    const found = await updateJob<{ analysis?: AnalysisStatus }>(task_id, (job) =>
      job.analysis === analysis ? null : { ...job, analysis },
    );
    return found
      ? Response.json({ ok: true })
      : Response.json({ error: "Task not found" }, { status: 404 });
  }

  const matchedId =
    matched_youtube_id && YOUTUBE_ID.test(matched_youtube_id) ? matched_youtube_id : null;
  const done = status === "ready" || status === "error";
  // Only sane gains for known stems: the player divides by them.
  const stemGains =
    stem_gains &&
    Object.fromEntries(
      Object.entries(stem_gains).filter(
        ([name, gain]) => STEM_NAMES.has(name) && typeof gain === "number" && gain > 0 && gain <= 1,
      ),
    );

  let ignored = false;
  const existing = await updateJob<{
    status: string;
    r2Key?: string;
    createOnly?: boolean;
    title?: string;
    link?: { provider: Provider; id: string };
    model?: SeparationModel;
    analysis?: AnalysisStatus;
  }>(task_id, (job) => {
    // Progress posts can land after the final one; never step back from done.
    ignored = job.status === "ready" || job.status === "error";
    if (ignored) return null;
    return {
      ...job,
      status,
      ...(progress !== undefined && { progress }),
      ...(stems && { stems }),
      ...(error && { error }),
      ...(user_error && { userError: user_error.slice(0, 300) }),
      ...(retryable === true && { retryable: true }),
      ...(title && !job.title && { title: title.slice(0, 200) }),
      ...(matchedId && {
        matchedVideo: { id: matchedId, title: (matched_title ?? "").slice(0, 200) },
      }),
      ...(stemGains && { stemGains }),
      // Its own report can beat "ready" here: never step back from it.
      ...(analysis && !(job.analysis === "ready" || job.analysis === "error") && { analysis }),
      ...(done && { completedAt: Date.now() }),
    };
  });
  if (!existing) {
    return Response.json({ error: "Task not found" }, { status: 404 });
  }
  if (ignored) {
    return Response.json({ ok: true, ignored: true });
  }

  // Filed under the model that made the stems (jobs from before have none:
  // the default), so they're only ever served for that one.
  const model = parseModel(existing.model) ?? DEFAULT_MODEL;
  if (status === "ready" && input_sha256 && SHA256.test(input_sha256)) {
    await env.JOBS.put(stemCacheKey(input_sha256, model), task_id);
    if (existing.createOnly && existing.r2Key?.startsWith(`uploads/${task_id}/`)) {
      await env.AUDIO_BUCKET.put(
        `originals/${input_sha256}.json`,
        JSON.stringify({ key: existing.r2Key }),
        { httpMetadata: { contentType: "application/json" } },
      );
    }
  }
  // The link it came from, and for a matched song the video it was found as,
  // so pasting either again reuses these stems.
  if (status === "ready" && existing.link) {
    const { provider, id } = existing.link;
    await env.JOBS.put(linkCacheKey(provider, id, model), task_id);
  }
  if (status === "ready" && matchedId) {
    await env.JOBS.put(linkCacheKey("youtube", matchedId, model), task_id);
  }

  return Response.json({ ok: true });
}
