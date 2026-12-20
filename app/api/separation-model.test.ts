/** The API routes' handling of `model`: the allow-list, what reaches Modal,
 *  and the cache keys a song is filed and found under. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
// The same module as cloudflare:workers here (vitest.config.ts), for its helpers.
import { env as testEnv, kvEntries, resetBindings } from "~/test-stubs/cloudflare-workers";
import { POST as link } from "./link/route";
import { POST as analyze } from "./analyze/[taskId]/route";
import { POST as separate } from "./separate/route";
import { POST as upload } from "./upload/route";
import { POST as warm } from "./warm/route";
import { POST as webhook } from "./webhook/route";
import { getJob, putJob } from "~/lib/jobs.server";

const HASH = "b".repeat(64);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://stemplayer.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

let calls: { url: string; body: unknown }[];

beforeEach(() => {
  resetBindings();
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      // Modal takes the job; R2 has every stem a cache check asks after.
      return new Response(null, { status: 200 });
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

async function uploaded(job: object = {}) {
  const taskId = crypto.randomUUID();
  await putJob(taskId, { status: "uploaded", r2Key: `uploads/${taskId}/input.mp3`, ...job });
  return taskId;
}

const modalCalls = () => calls.filter((c) => c.url.startsWith(env.MODAL_ENDPOINT));

describe("/api/separate", () => {
  it("refuses a model that isn't on the list", async () => {
    const taskId = await uploaded();
    const res = await separate(post("/api/separate", { taskId, model: "gpt" }));
    expect(res.status).toBe(400);
    expect(modalCalls()).toHaveLength(0);
    expect((await getJob<{ status: string }>(taskId))?.status).toBe("uploaded");
  });

  it("passes the cleaner mode to Modal and keeps it on the job", async () => {
    const taskId = await uploaded();
    const res = await separate(post("/api/separate", { taskId, live: true, model: "subroformer" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "processing", live: true });
    expect(modalCalls()[0].body).toMatchObject({
      task_id: taskId,
      live: true,
      model: "subroformer",
    });
    expect((await getJob<{ model: string }>(taskId))?.model).toBe("subroformer");
  });

  it("leaves the default unnamed to Modal", async () => {
    const taskId = await uploaded();
    await separate(post("/api/separate", { taskId, model: "htdemucs" }));
    expect(modalCalls()[0].body).not.toHaveProperty("model");
    expect((await getJob<{ model: string }>(taskId))?.model).toBe("htdemucs");
  });

  it("without a model, uses the one the upload looked up", async () => {
    const taskId = await uploaded({ model: "subroformer" });
    await separate(post("/api/separate", { taskId }));
    expect(modalCalls()[0].body).toMatchObject({ model: "subroformer" });
  });
});

describe("/api/upload", () => {
  const body = (model?: string) => ({
    filename: "song.mp3",
    contentType: "audio/mpeg",
    fileSize: 1000,
    hash: HASH,
    ...(model && { model }),
  });

  async function cached(key: string) {
    const taskId = crypto.randomUUID();
    await putJob(taskId, {
      status: "ready",
      createdAt: Date.now(),
      stems: { vocals: `stems/${taskId}/vocals.mp3` },
    });
    await env.JOBS.put(key, taskId);
    return taskId;
  }

  it("refuses a model that isn't on the list", async () => {
    expect((await upload(post("/api/upload", body("x")))).status).toBe(400);
  });

  it("serves a song split by default only to the default", async () => {
    const taskId = await cached(`hash:htdemucs-mp3-192:${HASH}`);
    expect(await (await upload(post("/api/upload", body()))).json()).toEqual({
      taskId,
      cached: true,
    });
    const other = (await (await upload(post("/api/upload", body("subroformer")))).json()) as {
      taskId: string;
      uploadUrl?: string;
    };
    expect(other.taskId).not.toBe(taskId);
    expect(other.uploadUrl).toBeTruthy();
    expect((await getJob<{ model: string }>(other.taskId))?.model).toBe("subroformer");
  });

  it("reuses stems and analysis from a year ago", async () => {
    const taskId = await uploaded({
      status: "ready",
      createdAt: Date.now() - 365 * 86_400_000,
      stems: { vocals: "stems/old/vocals.mp3" },
      analysis: "ready",
    });
    await env.JOBS.put(`hash:htdemucs-mp3-192:${HASH}`, taskId);
    expect(await (await upload(post("/api/upload", body()))).json()).toEqual({
      taskId,
      cached: true,
    });
    const response = await analyze(post(`/api/analyze/${taskId}`, {}), {
      params: Promise.resolve({ taskId }),
    });
    expect(await response.json()).toMatchObject({ analysis: "ready", url: expect.any(String) });
  });

  it("does not reuse the unfiltered SubRoformer output", async () => {
    const old = await cached(`hash:sub-perceptual-o10-mp3-192:${HASH}`);
    const response = await upload(post("/api/upload", body("subroformer")));
    expect(await response.json()).toMatchObject({
      taskId: expect.not.stringMatching(old),
      uploadUrl: expect.any(String),
    });
  });

  it("serves a song split in the cleaner mode only to that mode", async () => {
    const taskId = await cached(`hash:sub-perceptual-o10-filter-v1-mp3-192:${HASH}`);
    expect(await (await upload(post("/api/upload", body("subroformer")))).json()).toEqual({
      taskId,
      cached: true,
    });
    const other = (await (await upload(post("/api/upload", body()))).json()) as { taskId: string };
    expect(other.taskId).not.toBe(taskId);
  });
});

describe("/api/webhook", () => {
  const ready = (taskId: string) =>
    post(
      "/api/webhook",
      { task_id: taskId, status: "ready", stems: {}, input_sha256: HASH },
      { "x-webhook-secret": env.WEBHOOK_SECRET },
    );

  it("files a cleaner song under permanent cleaner keys only", async () => {
    const writes = vi.spyOn(env.JOBS, "put");
    const taskId = await uploaded({
      status: "processing",
      model: "subroformer",
      link: { provider: "youtube", id: "dQw4w9WgXcQ" },
    });
    expect((await webhook(ready(taskId))).status).toBe(200);
    expect(writes.mock.calls.map((args) => args.length)).toEqual([2, 2]);
    writes.mockRestore();
    expect([...kvEntries.keys()].sort()).toEqual([
      `hash:sub-perceptual-o10-filter-v1-mp3-192:${HASH}`,
      "link:sub-perceptual-o10-filter-v1-mp3-192:youtube:dQw4w9WgXcQ",
    ]);
  });

  it("files a song with no model, as from before, under the default keys", async () => {
    const taskId = await uploaded({ status: "processing" });
    await webhook(ready(taskId));
    expect([...kvEntries.keys()]).toEqual([`hash:htdemucs-mp3-192:${HASH}`]);
  });
});

describe("/api/warm", () => {
  it("asks Modal to ready the cleaner mode", async () => {
    const res = await warm(post("/api/warm?model=subroformer", null));
    expect(res.status).toBe(204);
    expect(res.headers.get("X-Warm-Requested")).toBe("1");
    expect(modalCalls().map((c) => c.url)).toEqual([
      `${env.MODAL_ENDPOINT}/warm?model=subroformer`,
    ]);
  });

  it("refuses a model that isn't on the list", async () => {
    expect((await warm(post("/api/warm?model=nope", null))).status).toBe(400);
    expect(modalCalls()).toHaveLength(0);
  });
});

describe("upload safeguards", () => {
  const file = {
    filename: "test.mp3",
    contentType: "audio/mpeg",
    hash: HASH,
    fileSize: 1000,
    createOnly: true,
  };
  it.each([0, -1, 0.5, "1000", 52428801])(
    "rejects a declared size of %s before warming",
    async (fileSize) => {
      expect((await upload(post("/api/upload", { ...file, fileSize }))).status).toBe(400);
      expect(calls).toHaveLength(0);
    },
  );
  it("signs the size, type and create-only condition and checks size before dispatch", async () => {
    const ticket = (await (await upload(post("/api/upload", file))).json()) as {
      taskId: string;
      uploadUrl: string;
    };
    expect(new URL(ticket.uploadUrl).searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;content-type;host;if-none-match",
    );
    const res = await separate(post("/api/separate", { taskId: ticket.taskId }));
    expect(res.status).toBe(409);
    expect(modalCalls().filter((c) => c.url === env.MODAL_ENDPOINT)).toHaveLength(0);
  });
  it("serves a cached YouTube song and title without a provider lookup", async () => {
    const title = "Test artist – Test song";
    const taskId = await uploaded({
      status: "ready",
      title,
      stems: { drums: "stems/test/drums.mp3" },
    });
    await env.JOBS.put("link:htdemucs-mp3-192:youtube:dQw4w9WgXcQ", taskId);
    const response = await link(post("/api/link", { url: "https://youtu.be/dQw4w9WgXcQ" }));
    expect(await response.json()).toEqual({ taskId, cached: true, title });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("r2.test");
  });
  it("only checks for cached stems when a pick has an upload in progress", async () => {
    const quota = vi.spyOn(testEnv.SONG_QUOTA, "getByName");
    const response = await upload(
      post("/api/upload", { ...file, cacheOnly: true, model: "subroformer" }),
    );
    expect(await response.json()).toEqual({ miss: true });
    expect(quota).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    quota.mockRestore();
  });
  it("skips prewarm for cached files and stable links", async () => {
    await env.JOBS.put(`hash:htdemucs-mp3-192:${HASH}`, "cached");
    await env.JOBS.put("link:htdemucs-mp3-192:youtube:dQw4w9WgXcQ", "cached");
    await warm(post("/api/warm", { hash: HASH }));
    const cached = await warm(
      post("/api/warm?youtube=1", { link: "https://youtu.be/dQw4w9WgXcQ" }),
    );
    expect(cached.headers.has("X-Warm-Requested")).toBe(false);
    expect(calls).toHaveLength(0);
  });
  it("refuses new tickets at quota before signing or warming", async () => {
    const quota = vi
      .spyOn(testEnv.SONG_QUOTA, "getByName")
      .mockReturnValueOnce({ take: async () => false });
    expect((await upload(post("/api/upload", file))).status).toBe(429);
    expect(calls).toHaveLength(0);
    quota.mockRestore();
  });
  it("reuses an original across models only under the hash Modal verified", async () => {
    const { taskId } = (await (await upload(post("/api/upload", file))).json()) as {
      taskId: string;
    };
    expect(await env.AUDIO_BUCKET.get(`originals/${HASH}.json`)).toBeNull();
    const verified = "c".repeat(64);
    const ready = post(
      "/api/webhook",
      { task_id: taskId, status: "ready", input_sha256: verified, stems: {} },
      { "x-webhook-secret": env.WEBHOOK_SECRET },
    );
    expect((await webhook(ready)).ok).toBe(true);
    expect(await env.AUDIO_BUCKET.get(`originals/${HASH}.json`)).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(null, { headers: { "content-length": "1000" } }),
    );
    const reused = (await (
      await upload(post("/api/upload", { ...file, hash: verified, model: "subroformer" }))
    ).json()) as { taskId: string };
    expect(reused).toEqual({ taskId: expect.any(String), reused: true });
    expect(await getJob(reused.taskId)).toMatchObject({
      r2Key: `uploads/${taskId}/input.mp3`,
      model: "subroformer",
    });
  });
  it("dispatches simultaneous submissions only once", async () => {
    const taskId = await uploaded();
    await Promise.all([
      separate(post("/api/separate", { taskId })),
      separate(post("/api/separate", { taskId })),
    ]);
    expect(modalCalls()).toHaveLength(1);
  });
});
