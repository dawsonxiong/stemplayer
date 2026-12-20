"""Research-only phrase classifiers. The local, recurrent and relation
models share inputs. Only the latter two communicate between phrases."""

import itertools
from dataclasses import dataclass

import numpy as np
import torch
from role_data import ROLES
from torch import nn
from torch.nn.utils.rnn import pack_padded_sequence, pad_packed_sequence, pad_sequence


@dataclass
class Phrases:
    cues: np.ndarray
    pairs: np.ndarray
    cuts: list[int]


def features(song, x, bars, cuts):
    """Pool the bar evidence over each proposed phrase and compare passages
    at equal relative positions. Neither label nor annotation is an input."""
    n = len(x)
    a, b = np.array(cuts[:-1]), np.array(cuts[1:])
    length = b - a
    z = np.column_stack([(song.timing + song.roles[:, :4]) / 2, song.roles[:, 4:]])
    z = np.clip(z, -8, 8) / 3
    stem = song.levels
    # Song-relative and absolute levels distinguish quiet singing from no voice.
    levels = np.column_stack(
        [
            np.clip((stem[k] - np.median(stem["mix"])) / 15, -3, 1)
            for k in ("vocals", "drums", "bass", "other", "mix")
        ]
    )

    def averages(y):
        sums = np.vstack([np.zeros(y.shape[1]), np.cumsum(y, axis=0, dtype=float)])
        return (sums[b] - sums[a]) / length[:, None]

    at = np.vstack([z, np.zeros(z.shape[1])])
    avg = averages(z)
    cues = np.column_stack(
        [
            a == 0,
            b == n,
            a / n,
            (n - b) / n,
            np.log2(length / 8),
            length % 4 == 0,
            (song.edges[b] - song.edges[a]) / 24,
            averages(levels),
            averages(x[:, :12]),
            averages(x[:, [43, 49, 58, 64]]),
            avg,
            at[a],
            at[b],
        ]
    )
    # Eight ordered samples per phrase. Compare vocal spectral envelopes and
    # harmony, plus stem levels, drum texture and relative phrase length.
    indices = a[:, None] + ((np.arange(8) + 0.5) * length[:, None] / 8).astype(int)
    voice = stem["melody"].reshape(n, -1)
    norm = np.linalg.norm(voice, axis=1, keepdims=True)
    voice = voice / np.maximum(norm, max(1e-6, np.percentile(norm, 90) * 0.1))

    def similarity(values):
        sampled = values[indices].reshape(len(a), -1)
        return sampled @ sampled.T / 8

    def distance(values):
        sampled = values[indices]
        return abs(sampled[:, None] - sampled[None, :]).mean(axis=(2, 3))

    gap = (a[None, :] - a[:, None]) / n
    pairs = np.stack(
        [
            similarity(voice),
            similarity(stem["chroma"]),
            distance(levels),
            distance(bars[:, 4:8]),
            abs(np.log2(length[:, None] / length[None, :])),
            gap,
            abs(gap),
        ],
        axis=-1,
    )
    return Phrases(cues.astype(np.float32), pairs.astype(np.float32), cuts)


def targets(song, phrases, truth, annotated):
    if annotated:
        labels = [s.label for s in truth]
    else:
        # On model cuts a region may contain more than one true role. Only
        # train on the dominant known type when it covers half the interval.
        labels = []
        for i, j in itertools.pairwise(phrases.cuts):
            left, right = song.edges[i], song.edges[j]
            mass = {k: 0.0 for k in ROLES}
            for s in truth:
                if s.label in mass:
                    mass[s.label] += max(0, min(right, s.end) - max(left, s.start))
            best = max(mass, key=mass.get)
            labels.append(best if mass[best] >= (right - left) / 2 else "unknown")
    return np.array([ROLES.index(k) if k in ROLES else -100 for k in labels])


