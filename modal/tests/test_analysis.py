"""modal/analysis.py on synthetic songs. The beat tracker itself is only run
when beat_this and its checkpoint are installed (BEAT_THIS_CHECKPOINT)."""

from __future__ import annotations

import base64
import os

import numpy as np
import pytest

import analysis

SR = 44100


def note_freq(midi):
    return 440.0 * 2 ** ((midi - 69) / 12)


def tone(midi, dur):
    # Fundamental and octave only: a third partial (a fifth up) would blur
    # the key. The key signals are from stemkit's python/tests/test_key.py.
    t = np.arange(int(SR * dur)) / SR
    f = note_freq(midi)
    return np.sin(2 * np.pi * f * t) + 0.5 * np.sin(2 * np.pi * 2 * f * t)


def chord(midis, dur):
    return sum(tone(m, dur) for m in midis)


def a_minor():
    am, dm, em = chord([57, 60, 64], 1.0), chord([62, 65, 69], 1.0), chord([64, 67, 71], 1.0)
    scale = np.concatenate([tone(m, 0.25) for m in [57, 59, 60, 62, 64, 65, 67, 69]])
    return np.concatenate([am, dm, am, em, am, dm, am, am, scale])


def g_major():
    g, c, d = chord([43, 55, 59, 62], 3.0), chord([48, 55, 60, 64], 1.0), chord([50, 57, 62, 66], 1.0)
    scale = np.concatenate([tone(m, 0.25) for m in [55, 57, 59, 60, 62, 64, 66, 67]])
    return np.concatenate([g, scale, c, d, g])


def d_flat_major():
    i, iv, v = chord([49, 53, 56], 1.0), chord([54, 58, 61], 1.0), chord([56, 60, 63], 1.0)
    scale = np.concatenate([tone(m, 0.25) for m in [49, 51, 53, 54, 56, 58, 60, 61]])
    return np.concatenate([i, iv, i, v, i, scale, i])


def c_minor_with_a_long_v():
    # i - v - VI - v, the v chord as long as the i: Krumhansl–Kessler
    # profiles took the v for the tonic and called it G minor, as they did
    # Rolling in the Deep.
    cm, gm, ab = chord([48, 51, 55], 2.0), chord([55, 58, 62], 2.0), chord([56, 60, 63], 2.0)
    return np.concatenate([cm, gm, ab, gm] * 2)


@pytest.mark.parametrize(
    "signal, tonic, mode, camelot",
    [
        (a_minor, 9, "minor", "8A"),
        (g_major, 7, "major", "9B"),
        (d_flat_major, 1, "major", "3B"),
        (c_minor_with_a_long_v, 0, "minor", "5A"),
    ],
)
def test_key(signal, tonic, mode, camelot):
    key = analysis.detect_key(signal(), SR)
    assert (key["tonic"], key["mode"], key["camelot"]) == (tonic, mode, camelot)
    assert key["confidence"] > 0


def test_noise_has_a_flat_chroma():
    vec = analysis.chroma(np.random.default_rng(0).standard_normal(SR * 20), SR)
    assert vec.max() / vec.min() < 1.15


@pytest.mark.parametrize("midi", [44, 45, 46])
def test_low_notes_keep_their_pitch_class(midi):
    # A♭2, A2 and B♭2 are 6–7 Hz apart: with 5.4 Hz bins a low A♭ counted as
    # much toward A as toward A♭, so a minor third read as a major one.
    vec = analysis.chroma(tone(midi, 4.0), SR)
    assert vec.argmax() == midi % 12
    assert np.sort(vec)[-2] < 0.1 * vec.max()


def test_silence_has_no_key():
    assert analysis.detect_key(np.zeros(SR * 2), SR) is None


def test_camelot_wheel():
    assert analysis.camelot(0, "major") == "8B"
    assert analysis.camelot(9, "minor") == "8A"
    assert analysis.camelot(6, "major") == "2B"
    assert analysis.camelot(4, "minor") == "9A"


# ---- bars ------------------------------------------------------------------


def test_bars_fill_a_missed_downbeat_and_drop_an_extra_one():
    true = np.arange(0.5, 60, 2.0)  # 120 BPM, first downbeat at 0.5 s
    found = np.delete(true, [5, 12, 13])  # misses three, two in a row
    found = np.sort(np.append(found, [20.9]))  # and adds one mid-bar
    bars = analysis.clean_bars(found, 60.0)
    assert np.allclose(bars[: len(true)], true, atol=0.02)
    assert bars[-1] < 60


