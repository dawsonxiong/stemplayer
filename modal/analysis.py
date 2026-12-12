"""What the player knows about a song besides its stems: its beats and bars,
key, loudness, and an overview of each stem for the scrubber.

Measured on the separated stems, before they're stored 6 dB down, so its
times are the stems' own: the player cuts LAME's encoder delay so that its
clock matches them. The schema is `app/lib/analysis-schema.ts`; keep the two
in step and bump VERSION when a field changes meaning.

numpy and scipy only, apart from the beat tracker, which is passed in (see
`beat_tracker`), so the tests run without torch.
"""

from __future__ import annotations

import base64
import math
from typing import Callable

import numpy as np

VERSION = 1
BEATS_PER_BAR = 4

# Beats and downbeats in seconds, from a [samples, channels] mix.
BeatTracker = Callable[[np.ndarray, int], tuple[np.ndarray, np.ndarray]]


def analyze(
    stems: dict[str, np.ndarray],
    samplerate: int,
    beats: BeatTracker | None = None,
) -> dict:
    """Everything below, for {stem: [channels, samples]} float arrays at the
    song's own level. A part that fails is left null rather than losing the
    rest; `errors` says which and why."""
    stems = {name: np.asarray(audio, dtype=np.float32) for name, audio in stems.items()}
    length = min(a.shape[-1] for a in stems.values())
    stems = {name: a[..., :length] for name, a in stems.items()}
    # Added up in place: stacking four stems first would take ~340 MB more
    # for a 4-minute song.
    mix = np.zeros_like(next(iter(stems.values())))
    for audio in stems.values():
        mix += audio
    duration = length / samplerate
    out: dict = {"version": VERSION, "duration": round(duration, 4)}
    errors: dict[str, str] = {}

    out.update(beats=[], bars=[], bpm=None, beatsPerBar=BEATS_PER_BAR, downbeatConfidence=None)
    if beats is not None:
        try:
            found, downbeats = beats(mix.T, samplerate)
            grid = beat_grid(np.asarray(found, float), np.asarray(downbeats, float), duration)
            out.update(grid)
            if grid["bars"] and "drums" in stems and "bass" in stems:
                out["downbeatConfidence"] = downbeat_confidence(
                    stems["drums"].mean(0), stems["bass"].mean(0), samplerate, grid["beats"]
                )
        except Exception as e:
            errors["beats"] = repr(e)[:300]

    try:
        tonal = [a.mean(0) for name, a in stems.items() if name != "drums"] or [mix.mean(0)]
        out["key"] = detect_key(np.sum(tonal, axis=0), samplerate)
    except Exception as e:
        out["key"] = None
        errors["key"] = repr(e)[:300]

    try:
        out["loudness"] = loudness(mix, samplerate)
    except Exception as e:
        out["loudness"] = None
        errors["loudness"] = repr(e)[:300]

    out["overview"] = overview(stems)
    if errors:
        out["errors"] = errors
    return out


# ---- beats and bars --------------------------------------------------------


def _iqm(values: np.ndarray) -> float:
    """Mean of the middle half: a bar length that a few bad gaps can't pull."""
    v = np.sort(values)
    q = len(v) // 4
    middle = v[q : len(v) - q] if len(v) >= 4 else v
    return float(middle.mean())


def clean_bars(downbeats: np.ndarray, duration: float) -> list[float]:
    """Bar lines from a tracker's downbeats, which miss some and add others.

    A gap well over the usual bar gets bar lines spread through it, a
    downbeat well under one is dropped, and the grid runs on at the usual bar
    length to the start and end of the song."""
    d = np.unique(np.asarray(downbeats, float))
    d = d[(d >= 0) & (d <= duration)]
    if len(d) < 2:
        return []
    median = float(np.median(np.diff(d)))
    if median <= 0:
        return []

    # Drop a downbeat that comes too soon after the last one kept, but never
    # the first or last.
    kept = [d[0]]
    for i, t in enumerate(d[1:], start=1):
        if t - kept[-1] < median * 2 / 3 and i < len(d) - 1:
            continue
        kept.append(t)
    # Fill gaps that hold more than one bar.
    bars = [kept[0]]
    for t in kept[1:]:
        gap = t - bars[-1]
        if gap > median * 1.5:
            n, base = max(2, round(gap / median)), bars[-1]
            bars.extend([base + gap * k / n for k in range(1, n)])
        bars.append(t)

    length = _iqm(np.diff(bars)) if len(bars) > 2 else median
    while bars[0] - length >= -0.02:  # a bar that starts a hair before 0 is at 0
        bars.insert(0, max(0.0, bars[0] - length))
    while bars[-1] + length < duration:
        bars.append(bars[-1] + length)

    # A short song tracked at half the bar rate: split each bar in two.
    minutes = duration / 60
    if len(bars) < 16 and minutes > 0 and len(bars) / minutes < 22.5:
        halves = [(a + b) / 2 for a, b in zip(bars, bars[1:])]
        bars = sorted(bars + halves)
    return [round(float(t), 4) for t in bars]


