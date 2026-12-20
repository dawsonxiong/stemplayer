"""Research decoders for the cached bar benchmark. No player or model writes."""

import itertools
from dataclasses import dataclass

import numpy as np
import section_corpus as corpus
import section_metrics as metrics
from scipy.optimize import minimize
from scipy.special import expit

analysis = corpus.analysis
M = analysis.MIN_SECTION_BARS


@dataclass
class Song:
    edges: np.ndarray
    levels: dict
    timing: np.ndarray
    roles: np.ndarray
    boundary: np.ndarray
    chorus: np.ndarray

    @classmethod
    def score(cls, edges, features, levels, weights):
        heard = np.flatnonzero(levels["mix"] > levels["mix"].max() - analysis.SILENT_DB)
        if not len(heard) or heard[-1] - heard[0] + 1 < 16 or "melody" not in levels:
            raise ValueError("Study requires at least 16 musical bars with vocal features")
        i, j = heard[0], heard[-1] + 1
        levels = {k: v[i:j] for k, v in levels.items()}
        edges = edges[i : j + 1]
        x, b, h = analysis.section_inputs(edges, features[i:j], levels, version=6)
        roles = {k.removeprefix("role_"): v for k, v in weights.items() if k.startswith("role_")}
        return cls(
            np.array([round(float(t), 3) for t in edges]),
            levels,
            analysis.section_logits(x, weights),
            analysis.section_logits(x, roles),
            b,
            h,
        )

    def cuts(self, blended=True):
        z = (self.timing + self.roles[:, :4]) / 2 if blended else self.timing
        cut, inside, start, end = z.T
        strength = cut + 0.2 * np.maximum(start, end)
        strength[~np.isfinite(self.boundary)] = -np.inf
        cuts = analysis.phrase_cuts(strength, cost=-0.45, prior=0.75)
        return cuts, inside, start, end

    def timeline(self, cuts, labels):
        cuts, labels = analysis.merge_sections(cuts, labels)
        return [
            metrics.Span(float(self.edges[i]), float(self.edges[j]), label)
            for i, j, label in zip(cuts, cuts[1:], labels)
        ]

    def control(self, blended=True):
        """Reuse the four timing outputs of the auxiliary nets that v6 discards."""
        cuts, inside, start, end = self.cuts(blended)
        score = 0.75 * inside + 0.25 * (self.chorus - 0.55)
        for i, j in itertools.pairwise(cuts):
            score[i:j] += 0.2 * (start[i] + (end[j] if j < len(end) else 0))
        labels = analysis.phrase_labels(cuts, self.levels, score, threshold=-0.2)
        return self.timeline(cuts, analysis.phrase_roles(cuts, labels, self.roles[:, 4:]))

    def assemble(self, runs, cuts):
        """Selected runs take precedence. Retain navigation outside them."""
        keep = {0, len(self.timing)}
        for i, j in runs:
            keep.update((i, j))
        for t in cuts[1:-1]:
            if all(t <= i - M or t >= j + M for i, j in runs):
                keep.add(t)
        cuts = sorted(keep)
        labels = analysis.phrase_labels(cuts, self.levels, np.zeros(len(self.timing)), threshold=np.inf)
        starts = {a for a, _ in runs}
        for k, i in enumerate(cuts[:-1]):
            if i in starts:
                labels[k] = "chorus"
        labels = analysis.phrase_roles(cuts, labels, self.roles[:, 4:])
        return self.timeline(cuts, labels)


def schedule(i, j, reward, n):
    """Maximum total reward with a non-chorus gap. The empty set is legal."""
    best = np.zeros(n + 1)
    back = np.full(n + 1, -1)
    for end in range(M, n + 1):
        best[end] = best[end - 1]
        ids = np.flatnonzero((j == end) & (reward > 0))
        if len(ids):
            total = reward[ids] + best[np.maximum(0, i[ids] - M)]
            k = np.argmax(total)
            if total[k] > best[end]:
                best[end] = total[k]
                back[end] = i[ids[k]]
    runs = []
    while n > 0:
        if back[n] == -1:
            n -= 1
        else:
            runs.append((int(back[n]), n))
            n = back[n] - M
    return runs[::-1]


def prefix(x):
    return np.pad(np.cumsum(x, axis=0, dtype=float), ((1, 0), (0, 0)))


def transfer(song, i, j, z):
    """Does the SAME distant passage support both endpoints? Compare the
    best two distinct alignments, including what happens outside the repeat."""
    n = len(song.timing)
    melody = analysis._vocal_lags(song.levels["melody"])
    backing = analysis._repeat_lags(song.levels)
    shifts = np.arange(1 - n, n)
    features = []
    for lags in (melody, backing):
        sums = prefix(lags)
        match = (sums[j] - sums[i]) / (j - i)[:, None]
        outside = (sums[i] - sums[np.maximum(i - 4, 0)] + sums[np.minimum(j + 4, n)] - sums[j]) / 8
        for _ in range(2):
            index = match.argmax(1)
            rows = np.arange(len(i))
            strength = match[rows, index]
            lag = shifts[index]
            left = z[(i + lag).clip(0, n), 2]
            right = z[(j + lag).clip(0, n), 3]
            features.extend([strength, strength - outside[rows, index], strength * left, strength * right])
            match[abs(shifts - lag[:, None]) < M] = 0
    return np.column_stack(features)