def test_bars_run_on_to_the_start_and_end():
    bars = analysis.clean_bars(np.arange(10.5, 50, 2.0), 60.0)
    assert bars[0] == pytest.approx(0.5, abs=0.02)
    assert 58 <= bars[-1] < 60


def test_grid_bpm_and_beats():
    beats = np.arange(0.5, 90, 0.5)
    grid = analysis.beat_grid(beats, beats[::4], 90.0)
    assert grid["bpm"] == pytest.approx(120, abs=0.1)
    assert grid["beats"][0] == [0.5, True]
    assert [b[1] for b in grid["beats"][:5]] == [True, False, False, False, True]
    assert np.allclose([b[0] for b in grid["beats"][:8]], beats[:8], atol=1e-3)


def test_grid_follows_swung_beats_within_a_bar():
    bars = np.arange(0.0, 64, 2.0)
    swung = np.sort(np.concatenate([bars, bars + 0.5, bars + 1.06, bars + 1.5]))
    grid = analysis.beat_grid(swung, bars, 64.0)
    assert grid["beats"][2][0] == pytest.approx(1.06, abs=1e-3)


def test_grid_without_downbeats_uses_beats_in_fours():
    beats = np.arange(0.25, 60, 0.6)  # 100 BPM
    grid = analysis.beat_grid(beats, np.array([]), 60.0)
    assert grid["bpm"] == pytest.approx(100, abs=0.5)


def test_no_beats_no_grid():
    assert analysis.beat_grid(np.array([]), np.array([]), 60.0) == {
        "beats": [], "bars": [], "bpm": None,
    }  # fmt: skip


# ---- the rest --------------------------------------------------------------


def kick_and_bass(seconds=32, bpm=120):
    """A kick on every beat, louder on the one, and a bass note on the one."""
    n = int(seconds * SR)
    t = np.arange(int(0.12 * SR)) / SR
    # A falling sine with a click on top, as a kick drum is: a bare 60 Hz
    # sine is tracked ~150 ms late, since nothing marks its onset.
    click = 0.3 * np.random.default_rng(0).standard_normal(t.size) * np.exp(-t * 200)
    kick = np.sin(2 * np.pi * 60 * t * np.exp(-t * 8)) * np.exp(-t * 20) + click
    drums, bass = np.zeros(n), np.zeros(n)
    beat = 60 / bpm
    for k in range(int(seconds / beat)):
        at = int(k * beat * SR)
        end = min(n, at + kick.size)
        drums[at:end] += kick[: end - at] * (1.0 if k % 4 == 0 else 0.5)
        if k % 4 == 0:
            bass[at : min(n, at + int(beat * SR))] += 0.3 * np.sin(
                2 * np.pi * 55 * np.arange(min(n, at + int(beat * SR)) - at) / SR
            )
    return drums, bass


def test_downbeat_confidence():
    drums, bass = kick_and_bass()
    grid = analysis.beat_grid(np.arange(0, 32, 0.5), np.arange(0, 32, 2.0), 32.0)["beats"]
    assert analysis.downbeat_confidence(drums, bass, SR, grid) > 0.3
    # Shifted a beat, the "one" is a weak beat.
    shifted = analysis.beat_grid(np.arange(0, 32, 0.5), np.arange(0.5, 32, 2.0), 32.0)["beats"]
    assert analysis.downbeat_confidence(drums, bass, SR, shifted) < 0


