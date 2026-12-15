import { allowed, cacheEvent, ticketLimit } from "~/lib/quota.server";
import { env } from "cloudflare:workers";
import { putJob } from "~/lib/jobs.server";
import { MAX_FILE_SIZE_MB, ACCEPTED_FORMATS } from "~/lib/constants";
import { parseModel } from "~/lib/separation-model";
import { SHA256, findCachedTask, stemCacheKey } from "~/lib/stem-cache";
import { generatePresignedUrl } from "~/lib/utils/presigned";
import { warmGpu } from "~/lib/warm.server";

const EXTENSION = /\.(mp3|wav|flac|ogg|aac|m4a)$/i;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    createOnly?: boolean;
    cacheOnly?: boolean;
    filename: string;
    contentType: string;
    fileSize: number;
    hash?: string | null;
    model?: unknown;
  };
  if (
    !body ||
    typeof body.filename !== "string" ||
    !body.filename ||
    body.filename.length > 512 ||
    typeof body.contentType !== "string" ||
    body.contentType.length > 128 ||
    /[\r\n]/.test(body.contentType) ||
    (body.hash !== undefined &&
      body.hash !== null &&
      (typeof body.hash !== "string" || !SHA256.test(body.hash)))
  )
    return Response.json({ error: "Invalid upload details" }, { status: 400 });
  const { filename, contentType, fileSize, hash } = body;
  // Which way it'll be split, so a song split the other way isn't served.
  const model = parseModel(body.model);
  if (!model) return Response.json({ error: "Unknown model" }, { status: 400 });

  const ext = filename.match(EXTENSION)?.[0].toLowerCase();
  if (!ACCEPTED_FORMATS.includes(contentType) && !ext) {
    return Response.json({ error: "Unsupported format" }, { status: 400 });
  }

  if (
    !Number.isSafeInteger(fileSize) ||
    !(fileSize > 0) ||
    fileSize > MAX_FILE_SIZE_MB * 1024 * 1024
  ) {
    return Response.json({ error: `File too large (${MAX_FILE_SIZE_MB}MB max)` }, { status: 400 });
  }

  // The same song split before: hand back its stems instead of another GPU run.
  // Only the separation job writes this index, from the bytes it actually
  // processed, so a client can't claim one song's hash for another's audio.
  if (hash && SHA256.test(hash)) {
    const cachedId = await findCachedTask(env, stemCacheKey(hash, model));
    if (cachedId) {
      cacheEvent("upload", model, "hit");
      return Response.json({ taskId: cachedId, cached: true });
    }
  }

  // A model change can reuse a pending upload. No second ticket or PUT.
  if (body.cacheOnly === true) return Response.json({ miss: true });
  if (!(await allowed(request, "ticket"))) return ticketLimit();
  const taskId = crypto.randomUUID();
  // Reuse only originals verified by Modal and written with a single-use
  // ticket. An older browser still expects a URL for every cache miss.
  const createOnly = body.createOnly === true;
  if (hash && createOnly) {
    // KV can cache a negative result for a minute. Read the verified
    // original pointer from R2 so a model change immediately reuses it.
    const pointer = await env.AUDIO_BUCKET.get(`originals/${hash}.json`);
    const source = pointer ? (await pointer.json<{ key: string }>()).key : null;
    if (source) {
      const head = await generatePresignedUrl({ env, key: source, method: "HEAD", expiresIn: 60 });
      const res = await fetch(head, { method: "HEAD" }).catch(() => null);
      if (res?.ok && Number(res.headers.get("content-length")) === fileSize) {
        await putJob(taskId, {
          status: "uploaded",
          filename,
          r2Key: source,
          fileSize,
          model,
          createdAt: Date.now(),
        });
        cacheEvent("upload", model, "reuse");
        warmGpu({ model });
        return Response.json({ taskId, reused: true });
      }
    }
  }
  cacheEvent("upload", model, "miss");
  // The original name is kept in the job record for the title. It never goes in the key,
  // where spaces, '#' or '?' would break the signed URL.
  const r2Key = `uploads/${taskId}/input${ext ?? ""}`;

  const uploadUrl = await generatePresignedUrl({
    env,
    key: r2Key,
    method: "PUT",
    contentType,
    size: fileSize,
    createOnly,
    expiresIn: 900,
  });

  await putJob(taskId, {
    status: "uploaded",
    filename,
    fileSize,
    createOnly,
    r2Key,
    model,
    createdAt: Date.now(),
  });

  // A GPU takes several seconds to start: let it start while the song uploads.
  warmGpu({ model });
  return Response.json({ taskId, uploadUrl, createOnly });
}
