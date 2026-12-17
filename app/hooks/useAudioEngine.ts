import { useEffect, useState } from "react";
import { AudioEngine } from "~/lib/audio/engine";
import { usePlayerStore } from "~/lib/store";

// One engine for the page, which is its lifetime, so it's never disposed.
// Fast Refresh re-runs this hook's effect whenever Home.tsx is edited: a new
// engine there had no song while the store still had one playing, stuck at
// 0:00 / 0:00. Kept in the HMR data, it outlives edits to this file too.
let shared: AudioEngine | null = (import.meta.hot?.data.engine as AudioEngine | undefined) ?? null;

function pageEngine(): AudioEngine {
  if (!shared) {
    shared = new AudioEngine();
    if (import.meta.hot) import.meta.hot.data.engine = shared;
  }
  return shared;
}

export function useAudioEngine() {
  const [engine, setEngine] = useState<AudioEngine | null>(null);

  useEffect(() => {
    const e = pageEngine();
    e.onEnded = () => usePlayerStore.getState().setPlaying(false);
    e.onBuffering = (buffering) => usePlayerStore.getState().setBuffering(buffering);
    setEngine(e);
  }, []);

  return engine;
}
