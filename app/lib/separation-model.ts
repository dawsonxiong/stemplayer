import type { Provider } from "./links";

/** What a song is separated with, the default first. Kept in step with
 *  MODELS in modal/app.py.
 *  - "htdemucs": Demucs alone.
 *  - "roformer": the previous Kim hybrid for older clients and existing jobs.
 *  - "subroformer": Cleaner vocals, four stems from one model. */
export const SEPARATION_MODELS = ["htdemucs", "roformer", "subroformer"] as const;
export const CLEANER_MODEL = "subroformer";
export type SeparationModel = (typeof SEPARATION_MODELS)[number];
export const DEFAULT_MODEL: SeparationModel = SEPARATION_MODELS[0];

/** A request's `model`: absent is the default, and anything not on the list
 *  is null, which the routes refuse. */
export function parseModel(value: unknown): SeparationModel | null {
  if (value === undefined) return DEFAULT_MODEL;
  return SEPARATION_MODELS.find((model) => model === value) ?? null;
}

// Names what produced the stems, per model. Bump one whenever modal/app.py
// changes that model or the output format, so old results stop being served
// for new songs. Each model has its own, so a song split one way is never
// served for the other.
const OUTPUT_VERSIONS: Record<SeparationModel, string> = {
  htdemucs: "htdemucs-mp3-192",
  roformer: "mbr-htdemucs-mp3-192",
  subroformer: "sub-perceptual-o10-filter-v1-mp3-192",
};

/** The KV index of finished songs by the SHA-256 of their bytes. */
export const stemCacheKey = (hash: string, model: SeparationModel) =>
  `hash:${OUTPUT_VERSIONS[model]}:${hash}`;

/** The KV index of finished songs by the link they came from. */
export const linkCacheKey = (provider: Provider, id: string, model: SeparationModel) =>
  `link:${OUTPUT_VERSIONS[model]}:${provider}:${id}`;