def proposals(song, align=False):
    n = len(song.timing)
    cuts, *_ = song.cuts()
    # A possible edge can be any local peak, including those the global
    # phrase search skipped. The audio endpoint has no learned logits.
    z = np.vstack([(song.timing + song.roles[:, :4]) / 2, np.zeros(4)])
    grid = np.arange(n + 1)
    possible = np.isin(grid, cuts)
    for col in (0, 2, 3):
        peak = np.maximum.reduce([z[(grid + h).clip(0, n), col] for h in range(-2, 3)])
        possible |= (z[:, col] == peak) & (peak >= -2)
    possible &= np.r_[np.isfinite(song.boundary), True]
    possible[0] = True
    pool = grid[possible & ((grid == 0) | (grid == n) | ((grid >= M) & (grid <= n - M)))]
    lengths = pool[None, :] - pool[:, None]
    a, b = np.where((lengths >= M) & (lengths <= 48))
    i, j = pool[a], pool[b]
    length = j - i
    duration = song.edges[j] - song.edges[i]
    # Competing endings and starts near a proposed edge or inside the run.
    parts = [
        z[i],
        z[j],
        i == 0,
        j == n,
        i / n,
        (n - j) / n,
        (n - j) <= 12,
        np.log(duration / 20),
        abs(duration - 20) / 20,
        length % 4 == 0,
        length % 8 == 0,
        length == 8,
        length == 16,
        length == 4,
        length > 16,
        np.isin(i, cuts),
        np.isin(j, cuts),
    ]
    for t, col in ((i, 2), (j, 3)):
        for offsets in ((-8, -4, 4, 8), (-2, -1, 1, 2)):
            parts.append(np.maximum.reduce([z[(t + h).clip(0, n), col] for h in offsets]))
    s = prefix(np.column_stack([z[:-1, 1], song.roles[:, 4:], song.chorus]))
    parts.extend(
        [
            (s[j] - s[i]) / length[:, None],
            (s[i] - s[(i - 4).clip(0)]) / 4,
            (s[(j + 4).clip(max=n)] - s[j]) / 4,
            (s[i + 4] - s[i]) / 4,
            (s[j] - s[j - 4]) / 4,
        ]
    )
    for col in (0, 2, 3):
        inner = i[:, None] + np.arange(2, 47)
        parts.append(np.where(inner <= j[:, None] - 2, z[inner.clip(max=n), col], -12).max(1))
    if align:
        parts.append(transfer(song, i, j, z))
    return i, j, np.column_stack(parts), cuts


@dataclass
class Selector:
    center: np.ndarray
    scale: np.ndarray
    coef: np.ndarray
    align: bool

    def predict(self, song, threshold=0.20, coverage=0.01):
        i, j, x, cuts = proposals(song, self.align)
        p = expit((x - self.center) / self.scale @ self.coef[1:] + self.coef[0])
        # Each changed bar costs a little, even when a reference loop
        # is improbable. The cost of selecting nothing is a constant.
        vote = -np.ones(len(song.timing))
        if coverage:
            for run in metrics.choruses(song.control(False)):
                a, b = np.searchsorted(song.edges, [run.start, run.end])
                vote[a:b] = 1
        counts = np.r_[0, vote.cumsum()]
        reward = p - threshold + coverage * (counts[j] - counts[i])
        runs = schedule(i, j, reward, len(song.timing))
        return song.assemble(runs, cuts)


def fit(examples, align=False, blend=0):
    """Fit on out-of-fold base predictions only. A positive span is within
    three seconds of BOTH endpoints of one and the same reference run."""
    inputs, targets = [], []
    for song, truth in examples:
        i, j, x, _ = proposals(song, align)
        y = np.zeros(len(i), bool)
        soft = np.zeros(len(i))
        for run in metrics.choruses(truth):
            y |= (abs(song.edges[i] - run.start) <= 3) & (abs(song.edges[j] - run.end) <= 3)
            a, b = song.edges[i], song.edges[j]
            overlap = np.maximum(0, np.minimum(b, run.end) - np.maximum(a, run.start))
            soft = np.maximum(soft, overlap / (np.maximum(b, run.end) - np.minimum(a, run.start)))
        y = y * (1 - blend) + blend * soft
        inputs.append(x)
        targets.append(y)
    x, y = np.vstack(inputs), np.concatenate(targets)
    center, scale = x.mean(0), np.maximum(x.std(0), 1e-6)
    design = np.column_stack([np.ones(len(x)), (x - center) / scale])

    def loss(w):
        logits = design @ w
        penalty = np.r_[0, w[1:]] * 20
        return (
            (np.logaddexp(0, logits) - y * logits).sum() + w @ penalty / 2,
            design.T @ (expit(logits) - y) + penalty,
        )

    result = minimize(loss, np.zeros(design.shape[1]), jac=True, method="L-BFGS-B")
    if not result.success:
        raise RuntimeError(result.message)
    return Selector(center, scale, result.x, align)
