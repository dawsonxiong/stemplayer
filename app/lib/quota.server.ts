import { env } from "cloudflare:workers";
import type { SeparationModel } from "./separation-model";

export async function allowed(request: Request, action: "ticket" | "warm" | "split") {
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  const ok = await env.SONG_QUOTA.getByName(ip).take(action);
  if (!ok) console.warn({ event: "song_limit", action });
  return ok;
}

export function cacheEvent(
  source: "upload" | "link",
  model: SeparationModel,
  result: "hit" | "miss" | "reuse",
) {
  // oxlint-disable-next-line no-console -- Read by scripts/usage.py from the Worker tail.
  console.info(JSON.stringify({ event: "song_cache", source, model, result }));
}

export function ticketLimit() {
  return Response.json(
    { error: "Too many new songs this hour. Try again later." },
    { status: 429 },
  );
}
