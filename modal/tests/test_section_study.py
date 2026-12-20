"""Small hand-checkable cases without network, cached songs or training."""

import itertools
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

import section_corpus as corpus
from section_metrics import Span
from section_sequence import Sequence, gold, partition
from section_spans import Song, proposals, schedule
from section_study import GROUPS, RESERVE, beat_counts


def test_reserve_and_training_manifests():
    assert list(GROUPS) == corpus.TRAIN
    assert [list(GROUPS.values()).count(i) for i in range(5)] == [100] * 5
    assert len(RESERVE) == len(set(RESERVE)) == 74
    assert not set(RESERVE).intersection(corpus.TRAIN + corpus.HOLDOUT)


def test_schedule_accounts_for_gap_and_can_abstain():
    starts = np.array([0, 4, 8, 7])
    ends = np.array([4, 12, 12, 12])
    scores = np.array([0.4, 0.7, 0.4, 0.6])
    assert schedule(starts, ends, scores, 12) == [(0, 4), (8, 12)]
    assert schedule(starts, ends, -scores, 12) == []


def test_beat_metric_distinguishes_pickups_and_wrong_length():
    beats = np.array([1, 1.5, 2, 2.5, 3])
    truth = [Span(0, 4, "chorus")]
    # Even a pickup/tail outside the annotated grid must keep its duration.
    assert beat_counts([Span(0.2, 4.2, "chorus")], truth, beats) == (1, 1, 1)
    assert beat_counts([Span(0.2, 3.8, "chorus")], truth, beats) == (0, 1, 1)
    assert beat_counts([Span(0.3, 4.3, "chorus")], truth, beats) == (0, 1, 1)
    assert beat_counts([], [], beats) == (0, 0, 0)


def test_partition_and_both_gradients_by_enumeration():
    # Enumerate every legal path independently, including repeated labels
    # and a shorter song in the same batch. Padded positions have no mass.
    rng = np.random.default_rng(73)
    lengths = np.array([2, 5])
    trans = rng.normal(size=(5, 2, 2, 2))
    span = rng.normal(size=(5, 2, 3, 2))
    value, dt, ds = partition(trans, span, lengths)
    expected_t, expected_s = np.zeros_like(dt), np.zeros_like(ds)
    expected = 0
    for song, n in enumerate(lengths):
        paths = []
        for boundaries in itertools.product((False, True), repeat=n - 1):
            cuts = [0, *(np.flatnonzero(boundaries) + 1), n]
            if max(np.diff(cuts)) > 3:
                continue
            for states in itertools.product([0, 1], repeat=len(cuts) - 1):
                path = []
                prev = 0
                for (a, b), state in zip(itertools.pairwise(cuts), states):
                    path.append(((a, song, prev, state), (b - 1, song, b - a - 1, state)))
                    prev = state
                paths.append(path)
        weights = np.exp([sum(trans[i] + span[j] for i, j in path) for path in paths])
        expected += np.log(weights.sum())
        for path, prob in zip(paths, weights / weights.sum()):
            for i, j in path:
                expected_t[i] += prob
                expected_s[j] += prob
    assert value == pytest.approx(expected)
    np.testing.assert_allclose(dt, expected_t, atol=1e-12)
    np.testing.assert_allclose(ds, expected_s, atol=1e-12)


def steady(n=64):
    levels = {k: np.zeros(n) for k in ("mix", "vocals", "drums")}
    return Song(
        np.arange(n + 1) * 2, levels, np.zeros((n, 4)), np.zeros((n, 9)), np.full(n, -np.inf), np.zeros(n)
    )


def test_veto_and_long_spans():
    song = steady()
    i, j, x, cuts = proposals(song)
    assert len(i) == len(j) == len(x) == 0
    assert cuts == [0, 64]
    assert song.assemble([], cuts) == [Span(0, 128, "verse")]
    from section_sequence import design

    tx, sx = design(song, 32)
    model = Sequence(np.zeros((tx.shape[-1], 4)), np.zeros((sx.shape[-1], 2)))
    assert model.predict(song) == [Span(0, 128, "verse")]


def test_projected_training_labels_and_timeline():
    song = steady()
    truth = [Span(0, 20, "verse"), Span(20, 21, "break"), Span(21, 128, "chorus")]
    assert list(gold(song, truth, 32)) == [(0, 10, 0, 0), (10, 37, 0, 1), (37, 64, 1, 1)]
    # No orphan three-bar fragments outside a selected run.
    out = song.assemble([(10, 22)], [0, 8, 16, 24, 32, 64])
    assert out == [Span(0, 20, "verse"), Span(20, 44, "chorus"), Span(44, 64, "verse"), Span(64, 128, "verse")]


def test_grid_bound_requires_phase_and_duration():
    from section_study import reachable

    beats = np.arange(30) / 2
    edges = np.arange(8) * 2
    truth = [Span(0, 8, "chorus"), Span(0.5, 8.5, "chorus"), Span(0.2, 7.8, "chorus")]
    assert list(reachable(edges, truth, beats)) == [True, False, False]


def test_training_uses_the_same_trimmed_clock_for_inputs_and_targets(monkeypatch):
    from types import SimpleNamespace

    from section_study import analysis, train_example

    edges = np.arange(20) + 0.1234
    features = np.arange(19)
    levels = {"mix": np.r_[-100, np.zeros(17), -100]}

    def inputs(grid, bars, stems, version):
        np.testing.assert_array_equal(bars, np.arange(1, 18))
        np.testing.assert_array_equal(stems["mix"], np.zeros(17))
        assert version == 6
        return (grid,)

    monkeypatch.setattr(analysis, "section_inputs", inputs)
    trainer = SimpleNamespace(targets=lambda grid, truth, version: grid)
    x, y = train_example((edges, features, levels), [], trainer)
    np.testing.assert_array_equal(x, np.round(edges[1:-1], 3))
    np.testing.assert_array_equal(x, y)
