/** Issued by crypto.randomUUID(). Only task IDs belong in job keys. */
export const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A link from Copy link opens an existing song on this player. */
export function sharedTaskId(text: string, origin: string): string | null {
  try {
    const url = new URL(text);
    if (url.origin !== origin || url.pathname !== "/") return null;
    const id = url.searchParams.get("t");
    return id && TASK_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}
