import { env } from "cloudflare:workers";
import { getJob, updateJob } from "~/lib/jobs.server";
import { ANALYSIS_VERSION } from "~/lib/analysis-schema";
import { CACHE_MAX_AGE_MS } from "~/lib/stem-cache";
import { analysisKey, analysisUrl, type FinishedJob } from "~/lib/stems.server";

/** A pending backfill this old is taken to have been lost, and asked again. */
const RETRY_AFTER_MS = 2 * 60_000;
/** Backfills one address may ask for in an hour: each is a few CPU seconds. */
const BACKFILLS_PER_HOUR = 30;

type Job = FinishedJob & {
  createdAt: number;
  completedAt?: number;
  analysisRequestedAt?: number;
  /** When an analysis from an older version was last asked to be redone. */
  analysisUpgradeAt?: number;
};

/** The version of the stored analysis.json, or null if it can't be read. */
async function storedVersion(taskId: string): Promise<number | null> {
  const file = await env.AUDIO_BUCKET.get(analysisKey(taskId));
  if (!file) return null;
  const data = (await file.json().catch(() => null)) as { version?: unknown } | null;
  return typeof data?.version === "number" ? data.version : null;
}

/** The analysis of a song split before there was one, made from its stored
 *  stems on Modal. Answers where analysis.json will be; the browser reads it
 *  from there once it's written. */
export async function POST(request: Request, ctx: RouteContext<"/api/analyze/[taskId]">) {
  const { taskId } = await ctx.params;
  const job = await getJob<Job>(taskId);
  if (!job || job.status !== "ready" || !job.stems) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  // Not for stems about to expire: analysis.json would outlive them.
  if (!(Date.now() - job.createdAt < CACHE_MAX_AGE_MS)) {
    return Response.json({ error: "Too old to analyse" }, { status: 410 });
  }
  // ?upgrade=1: a song analysed at an older version is analysed again. Its
  // status stays "ready" throughout, so a failure leaves the old file.
  const upgrade = new URL(request.url).searchParams.get("upgrade") === "1";
  if (upgrade && job.analysis === "ready") {
    const version = await storedVersion(taskId);
    if (version !== null && version < ANALYSIS_VERSION) return requestUpgrade(request, taskId, job);
  }
  if (job.analysis === "ready" || job.analysis === "error") {
    return Response.json({
      analysis: job.analysis,
      url: job.analysis === "ready" ? await analysisUrl(taskId) : null,
    });
  }

  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  const rateKey = `rl:analyze:${ip}:${Math.floor(Date.now() / 3_600_000)}`;
  const used = Number((await env.JOBS.get(rateKey)) ?? 0);
  if (used >= BACKFILLS_PER_HOUR) {
    return Response.json({ error: "Too many requests" }, { status: 429 });
  }

  // The job record is the lock: of two people opening the same old song at
  // once, one asks Modal and the other waits on what it writes.
  const now = Date.now();
  let asked = false;
  await updateJob<Job>(taskId, (current) => {
    const pending =
      current.analysis === "pending" &&
      now - (current.analysisRequestedAt ?? current.completedAt ?? 0) < RETRY_AFTER_MS;
    if (current.analysis === "ready" || current.analysis === "error" || pending) return null;
    asked = true;
    return { ...current, analysis: "pending", analysisRequestedAt: now };
  });

  if (asked) {
    await env.JOBS.put(rateKey, String(used + 1), { expirationTtl: 3600 });
    const origin = import.meta.env.VITE_WEBHOOK_ORIGIN || new URL(request.url).origin;
    const res = await fetch(new URL("analyze", `${env.MODAL_ENDPOINT}/`), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.WEBHOOK_SECRET}`,
      },
      body: JSON.stringify({
        task_id: taskId,
        webhook_url: `${origin}/api/webhook`,
        gains: job.stemGains ?? {},
      }),
    }).catch((err: unknown) => err as Error);
    if (res instanceof Error || !res.ok) {
      const reason = res instanceof Error ? res.message : `${res.status}`;
      console.error(`Modal refused analysis of ${taskId}: ${reason}`);
      // Free the lock, so the next visit asks again.
      await updateJob<Job>(taskId, (current) =>
        current.analysisRequestedAt === now
          ? { ...current, analysis: undefined, analysisRequestedAt: undefined }
          : null,
      );
      return Response.json({ error: "Analysis failed to start" }, { status: 502 });
    }
  }
  return Response.json({ analysis: "pending", url: await analysisUrl(taskId) });
}

/** Asks Modal to analyse a song again at the current version, once per
 *  RETRY_AFTER_MS however many people open it, within the same hourly limit
 *  as backfills. */
async function requestUpgrade(request: Request, taskId: string, job: Job) {
  const url = await analysisUrl(taskId);
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  const rateKey = `rl:analyze:${ip}:${Math.floor(Date.now() / 3_600_000)}`;
  const used = Number((await env.JOBS.get(rateKey)) ?? 0);
  if (used >= BACKFILLS_PER_HOUR) return Response.json({ analysis: "ready", url: null });

  const now = Date.now();
  let asked = false;
  await updateJob<Job>(taskId, (current) => {
    if (now - (current.analysisUpgradeAt ?? 0) < RETRY_AFTER_MS) return null;
    asked = true;
    return { ...current, analysisUpgradeAt: now };
  });
  if (asked) {
    await env.JOBS.put(rateKey, String(used + 1), { expirationTtl: 3600 });
    const origin = import.meta.env.VITE_WEBHOOK_ORIGIN || new URL(request.url).origin;
    const res = await fetch(new URL("analyze", `${env.MODAL_ENDPOINT}/`), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.WEBHOOK_SECRET}`,
      },
      body: JSON.stringify({
        task_id: taskId,
        webhook_url: `${origin}/api/webhook`,
        gains: job.stemGains ?? {},
        upgrade: true,
      }),
    }).catch((err: unknown) => err as Error);
    if (res instanceof Error || !res.ok) {
      const reason = res instanceof Error ? res.message : `${res.status}`;
      console.error(`Modal refused re-analysis of ${taskId}: ${reason}`);
      await updateJob<Job>(taskId, (current) =>
        current.analysisUpgradeAt === now ? { ...current, analysisUpgradeAt: undefined } : null,
      );
      return Response.json({ analysis: "ready", url: null });
    }
  }
  return Response.json({ analysis: "pending", url });
}