def test_loudness_gain():
    t = np.arange(SR * 10) / SR
    tone = np.stack([0.1 * np.sin(2 * np.pi * 1000 * t)] * 2)
    quiet, loud = analysis.loudness(tone, SR), analysis.loudness(tone * 9, SR)
    assert quiet["lufs"] < loud["lufs"]
    # A steady tone has little headroom to spare: it's brought to -14 LUFS.
    assert quiet["lufs"] + quiet["gainDb"] == pytest.approx(-14, abs=0.01)
    assert loud["gainDb"] < 0
    # Sharp clicks are quiet for their peak: the -1 dBFS ceiling wins.
    clicks = np.zeros((2, SR * 10))
    clicks[:, :: SR // 4] = 0.5
    capped = analysis.loudness(clicks, SR)
    assert capped["peakDb"] + capped["gainDb"] == pytest.approx(-1, abs=0.01)
    assert analysis.loudness(np.zeros((2, SR)), SR) is None


def test_downbeats_every_beat_fall_back_to_bars_of_four():
    beats = np.arange(0.5, 60, 0.5)
    grid = analysis.beat_grid(beats, beats, 60.0)
    assert grid["bpm"] == pytest.approx(120, abs=0.1)
    assert grid["bars"][0] == pytest.approx(0.5)


def test_overview():
    drums, bass = kick_and_bass(8)
    out = analysis.overview({"drums": np.stack([drums] * 2), "bass": np.stack([bass] * 2)})
    levels = {k: np.frombuffer(base64.b64decode(v), np.uint8) for k, v in out.items()}
    assert all(v.size == analysis.OVERVIEW_BINS for v in levels.values())
    assert max(v.max() for v in levels.values()) == 255


def test_analyze_keeps_going_when_a_part_fails():
    drums, bass = kick_and_bass(16)
    stems = {
        "vocals": np.stack([a_minor()[: drums.size] * 0.1] * 2),
        "drums": np.stack([drums] * 2),
        "bass": np.stack([bass] * 2),
        "other": np.zeros((2, drums.size)),
    }

    def broken(mix, sr):
        raise RuntimeError("no GPU")

    out = analysis.analyze(stems, SR, beats=broken)
    assert out["version"] == analysis.VERSION
    assert out["bars"] == [] and "beats" in out["errors"]
    assert out["key"]["tonic"] == 9
    assert out["loudness"]["lufs"] < 0
    assert set(out["overview"]) == set(stems)


@pytest.mark.skipif(
    not os.environ.get("BEAT_THIS_CHECKPOINT"), reason="needs beat_this and its checkpoint"
)
def test_beat_this_on_a_click_track():
    drums, bass = kick_and_bass(30, bpm=128)
    stems = {"drums": np.stack([drums] * 2), "bass": np.stack([bass] * 2)}
    tracker = analysis.beat_tracker("cpu", os.environ["BEAT_THIS_CHECKPOINT"])
    out = analysis.analyze(stems, SR, beats=tracker)
    assert out["bpm"] == pytest.approx(128, abs=1)
    beat = 60 / 128
    for t in out["bars"][1:]:  # every bar line on a kick
        assert abs(t / beat - round(t / beat)) * beat < 0.015


def test_smoothing_places_beats_between_frames():
    true = 0.3 + np.arange(64) * 60 / 123
    framed = np.round(true * 50) / 50  # the tracker's 20 ms frames
    smoothed = analysis.smooth_beats(framed)
    assert np.abs(smoothed - true)[4:-4].max() < 0.004
    # A tempo change is followed, not averaged over.
    jump = np.concatenate([true[:32], true[31] + np.arange(1, 33) * 60 / 90])
    assert np.allclose(analysis.smooth_beats(jump)[30:34], jump[30:34], atol=0.002)


# ---- sections ----------------------------------------------------------------

BAR = 2.0  # 120 BPM, four beats


def structured_song(sr=22050, plan=(("intro", 8), ("verse", 16), ("chorus", 8), ("verse", 16), ("chorus", 8), ("outro", 8))):
    """Stems of a song laid out as `plan`: the intro and outro are chords
    alone, verses add soft drums, bass and a voice, choruses are everything
    6 dB up on other chords."""
    rng = np.random.default_rng(1)
    bar = int(BAR * sr)
    total = sum(n for _, n in plan) * bar
    stems = {name: np.zeros(total, np.float32) for name in ("vocals", "drums", "bass", "other")}
    t = np.arange(bar) / sr
    beat = bar // 4
    kick = np.sin(2 * np.pi * 60 * t[:beat]) * np.exp(-t[:beat] * 30)
    hat = rng.standard_normal(beat // 8) * np.exp(-np.arange(beat // 8) / 200)
    at = 0
    for label, n in plan:
        loud = 2.0 if label == "chorus" else 1.0
        roots = (57, 60, 64) if label == "chorus" else (48, 52, 55)
        for _ in range(n):
            seg = slice(at, at + bar)
            if label == "silence":
                at += bar
                continue
            stems["other"][seg] = 0.1 * loud * sum(np.sin(2 * np.pi * note_freq(m) * t) for m in roots)
            if label in ("verse", "chorus"):
                drums = np.zeros(bar)
                for k in range(4):
                    drums[k * beat : (k + 1) * beat] += 0.5 * kick
                    drums[k * beat + beat // 2 : k * beat + beat // 2 + hat.size] += 0.2 * hat
                stems["drums"][seg] = loud * drums
                stems["bass"][seg] = 0.3 * loud * np.sin(2 * np.pi * note_freq(roots[0] - 24) * t)
                stems["vocals"][seg] = 0.2 * loud * np.sin(2 * np.pi * note_freq(roots[2] + 12) * t)
            at += bar
    return {k: v[None, :] for k, v in stems.items()}, sr, [i * BAR for i in range(total // bar)], total / sr


def test_sections_of_a_structured_song():
    stems, sr, bars, duration = structured_song()
    found = analysis.sections(stems, sr, bars, duration)
    assert [s["label"] for s in found] == ["intro", "verse", "chorus", "verse", "chorus", "outro"]
    assert [s["bars"] for s in found] == [8, 16, 8, 16, 8, 8]
    assert found[0]["start"] == 0 and found[-1]["end"] == duration


def test_sections_mark_silence_at_the_ends():
    stems, sr, bars, duration = structured_song(plan=(("silence", 2), ("verse", 8), ("chorus", 8), ("silence", 2)))
    found = analysis.sections(stems, sr, bars, duration)
    assert found[0]["label"] == "start" and found[0]["bars"] == 2
    assert found[-1]["label"] == "end" and found[-1]["bars"] == 2


def test_short_or_gridless_songs_have_no_sections():
    stems, sr, bars, duration = structured_song(plan=(("verse", 6),))
    assert analysis.sections(stems, sr, bars, duration) == []
    assert analysis.sections(stems, sr, [], duration) == []


def test_segment_cuts_where_features_change():
    features = np.concatenate([np.zeros((8, 3)), np.full((16, 3), 3.0), np.zeros((8, 3))])
    assert analysis.segment(features) == [0, 8, 24, 32]


def test_repeated_chorus_without_any_change_in_volume():
    rng = np.random.default_rng(7)
    hook = rng.uniform(size=(8, 12))
    chroma = np.vstack([
        rng.uniform(size=(16, 12)), hook, rng.uniform(size=(16, 12)), hook, rng.uniform(size=(8, 12)), hook,
    ])
    chroma /= np.linalg.norm(chroma, axis=1, keepdims=True)
    levels = {k: np.full(64, -10.0) for k in ("vocals", "drums", "other", "bass", "mix")}
    levels["chroma"] = chroma
    features = np.zeros((64, 21))
    features[:, 8:20] = chroma / analysis.UNIT_CHROMA
    edges = np.arange(65) * BAR
    found = analysis.sections_from_bars(edges, features, levels)
    assert [(s["start"], s["end"]) for s in found if s["label"] == "chorus"] == [
        (32, 48), (80, 96), (112, 128),
    ]
    assert all(s["bars"] >= analysis.MIN_SECTION_BARS for s in found)
    assert all(a["end"] == b["start"] for a, b in zip(found, found[1:]))


def test_phrase_prior_does_not_cut_constant_music():
    levels = {k: np.full(64, -10.0) for k in ("vocals", "drums", "other", "bass", "mix")}
    levels["chroma"] = np.eye(12)[np.zeros(64, int)]
    sections = analysis.sections_from_bars(np.arange(65) * BAR, np.ones((64, 21)), levels)
    assert sections == [{"start": 0, "end": 128, "label": "verse", "bars": 64}]


def test_vocal_repeats_preserve_beat_order_and_discount_silence():
    rate = 22050
    t = np.arange(rate // 2) / rate
    notes = [np.sin(2 * np.pi * hz * t) for hz in (220, 330, 440, 550)]
    line = np.concatenate(notes)
    mono = np.zeros(32 * len(line), np.float32)
    mono[:4 * len(line)] = np.tile(line, 4)
    mono[8 * len(line):9 * len(line)] = np.concatenate(notes[::-1])
    mono[16 * len(line):17 * len(line)] = 0.5 * line
    mono[24 * len(line):25 * len(line)] = 0.001 * line
    vocal = analysis.vocal_spectrum(mono, rate, np.arange(33) * BAR)
    lags = analysis._vocal_lags(vocal)
    origin = len(vocal) - 1
    assert lags[0, origin] == 0
    assert lags[0, origin + 16] > 0.85
    assert lags[0, origin + 8] < 0.3
    assert lags[0, origin + 24] < 0.3
    assert lags[16, origin - 16] == lags[0, origin + 16]


def test_vocal_spectrum_is_finite_when_no_frame_fits():
    vocal = analysis.vocal_spectrum(np.zeros(100), 44100, np.arange(21) / 100)
    assert vocal.shape[:2] == (20, 4)
    assert not vocal.any()
    assert np.isfinite(analysis._vocal_lags(vocal)).all()


def test_adjacent_roles_need_support_and_cannot_replace_a_chorus():
    cuts = [0, 8, 16, 24, 32, 40, 48]
    labels = ["verse", "verse", "chorus", "verse", "verse", "verse"]
    scores = np.zeros((48, len(analysis.SECTION_ROLES)))
    scores[:24, 0] = 3
    scores[16:, 1] = 4
    assert analysis.phrase_roles(cuts, labels, scores) == [
        "verse", "prechorus", "chorus", "postchorus", "verse", "verse",
    ]
    assert analysis.phrase_roles(cuts, labels, scores * 0.1) == labels


def test_nearby_motif_comparisons_do_not_wrap():
    melody = np.eye(16)
    melody[-1] = melody[0]
    levels = {"chroma": melody, "melody": melody[:, None, :]}
    cues = analysis._nearby_repeats(levels)
    assert cues.shape == (16, 16)
    assert not cues.any()
    melody[4] = melody[0]
    cues = analysis._nearby_repeats(levels)
    assert cues[4, 4] > 0 and cues[0, 5] > 0
    assert cues[0, 4] < 0 and cues[4, 5] < 0


def test_transition_scores_can_trim_but_not_erase_or_divide_a_hook():
    roles = np.zeros((32, len(analysis.SECTION_ROLES)))
    roles[:, :2] = 3
    assert analysis.phrase_roles([0, 8, 16, 24, 32], ["chorus"] * 4, roles) == [
        "prechorus", "chorus", "chorus", "postchorus",
    ]
    assert analysis.phrase_roles([0, 8, 16], ["chorus"] * 2, roles) == ["prechorus", "chorus"]
    assert analysis.phrase_roles([0, 8], ["chorus"], roles) == ["chorus"]


@pytest.mark.parametrize(("version", "inputs", "prefix", "outputs"), [
    (4, 48, "", 4), (5, 68, "", 4), (6, 84, "", 4), (6, 84, "role_", 9),
])
def test_section_model_matches_explicit_temporal_convolutions(version, inputs, prefix, outputs):
    # Exercise the shipped file and the alignment of the first and last bars
    # without installing the training stack in the test job.
    x = np.random.default_rng(13).standard_normal((28, inputs)).astype(np.float32)
    weights = {k.removeprefix(prefix): v for k, v in analysis.section_weights(version).items() if k.startswith(prefix)}
    widths = (5, 9, 1) if version == 6 else (3, 5, 1)
    expected = []
    for model in range(2):
        h = np.pad(x, ((0, sum(w // 2 for w in widths)), (0, 0)))
        for layer, width in enumerate(widths):
            w = weights[f"w{layer}"][model].reshape(width, h.shape[1], -1)
            bias = weights[f"b{layer}"][model]
            padded = np.pad(h, ((width // 2, width // 2), (0, 0)))
            h = sum(padded[k:k + len(h)] @ w[k] for k in range(width)) + bias
            if width > 1:
                h = np.maximum(h, 0)
        expected.append(h[:len(x)])
    actual = analysis.section_logits(x, weights)
    assert actual.shape == (28, outputs)
    np.testing.assert_allclose(actual, np.mean(expected, axis=0), atol=1e-5)


def test_short_and_partial_stems_keep_the_original_detector():
    for n, width in [(12, 21), (64, 4)]:
        levels = {k: np.full(n, -10.0) for k in ("vocals", "drums", "other", "bass", "mix")}
        inputs = np.arange(n + 1) * BAR, np.ones((n, width)), levels
        assert analysis.sections_from_bars(*inputs) == analysis.sections_from_bars(*inputs, version=2)


def two_part_chroma():
    """Verse, chorus, verse, chorus, 8 bars each, every bar its own chord
    within its part, the same in both parts' repeats."""
    rng = np.random.default_rng(2)
    verse, chorus = rng.random((8, 12)), rng.random((8, 12))
    chroma = np.vstack([verse, chorus, verse, chorus])
    return chroma / np.linalg.norm(chroma, axis=1, keepdims=True)


def test_recurrence_links_bars_of_the_same_part():
    found = analysis.recurrence(two_part_chroma())
    assert (found == found.T).all() and not found.diagonal().any()
    # Each bar repeats the bar 16 on (the edges, whose 4-bar context runs
    # past the song, aside); few links run from a verse to a chorus.
    assert sum(found[i, i + 16] for i in range(12)) == 12
    across = found[:8, 8:16].sum() + found[16:24, 24:].sum() + found[:8, 24:].sum() + found[8:16, 16:24].sum()
    assert across <= 4

