import { create } from "zustand";
import type { DeviceColor, StemName } from "./constants";
import { NO_FX, type FxName, type FxSteps } from "./audio/dsp/steps";
import type { Key } from "./key";
import type { Provider } from "./links";
import type { Analysis } from "./analysis-schema";
import type { BeatLoop } from "./beats";

/** Where a song is in the pipeline. Kept after a failure to show which broke.
 *  An upload goes upload → start → separate → load. A link is looked up
 *  instead of uploaded, and the GPU job fetches it once it's running:
 *  lookup → start → fetch → separate → load. A song split before skips the
 *  GPU: upload or lookup → load. */
export type Stage = "upload" | "lookup" | "start" | "fetch" | "separate" | "load";

/** Where the song came from: a file, or a link to one of these sites. */
export type Source = "file" | Provider;

export interface PlayerState {
  // Track state
  taskId: string | null;
  trackTitle: string;
  /** When the song was uploaded, for the header. */
  trackDate: number | null;
  status: "idle" | "uploading" | "processing" | "ready" | "error";
  processingProgress: number;
  stage: Stage | null;
  source: Source | null;
  cleanerSplit: boolean;
  /** The song was split before, so its stems are reused, not made again. */
  reused: boolean;
  warming: boolean;
  startingLive: boolean;
  /** For a Spotify or Apple Music song, the YouTube video it was found as. */
  matchedVideo: { id: string; title: string } | null;
  errorMessage: string | null;
  /** Whether the failed attempt could go differently a second time. */
  canRetry: boolean;

  // Playback
  isPlaying: boolean;
  /** Playing while it's still being separated, from the live stream. */
  live: boolean;
  /** Live playback ran out of audio and is waiting for more. */
  buffering: boolean;
  /** Seconds of the song that have arrived, while playing live. */
  liveLoaded: number;
  currentTime: number;
  duration: number;

  // Stem volumes (0.0 - 1.0)
  volumes: Record<StemName, number>;
  // Stems played on their own; the rest are silent until none are left.
  isolated: StemName[];

  // Playback rate, one of SPEEDS.
  speed: number;

  // Effects. effectsMode is on or off; effect is the one that plays.
  effectsMode: boolean;
  /** Each stem's effects, as steps. They play in or out of effects mode. */
  fx: Record<StemName, FxSteps>;
  /** The effect the grooves set in effects mode. */
  fxTarget: FxName;

  /** The song's beats, key, loudness and overview, once they're known. */
  analysis: Analysis | null;
  /** Semitones the song is shifted, -6 to 6. */
  transpose: number;
  /** Speed changes keep the pitch rather than moving it like a turntable. */
  keepPitch: boolean;
  /** The song's key picked by hand, over the analysis's. */
  keyOverride: Key | null;

  // Loop. Only a start means the out point is still to be set.
  loop: { start: number | null; end: number | null };
  /** The loop on the beat grid, when it was set by beats rather than by hand. */
  beatLoop: BeatLoop | null;

  // Recording
  isRecording: boolean;

  // Appearance
  deviceColor: DeviceColor;

  // Master output, driven by the device's side rocker
  masterVolume: number;

  // Device power. Off means dark LEDs and silence, like the real unit.
  isOn: boolean;

  // Actions
  setVolume: (stem: StemName, value: number) => void;
  setIsolated: (stems: StemName[]) => void;
  setSpeed: (speed: number) => void;
  setStemFx: (stem: StemName, steps: FxSteps) => void;
  setFxTarget: (fx: FxName) => void;
  setStatus: (status: PlayerState["status"]) => void;
  setPlaying: (playing: boolean) => void;
  setLive: (live: boolean) => void;
  setBuffering: (buffering: boolean) => void;
  setLiveLoaded: (seconds: number) => void;
  setCurrentTime: (time: number) => void;
  setDuration: (duration: number) => void;
  setTaskId: (taskId: string) => void;
  setTrackTitle: (title: string) => void;
  setTrackDate: (date: number | null) => void;
  setProcessingProgress: (progress: number) => void;
  setStage: (stage: Stage | null) => void;
  setMatchedVideo: (video: PlayerState["matchedVideo"]) => void;
  setErrorMessage: (message: string | null) => void;
  setCanRetry: (canRetry: boolean) => void;
  toggleEffectsMode: () => void;
  setLoop: (params: Partial<PlayerState["loop"]>) => void;
  setBeatLoop: (beatLoop: BeatLoop | null) => void;
  setAnalysis: (analysis: Analysis | null) => void;
  setTranspose: (transpose: number) => void;
  setKeepPitch: (keepPitch: boolean) => void;
  setKeyOverride: (keyOverride: Key | null) => void;
  setRecording: (recording: boolean) => void;
  setDeviceColor: (color: DeviceColor) => void;
  setMasterVolume: (value: number) => void;
  setPower: (on: boolean) => void;
  reset: () => void;
}