def smooth_beats(beats: np.ndarray, reach: int = 4) -> np.ndarray:
    """The tracker reports beats on its 20 ms frames. Where the beats around
    one are steady, a straight line through them (±`reach` beats) places it
    between frames; where the tempo jumps or a beat is missing, it's kept."""
    beats = np.sort(np.asarray(beats, float))
    out = beats.copy()
    for i in range(len(beats)):
        lo, hi = max(0, i - reach), min(len(beats), i + reach + 1)
        if hi - lo < 5:
            continue
        local = beats[lo:hi]
        gaps = np.diff(local)
        # Frames put each gap up to 20 ms out; more than that is the music.
        if np.any(np.abs(gaps - np.median(gaps)) > 0.02 * np.median(gaps) + 0.025):
            continue
        index = np.arange(lo, hi)
        slope, intercept = np.polyfit(index, local, 1)
        out[i] = slope * i + intercept
    return out


def beat_grid(beats: np.ndarray, downbeats: np.ndarray, duration: float) -> dict:
    """{beats: [[t, isDownbeat]], bars, bpm}: four beats to every bar, each
    moved to the tracker's own beat where one is close, so swing and drift
    within a bar survive."""
    beats = smooth_beats(beats)
    downbeats = np.asarray(downbeats, float)
    if len(beats):
        # Onto the smoothed beat each downbeat was found at.
        near = beats[np.abs(beats[None, :] - downbeats[:, None]).argmin(1)] if len(downbeats) else []
        downbeats = np.where(np.abs(near - downbeats) < 0.07, near, downbeats)
    bars = clean_bars(downbeats, duration)
    if len(bars) >= 4 and len(beats) >= 8:
        # Downbeats that don't come about four beats apart are noise (on a
        # bare drum loop the tracker marks nearly every beat): count bars of
        # four from the beat nearest the first downbeat instead.
        per_bar = _iqm(np.diff(bars)) / float(np.median(np.diff(beats)))
        if not 3 <= per_bar <= 5.5:
            first = int(np.argmin(np.abs(beats - np.min(downbeats))))
            bars = clean_bars(beats[first % BEATS_PER_BAR :: BEATS_PER_BAR], duration)
    if len(bars) < 4:
        # Too few downbeats to trust: bars of four from the beats, if any.
        if len(beats) < 8:
            return {"beats": [], "bars": [], "bpm": None}
        beat = float(np.median(np.diff(beats)))
        bars = clean_bars(beats[::BEATS_PER_BAR], duration)
        if len(bars) < 4:
            return {"beats": [], "bars": [], "bpm": round(60 / beat, 1)}

    grid: list[list] = []
    for a, b in zip(bars, bars[1:] + [None]):
        if b is None:
            if a >= duration:
                break
            b = a + (bars[-1] - bars[-2])
        step = (b - a) / BEATS_PER_BAR
        for k in range(BEATS_PER_BAR):
            t = a + k * step
            if t >= duration:
                break
            if k > 0 and len(beats):
                near = beats[np.argmin(np.abs(beats - t))]
                if abs(near - t) < step * 0.15:
                    t = float(near)
            grid.append([round(t, 4), k == 0])
    bpm = BEATS_PER_BAR * 60 / _iqm(np.diff(bars))
    return {"beats": grid, "bars": bars, "bpm": round(bpm, 1)}


def downbeat_confidence(
    drums: np.ndarray, bass: np.ndarray, samplerate: int, grid: list[list]
) -> float | None:
    """How much louder the low end is on beat 1 than on the next loudest beat
    of the bar, as a fraction: under ~0.15, the downbeat may be off.

    The kick (drums band-passed to 40–160 Hz) and bass (below 200 Hz) land on
    the one; full-band drums don't work, since the snare on 2 and 4 is louder."""
    from scipy.signal import butter, sosfilt

    # Each on its own: summed first, a kick and a bass note a few hertz apart
    # can cancel.
    kick = sosfilt(butter(4, [40, 160], "bandpass", fs=samplerate, output="sos"), drums)
    low = sosfilt(butter(4, 200, "lowpass", fs=samplerate, output="sos"), bass)
    window, early = int(0.06 * samplerate), int(0.015 * samplerate)

    def rms(signal: np.ndarray, start: int) -> float:
        chunk = signal[start : start + window]
        return math.sqrt(float(np.mean(chunk**2))) if chunk.size else 0.0

    energy = np.zeros(BEATS_PER_BAR)
    counts = np.zeros(BEATS_PER_BAR)
    position = -1
    for t, is_downbeat in grid:
        position = 0 if is_downbeat else position + 1
        if not 0 <= position < BEATS_PER_BAR:
            continue
        start = max(0, int(t * samplerate) - early)
        if start < kick.size:
            energy[position] += rms(kick, start) + rms(low, start)
            counts[position] += 1
    if counts.min() == 0:
        return None
    energy /= counts
    if energy[0] <= 0:
        return 0.0
    return round(float((energy[0] - energy[1:].max()) / energy[0]), 3)


