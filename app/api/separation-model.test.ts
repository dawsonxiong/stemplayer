/** The API routes' handling of `model`: the allow-list, what reaches Modal,
 *  and the cache keys a song is filed and found under. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
// The same module as cloudflare:workers here (vitest.config.ts), for its helpers.
import { kvEntries, resetBindings } from "~/test-stubs/cloudflare-workers";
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
    expect(modalCalls().map((c) => c.url)).toEqual([
      `${env.MODAL_ENDPOINT}/warm?model=subroformer`,
    ]);
  });

  it("refuses a model that isn't on the list", async () => {
    expect((await warm(post("/api/warm?model=nope", null))).status).toBe(400);
    expect(modalCalls()).toHaveLength(0);
  });
});
