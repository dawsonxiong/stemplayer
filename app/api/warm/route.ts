import { env } from "cloudflare:workers";
import { allowed } from "~/lib/quota.server";
import { SHA256, stemCacheKey, linkCacheKey } from "~/lib/stem-cache";
import { parseLink } from "~/lib/links";
import { parseModel } from "~/lib/separation-model";
import { warmGpu } from "~/lib/warm.server";

/** The browser calls this when a song is picked, before Split is pressed;
 *  `?youtube=1` for a song that will download from YouTube, and `?model=`
 *  for one to be split other than the default way. */
export async function POST(request: Request) {
  const params = new URL(request.url).searchParams;
  const model = parseModel(params.get("model") ?? undefined);
  if (!model) return Response.json({ error: "Unknown model" }, { status: 400 });
  // A stale hint can only skip prewarming. Split still checks all files.
  if (!(await allowed(request, "warm"))) return new Response(null, { status: 204 });
  const hint = (await request.json().catch(() => null)) as { hash?: string; link?: string } | null;
  const parsed = typeof hint?.link === "string" ? parseLink(hint.link) : null;
  if (parsed && (parsed.kind !== "track" || parsed.provider === "soundcloud"))
    return new Response(null, { status: 204 });
  const key = parsed
    ? linkCacheKey(parsed.provider, parsed.id, model)
    : typeof hint?.hash === "string" && SHA256.test(hint.hash)
      ? stemCacheKey(hint.hash, model)
      : null;
  if (key && (await env.JOBS.get(key))) return new Response(null, { status: 204 });
  warmGpu({ youtube: params.get("youtube") === "1", model });
  return new Response(null, { status: 204, headers: { "X-Warm-Requested": "1" } });
}
