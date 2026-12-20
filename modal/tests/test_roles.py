"""Role study checks with no corpus, network or saved models required."""

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from role_data import DEV, ROLES, TEST, TRAIN, VALIDATION, canonical, corpus
from role_metrics import (
    confusion,
    end_counts,
    phrase_counts,
    reference_cuts,
    transition_limits,
)
from section_metrics import Span
from section_study import GROUPS, RESERVE


def test_roles_fresh_tracks_and_training_groups_do_not_overlap():
    assert len(set(TEST)) == len(TEST) == 40
    assert len(TRAIN) == len(set(TRAIN)) == 465
    assert set(TRAIN) <= set(corpus.TRAIN)
    listening = (corpus.ROOT / "scripts/listening/songs.txt").read_text().splitlines()
    assert set(TEST).isdisjoint(corpus.TRAIN + corpus.HOLDOUT + RESERVE + listening)
    assert set(DEV + VALIDATION) == set(TRAIN)
    assert set(map(GROUPS.get, DEV)).isdisjoint(map(GROUPS.get, VALIDATION))


def test_aliases_do_not_create_fake_unknown_verses():
    assert canonical("bridge2") == "bridge"
    assert canonical("inst2") == "instrumental"
    assert canonical("postchorus2") == "postchorus"
    assert canonical("section1") == "unknown"
    assert canonical("transition") == "unknown"


def test_forced_phrase_projection_preserves_pickups_and_collisions():
    truth = [Span(0, 0.2, "intro"), Span(0.2, 0.4, "verse"), Span(0.4, 7.99, "chorus"), Span(7.99, 8, "outro")]
    assert reference_cuts(np.arange(5) * 2, truth) == [0, 1, 2, 3, 4]
    with pytest.raises(ValueError):
        reference_cuts(np.arange(4), truth)


def test_unknown_roles_do_not_affect_label_scores_or_hide_bad_chorus_calls():
    truth = [Span(0, 5, "verse"), Span(5, 10, "unknown"), Span(10, 20, "chorus")]
    pred = [Span(0, 10, "verse"), Span(10, 20, "chorus")]
    counts = end_counts(pred, truth, truth)
    assert counts["verse"] == (5, 5, 5)
    assert counts["Chorus loops ±3s"] == (1, 1, 1)
    table = confusion(truth, ["chorus", "verse", "chorus"])
    assert table.sum() == 2
    assert tuple(phrase_counts(table)[ROLES.index("chorus")]) == (1, 2, 1)
    assert tuple(phrase_counts(table)[ROLES.index("verse")]) == (0, 0, 1)


def test_transition_limits_expose_frozen_chorus_conflict():
    span = [Span(0, 5, "verse"), Span(5, 15, "chorus"), Span(15, 22, "verse")]
    truth = [Span(1, 6, "prechorus"), Span(6, 12, "chorus"), Span(12, 17, "postchorus")]
    assert list(transition_limits(span, truth)) == [("prechorus", 5, 1, 4), ("postchorus", 5, 3, 2)]


def test_context_models_ignore_padded_phrases():
    torch = pytest.importorskip("torch")
    from role_model import Classifier

    torch.manual_seed(22)
    for mode in ["local", "order", "graph"]:
        m = Classifier(5, mode).eval()
        x = torch.randn(2, 4, 5)
        pairs = torch.randn(2, 4, 4, 7)
        mixed = m(x, pairs, torch.tensor([1, 4]))
        alone = m(x[:1, :1], pairs[:1, :1, :1], torch.tensor([1]))
        torch.testing.assert_close(mixed[0, 0], alone[0, 0])


def test_guided_naming_keeps_runs_and_limits_transition_roles():
    pytest.importorskip("torch")
    from role_model import guided

    logits = np.zeros((5, len(ROLES)))
    logits[:, ROLES.index("verse")] = 1
    logits[:, ROLES.index("chorus")] = 20
    logits[:, ROLES.index("prechorus")] = 6
    logits[:, ROLES.index("postchorus")] = 5
    original = [Span(i, i + 1, "chorus" if i == 2 else "verse") for i in range(5)]
    assert guided(logits, original) == ["verse", "prechorus", "chorus", "postchorus", "verse"]


def test_posthoc_jump_view_keeps_original_edges_and_refuses_new_cuts():
    from role_audit import split_back

    spans = [Span(0, 8, "verse"), Span(8, 16, "verse"), Span(16, 32, "chorus")]
    labels = [Span(0, 16, "bridge"), Span(16, 32, "chorus")]
    assert split_back(spans, labels) == [Span(0, 8, "bridge"), Span(8, 16, "bridge"), spans[-1]]
    with pytest.raises(ValueError):
        split_back(spans, [Span(0, 4, "bridge"), Span(4, 16, "verse"), spans[-1]])
