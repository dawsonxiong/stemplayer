import { useEffect } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { storedKeyOverride } from "~/lib/pitch";
import { usePlayerStore } from "~/lib/store";

const KEEP_PITCH_KEY = "stemplayer:keepPitch";

/** The audio's pitch follows the store's transpose and keep-pitch; keep-pitch
 *  is remembered, and each song's hand-picked key is loaded with it. */
export function usePitch(audioEngine: AudioEngine | null) {
  const transpose = usePlayerStore((s) => s.transpose);
  const keepPitch = usePlayerStore((s) => s.keepPitch);
  const taskId = usePlayerStore((s) => s.taskId);

  useEffect(() => {
    if (localStorage.getItem(KEEP_PITCH_KEY) === "1") usePlayerStore.getState().setKeepPitch(true);
  }, []);

  useEffect(() => {
    localStorage.setItem(KEEP_PITCH_KEY, keepPitch ? "1" : "0");
  }, [keepPitch]);

  useEffect(() => {
    audioEngine?.setPitch(transpose, keepPitch);
  }, [audioEngine, transpose, keepPitch]);

  useEffect(() => {
    usePlayerStore.getState().setKeyOverride(taskId ? storedKeyOverride(taskId) : null);
  }, [taskId]);
}
