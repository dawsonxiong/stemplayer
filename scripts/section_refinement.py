"""Offline experiment. Fit on the 40 development songs and rescore the previous test set.

    uv run --python 3.11 --with numpy --with scipy python scripts/section_refinement.py

Predict only chorus intervals. No player code or stored analysis is changed.
"""

import numpy as np
from scipy.optimize import minimize
from scipy.special import expit

import section_metrics as metrics
from section_limits import MINIMUM, analysis, songs


def cumulative(values):
    return np.vstack([np.zeros(values.shape[1]), values.cumsum(0)])


def candidates(edges, features, levels, predicted):
    """Score possible 4–32 bar spans using only information available at inference."""
    n = len(features)
    boundary, chorus = analysis.section_scores(features, levels)
    grid = np.arange(n + 1)
    lengths = grid[None, :] - grid[:, None]
    i, j = np.where((lengths >= MINIMUM) & (lengths <= 32))
    keep = ((i == 0) | (i >= MINIMUM)) & ((j == n) | (j <= n - MINIMUM))
    i, j = i[keep], j[keep]
    length, duration = j - i, edges[j] - edges[i]

    cues = [chorus]
    for stem in ("vocals", "mix", "other", "drums"):
        db = levels[stem]
        level = np.maximum(db, np.percentile(db, 90) - 15)
        cues.append((level - level.mean()) / max(level.std(), 1e-6))
    cues = np.column_stack(cues)
    sums = cumulative(cues)
    before, after = analysis._context(cues, 4)
    before = np.vstack([before, before[-1]])
    after = np.vstack([after, after[-1]])

    # Compare a repeated passage with the four bars outside each endpoint.
    lags = cumulative(analysis._repeat_lags(levels))
    repeat = (lags[j] - lags[i]) / length[:, None]
    outside = (lags[i] - lags[np.maximum(i - 4, 0)] + lags[np.minimum(j + 4, n)] - lags[j]) / 8
    top = np.partition(repeat, -2, axis=1)[:, -2:]
    cut = np.r_[np.clip(boundary, -3, 5), 0]
    cut[0] = 0
    near = np.array([cut[max(0, t - 2) : t + 3].max() for t in grid])
    existing = np.isin(edges, [s.start for s in predicted] + [predicted[-1].end])
    x = np.column_stack([
        cut[i], cut[j], near[i], near[j], existing[i], existing[j], i == 0, j == n, i / n,
        abs(duration - 24) / 16, duration / 24, length % 8 == 0, length % 4 == 0, length == 8, length == 16,
        (sums[j] - sums[i]) / length[:, None], before[i], after[j], after[i], before[j],
        top, (repeat - outside).max(1), repeat.mean(1),
    ])
    return i, j, x


def fit():
    """Regularized logistic regression on whether both ends match the same reference run."""
    examples, labels = [], []
    for edges, features, levels, predicted, truth in songs("dev"):
        i, j, x = candidates(edges, features, levels, predicted)
        hit = np.zeros(len(i), dtype=bool)
        for run in metrics.choruses(truth):
            hit |= (abs(edges[i] - run.start) <= 3) & (abs(edges[j] - run.end) <= 3)
        examples.append(x)
        labels.append(hit)
    x, y = np.vstack(examples), np.concatenate(labels)
    mean, scale = x.mean(0), np.maximum(x.std(0), 1e-6)
    design = np.column_stack([np.ones(len(x)), (x - mean) / scale])

    def objective(weights):
        logits = design @ weights
        penalty = np.r_[0, weights[1:]] * 20
        loss = (np.logaddexp(0, logits) - y * logits).sum() + weights @ penalty / 2
        return loss, design.T @ (expit(logits) - y) + penalty

    result = minimize(objective, np.zeros(design.shape[1]), method="L-BFGS-B", jac=True)
    if not result.success:
        raise RuntimeError(result.message)
    weights = result.x
    return lambda data: expit((data - mean) / scale @ weights[1:] + weights[0])


def refine(edges, predicted, i, j, probability):
    """Keep one loop per existing call. Allow a four-bar move at either end
    but penalize losing overlap with the original and keep neighboring runs apart."""
    calls = metrics.choruses(predicted)
    refined = []
    for index, run in enumerate(calls):
        left, right = np.searchsorted(edges, [run.start, run.end])
        overlap = np.maximum(0, np.minimum(j, right) - np.maximum(i, left)) / (np.maximum(j, right) - np.minimum(i, left))
        earliest = np.searchsorted(edges, refined[-1].end) + MINIMUM if refined else 0
        latest = np.searchsorted(edges, calls[index + 1].start) - MINIMUM if index + 1 < len(calls) else len(edges) - 1
        valid = (i >= earliest) & (j <= latest) & (abs(i - left) <= 4) & (abs(j - right) <= 4) & (overlap >= 0.4)
        if not valid.any():
            refined.append(run)
            continue
        best = np.argmax(np.where(valid, probability - 0.5 * (1 - overlap), -np.inf))
        refined.append(metrics.Span(edges[i[best]], edges[j[best]], "chorus"))
    return refined


if __name__ == "__main__":
    predict = fit()
    results = []
    names = ["Chorus starts ±3s", "Chorus loops ±3s", "chorus seconds"]
    for edges, features, levels, predicted, truth in songs("test"):
        i, j, x = candidates(edges, features, levels, predicted)
        revised = refine(edges, predicted, i, j, predict(x))
        pair = [metrics.measure(variant, truth) for variant in (predicted, revised)]
        results.append([[row[name] for name in names] for row in pair])
    counts = np.array(results)
    old, new = counts.sum(0)
    for name, a, b, interval in zip(names, old, new, metrics.paired_interval(counts)):
        print(f"{name}: {a[0]:.1f} → {b[0]:.1f} hits, F1 {metrics.f1(a):.3f} → {metrics.f1(b):.3f}, "
              f"95% interval for change {interval.round(4)}")