const initialState = {
  taskId: null,
  trackTitle: "",
  trackDate: null,
  status: "idle" as const,
  processingProgress: 0,
  stage: null,
  source: null as Source | null,
  cleanerSplit: false,
  reused: false,
  warming: false,
  startingLive: false,
  matchedVideo: null as PlayerState["matchedVideo"],
  errorMessage: null,
  canRetry: false,
  isPlaying: false,
  live: false,
  buffering: false,
  liveLoaded: 0,
  currentTime: 0,
  duration: 0,
  volumes: { vocals: 1, drums: 1, bass: 1, other: 1 },
  isolated: [] as StemName[],
  speed: 1,
  effectsMode: false,
  fx: { vocals: NO_FX, drums: NO_FX, bass: NO_FX, other: NO_FX } as Record<StemName, FxSteps>,
  fxTarget: "filter" as FxName,
  analysis: null as Analysis | null,
  transpose: 0,
  keepPitch: false,
  keyOverride: null as Key | null,
  loop: { start: null, end: null },
  beatLoop: null as BeatLoop | null,
  isRecording: false,
  deviceColor: "tan" as const,
  masterVolume: 1,
  isOn: true,
};

export const usePlayerStore = create<PlayerState>((set) => ({
  ...initialState,

  setVolume: (stem, value) => set((s) => ({ volumes: { ...s.volumes, [stem]: value } })),
  setIsolated: (isolated) => set({ isolated }),
  setSpeed: (speed) => set({ speed }),
  setStemFx: (stem, steps) => set((s) => ({ fx: { ...s.fx, [stem]: steps } })),
  setFxTarget: (fxTarget) => set({ fxTarget }),
  setStatus: (status) => set({ status }),
  setPlaying: (isPlaying) => set({ isPlaying }),
  setLive: (live) => set({ live }),
  setBuffering: (buffering) => set({ buffering }),
  setLiveLoaded: (liveLoaded) => set({ liveLoaded }),
  setCurrentTime: (currentTime) => set({ currentTime }),
  setDuration: (duration) => set({ duration }),
  setTaskId: (taskId) => set({ taskId }),
  setTrackTitle: (trackTitle) => set({ trackTitle }),
  setTrackDate: (trackDate) => set({ trackDate }),
  setProcessingProgress: (processingProgress) => set({ processingProgress }),
  setStage: (stage) => set({ stage }),
  setMatchedVideo: (matchedVideo) => set({ matchedVideo }),
  setErrorMessage: (errorMessage) => set({ errorMessage }),
  setCanRetry: (canRetry) => set({ canRetry }),
  toggleEffectsMode: () => set((s) => ({ effectsMode: !s.effectsMode })),
  setLoop: (params) => set((s) => ({ loop: { ...s.loop, ...params } })),
  setBeatLoop: (beatLoop) => set({ beatLoop }),
  setAnalysis: (analysis) => set({ analysis }),
  setTranspose: (transpose) => set({ transpose }),
  setKeepPitch: (keepPitch) => set({ keepPitch }),
  setKeyOverride: (keyOverride) => set({ keyOverride }),
  setRecording: (isRecording) => set({ isRecording }),
  setDeviceColor: (deviceColor) => set({ deviceColor }),
  setMasterVolume: (masterVolume) => set({ masterVolume }),
  setPower: (isOn) => set({ isOn }),
  // Colourway, output level and effect settings are the person's, not the
  // song's: they carry over to the next song.
  reset: () =>
    set((s) => ({
      ...initialState,
      deviceColor: s.deviceColor,
      masterVolume: s.masterVolume,
      fx: s.fx,
      fxTarget: s.fxTarget,
      keepPitch: s.keepPitch,
      isOn: s.isOn,
    })),
}));
