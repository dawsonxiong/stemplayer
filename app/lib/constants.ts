export const STEMS = {
  vocals: { label: "Vocals", index: 0 },
  drums: { label: "Drums", index: 1 },
  bass: { label: "Bass", index: 2 },
  other: { label: "Other", index: 3 },
} as const;

// The device's LEDs, hub to rim. It has four in each groove (STEM's own
// product shots and Stem Desktop, which drives them, both show four). The
// colours are measured from the official how-to video
// (products.stemplayer.com): orange-red, pink, blue, cyan. Every groove shows
// the same ramp, so colour says how loud a stem is, not which stem it is.
export const LED_PALETTE = ["#EA4C29", "#EA5A7A", "#6B91DA", "#04D0D8"] as const;

export type StemName = keyof typeof STEMS;

// The three colourways the real product ships in.
export const DEVICE_COLORS = {
  tan: { label: "Boulder", swatch: "#A38779" },
  bao: { label: "Bao", swatch: "#D1D1D1" },
  clear: { label: "Clear", swatch: "#C3C8C3" },
} as const;

export type DeviceColor = keyof typeof DEVICE_COLORS;

// Playback rates, slowest to fastest. Pitch moves with speed, like a
// turntable, rather than being held.
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5] as const;

export const MAX_FILE_SIZE_MB = 50;
export const MAX_DURATION_MINUTES = 10;
export const ACCEPTED_FORMATS = [
  "audio/mpeg",
  "audio/wav",
  "audio/flac",
  "audio/ogg",
  "audio/aac",
  "audio/mp4",
  "audio/x-m4a",
];
// Status is long-polled (the Worker answers when the job changes); this is
// the wait after a failed check, or between polls of a Worker that answers
// at once.
export const POLL_INTERVAL_MS = 1000;
export const POLL_MAX_INTERVAL_MS = 5000;
export const POLL_TIMEOUT_MS = 10 * 60 * 1000;
export const AUTO_DELETE_DAYS = 14;
export const SEPARATIONS_PER_HOUR = 5;