# ---- key -------------------------------------------------------------------
# Key profiles over a chroma vector. The chroma and the correlation are
# adapted from stemkit's python/key.py (MIT, Copyright (c) 2026 Daniel Ravina;
# see THIRD_PARTY_NOTICES.md).

KEY_MAX_SECONDS = 240
# 0.74 s frames, so a bin (1.35 Hz) is a fraction of a semitone even at A2,
# where the semitone between a minor and a major third is 6.5 Hz: 8192-sample
# frames (5.4 Hz bins) blurred the two, and read Smells Like Teen Spirit as F
# major. A key is a property of the whole song, so time detail costs nothing.
KEY_FRAME = 32768
KEY_HOP = 16384
# Four whole octaves, A2 (110 Hz) to G#6, so every pitch class gets the same
# number of notes.
LOW_NOTE = 45
HIGH_NOTE = LOW_NOTE + 48
# Albrecht & Shanahan (2013), "The Use of Large Corpora to Train a New Type of
# Key-Finding Algorithm", Music Perception 31(1): how much each scale degree
# sounds across a large corpus of pieces, where the tonic and fifth stand well
# above the rest and notes outside the scale barely sound. Stemkit's
# Krumhansl–Kessler profiles, from listeners' ratings, are much flatter: on the
# ten songs in docs/research/analysis-set.md they took three songs' IV or V
# chord for the tonic and read two F minor songs as F major, 4.5 of 10. These
# get 7.5 (with the frame above; 6.5 with 8192-sample frames).
MAJOR = np.array([0.238, 0.006, 0.111, 0.006, 0.137, 0.094, 0.016, 0.214, 0.009, 0.080, 0.008, 0.081])
MINOR = np.array([0.220, 0.006, 0.104, 0.123, 0.019, 0.103, 0.012, 0.214, 0.062, 0.022, 0.061, 0.052])
NOTE_NAMES = ("C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B")


def chroma(mono: np.ndarray, samplerate: int) -> np.ndarray:
    mono = np.asarray(mono, dtype=np.float32)[: int(KEY_MAX_SECONDS * samplerate)]
    if mono.size < KEY_FRAME:
        mono = np.pad(mono, (0, KEY_FRAME - mono.size))
    window = np.hanning(KEY_FRAME).astype(np.float32)
    freqs = np.fft.rfftfreq(KEY_FRAME, 1.0 / samplerate)
    midi = np.full(freqs.size, -1)
    audible = freqs > 1
    midi[audible] = np.round(12 * np.log2(freqs[audible] / 440.0)).astype(int) + 69
    bins = np.nonzero((midi >= LOW_NOTE) & (midi < HIGH_NOTE))[0]
    # FFT bins are linear in frequency, so higher notes span more of them:
    # average each note's bins so every note weighs the same, then add the
    # notes up by pitch class (C = 0).
    notes, note_of_bin = np.unique(midi[bins], return_inverse=True)
    bins_per_note = np.bincount(note_of_bin)
    pc_of_note = notes % 12
    starts = range(0, mono.size - KEY_FRAME + 1, KEY_HOP)
    frames = np.stack([mono[s : s + KEY_FRAME] for s in starts]) * window
    mags = np.abs(np.fft.rfft(frames, axis=1))[:, bins]
    vec = np.zeros(12)
    for mag in mags:
        per_note = np.bincount(note_of_bin, weights=mag) / bins_per_note
        frame = np.bincount(pc_of_note, weights=per_note, minlength=12)
        # Every frame votes the same, so loud passages don't drown the rest.
        peak = frame.max()
        if peak > 0:
            vec += frame / peak
    return vec


def camelot(tonic: int, mode: str) -> str:
    """The Camelot wheel's name for a key: C major is 8B, A minor 8A."""
    major_tonic = tonic if mode == "major" else (tonic + 3) % 12
    return f"{(7 * major_tonic + 7) % 12 + 1}{'B' if mode == 'major' else 'A'}"


