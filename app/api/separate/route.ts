import { env } from "cloudflare:workers";
import { getJob, liveEnabled, putJob, updateJob } from "~/lib/jobs.server";
import { generatePresignedUrl } from "~/lib/utils/presigned";
import { allowed } from "~/lib/quota.server";
import { SEPARATIONS_PER_HOUR } from "~/lib/constants";
import type { FetchSpec } from "~/lib/links.server";
import { DEFAULT_MODEL, parseModel, type SeparationModel } from "~/lib/separation-model";

export async function POST(request: Request) {
  const body = (await request.json()) as { taskId: string; live?: boolean; model?: unknown };
  const { taskId } = body;
  // What to separate it with, from the allow-list. Absent, the one its
  // cache lookup in /api/upload or /api/link was for.
  const requested = body.model === undefined ? undefined : parseModel(body.model);
  if (requested === null) return Response.json({ error: "Unknown model" }, { status: 400 });
  // Streamed to the browser while it encodes, through /api/live/<taskId>,
  // only when the browser can play that and live playback is switched on.
  const live = body.live === true && liveEnabled();

  // An upload has an R2 key; a link says what the job should fetch instead.
  const jobData = await getJob<{
    status: string;
    r2Key?: string;
    fileSize?: number;
    fetch?: FetchSpec;
    model?: SeparationModel;
    createdAt: number;
  }>(taskId);
  if (!jobData) {
    return Response.json({ error: "Task not found" }, { status: 404 });
  }
  // On the record, so the webhook files the stems under this model's keys.
  const model = requested ?? parseModel(jobData.model) ?? DEFAULT_MODEL;

  // Each upload gets one GPU run. Retries of this request are no-ops.
  if (jobData.status !== "uploaded") {
    return Response.json({ status: jobData.status, live: false });
  }

  // A ticket alone does not prove that a file was uploaded. Use the same
  // remote R2 endpoint as the browser even during local development.
  if (jobData.r2Key && jobData.fileSize !== undefined) {
    const head = await generatePresignedUrl({
      env,
      key: jobData.r2Key,
      method: "HEAD",
      expiresIn: 60,
    });
    const res = await fetch(head, { method: "HEAD" });
    if (!res.ok || Number(res.headers.get("content-length")) !== jobData.fileSize)
      return Response.json({ error: "Upload incomplete. Choose the file again." }, { status: 409 });
  }
  if (!(await allowed(request, "split"))) {
    return Response.json(
      { error: `Limit of ${SEPARATIONS_PER_HOUR} tracks an hour reached. Try again later.` },
      { status: 429 },
    );
  }

  const claimed = await updateJob<typeof jobData>(taskId, (job) =>
    job.status === "uploaded" ? { ...job, model, status: "processing", progress: 0 } : null,
  );
  if (claimed?.status !== "uploaded")
    return Response.json({ status: claimed?.status ?? "error", live: false });

  // Only task metadata goes to Modal. R2 creds and the webhook secret live in
  // Modal secrets; the bearer token proves the call came from this Worker.
  // In dev, Modal can't reach localhost, so scripts/dev.mjs supplies a tunnel.
  const origin = import.meta.env.VITE_WEBHOOK_ORIGIN || new URL(request.url).origin;

  // A Modal that can't be reached at all throws rather than answering, and
  // would otherwise leave the job "processing" for good.
  const modalResponse = await fetch(env.MODAL_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.WEBHOOK_SECRET}`,
    },
    body: JSON.stringify({
      task_id: taskId,
      ...(jobData.fetch ?? { input_r2_key: jobData.r2Key }),
      webhook_url: `${origin}/api/webhook`,
      // The job finds the relay from webhook_url's origin.
      ...(live && { live: true }),
      // Only named when it isn't the default, which Modal assumes.
      ...(model !== DEFAULT_MODEL && { model }),
    }),
  }).catch((err: unknown) => err as Error);

  if (modalResponse instanceof Error || !modalResponse.ok) {
    // Modal's reason, for the logs: a bad secret (401), a refused input (400)
    // and Modal itself timing out (408) all look the same to the person.
    const reason =
      modalResponse instanceof Error
        ? modalResponse.message
        : `${modalResponse.status} ${(await modalResponse.text().catch(() => "")).slice(0, 300)}`;
    console.error(`Modal refused ${taskId}: ${reason}`);
    await putJob(taskId, { ...jobData, status: "error", error: "Failed to start separation" });
    return Response.json({ error: "Separation failed to start" }, { status: 502 });
  }

  return Response.json({ status: "processing", live });
}
