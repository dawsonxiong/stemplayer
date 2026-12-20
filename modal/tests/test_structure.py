"""Local structure prototype. No recordings or model weights required."""

import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
torch = pytest.importorskip("torch")
from section_metrics import Span
from structure_data import CHECK, DEV, GROUPS, RESERVE, TRAIN
from structure_decode import decode, restore
from structure_net import EVENTS, ROLES, TAIL, C, N, Net, recurrences, targets
from structure_study import intervals, scores


def test_reserve():
    assert (len(TRAIN), len(DEV), len(CHECK)) == (371, 123, 123)
    assert len(GROUPS) == len(set(TRAIN + DEV + CHECK)) == 617
    assert len(RESERVE) == 44 and len(set(RESERVE.values())) == 25
    assert set(RESERVE).isdisjoint(GROUPS)


def test_bar_supervision():
    t = SimpleNamespace(edges=np.arange(21))
    truth = [Span(0, 4, "unknown"), Span(4, 8, "chorus"), Span(8, 12, "chorus"), Span(12, 18, "bridge")]
    y, z = targets(t, truth, truth)
    assert np.all(y[:4] == -100) and np.all(y[18:] == TAIL)
    assert np.all(y[4:12] == C)
    assert np.flatnonzero(z[:, 0]).tolist() == [4, 8, 12]
    assert np.flatnonzero(z[:, 1]).tolist() == [4]
    assert np.flatnonzero(z[:, 2]).tolist() == [12]
    assert np.flatnonzero(z[:, 3 + C]).tolist() == [4, 8]


def test_directional_links_ignore_nearby_music():
    n = 32
    levels = {
        "mix": np.zeros(n),
        "bass": np.zeros(n),
        "chroma": np.ones((n, 12)) / np.sqrt(12),
        "melody": np.zeros((n, 2, 12)),
    }
    x, links = recurrences(levels, np.zeros((n, 21)))
    assert np.isfinite(x).all() and np.isfinite(links).all()
    assert not np.tril(links[::2], 7).any()
    assert not np.triu(links[1::2], -7).any()
    assert links[0, 0, -1] > 0 and links[1, -1, 0] > 0
    assert (links.sum(2) <= 1.00001).all()


def test_decoder_respects_grid_and_keeps_repeated_verse_jumps():
    n = 32
    s = SimpleNamespace(edges=np.arange(n + 1) * 2, timing=np.zeros((n, 4)), roles=np.zeros((n, 4)))
    z = np.zeros((n, N + 1 + EVENTS))
    z[:16, ROLES.index("verse")] = 10
    z[16:, C] = 10
    z[[8, 16, 24], N + 1] = 10
    z[12, N + 1] = 1000
    legal = np.ones(n, bool)
    legal[12] = False
    assert decode(s, z, legal) == [Span(0, 16, "verse"), Span(16, 32, "verse"), Span(32, 64, "chorus")]
    assert len(decode(s, z, np.zeros(n, bool))) == 1


def test_network_reload_and_mask():
    net = Net(5).eval()
    reloaded = restore({k: v.numpy() for k, v in net.state_dict().items()})
    with torch.no_grad():
        x = torch.randn(1, 24, 5)
        sizes = torch.tensor([16])
        links = torch.zeros(1, 4, 24, 24)
        links[:, :, 0, 10] = 1
        a = net(x, links, sizes)
        b = reloaded(x[:, :16], links[:, :, :16, :16], sizes)
        torch.testing.assert_close(a[:, :16], b)


def test_cluster_bootstrap_keeps_songs_together():
    counts = np.ones((4, 2, N, 3))
    counts[::2, 0, :, 0] = 0
    counts[1::2, 1, :, 0] = 0
    assert np.all(scores(counts.sum(0)) == 0.5)
    assert np.all(intervals(counts, [0, 0, 1, 1]) == 0)


def test_second_study_groups():
    from structure_followup import LAST, LAST_TRAIN, split

    assert len(LAST) == 9 and len(LAST_TRAIN) == 558
    assert set(LAST_TRAIN) <= set(GROUPS)
    assert set(LAST).isdisjoint(set(RESERVE) | set(GROUPS))
    held = []
    for k in range(3):
        _, _, train, test = split(Path("."), f"outer{k}")
        assert set(train).isdisjoint(test)
        assert set(train) | set(test) == set(GROUPS)
        held.extend(test)
    assert sorted(held) == sorted(TRAIN)


def test_soft_support_cannot_force_adjacent_chorus_cuts():
    from section_spans import Selector, Song, proposals

    n = 32
    song = Song(np.arange(n + 1) * 2, {}, np.zeros((n, 4)), np.zeros((n, 7)), np.ones(n), np.zeros(n))
    width = proposals(song)[2].shape[1]
    selector = Selector(np.zeros(width), np.ones(width), np.zeros(width + 1), False)
    z = np.zeros((n, N + 1 + EVENTS))
    z[:, C] = 30
    z[8::8, N + 1] = 20
    assert decode(song, z, np.ones(n, bool), selector) == [Span(0, 64, "chorus")]


def test_short_inputs():
    from structure_decode import sections

    with pytest.raises(ValueError, match="16"):
        sections((np.arange(9), np.zeros((8, 21)), {}), ({}, [], None))
