/** `next/server` for Vitest: `after` runs its promise straight away. */
export function after(task: Promise<unknown> | (() => unknown)): void {
  void (typeof task === "function" ? task() : task);
}
