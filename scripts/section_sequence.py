"""Semi-Markov conditional model for joint cuts and chorus decisions.

States are ordinary phrase and chorus phrase. Consecutive chorus phrases
are legal. Their internal boundary helps training but is hidden in playback.
"""

from dataclasses import dataclass

import numpy as np
from scipy.optimize import minimize
from section_spans import M, analysis, prefix

LIMIT = 32


def design(song, limit):
    """One transition at each possible start, one segment ending at each edge.
    A transition depends on both labels. A segment depends on the new label.
    """
    n = len(song.timing)
    z = (song.timing + song.roles[:, :4]) / 2
    t = np.arange(n)
    local = np.maximum.reduce([z[(t + k).clip(0, n - 1)] for k in (-2, -1, 1, 2)])
    left, right = analysis._context(np.column_stack([z[:, 1], song.roles[:, 4:]]), 4)
    transitions = np.column_stack(
        [
            np.ones(n),
            t == 0,
            t / n,
            z,
            z - local,
            left,
            right,
            song.chorus,
            np.clip(song.boundary, -3, 5),
        ]
    )
    j = np.arange(1, n + 1)[:, None]
    length = np.arange(1, limit + 1)[None, :]
    i = (j - length).clip(0)
    summed = prefix(np.column_stack([z[:, 1], song.roles[:, 4:], song.chorus]))
    total = summed[j] - summed[i]
    terminal = (i == 0) | (j == n)
    duration = song.edges[j] - song.edges[i]
    features = np.stack(
        np.broadcast_arrays(
            length / 8,
            abs(length - 8) / 8,
            length < 4,
            length == 4,
            length == 8,
            length == 16,
            length % 4 == 0,
            length % 8 == 0,
            abs(duration - 18) / 16,
            terminal,
            terminal * (length % 4 != 0),
            (j == n) * (length <= 4),
        ),
        axis=-1,
    )
    spans = np.concatenate([features, total / length[:, :, None], total[:, :, :1] / 8], axis=-1)
    return transitions, spans


