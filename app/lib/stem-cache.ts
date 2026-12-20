/** Recognising a song that was split before, by the SHA-256 of its bytes or
 *  by the link it came from. */
import { getJob } from "./jobs.server";
import { generatePresignedUrl } from "./utils/presigned";

export const SHA256 = /^[0-9a-f]{64}$/;

// The index keys, per model, are in separation-model.ts.
export { linkCacheKey, stemCacheKey } from "./separation-model";

/** Whether every stem file is still in R2. The index and job record can
 *  outlive them: a job whose files were removed early still reads as ready.
 *  Asks over the S3 API, like the browser does, because in dev the
 *  AUDIO_BUCKET binding is a local copy that Modal never writes to. Throws if
 *  R2 doesn't answer. */
async function stemsExist(env: Env, stems: Record<string, string>): Promise<boolean> {
  const found = await Promise.all(
    Object.values(stems).map(async (key) => {
      const url = await generatePresignedUrl({ env, key, method: "HEAD", expiresIn: 60 });
      const res = await fetch(url, { method: "HEAD" });
      if (res.status === 404) return false;
      if (!res.ok) throw new Error(`R2 HEAD ${key} failed (${res.status})`);
      return true;
    }),
  );
  return found.length > 0 && found.every(Boolean);
}

/** Keep the link title from the job we already read, so the player can show
 *  it while it requests the stem URLs. */
export async function findCachedTask(env: Env, indexKey: string) {
  const taskId = await env.JOBS.get(indexKey);
  if (!taskId) return null;
  const job = await getJob<{
    status: string;
    title?: string;
    stems?: Record<string, string>;
  }>(taskId);
  if (job?.status !== "ready" || !job.stems) return null;

  // Otherwise every later try of this song gets the same missing files.
  try {
    if (await stemsExist(env, job.stems)) return { taskId, title: job.title };
  } catch (err) {
    // A cache check that can't finish is a miss, not a failed upload.
    console.error("Stem cache check failed", err);
    return null;
  }
  // Gone for good, so stop pointing at them. The next split writes it again.
  await env.JOBS.delete(indexKey);
  return null;
}
