import { useEffect } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { fetchAnalysis, upgradeAnalysis } from "~/lib/analysis";
import { ANALYSIS_VERSION } from "~/lib/analysis-schema";
import { beatTimes } from "~/lib/beats";
import { usePlayerStore } from "~/lib/store";

/** Fetches each song's analysis once it's playable, and plays every song at
 *  about the same loudness (-14 LUFS, the analysis's gain). */
export function useSongAnalysis(audioEngine: AudioEngine | null) {
  const taskId = usePlayerStore((s) => s.taskId);
  // Not while it plays from the live stream: its job isn't finished, so
  // there's no analysis to ask for yet. It is once the files take over.
  const ready = usePlayerStore((s) => s.status === "ready" && !s.live);
  const analysis = usePlayerStore((s) => s.analysis);

  // The old "As released" choice is gone; forget it.
  useEffect(() => {
    localStorage.removeItem("stemplayer:matchLoudness");
  }, []);

  useEffect(() => {
    if (!taskId || !ready) return;
    const controller = new AbortController();
    const forThisSong = (found: Awaited<ReturnType<typeof fetchAnalysis>>) => {
      // Only for the song it was asked for.
      if (found && usePlayerStore.getState().taskId === taskId) {
        usePlayerStore.getState().setAnalysis(found);
      }
    };
    fetchAnalysis(taskId, controller.signal)
      .then((found) => {
        forThisSong(found);
        // Keep the existing grid and sections usable while the upgrade runs.
        if (found && found.version < ANALYSIS_VERSION) {
          return upgradeAnalysis(taskId, controller.signal).then(forThisSong);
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
