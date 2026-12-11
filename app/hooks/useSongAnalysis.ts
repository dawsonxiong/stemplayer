import { useEffect } from "react";
import type { AudioEngine } from "~/lib/audio/engine";
import { fetchAnalysis } from "~/lib/analysis";
import { beatTimes } from "~/lib/beats";
import { usePlayerStore } from "~/lib/store";

const MATCH_LOUDNESS_KEY = "stemplayer:matchLoudness";

/** Fetches each song's analysis once it's playable, and plays it at the
 *  loudness the analysis suggests while "Match loudness" is on. */
export function useSongAnalysis(audioEngine: AudioEngine | null) {
  const taskId = usePlayerStore((s) => s.taskId);
  const ready = usePlayerStore((s) => s.status === "ready");
  const analysis = usePlayerStore((s) => s.analysis);
  const matchLoudness = usePlayerStore((s) => s.matchLoudness);

  useEffect(() => {
    if (localStorage.getItem(MATCH_LOUDNESS_KEY) === "0") {
      usePlayerStore.getState().setMatchLoudness(false);
    }
  }, []);

  useEffect(() => {
    localStorage.setItem(MATCH_LOUDNESS_KEY, matchLoudness ? "1" : "0");
  }, [matchLoudness]);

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
    const gain = matchLoudness ? (analysis?.loudness?.gainDb ?? 0) : 0;
    audioEngine?.setLoudnessGain(gain);
  }, [audioEngine, analysis, matchLoudness]);
}
