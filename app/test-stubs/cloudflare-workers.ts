/** `cloudflare:workers` for Vitest: the bindings the API routes use, in
 *  memory, so their handlers can run in Node. `resetBindings` empties them. */

const kv = new Map<string, string>();
const r2 = new Map<string, { body: string; etag: string }>();
let version = 0;

const JOBS = {
  async get(key: string, type?: "json") {
    const value = kv.get(key) ?? null;
    return value !== null && type === "json" ? JSON.parse(value) : value;
  },
  async put(key: string, value: string) {
    kv.set(key, value);
  },
  async delete(key: string) {
    kv.delete(key);
  },
};

const AUDIO_BUCKET = {
  async get(key: string) {
    const object = r2.get(key);
    return object ? { etag: object.etag, json: async () => JSON.parse(object.body) } : null;
  },
  async put(key: string, body: string, options?: { onlyIf?: { etagMatches?: string } }) {
    const match = options?.onlyIf?.etagMatches;
    if (match && r2.get(key)?.etag !== match) return null;
    const object = { body, etag: String(++version) };
    r2.set(key, object);
    return object;
  },
};

export const env = {
  SONG_QUOTA: { getByName: (_ip: string) => ({ take: async (_action: string) => true }) },
  JOBS,
  AUDIO_BUCKET,
  MODAL_ENDPOINT: "https://modal.test",
  WEBHOOK_SECRET: "test-secret",
  LIVE_PLAYBACK: "on",
  R2_ACCESS_KEY_ID: "test-key",
  R2_SECRET_ACCESS_KEY: "test-secret-key",
  R2_PUBLIC_ENDPOINT: "https://r2.test",
};

export function resetBindings(): void {
  kv.clear();
  r2.clear();
}

export const kvEntries = kv;
