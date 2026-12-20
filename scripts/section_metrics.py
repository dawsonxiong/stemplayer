"""Metrics for the Section controls. All counts pool across songs before division."""

from typing import NamedTuple

import numpy as np


class Span(NamedTuple):
    start: float
    end: float
    label: str


def playable(found: list[dict]) -> list[Span]:
    # As in app/lib/sections.ts, the player skips leading and trailing silence.
    return [Span(s["start"], s["end"], s["label"]) for s in found if s["label"] not in ("start", "end")]


def reference(rows: list[tuple[float, str]]) -> list[Span]:
    spans = []
    for (start, label), (end, _) in zip(rows, rows[1:]):
        if label in ("silence", "end"):
            continue
        if label.startswith("chorus"):
            label = "chorus"
        elif label.startswith("prechorus"):
            label = "prechorus"
        elif label.startswith("postchorus"):
            label = "postchorus"
        elif label == "verse2":
            label = "verse"
        spans.append(Span(start, end, label))
    return spans


def choruses(spans: list[Span]) -> list[Span]:
    """Two consecutive chorus phrases make one jump target and one loop."""
    runs = []
    for span in spans:
        if span.label == "chorus":
            if runs and runs[-1].end == span.start:
                span = Span(runs.pop().start, span.end, "chorus")
            runs.append(span)
    return runs


def matches(ours: list[Span], theirs: list[Span], tolerance: float, *, loop: bool = False) -> tuple[int, int, int]:
    """Match the earliest compatible pair once. Starts and ends are both
    ordered, so skipping a span that's too early cannot lose a later match."""
    i = j = hits = 0
    while i < len(ours) and j < len(theirs):
        a, b = ours[i], theirs[j]
        if a.start < b.start - tolerance or (loop and a.end < b.end - tolerance):
            i += 1
        elif b.start < a.start - tolerance or (loop and b.end < a.end - tolerance):
            j += 1
        else:
            hits += 1
            i += 1
            j += 1
    return hits, len(ours), len(theirs)


def overlap(ours: list[Span], theirs: list[Span], label: str) -> tuple[float, float, float]:
    a = [s for s in ours if s.label == label]
    b = [s for s in theirs if s.label == label]
    shared = sum(max(0, min(x.end, y.end) - max(x.start, y.start)) for x in a for y in b)
    return shared, sum(s.end - s.start for s in a), sum(s.end - s.start for s in b)


def measure(ours: list[Span], truth: list[Span], shift: float = 0) -> dict[str, tuple[float, float, float]]:
    theirs = [Span(s.start + shift, s.end + shift, s.label) for s in truth]
    called, expected = choruses(ours), choruses(theirs)
    # Score exits independently. A correct exit and a correct entry can
    # belong to different choruses, so keep the stricter loop score too.
    exits = [Span(s.end, s.end, s.label) for s in called]
    targets = [Span(s.end, s.end, s.label) for s in expected]
    return {
        "Cuts ±1s": matches(ours[1:], theirs[1:], 1),
        "Cuts ±3s": matches(ours[1:], theirs[1:], 3),
        "Chorus starts ±3s": matches(called, expected, 3),
        "Chorus loops ±3s": matches(called, expected, 3, loop=True),
        **{f"{label} seconds": overlap(ours, theirs, label) for label in ("chorus", "verse", "intro", "outro")},
        "Any start near chorus ±3s": matches(ours, expected, 3),
        "Any span fitting chorus ±3s": matches(ours, expected, 3, loop=True),
        "Chorus ends ±3s": matches(exits, targets, 3),
        "prechorus seconds": overlap(ours, theirs, "prechorus"),
        "postchorus seconds": overlap(ours, theirs, "postchorus"),
    }


def f1(counts: np.ndarray) -> np.ndarray:
    denom = counts[..., 1] + counts[..., 2]
    return np.divide(2 * counts[..., 0], denom, out=np.zeros_like(denom, dtype=float), where=denom > 0)


def paired_interval(counts: np.ndarray) -> np.ndarray:
    """[songs, variants, metrics, counts]. Draw the same songs for both variants."""
    n = len(counts)
    draws = np.random.default_rng(42).choice(n, size=(10000, n))
    # Resample the song weights so memory doesn't grow with the number of metrics.
    weights = np.array([np.bincount(row, minlength=n) for row in draws])
    pooled = (weights @ counts.reshape(n, -1)).reshape(len(draws), *counts.shape[1:])
    scores = f1(pooled)
    return np.quantile(scores[:, 1] - scores[:, 0], [0.025, 0.975], axis=0).T
