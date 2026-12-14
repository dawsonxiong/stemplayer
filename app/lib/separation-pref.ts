/** The "Cleaner vocals" checkbox: which model this browser splits songs
 *  with, kept in localStorage so it stays as it was left. */
import { useSyncExternalStore } from "react";
import { CLEANER_MODEL, DEFAULT_MODEL, type SeparationModel } from "./separation-model";

const STORAGE_KEY = "stemplayer:cleaner-vocals";
const listeners = new Set<() => void>();

/** The model Split uses: the cleaner mode's when the box is ticked. */
export function preferredModel(): SeparationModel {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1" ? CLEANER_MODEL : DEFAULT_MODEL;
  } catch {
    return DEFAULT_MODEL; // storage blocked, or on the server
  }
}

export function setCleanerVocals(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(STORAGE_KEY, "1");
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked: it holds for this page, not the next.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Ticked in another tab.
  const onStorage = (e: StorageEvent) => e.key === STORAGE_KEY && listener();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Whether the box is ticked; unticked on the server. */
export function useCleanerVocals(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => preferredModel() !== DEFAULT_MODEL,
    () => false,
  );
}
