"""Scoring isolated phrase labels and end-to-end navigation separately."""

import itertools

import numpy as np
from role_data import ROLES, analysis
from section_metrics import measure, overlap


def reference_cuts(edges, truth):
    """Use one interval per reference phrase, preserving its order. Project
    onto available musical bars for feature extraction only."""
    n = len(edges) - 1
    if not 0 < len(truth) <= n:
        raise ValueError("Cannot assign one bar per phrase")
    cuts = [0]
    for k, span in enumerate(truth[1:], 1):
        nearest = int(np.argmin(abs(edges - span.start)))
        cuts.append(min(max(nearest, cuts[-1] + 1), n - (len(truth) - k)))
    return cuts + [n]


def v6_names(song, cuts):
    """Replay the v6 naming stage on supplied cuts, before any merge."""
    _, inside, start, end = song.timing.T
    scores = 0.75 * inside + 0.25 * (song.chorus - 0.55)
    for i, j in itertools.pairwise(cuts):
        scores[i:j] += 0.2 * (start[i] + (end[j] if j < len(end) else 0))
    raw = analysis.phrase_labels(cuts, song.levels, scores, threshold=-0.2)
    return analysis.phrase_roles(cuts, raw, song.roles[:, 4:])


def confusion(truth, labels):
    table = np.zeros((len(ROLES), len(ROLES)), int)
    for span, label in zip(truth, labels, strict=True):
        if span.label in ROLES:
            table[ROLES.index(span.label), ROLES.index(label)] += 1
    return table


def phrase_counts(table):
    return np.column_stack([np.diag(table), table.sum(0), table.sum(1)])


def transition_limits(span, truth):
    """Of each transition's reference seconds, how much time is already
    inside a frozen chorus? How much can a legal neighbor cover at most?"""
    for role, direction in (("prechorus", 1), ("postchorus", -1)):
        total = sum(s.end - s.start for s in truth if s.label == role)
        conflict = possible = 0.0
        for i, section in enumerate(span):
            seconds = overlap([section._replace(label=role)], truth, role)[0]
            neighbor = i + direction
            if section.label == "chorus":
                conflict += seconds
            elif 0 <= neighbor < len(span) and span[neighbor].label == "chorus":
                possible += seconds
        yield role, total, conflict, possible


def end_counts(predicted, truth, raw):
    """The original benchmark keeps its mapping for numeric comparisons.
    Role times pool numbered aliases and ignore ambiguous reference time."""
    legacy = measure(predicted, raw)
    result = {
        k: legacy[k]
        for k in (
            "Cuts ±1s",
            "Cuts ±3s",
            "Chorus starts ±3s",
            "Chorus ends ±3s",
            "Chorus loops ±3s",
            "chorus seconds",
        )
    }
    for label in ROLES:
        hit, called, ref = overlap(predicted, truth, label)
        ambiguous = sum(
            max(0, min(s.end, t.end) - max(s.start, t.start))
            for s in predicted
            if s.label == label
            for t in truth
            if t.label == "unknown"
        )
        result[label] = (hit, called - ambiguous, ref)
    return result
