"""Offline checks of the benchmark against small, hand-scored timelines."""

import io
import sys
import zipfile
from pathlib import Path

import numpy as np

import analysis

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

import section_corpus as corpus  # noqa: E402
from section_limits import max_loops, max_time_f1  # noqa: E402
from section_metrics import Span, f1, matches, measure, paired_interval, playable, reference  # noqa: E402
from section_refinement import refine  # noqa: E402


def test_loop_limits_require_both_ends_and_a_gap_between_runs():
    edges = np.arange(25) * 2
    cuts = [0, 4, 8, 12, 16, 20, 24]
    first = Span(8, 24, "chorus")
    assert max_loops(edges, [first], cuts, single=True) == 0
    assert max_loops(edges, [first], cuts) == 1
    assert max_loops(edges, [first, Span(25, 40, "chorus")], cuts) == 1
    assert max_loops(edges, [first, Span(32, 48, "chorus")], cuts) == 2
    assert max_time_f1([(1, 8), (7, 8)], 8) == 0.875


def test_refinement_keeps_an_unchanged_call_and_respects_the_next_run():
    edges = np.arange(33)
    calls = [Span(4, 12, "chorus"), Span(16, 24, "chorus")]
    starts, ends = np.array([4, 4, 16]), np.array([16, 12, 26])
    # The strongest match would swallow the gap before the next chorus.
    assert refine(edges, calls, starts, ends, np.array([1, 0.4, 0.9])) == [
        calls[0], Span(16, 26, "chorus"),
    ]


def test_score_playable_sections_and_join_only_chorus_targets():
    truth = reference([
        (0, "silence"), (4, "verse2"), (12, "prechorus"), (16, "chorus"),
        (24, "chorusinst"), (32, "postchorus"), (40, "end"), (42, "end"),
    ])
    ours = playable([
        {"start": 0, "end": 4, "label": "start"},
        {"start": 4, "end": 18, "label": "verse"},
        {"start": 18, "end": 36, "label": "chorus"},
        {"start": 36, "end": 40, "label": "outro"},
        {"start": 40, "end": 42, "label": "end"},
    ])
    scores = measure(ours, truth)
    assert scores["Cuts ±1s"] == (0, 2, 4)
    assert scores["Cuts ±3s"] == (1, 2, 4)
    assert scores["Chorus starts ±3s"] == (1, 1, 1)
    assert scores["Chorus ends ±3s"] == (0, 1, 1)
    assert scores["Chorus loops ±3s"] == (0, 1, 1)
    assert scores["Any start near chorus ±3s"] == (1, 3, 1)
    assert scores["Any span fitting chorus ±3s"] == (0, 3, 1)
    assert scores["chorus seconds"] == (14, 18, 16)
    assert scores["verse seconds"] == (8, 14, 8)
    assert measure(ours, truth, shift=2)["Chorus loops ±3s"] == (1, 1, 1)
    assert measure([], truth)["Chorus starts ±3s"] == (0, 0, 1)


def test_opposite_ends_of_different_predictions_do_not_make_one_loop():
    truth = [Span(10, 30, "chorus")]
    ours = [Span(10, 18, "chorus"), Span(22, 30, "chorus")]
    scores = measure(ours, truth)
    assert scores["Chorus starts ±3s"] == scores["Chorus ends ±3s"] == (1, 2, 1)
    assert scores["Chorus loops ±3s"] == (0, 2, 1)


def test_adjacent_phrases_are_not_part_of_the_chorus():
    truth = reference([(0, "prechorus2"), (8, "chorus2"), (24, "postchorus"), (32, "end")])
    scores = measure(truth, truth)
    assert scores["prechorus seconds"] == (8, 8, 8)
    assert scores["chorus seconds"] == (16, 16, 16)
    assert scores["postchorus seconds"] == (8, 8, 8)
    assert scores["Chorus loops ±3s"] == (1, 1, 1)
    longer = [Span(0, 32, "chorus")]
    assert measure(longer, truth)["Chorus loops ±3s"] == (0, 1, 1)


def test_earliest_match_preserves_later_hits_and_never_reuses_one():
    ours = [Span(2, 6, "verse"), Span(6, 12, "chorus")]
    truth = [Span(5, 9, "verse"), Span(9, 12, "chorus")]
    assert matches(ours, truth, 3) == (2, 2, 2)
    assert matches(ours[1:], truth, 3) == (1, 1, 2)


def test_pool_counts_and_resample_songs_together():
    songs = np.array([[[1, 2, 3]], [[0, 0, 0]], [[3, 3, 3]]])
    assert f1(songs.sum(axis=0))[0] == 8 / 11
    assert np.all(paired_interval(np.stack([songs, songs], axis=1)) == 0)


def test_length_penalty_is_optional_and_allows_longer_phrases():
    features = np.zeros((48, 3))
    assert analysis.segment(features) == [0, 48]
    assert analysis.segment(features, soft_limit_bars=16) == [0, 24, 48]


def test_new_corpus_has_separate_development_and_test_recordings():
    assert len(set(corpus.SPLITS["dev"])) == 40
    assert len(set(corpus.SPLITS["test"])) == 60
    assert set(corpus.SPLITS["dev"]).isdisjoint(corpus.SPLITS["test"])
    assert len(set(corpus.FRESH)) == 48
    assert set(corpus.FRESH).isdisjoint(corpus.TRACKS)
    assert len(set(corpus.UNSEEN)) == 64
    assert set(corpus.UNSEEN).isdisjoint(corpus.TRACKS + corpus.FRESH)
    assert len(corpus.TRAIN) == len(set(corpus.TRAIN)) == 500
    assert len(corpus.HOLDOUT) == len(set(corpus.HOLDOUT)) == 100
    assert set(corpus.TRAIN).isdisjoint(corpus.HOLDOUT)
    assert set(corpus.TRACKS + corpus.FRESH + corpus.UNSEEN) <= set(corpus.TRAIN)


def test_upgrading_the_feature_cache_preserves_the_original_grid(tmp_path):
    key = "demo"
    edges = np.array([0, 0.3, 0.75, 1.0])
    features = np.ones((3, 21))
    levels = {"mix": np.array([-10, -8, -9])}
    previous = tmp_path / corpus.LEGACY_FEATURES / f"{key}.npz"
    corpus.save_bars(previous, edges, features, levels)
    assert "melody" not in corpus.load(tmp_path, key)[2]
    stems = {"vocals": np.zeros((2, corpus.RATE), np.float32)}
    corpus.extract(tmp_path / corpus.FEATURES / previous.name, stems, tracker=None)
    times, inputs, updated = corpus.load(tmp_path, key)
    np.testing.assert_array_equal(times, edges)
    np.testing.assert_array_equal(inputs, features)
    np.testing.assert_array_equal(updated["mix"], levels["mix"])
    assert updated["melody"].shape[:2] == (3, 4)
    assert "melody" not in corpus.read_bars(previous)[2]


def test_remote_zip_reads_directory_then_only_requested_track(monkeypatch):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("song.wav", b"test audio")
        archive.writestr("unrelated.wav", bytes(14 << 20))
    data = buffer.getvalue()
    requests = []

    def fetch(start, end):
        requests.append((start, end))
        return data[start:end]

    monkeypatch.setattr(corpus, "ARCHIVE_SIZE", len(data))
    monkeypatch.setattr(corpus.RemoteZip, "_fetch", staticmethod(fetch))
    with zipfile.ZipFile(corpus.RemoteZip()) as archive:
        assert archive.read("song.wav") == b"test audio"
    assert len(requests) == 2
    assert requests[1][1] < requests[0][0]
