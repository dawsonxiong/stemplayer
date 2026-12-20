"""What the player knows about a song besides its stems: its beats and bars,
key, loudness, sections, and an overview of each stem for the scrubber.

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
from functools import lru_cache
from pathlib import Path
from typing import Callable

import numpy as np

VERSION = 6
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

    out["sections"] = []
    if out["bars"]:
        try:
            out["sections"] = sections(stems, samplerate, out["bars"], duration)
        except Exception as e:
            errors["sections"] = repr(e)[:300]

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


# ---- sections --------------------------------------------------------------
# Score changes in the stems and in which other bars they repeat, then find
# a sequence of cuts on whole phrases. See docs/research/sections-set.md
# and scripts/sections-eval.py for the comparison with human annotations.

# The original detector, still used for short songs and incomplete stems.
# What each cut costs, in squared units of change (below): a section has to
# differ from its neighbours by more than this to be its own.
SECTION_CUT_COST = 8.0
MIN_SECTION_BARS = 4
# Lengths that aren't whole phrases pay extra (the last section doesn't).
OFF_PHRASE_COST = {8: 0.0, 4: 2.0, 1: 6.0}
# The chorus is the loudest part played more than once. Two sections are
# that part if their bar-by-bar harmony lines up this well (on Rolling in
# the Deep its three choruses matched at 0.97–1.0, every other pair
# 0.80–0.96)...
SAME_PART = 0.97
# ...or, failing that (distorted guitars flatten harmony until every pair of
# sections matches at 0.85–0.97), if this share of their bars repeat each
# other: each bar's harmony over the next STRUCTURE_BARS bars, less the
# song's average, matched with its nearest STRUCTURE_NEIGHBOURS share of
# bars, both ways (after Serrà et al. 2012). The lowest share whose loudest
# part is under CHORUS_SHARE of the song, so that a song on one chord loop
# splits into its parts.
STRUCTURE_BARS = 4
STRUCTURE_NEIGHBOURS = 0.06
SAME_PART_SHARES = (0.5, 0.6, 0.7, 0.8, 0.9)
# The chorus is at most this share of a song's bars.
CHORUS_SHARE = 0.6
# A bar this far under the song's loudest is silence.
SILENT_DB = 40.0
# How far each feature moves when the music changes noticeably.
UNIT_LEVEL_DB = 6.0
UNIT_DRUM_BAND_DB = 9.0
UNIT_FLUX = 0.5
UNIT_CHROMA = 0.35
UNIT_OCTAVE = 0.5
FEATURE_FLOOR_DB = 30.0
DRUM_BANDS = ((20, 150), (150, 2000), (5000, 16000))


def _frames(mono: np.ndarray, size: int, hop: int, each: Callable[[np.ndarray], np.ndarray]):
    """`each` on the power spectra of `mono`'s frames, a few hundred frames
    at a time so a long song's spectrogram is never held whole."""
    window = np.hanning(size).astype(np.float32)
    count = max(0, 1 + (mono.size - size) // hop)
    out = []
    for first in range(0, count, 256):
        starts = range(first * hop, min(count, first + 256) * hop, hop)
        chunk = np.stack([mono[s : s + size] for s in starts]) * window
        out.append(each(np.abs(np.fft.rfft(chunk, axis=1)) ** 2))
    centres = (np.arange(count) * hop + size / 2) if count else np.zeros(0)
    return (np.concatenate(out) if out else np.zeros((0, 1))), centres


def _per_bar(values: np.ndarray, frame_bar: np.ndarray, n: int) -> np.ndarray:
    """The mean of each bar's frames, for [frames, ...] values."""
    flat = values.reshape(len(values), -1)
    sums = np.zeros((n, flat.shape[1]))
    np.add.at(sums, frame_bar, flat)
    counts = np.bincount(frame_bar, minlength=n)[:, None]
    return (sums / np.maximum(counts, 1)).reshape((n,) + values.shape[1:])


def _db(power: np.ndarray) -> np.ndarray:
    return 10 * np.log10(np.maximum(power, 1e-12))


def _floored(db: np.ndarray) -> np.ndarray:
    return np.maximum(db, db.max() - FEATURE_FLOOR_DB) if db.size else db


def vocal_spectrum(mono: np.ndarray, samplerate: int, edges: np.ndarray) -> np.ndarray:
    """Vocal amplitude by semitone in each quarter of a bar. Keep octave
    and beat order so two lines over the same chords can sound different."""
    n = len(edges) - 1
    size = 8192
    freqs = np.fft.rfftfreq(size, 1 / samplerate)
    use = (freqs >= 80) & (freqs <= 2000)
    pitch = np.round(12 * np.log2(freqs[use] / 440)).astype(int)
    bands = (pitch[:, None] == np.unique(pitch)[None, :]).astype(np.float32)
    values, centres = _frames(mono, size, 2048, lambda power: power[:, use] @ bands)
    if not len(values):
        return np.zeros((n, 4, bands.shape[1]), np.float32)
    index = np.interp(centres / samplerate, edges, np.arange(n + 1) * 4).astype(int)
    pooled = _per_bar(values, np.clip(index, 0, 4 * n - 1), 4 * n)
    return np.sqrt(pooled).reshape(n, 4, -1).astype(np.float32)


def bar_features(
    stems: dict[str, np.ndarray], samplerate: int, edges: np.ndarray
) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    """[bars, features] scaled to units of change, and for naming the
    sections each bar's level in dB (mix and per stem) and its pitch classes
    ("chroma", unit vectors)."""
    n = len(edges) - 1
    mono = {name: (a.mean(0) if a.ndim == 2 else a).astype(np.float32) for name, a in stems.items()}
    cuts = np.round(edges * samplerate).astype(int)
    levels: dict[str, np.ndarray] = {}
    for name, m in mono.items():
        squares = np.concatenate([[0.0], np.cumsum(m.astype(np.float64) ** 2)])
        a, b = np.clip(cuts[:-1], 0, m.size), np.clip(cuts[1:], 0, m.size)
        levels[name] = _db((squares[b] - squares[a]) / np.maximum(b - a, 1))
    levels["mix"] = _db(sum(10 ** (levels[k] / 10) for k in mono))

    def bar_of(centres: np.ndarray) -> np.ndarray:
        return np.clip(np.searchsorted(edges, centres / samplerate, side="right") - 1, 0, n - 1)

    columns = [_floored(levels[k])[:, None] / UNIT_LEVEL_DB for k in sorted(mono)]

    drums = mono.get("drums")
    if drums is not None:
        size, hop = 2048, 1024
        freqs = np.fft.rfftfreq(size, 1 / samplerate)
        masks = [(freqs >= lo) & (freqs < hi) for lo, hi in DRUM_BANDS]
        # 24 log-spaced bands for the onset flux, which a few broad bands
        # would smear.
        band_of = np.clip(np.digitize(np.log2(np.maximum(freqs, 20) / 20), np.linspace(0, 10, 24)), 0, 23)

        def drum_frame(power: np.ndarray) -> np.ndarray:
            bands = np.stack([power[:, m].sum(1) for m in masks], 1)
            coarse = np.stack([power[:, band_of == i].sum(1) for i in range(24)], 1)
            return np.concatenate([bands, np.log1p(coarse * 1e3)], 1)

        values, centres = _frames(drums, size, hop, drum_frame)
        if len(values):
            frame_bar = bar_of(centres)
            bands = _per_bar(values[:, :3], frame_bar, n)
            columns += [_floored(_db(bands[:, i]))[:, None] / UNIT_DRUM_BAND_DB for i in range(3)]
            flux = np.concatenate([[0.0], np.maximum(np.diff(values[:, 3:], axis=0), 0).sum(1)])
            busy = _per_bar(flux, frame_bar, n)
            typical = np.median(busy[busy > 0]) if np.any(busy > 0) else 1.0
            columns.append(np.minimum(busy / typical, 4)[:, None] / UNIT_FLUX)

    tonal = [mono[k] for k in ("other", "vocals") if k in mono]
    if tonal:
        size, hop = 8192, 4096
        freqs = np.fft.rfftfreq(size, 1 / samplerate)
        midi = np.full(freqs.size, -1)
        audible = freqs > 1
        midi[audible] = np.round(12 * np.log2(freqs[audible] / 440.0)).astype(int) + 69
        bins = np.nonzero((midi >= LOW_NOTE) & (midi < HIGH_NOTE))[0]
        pcs = midi[bins] % 12

        def chroma_frame(power: np.ndarray) -> np.ndarray:
            return np.stack([power[:, bins][:, pcs == pc].mean(1) for pc in range(12)], 1)

        values, centres = _frames(np.sum(tonal, axis=0), size, hop, chroma_frame)
        if len(values):
            per_bar = np.sqrt(_per_bar(values, bar_of(centres), n))
            norms = np.linalg.norm(per_bar, axis=1, keepdims=True)
            levels["chroma"] = np.where(norms > 0, per_bar / np.maximum(norms, 1e-12), 0)
            columns.append(levels["chroma"] / UNIT_CHROMA)

    if "other" in mono:
        size, hop = 2048, 1024
        freqs = np.fft.rfftfreq(size, 1 / samplerate)

        def centroid_frame(power: np.ndarray) -> np.ndarray:
            return np.stack([power @ freqs, power.sum(1)], 1)

        values, centres = _frames(mono["other"], size, hop, centroid_frame)
        if len(values):
            sums = _per_bar(values, bar_of(centres), n)
            heard = sums[:, 1] > 0
            octaves = np.log2(np.maximum(sums[:, 0], 1e-9) / np.maximum(sums[:, 1], 1e-12) / 1000)
            fill = np.median(octaves[heard]) if np.any(heard) else 0.0
            columns.append(np.where(heard, octaves, fill)[:, None] / UNIT_OCTAVE)

    if n >= 16 and {"vocals", "other", "bass", "drums"} <= mono.keys():
        levels["melody"] = vocal_spectrum(mono["vocals"], samplerate, edges)

    return np.concatenate(columns, 1), levels


def recurrence(chroma: np.ndarray) -> np.ndarray:
    """[bars, bars] 1 where two bars, at least 3 apart, are among each
    other's nearest in harmony over STRUCTURE_BARS bars."""
    n = len(chroma)
    heard = np.linalg.norm(chroma, axis=1) > 0
    centred = chroma - chroma[heard].mean(0) if heard.any() else chroma
    padded = np.vstack([centred, np.repeat(centred[-1:], STRUCTURE_BARS, 0)])
    context = np.concatenate([padded[k : k + n] for k in range(STRUCTURE_BARS)], 1)
    context /= np.maximum(np.linalg.norm(context, axis=1, keepdims=True), 1e-9)
    similar = context @ context.T
    near = np.abs(np.arange(n)[:, None] - np.arange(n)[None, :]) < 3
    similar[near] = -np.inf
    k = max(2, round(STRUCTURE_NEIGHBOURS * n))
    nearest = np.argsort(-similar, 1)[:, :k]
    found = np.zeros((n, n))
    found[np.repeat(np.arange(n), k), nearest.ravel()] = 1
    return found * found.T


def _off_phrase(length: int) -> float:
    for whole, cost in OFF_PHRASE_COST.items():
        if length % whole == 0:
            return cost
    return 0.0


def segment(features: np.ndarray, *, soft_limit_bars: int | None = None) -> list[int]:
    """Where to cut [bars, features] into sections: each section costs its
    bars' squared distance from its mean, plus SECTION_CUT_COST, plus the
    off-phrase cost for its length. Returns bar indices from 0 to n.
    The optional length penalty is for the sections benchmark."""
    n = len(features)
    if n < 2 * MIN_SECTION_BARS:
        return [0, n]
    s1 = np.vstack([np.zeros(features.shape[1]), np.cumsum(features, 0)])
    s2 = np.concatenate([[0.0], np.cumsum((features**2).sum(1))])
    best = np.full(n + 1, np.inf)
    best[0] = 0.0
    back = np.zeros(n + 1, dtype=int)
    for j in range(MIN_SECTION_BARS, n + 1):
        starts = np.arange(0, j - MIN_SECTION_BARS + 1)
        starts = starts[np.isfinite(best[starts])]
        if starts.size == 0:
            continue
        length = j - starts
        spread = (s2[j] - s2[starts]) - ((s1[j] - s1[starts]) ** 2).sum(1) / length
        phrase = np.zeros(len(starts)) if j == n else np.array([_off_phrase(m) for m in length])
        total = best[starts] + spread + SECTION_CUT_COST + phrase
        if soft_limit_bars is not None:
            # At twice the limit, keeping the span costs one extra cut.
            total += SECTION_CUT_COST * np.maximum(0, length / soft_limit_bars - 1) ** 2
        k = int(np.argmin(total))
        best[j], back[j] = total[k], starts[k]
    cuts = [n]
    while cuts[-1] > 0:
        cuts.append(int(back[cuts[-1]]))
    return cuts[::-1]


def label_sections(cuts: list[int], levels: dict[str, np.ndarray], musical: slice) -> list[str]:
    """A name for each section between `cuts`, from its levels against the
    song's: intro, verse, chorus, break, instrumental or outro."""
    mix = levels["mix"][musical]
    typical = float(np.median(mix))
    spans = list(zip(cuts, cuts[1:]))
    level = [float(np.mean(mix[a:b])) for a, b in spans]

    def ref(name: str) -> float | None:
        if name not in levels:
            return None
        found = float(np.percentile(levels[name][musical], 90))
        # A stem that never really plays (an a cappella's drums) says nothing.
        return found if found > typical - 25 else None

    drums_ref, vocals_ref = ref("drums"), ref("vocals")

    def stem_level(name: str, a: int, b: int) -> float:
        return float(np.mean(levels[name][musical][a:b]))

    # What each section is on its own: quiet or without drums, a break;
    # without the voice in a song that has one, instrumental.
    labels: list[str | None] = [None] * len(spans)
    for i, (a, b) in enumerate(spans):
        no_drums = drums_ref is not None and stem_level("drums", a, b) < drums_ref - 18
        sung = vocals_ref is None or stem_level("vocals", a, b) >= vocals_ref - 15
        if no_drums or level[i] <= typical - 3:
            labels[i] = "break"
        elif not sung:
            labels[i] = "instrumental"
    # Everything before the first full, sung section is the intro, and
    # everything after the last one the outro.
    full = [i for i, label in enumerate(labels) if label is None]
    if full:
        for i in range(full[0]):
            labels[i] = "intro"
        for i in range(full[-1] + 1, len(spans)):
            labels[i] = "outro"

    open_ = [i for i, label in enumerate(labels) if label in (None, "instrumental")]
    for i in chorus_sections(spans, level, levels.get("chroma"), musical, open_):
        labels[i] = "chorus"
    return [label or "verse" for label in labels]


def merge_sections(cuts: list[int], labels: list[str]) -> tuple[list[int], list[str]]:
    """Neighbours with the same name made one, except verses: a verse and
    the pre-chorus after it are both "verse", and the cut between them is
    worth keeping."""
    keep_cuts, keep_labels = [cuts[0]], []
    for label, end in zip(labels, cuts[1:]):
        if keep_labels and label == keep_labels[-1] and label != "verse":
            keep_cuts[-1] = end
        else:
            keep_labels.append(label)
            keep_cuts.append(end)
    return keep_cuts, keep_labels


def same_part(x: np.ndarray, y: np.ndarray) -> float:
    """How well two sections' bar-by-bar pitch classes line up: the shorter
    slid along the longer a bar at a time, the best mean cosine."""
    if len(x) > len(y):
        x, y = y, x
    return max(float(np.mean(np.sum(x * y[o : o + len(x)], 1))) for o in range(len(y) - len(x) + 1))


def loudest_tier(spans: list[tuple[int, int]], level: list[float], among: list[int], gap_db: float) -> list[int]:
    """The sections above the biggest drop in level, if it's `gap_db` or
    more and leaves at most 60% of the song's bars above it."""
    rest = sorted(among, key=lambda i: -level[i])
    total = spans[-1][1] - spans[0][0]
    best_gap, tier, bars_above = 0.0, 0, 0
    for k in range(1, len(rest)):
        bars_above += spans[rest[k - 1]][1] - spans[rest[k - 1]][0]
        if bars_above > CHORUS_SHARE * total:
            break
        gap = level[rest[k - 1]] - level[rest[k]]
        if gap > best_gap:
            best_gap, tier = gap, k
    return rest[:tier] if best_gap >= gap_db else []


def _groups(open_: list[int], linked: Callable[[int, int], bool]) -> list[list[int]]:
    """`open_` joined wherever `linked`, keeping the groups of two or more."""
    parent = {i: i for i in open_}

    def root(i: int) -> int:
        while parent[i] != i:
            i = parent[i]
        return i

    for k, i in enumerate(open_):
        for j in open_[k + 1 :]:
            if linked(i, j):
                parent[root(j)] = root(i)
    groups: dict[int, list[int]] = {}
    for i in open_:
        groups.setdefault(root(i), []).append(i)
    return [g for g in groups.values() if len(g) >= 2]


def chorus_sections(
    spans: list[tuple[int, int]],
    level: list[float],
    chroma: np.ndarray | None,
    musical: slice,
    open_: list[int],
) -> list[int]:
    """Which of `open_` are the chorus: the loudest part played more than
    once (SAME_PART, else SAME_PART_SHARES), if it's louder than the song's
    typical section and at most CHORUS_SHARE of it. With no such part, the
    loudest tier of all, by 1.5 dB or more."""
    weights = np.array([b - a for a, b in spans], float)
    if chroma is None or len(open_) < 2:
        return loudest_tier(spans, level, open_, 1.5)
    bars = chroma[musical]
    middle = float(np.median(np.repeat(level, weights.astype(int))))

    def loudness(group: list[int]) -> float:
        return float(np.average([level[i] for i in group], weights=weights[group]))

    def chorus(groups: list[list[int]]) -> list[int] | None:
        if not groups:
            return None
        loudest = max(groups, key=loudness)
        if loudness(loudest) > middle and weights[loudest].sum() <= CHORUS_SHARE * weights.sum():
            return loudest
        return None

    def matches(i: int, j: int) -> bool:
        (a, b), (c, d) = spans[i], spans[j]
        return same_part(bars[a:b], bars[c:d]) >= SAME_PART

    found = chorus(_groups(open_, matches))
    if found:
        return found
    repeats = recurrence(bars)

    def shared(i: int, j: int) -> float:
        (a, b), (c, d) = spans[i], spans[j]
        block = repeats[a:b, c:d]
        return (block.any(1).sum() + block.any(0).sum()) / (b - a + d - c)

    for share in SAME_PART_SHARES:
        groups = _groups(open_, lambda i, j, share=share: shared(i, j) >= share)
        if not groups:
            break
        found = chorus(groups)
        if found:
            return found
    return loudest_tier(spans, level, open_, 1.5)


def _context(values: np.ndarray, width: int) -> tuple[np.ndarray, np.ndarray]:
    """Means over the bars immediately before and after each possible cut."""
    n = len(values)
    sums = np.cumsum(np.pad(values, ((width + 1, width), (0, 0)), mode="edge"), axis=0)
    middle = sums[width : width + n]
    return (middle - sums[:n]) / width, (sums[2 * width : 2 * width + n] - middle) / width


def _standardize(columns: list[np.ndarray]) -> np.ndarray:
    """Compare each cue to the rest of this song, limiting outliers."""
    x = np.column_stack(columns)
    return np.clip((x - x.mean(0)) / np.maximum(x.std(0), 1e-6), -3, 3)


def _repeat_lags(levels: dict[str, np.ndarray]) -> np.ndarray:
    """Each column follows a fixed distance to another part of the song.
    A sustained high value means a phrase repeats there. A sudden drop
    means the two passages diverge, even if neither changes in loudness."""
    chroma = levels["chroma"]
    distance = np.maximum(0, 1 - chroma @ chroma.T) / 0.04
    for stem, scale in (("vocals", 6), ("mix", 5)):
        db = levels[stem]
        distance += ((db[:, None] - db[None, :]) / scale) ** 2
    return _distant_lags(1 / (1 + distance))


def _distant_lags(similarity: np.ndarray) -> np.ndarray:
    """Index each pair of bars by the first bar and the signed lag."""
    n = len(similarity)
    bars = np.arange(n)
    shift = bars[None, :] - bars[:, None]
    # Ignore nearby bars in the same phrase. Keep positive and negative
    # shifts separate so a repeat cannot wrap through the end of the song.
    lags = np.zeros((n, 2 * n - 1))
    lags[bars[:, None], shift + n - 1] = np.where(np.abs(shift) >= max(8, n // 7), similarity, 0)
    return lags


def _vocal_lags(melody: np.ndarray) -> np.ndarray:
    """Compare the vocal spectra in order, discounting quiet bars so that
    two instrumental breaks do not look like the same sung line."""
    bars = melody.reshape(len(melody), -1).astype(float)
    norm = np.linalg.norm(bars, axis=1, keepdims=True)
    bars /= np.maximum(norm, max(1e-6, np.percentile(norm, 90) * 0.1))
    # Squaring the cosine discounts weak matches between different lines.
    return _distant_lags((bars @ bars.T) ** 2)


def section_scores(
    features: np.ndarray, levels: dict[str, np.ndarray], lags: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Evidence for a cut before each bar and for that bar being in a chorus.
    Coefficients estimated on the development songs, then rounded and tuned.
    Neither score is a probability."""
    n = len(features)
    if lags is None:
        lags = _repeat_lags(levels)
    changes = []
    for width in (1, 2):
        before, after = _context(features, width)
        # bar_features with four stems: levels, drum bands + flux, chroma, brightness.
        for group in (slice(0, 4), slice(4, 8), slice(8, 20), slice(20, 21)):
            changes.append(np.log1p(np.linalg.norm(after[:, group] - before[:, group], axis=1)))
        left, right = _context(lags, width)
        changes.append(np.max(np.abs(left - right), axis=1))
    contrast = np.linalg.norm(after - before, axis=1)
    left, right = _context(lags, 4)
    changes.append(np.max(np.abs(left - right), axis=1))
    # Changes four or eight bars apart support the same phrase alignment.
    strength = _standardize(changes).mean(1)
    bars = np.arange(n)
    gap = np.abs(bars[:, None] - bars[None, :])
    for period in (4, 8):
        aligned = (gap > 0) & (gap <= 32) & (gap % period == 0)
        changes.append((aligned @ strength) / np.maximum(aligned.sum(1), 1))
    boundary = _standardize(changes) @ np.array([
        0.25, 0.25, 0, 0.15, 0.30,  # adjacent bars
        0.20, -0.10, 0.50, 0.10, 0.20,  # pairs of bars
        0.20, 0.20, 0.50,  # longer repeats and phrase alignment
    ])
    # The phrase prior alone shouldn't split a steady verse.
    boundary[contrast < 0.3] = -np.inf

    # A strong second match favours a phrase heard at least three times.
    # Discount matches common to the whole song (a single backing loop).
    context = (left + right) / 2
    top = np.partition(context, -2, axis=1)[:, -2:]
    cues = []
    for stem in ("vocals", "other", "bass"):
        db = levels[stem]
        cues.append(np.maximum(db, np.percentile(db, 90) - 15))
    cues.extend([bars / n, top[:, 1], top[:, 0], context.mean(1)])
    chorus = _standardize(cues) @ np.array([0.30, 0.30, 0.10, 0.30, 0.65, 0.85, -0.35])
    return boundary, chorus


def section_weights_path(version: int) -> Path:
    return Path(__file__).with_name(f"section-v{version}.npz")


SECTION_ROLES = ("prechorus", "postchorus", "verse", "intro", "outro")


@lru_cache(maxsize=3)
def section_weights(version: int = VERSION) -> dict[str, np.ndarray]:
    path = section_weights_path(version)
    if not path.is_file():
        path = Path("/models") / path.name
    with np.load(path, allow_pickle=False) as data:
        return dict(data)


def _repeat_cues(lags: np.ndarray, width: int) -> list[np.ndarray]:
    # Keep the direction of change. A repeat can begin or end here.
    left, right = _context(lags, width)
    top = np.partition(right, -2, axis=1)[:, -2:]
    return [top[:, 1], top[:, 0], right.mean(1), (right - left).max(1), (left - right).max(1)]


def _nearby_repeats(levels: dict[str, np.ndarray]) -> np.ndarray:
    """Compare short motifs inside a phrase. The distant match scores
    deliberately omit these lags, which can separate a hook from its tail."""
    n = len(levels["chroma"])
    voice = levels["melody"].reshape(n, -1)
    voice = voice / np.maximum(np.linalg.norm(voice, axis=1, keepdims=True), 1e-6)
    cues = []
    for bars in (levels["chroma"], voice):
        for gap in (1, 2, 4, 8):
            similarity = np.sum(bars[gap:] * bars[:-gap], axis=1)
            cues.extend([np.pad(similarity, (gap, 0)), np.pad(similarity, (0, gap))])
    return _standardize(cues)


def section_inputs(edges: np.ndarray, features: np.ndarray, levels: dict[str, np.ndarray], *, version: int = VERSION):
    """The same cues per musical bar at training and inference time."""
    n = len(features)
    t = np.arange(n)
    lags = _repeat_lags(levels)
    boundary, chorus = section_scores(features, levels, lags)
    cues = [np.clip(boundary, -3, 5), chorus]
    for stem in ("vocals", "drums", "other", "bass", "mix"):
        db = levels[stem]
        cues.append(np.maximum(db, db.max() - 18))
    cues.extend(features[:, [4, 5, 6, 7, 20]].T)  # Drum bands, flux and brightness.
    for width in (1, 2, 4, 8):
        before, after = _context(features, width)
        for group in (slice(0, 4), slice(4, 8), slice(8, 20)):
            cues.append(np.log1p(np.linalg.norm(after[:, group] - before[:, group], axis=1)))
        cues.extend(_repeat_cues(lags, width))
    bar_length = np.median(np.diff(edges))
    x = np.column_stack([
        _standardize(cues), t / n, np.exp(-t / 8), np.exp(-(n - t) / 8), np.full(n, bar_length - 2),
    ])
    if version >= 5:
        vocal = _vocal_lags(levels["melody"])
        extra = [cue for width in (1, 2, 4, 8) for cue in _repeat_cues(vocal, width)]
        x = np.column_stack([x, _standardize(extra)])
    if version >= 6:
        x = np.column_stack([x, _nearby_repeats(levels)])
    return x.astype(np.float32), boundary, chorus


def section_logits(x: np.ndarray, weights: dict[str, np.ndarray]) -> np.ndarray:
    """Run the temporal convolutions exported by scripts/train_sections.py.
    Match the trailing zeros of a padded training batch at the song's end."""
    widths = weights.get("widths", (3, 5, 1))  # v4 and v5 have fixed kernels
    trailing = sum(width // 2 for width in widths)
    total = np.zeros((len(x), weights[f"b{len(widths) - 1}"].shape[1]), np.float32)
    for model in range(len(weights["b0"])):
        hidden = np.pad(x, ((0, trailing), (0, 0)))
        for layer, width in enumerate(widths):
            if width > 1:
                padding = width // 2
                padded = np.pad(hidden, ((padding, padding), (0, 0)))
                hidden = np.concatenate([padded[i : i + len(hidden)] for i in range(width)], axis=1)
            hidden = hidden @ weights[f"w{layer}"][model] + weights[f"b{layer}"][model]
            if width > 1:
                np.maximum(hidden, 0, out=hidden)
        total += hidden[:len(x)]
    return total / len(weights["b0"])


def learned_phrases(edges, features, levels, weights, version):
    x, boundary, chorus = section_inputs(edges, features, levels, version=version)
    cut, inside, start, end = section_logits(x, weights).T
    if version >= 5:
        # An entrance or an exit can justify a cut even if the backing
        # track carries on. Use the stronger event, never count both.
        cut += 0.2 * np.maximum(start, end)
    # Keep the steady-passage veto and the four-bar minimum from v3.
    cut[~np.isfinite(boundary)] = -np.inf
    cuts = phrase_cuts(cut, cost=-0.45, prior=0.75)
    # Reward a chorus that fits both endpoints as well as its contents.
    score = 0.75 * inside + 0.25 * (chorus - 0.55)
    for i, j in zip(cuts, cuts[1:]):
        score[i:j] += 0.2 * (start[i] + (end[j] if j < len(end) else 0))
    labels = phrase_labels(cuts, levels, score, threshold=-0.2)
    if version >= 6:
        roles = {k.removeprefix("role_"): v for k, v in weights.items() if k.startswith("role_")}
        role_scores = section_logits(x, roles)[:, 4:]
        labels = phrase_roles(cuts, labels, role_scores)
    return cuts, labels


def phrase_roles(cuts: list[int], labels: list[str], scores: np.ndarray) -> list[str]:
    """A transition can occupy the outer phrase of a multi-phrase chorus.
    Keep at least one chorus phrase, and never split a run in the middle."""
    result = labels.copy()
    for k, (i, j) in enumerate(zip(cuts, cuts[1:])):
        pre, post, _, intro, outro = scores[i:j].mean(0)
        choices = [(0.0, labels[k])]
        chorus = labels[k] == "chorus"
        if k == 0 and not chorus:
            choices.append((intro, "intro"))
        if k == len(labels) - 1 and not chorus:
            choices.append((outro, "outro"))
        # The scores are logits. Post-choruses are particularly easy to
        # confuse with a verse, so require stronger evidence there.
        follows = k + 1 < len(labels) and labels[k + 1] == "chorus"
        if follows and (not chorus or k == 0 or labels[k - 1] != "chorus"):
            choices.append((pre - 1.5, "prechorus"))
        # Check the final label on the left. If it became a pre-chorus,
        # this may be the last remaining phrase of the chorus.
        if k > 0 and result[k - 1] == "chorus" and (not chorus or not follows):
            choices.append((post - 1.75, "postchorus"))
        result[k] = max(choices, key=lambda pair: pair[0])[1]
    return result


def phrase_cuts(boundary: np.ndarray, *, cost: float = 0.9, prior: float = 1.0) -> list[int]:
    """Highest scoring sequence of cuts, allowing a pickup and a partial ending."""
    n = len(boundary)
    best = np.full(n + 1, -np.inf)
    best[0] = 0
    back = np.zeros(n + 1, dtype=int)
    for end in range(MIN_SECTION_BARS, n + 1):
        starts = np.arange(end - MIN_SECTION_BARS + 1)
        length = end - starts
        score = best[starts] - prior * np.maximum(0, length / 12 - 1) ** 2
        if end < n:
            penalty = np.where(length % 8 == 0, 0.0, np.where(length % 4 == 0, 0.6, 2.5))
            penalty[0] *= 0.25
            score += boundary[end] - cost - prior * penalty
        start = int(np.argmax(score))
        best[end], back[end] = score[start], start
    cuts = [n]
    while cuts[-1]:
        cuts.append(int(back[cuts[-1]]))
    return cuts[::-1]


def phrase_labels(
    cuts: list[int], levels: dict[str, np.ndarray], chorus: np.ndarray, *, threshold: float = 0.55,
) -> list[str]:
    """Prefer sung repeats. A quiet verse can follow the intro before the drums enter."""
    typical = np.median(levels["mix"])
    voice, drums = (np.percentile(levels[k], 90) for k in ("vocals", "drums"))
    labels = []
    for start, end in zip(cuts, cuts[1:]):
        span = slice(start, end)
        sung = voice <= typical - 25 or levels["vocals"][span].mean() >= voice - 15
        no_drums = drums > typical - 25 and levels["drums"][span].mean() < drums - 18
        delta = levels["mix"][span].mean() - typical
        sparse = not sung or delta < -3 or no_drums
        if sung and chorus[span].mean() + 0.15 * np.clip(delta, -3, 3) > threshold:
            label = "chorus"
        elif sparse and start == 0:
            label = "intro"
        elif sparse and end == len(chorus):
            label = "outro"
        elif not sung:
            label = "instrumental"
        elif delta < -3 and no_drums:
            label = "break"
        else:
            label = "verse"
        labels.append(label)
    return labels


def sections(stems: dict[str, np.ndarray], samplerate: int, bars: list[float], duration: float) -> list[dict]:
    """[{start, end, label, bars}] covering the song, cut on its bar lines.
    Silence before the music is "start" and after it "end"."""
    edges = np.array([b for b in bars if b < duration] + [duration], float)
    if len(edges) < 2 * MIN_SECTION_BARS + 1:
        return []
    features, levels = bar_features(stems, samplerate, edges)
    return sections_from_bars(edges, features, levels)


def sections_from_bars(
    edges: np.ndarray, features: np.ndarray, levels: dict[str, np.ndarray], *, version: int = VERSION,
    soft_limit_bars: int | None = None, weights: dict[str, np.ndarray] | None = None,
) -> list[dict]:
    """Run detectors on identical bar features, including for cross-validation."""
    if len(features) < 2 * MIN_SECTION_BARS:
        return []
    heard = np.nonzero(levels["mix"] > levels["mix"].max() - SILENT_DB)[0]
    if heard.size == 0:
        return []
    first, last = int(heard[0]), int(heard[-1]) + 1
    musical = slice(first, last)
    # The repeat score needs a full set of stems and room for a repeat.
    full = {"drums", "bass", "other", "vocals", "chroma"} <= levels.keys() and features.shape[1] == 21
    if version >= 3 and last - first >= 16 and full:
        music = {name: values[musical] for name, values in levels.items()}
        if version >= 4:
            if version >= 5 and "melody" not in music:
                version = 4
            cuts, labels = learned_phrases(
                edges[first : last + 1], features[musical], music,
                section_weights(version) if weights is None else weights, version,
            )
        else:
            boundary, chorus = section_scores(features[musical], music)
            cuts = phrase_cuts(boundary)
            labels = phrase_labels(cuts, music, chorus)
    else:
        cuts = segment(features[musical], soft_limit_bars=soft_limit_bars)
        labels = label_sections(cuts, levels, musical)
    cuts, labels = merge_sections(cuts, labels)
    cuts = [c + first for c in cuts]

    out = []
    if first > 0:
        out.append(("start", 0, first))
    out += [(label, a, b) for label, a, b in zip(labels, cuts, cuts[1:])]
    if last < len(edges) - 1:
        out.append(("end", last, len(edges) - 1))
    return [
        {"start": round(float(edges[a]), 3), "end": round(float(edges[b]), 3), "label": label, "bars": b - a}
        for label, a, b in out
    ]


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
