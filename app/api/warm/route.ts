import { parseModel } from "~/lib/separation-model";
import { warmGpu } from "~/lib/warm.server";

/** The browser calls this when a song is picked, before Split is pressed;
 *  `?youtube=1` for a song that will download from YouTube, and `?model=`
 *  for one to be split other than the default way. */
export function POST(request: Request) {
  const params = new URL(request.url).searchParams;
  const model = parseModel(params.get("model") ?? undefined);
  if (!model) return Response.json({ error: "Unknown model" }, { status: 400 });
  warmGpu({ youtube: params.get("youtube") === "1", model });
  return new Response(null, { status: 204 });
}
