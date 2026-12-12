import { useEffect } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { fetchAnalysis } from "~/lib/analysis";
import { beatTimes } from "~/lib/beats";
import { usePlayerStore } from "~/lib/store";

/** Fetches each song's analysis once it's playable, and plays every song at
 *  about the same loudness (-14 LUFS, the analysis's gain). */
export function useSongAnalysis(audioEngine: AudioEngine | null) {
  const taskId = usePlayerStore((s) => s.taskId);
  const ready = usePlayerStore((s) => s.status === "ready");
  const analysis = usePlayerStore((s) => s.analysis);

  // The old "As released" choice is gone; forget it.
  useEffect(() => {
    localStorage.removeItem("stemplayer:matchLoudness");
  }, []);

  useEffect(() => {
    if (!taskId || !ready) return;
    const controller = new AbortController();
    fetchAnalysis(taskId, controller.signal)
      .then((found) => {
        // Only for the song it was asked for.
        if (found && usePlayerStore.getState().taskId === taskId) {
          usePlayerStore.getState().setAnalysis(found);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) console.warn("Couldn't get the song's analysis", err);
      });
    return () => controller.abort();
  }, [taskId, ready]);

  // The synced effects follow the song's beats.
  useEffect(() => {
    audioEngine?.setGrid(beatTimes(analysis));
  }, [audioEngine, analysis]);

  useEffect(() => {
    audioEngine?.setLoudnessGain(analysis?.loudness?.gainDb ?? 0);
  }, [audioEngine, analysis]);
}