def gold(song, truth, limit):
    """Project annotated phrases to musical bars once. If two starts land on
    the same bar keep the later label. Split very long training phrases evenly.
    """
    n = len(song.timing)
    labels = {0: 0}
    for s in truth:
        t = int(np.argmin(abs(song.edges - s.start)))
        if t < n:
            labels[t] = int(s.label == "chorus")
    prev = 0
    for i, j in zip(sorted(labels), sorted(labels)[1:] + [n]):
        state = labels[i]
        for end in np.linspace(i, j, 1 + (j - i + limit - 1) // limit, dtype=int)[1:]:
            yield i, end, prev, state
            prev, i = state, end


def partition(trans, span, lengths):
    """Batched forward/backward. Return log Z and expected counts of all
    transitions and spans, i.e. derivatives of log Z w.r.t. both tensors.
    Shapes are [time, song, previous OR length-1, state].
    """
    n, count, limit, _ = span.shape
    arrival = np.full((n + 1, count, 2), -np.inf)
    arrival[0, :, 0] = 0
    enter = np.empty_like(arrival[:-1])
    for t in range(n):
        score = arrival[t, :, :, None] + trans[t]
        enter[t] = np.logaddexp(score[:, 0], score[:, 1])
        k = min(t + 1, limit)
        options = enter[t + 1 - k : t + 1][::-1].transpose(1, 0, 2) + span[t, :, :k]
        arrival[t + 1] = np.logaddexp.reduce(options, axis=1)
    batch = np.arange(count)
    log_z = np.logaddexp.reduce(arrival[lengths, batch], axis=1)
    # Reverse-mode differentiation of the two soft maxima. A zero adjoint
    # beyond a song's last bar keeps padded suffixes out of its gradient.
    grad = np.zeros_like(arrival)
    grad[lengths, batch] = np.exp(arrival[lengths, batch] - log_z[:, None])
    d_enter = np.zeros_like(enter)
    d_span = np.zeros_like(span)
    d_trans = np.empty_like(trans)
    for t in reversed(range(n)):
        k = min(t + 1, limit)
        region = slice(t + 1 - k, t + 1)
        options = enter[region][::-1].transpose(1, 0, 2) + span[t, :, :k]
        p = np.exp(options - arrival[t + 1, :, None, :]) * grad[t + 1, :, None, :]
        d_span[t, :, :k] = p
        d_enter[region] += p.transpose(1, 0, 2)[::-1]
        score = arrival[t, :, :, None] + trans[t]
        d_trans[t] = np.exp(score - enter[t, :, None, :]) * d_enter[t, :, None, :]
        grad[t] += d_trans[t].sum(2)
    return log_z.sum(), d_trans, d_span


@dataclass
class Sequence:
    transitions: np.ndarray
    spans: np.ndarray

    def predict(self, song):
        n = len(song.timing)
        # At inference allow arbitrarily long spans over steady passages.
        tx, sx = design(song, n)
        trans = (tx @ self.transitions).reshape(n, 2, 2)
        span = sx @ self.spans
        arrival = np.full((n + 1, 2), -np.inf)
        arrival[0, 0] = 0
        enter = np.full_like(arrival, -np.inf)
        back = np.zeros((n + 1, 2), int)
        previous = np.zeros_like(back)
        for t in range(n + 1):
            if t >= M:
                options = enter[: t - M + 1] + span[t - 1, M - 1 : t][::-1]
                back[t] = options.argmax(0)
                arrival[t] = options.max(0)
            if t < n and (t == 0 or np.isfinite(song.boundary[t])):
                score = arrival[t, :, None] + trans[t]
                enter[t] = score.max(0)
                previous[t] = score.argmax(0)
        state = int(arrival[n].argmax())
        cuts, runs = [n], []
        while cuts[-1]:
            j = cuts[-1]
            i = int(back[j, state])
            if state:
                runs.append((i, j))
            cuts.append(i)
            state = previous[i, state]
        return song.assemble(runs, cuts[::-1])


def fit_sequence(examples):
    lengths = np.array([len(s.timing) for s, _ in examples])
    n, count = int(lengths.max()), len(lengths)
    tx0, sx0 = design(examples[0][0], LIMIT)
    p, q = tx0.shape[-1], sx0.shape[-1]
    tx = np.zeros((n, count, p))
    sx = np.zeros((n, count, LIMIT, q))
    observed_t = np.zeros((p, 4))
    observed_s = np.zeros((q, 2))
    for col, (song, truth) in enumerate(examples):
        t, s = design(song, LIMIT)
        tx[: len(t), col] = t
        sx[: len(s), col] = s
        for i, j, prev, state in gold(song, truth, LIMIT):
            observed_t[:, 2 * prev + state] += t[i]
            observed_s[:, state] += s[j - 1, j - i - 1]
    tx = tx.reshape(-1, p)
    sx = sx.reshape(-1, q)
    observed = np.r_[observed_t.ravel(), observed_s.ravel()]

    def unpack(w):
        return Sequence(w[: 4 * p].reshape(p, 4), w[4 * p :].reshape(q, 2))

    def objective(w):
        seq = unpack(w)
        t = (tx @ seq.transitions).reshape(n, count, 2, 2)
        s = (sx @ seq.spans).reshape(n, count, LIMIT, 2)
        log_z, dt, ds = partition(t, s, lengths)
        expected = np.r_[(tx.T @ dt.reshape(-1, 4)).ravel(), (sx.T @ ds.reshape(-1, 2)).ravel()]
        return log_z - observed @ w + 10 * (w @ w), expected - observed + 20 * w

    result = minimize(objective, np.zeros_like(observed), jac=True, method="L-BFGS-B", options={"ftol": 1e-6})
    if not result.success:
        raise RuntimeError(result.message)
    return unpack(result.x)