def detect_key(mono: np.ndarray, samplerate: int) -> dict | None:
    """{tonic (C = 0), mode, name, camelot, confidence}, or None for a song
    with nothing tonal in it. Confidence is the best key's correlation less
    the runner-up's: near 0, the two are hard to tell apart."""
    vec = chroma(mono, samplerate)
    if float(vec.sum()) < 1e-6:
        return None
    scores = []
    for mode, profile in (("major", MAJOR), ("minor", MINOR)):
        for tonic in range(12):
            r = np.corrcoef(vec, np.roll(profile, tonic))[0, 1]
            scores.append((0.0 if np.isnan(r) else float(r), tonic, mode))
    scores.sort(key=lambda s: s[0], reverse=True)
    (best, tonic, mode), runner_up = scores[0], scores[1][0]
    return {
        "tonic": tonic,
        "mode": mode,
        "name": f"{NOTE_NAMES[tonic]} {'major' if mode == 'major' else 'minor'}",
        "camelot": camelot(tonic, mode),
        "confidence": round(best - runner_up, 4),
    }


# ---- loudness --------------------------------------------------------------

TARGET_LUFS = -14.0
PEAK_CEILING_DB = -1.0
MAX_GAIN_DB = 12.0


def loudness(mix: np.ndarray, samplerate: int) -> dict | None:
    """Integrated loudness (ITU-R BS.1770, via pyloudnorm), sample peak, and
    the gain that brings the song to -14 LUFS without its peak passing
    -1 dBFS. Applied at playback, so songs play at a similar level."""
    import pyloudnorm

    lufs = pyloudnorm.Meter(samplerate).integrated_loudness(mix.T.astype(np.float64))
    peak = float(np.max(np.abs(mix)))
    if not math.isfinite(lufs) or peak <= 0:
        return None
    peak_db = 20 * math.log10(peak)
    gain = min(TARGET_LUFS - lufs, PEAK_CEILING_DB - peak_db)
    gain = max(-MAX_GAIN_DB, min(MAX_GAIN_DB, gain))
    return {
        "lufs": round(float(lufs), 2),
        "peakDb": round(peak_db, 2),
        "gainDb": round(float(gain), 2),
    }


# ---- overview --------------------------------------------------------------

OVERVIEW_BINS = 800
# Levels are amplitude relative to the loudest slice, raised to this power:
# a 48 dB scale drew most masters as a solid bar, and plain amplitude hides
# quiet passages. 6 dB down draws at 0.59 of full height, 12 dB at 0.35.
OVERVIEW_CURVE = 0.75


def overview(stems: dict[str, np.ndarray]) -> dict[str, str]:
    """Each stem's level in OVERVIEW_BINS slices of the song, as base64
    bytes on OVERVIEW_CURVE: 255 is the 99th percentile of every stem's
    slices, or louder."""
    rms = {}
    for name, audio in stems.items():
        mono = audio.mean(0) if audio.ndim == 2 else audio
        edges = np.linspace(0, mono.size, OVERVIEW_BINS + 1).astype(int)
        squares = np.add.reduceat(mono.astype(np.float64) ** 2, edges[:-1])
        widths = np.maximum(np.diff(edges), 1)
        rms[name] = np.sqrt(squares / widths)
    # Against the loud end of the song rather than its single loudest slice,
    # which one hit or a noise at the end can make: that flattened the rest.
    top = float(np.percentile(np.concatenate(list(rms.values())), 99)) if rms else 0.0
    out = {}
    for name, r in rms.items():
        level = np.minimum(r / top, 1) ** OVERVIEW_CURVE if top > 0 else np.zeros(OVERVIEW_BINS)
        out[name] = base64.b64encode((level * 255).round().astype(np.uint8).tobytes()).decode()
    return out


# ---- the beat tracker ------------------------------------------------------

# beat_this (CPJKU, MIT code and weights), checkpoint final0, as baked into
# the image by modal/app.py and checked against this hash there.
BEAT_THIS_CHECKPOINT = "/models/beat_this-final0.ckpt"
BEAT_THIS_SHA256 = "8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331"


def beat_tracker(device: str = "cpu", checkpoint: str = BEAT_THIS_CHECKPOINT) -> BeatTracker:
    """beat_this's own beats and downbeats, without madmom's DBN (whose
    weights aren't licensed for this). Its minimal post-processing picks
    peaks in the frame-wise predictions."""
    import torch
    from beat_this.inference import Audio2Beats

    tracker = Audio2Beats(checkpoint_path=checkpoint, device=device, dbn=False)

    def track(mix: np.ndarray, samplerate: int):
        with torch.inference_mode():
            found, downbeats = tracker(mix, samplerate)
        return np.asarray(found), np.asarray(downbeats)

    return track