class Classifier(nn.Module):
    def __init__(self, inputs, mode):
        super().__init__()
        self.mode = mode
        self.embed = nn.Sequential(nn.Linear(inputs, 48), nn.ReLU(), nn.Dropout(0.25))
        if mode == "graph":
            # The two directions have separate attention distributions. An
            # earlier and a later recurrence can have different functions.
            self.affinity = nn.Sequential(nn.Linear(7, 12), nn.Tanh(), nn.Linear(12, 1))
            self.message = nn.Linear(48, 16)
        if mode != "local":
            self.gru = nn.GRU(80 if mode == "graph" else 48, 24, batch_first=True, bidirectional=True)
        self.head = nn.Sequential(nn.Dropout(0.2), nn.Linear(48, len(ROLES)))

    def forward(self, x, pairs, lengths):
        h = self.embed(x)
        if self.mode == "graph":
            score = self.affinity(pairs).squeeze(-1)
            pos = torch.arange(h.shape[1])
            valid = pos[None, None, :] < lengths[:, None, None]
            values = self.message(h)
            messages = []
            for mask in (pos[:, None] > pos[None, :], pos[:, None] < pos[None, :]):
                allowed = mask & valid
                attention = score.masked_fill(~allowed, -1e4).softmax(-1) * allowed
                messages.append(attention @ values)
            h = torch.cat([h, *messages], dim=-1)
        if self.mode != "local":
            packed = pack_padded_sequence(h, lengths, batch_first=True, enforce_sorted=False)
            output, _ = self.gru(packed)
            h, _ = pad_packed_sequence(output, batch_first=True, total_length=x.shape[1])
        return self.head(h)


def fit(examples, mode, seed, epochs=14):
    torch.manual_seed(seed)
    lengths = torch.tensor([len(p.cues) for p, y in examples])
    x = pad_sequence([torch.from_numpy(p.cues) for p, y in examples], batch_first=True)
    y = pad_sequence([torch.from_numpy(y) for p, y in examples], batch_first=True, padding_value=-100)
    pairs = torch.zeros(len(examples), x.shape[1], x.shape[1], 7)
    for k, (p, _) in enumerate(examples):
        pairs[k, : len(p.cues), : len(p.cues)] = torch.from_numpy(p.pairs)
    counts = torch.bincount(y[y >= 0], minlength=len(ROLES)).clamp_min(1)
    loss_fn = nn.CrossEntropyLoss(weight=counts.float() ** -0.5)
    model = Classifier(x.shape[-1], mode)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.004, weight_decay=0.03)
    for _ in range(epochs):
        for group in torch.randperm(len(y)).split(32):
            size = int(lengths[group].max())
            logits = model(x[group, :size], pairs[group, :size, :size], lengths[group])
            loss = loss_fn(logits.transpose(1, 2), y[group, :size])
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
    return model.eval()


@torch.no_grad()
def predict(models, phrases):
    x = torch.from_numpy(phrases.cues)[None]
    pairs = torch.from_numpy(phrases.pairs)[None]
    lengths = torch.tensor([len(phrases.cuts) - 1])
    return torch.stack([m(x, pairs, lengths)[0] for m in models]).mean(0).numpy()


def labels(logits, locked=None):
    """Optionally preserve all and only the span detector's choruses."""
    if locked is None:
        return [ROLES[i] for i in logits.argmax(1)]
    scores = logits.copy()
    scores[:, ROLES.index("chorus")] = -np.inf
    return [
        "chorus" if s.label == "chorus" else ROLES[i] for i, s in zip(scores.argmax(1), locked, strict=True)
    ]


def guided(logits, original):
    """Preserve chorus spans. Require a nearby chorus for transition names
    and give the existing quiet-vocal heuristic a vote on instrumentals."""
    adjusted = logits.copy()
    for i, s in enumerate(original):
        if i + 1 == len(original) or original[i + 1].label != "chorus":
            adjusted[i, ROLES.index("prechorus")] = -np.inf
        if i == 0 or original[i - 1].label != "chorus":
            adjusted[i, ROLES.index("postchorus")] = -np.inf
        if s.label == "instrumental":
            adjusted[i, ROLES.index("instrumental")] += 1
    return labels(adjusted, original)


def refine(song, x, bars, models, span, guarded):
    """Reopen only the inside of multi-phrase choruses. A strong transition
    may replace an outer phrase. Never remove a run or split its middle."""
    provisional = song.cuts()[0]
    cuts = [0]
    for s in span:
        a = cuts[-1]
        b = int(np.searchsorted(song.edges, s.end))
        if s.label == "chorus":
            cuts.extend(t for t in provisional if a + 4 <= t <= b - 4)
        cuts.append(b)
    phrases = features(song, x, bars, cuts)
    logits = predict(models, phrases)
    result = []
    for s, label in zip(span, guarded, strict=True):
        k = len(result)
        end = cuts.index(int(np.searchsorted(song.edges, s.end)))
        result.extend([label] * (end - k))
        if label == "chorus":
            if end - k >= 2 and logits[k].argmax() == ROLES.index("prechorus"):
                result[k] = "prechorus"
                k += 1
            if end - k >= 2 and logits[end - 1].argmax() == ROLES.index("postchorus"):
                result[end - 1] = "postchorus"
    return song.timeline(cuts, result)
