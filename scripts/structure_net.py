"""Bar-level multi-task structure learner. No preselected phrases or labels."""

from dataclasses import dataclass

import numpy as np
import torch
from role_data import ROLES, analysis, corpus, references
from section_metrics import choruses
from torch import nn

N = len(ROLES)
C = ROLES.index("chorus")
TAIL = N
# Internal cut, chorus entry, chorus exit, then the roles that start here.
EVENTS = 3 + N


@dataclass
class Track:
    key: str
    edges: np.ndarray
    x: np.ndarray
    links: np.ndarray
    legal: np.ndarray


def recurrences(levels, bars):
    """Two views of the same passage. Match performance (including the
    vocal) separately from the backing, whose pattern can persist into a verse."""
    n = len(bars)
    voice = levels["melody"].reshape(n, -1)
    norm = np.linalg.norm(voice, axis=1, keepdims=True)
    voice = voice / np.maximum(norm, max(1e-6, np.percentile(norm, 90) * 0.1))
    melody = (voice @ voice.T) ** 2
    tonal = levels["chroma"]
    harmony = 1 / (1 + np.maximum(0, 1 - tonal @ tonal.T) / 0.04)
    texture = np.column_stack(
        [bars[:, 4:8], bars[:, 20], np.maximum(-24, levels["bass"] - np.median(levels["mix"])) / 6]
    )
    dist = np.mean(abs(texture[:, None] - texture[None, :]), axis=-1)
    backing = 0.65 * harmony + 0.35 / (1 + dist)
    # Follow fixed shifts along the diagonal. Both audio sides must exist.
    t = np.arange(n)
    gap = t[None, :] - t[:, None]
    far = abs(gap) >= max(8, n // 8)
    extras = []
    links = []
    for sim in (0.65 * melody + 0.35 * backing, backing):
        diagonal = analysis._distant_lags(sim)

        def by_time(m):
            return m[t[:, None], gap + n - 1]

        before, after = analysis._context(diagonal, 4)
        b, a = by_time(before), by_time(after)
        centered = (a + b) * 0.5
        for side in (gap > 0, gap < 0):
            masked = np.where(side & far, centered, 0)
            best = masked.argmax(1)
            confidence = masked[t, best]
            extras.extend([confidence, confidence * gap[t, best] / n, (masked**4).sum(1)])
            # Compare the whole aligned phrase, not just its loudest bar.
            weights = np.exp((masked - confidence[:, None]) * 18) * (side & far)
            weights /= np.maximum(weights.sum(1, keepdims=True), 1)
            links.append(weights * confidence[:, None])
        for head, tail in ((a, b), (b, a)):
            peak = head.argmax(1)
            aligned = tail[t, peak]
            extras.extend([head[t, peak] - aligned, aligned, np.max(head - 2 * tail, axis=1)])
    return analysis._standardize(extras), np.stack(links).astype(np.float32)


def track(key, data):
    edges, bars, levels = data
    heard = np.flatnonzero(levels["mix"] > levels["mix"].max() - analysis.SILENT_DB)
    if len(heard) == 0 or heard[-1] - heard[0] + 1 < 16:
        raise ValueError("Not enough music")
    i, j = heard[0], heard[-1] + 1
    levels = {k: v[i:j] for k, v in levels.items()}
    edges = edges[i : j + 1]
    bars = bars[i:j]
    x, b, _ = analysis.section_inputs(edges, bars, levels, version=6)
    n = len(x)
    extra, links = recurrences(levels, bars)
    level = np.column_stack([levels[k] for k in ("mix", "drums", "bass", "vocals", "other")])
    rel = np.clip((level - np.median(level[:, 0])) / 12, -3, 1.5)
    # Preserve both absolute vocal presence and short-scale changes.
    v = levels["melody"]
    energy = np.linalg.norm(v, axis=2)
    energy = np.clip(np.log((energy + 1e-6) / (np.percentile(energy, 90) + 1e-6)), -5, 1)
    changes = []
    for width in (1, 4):
        left, right = analysis._context(rel, width)
        changes.append(np.clip(right - left, -2, 2))
    pos = np.arange(n)
    extended = np.column_stack(
        [x, rel, energy, *changes, extra, np.exp(-pos / 16), np.exp((pos - n) / 16), pos == 0, pos == n - 1]
    )
    return Track(key, edges, extended.astype(np.float32), links, np.isfinite(b))


def targets(song, raw, truth):
    e = song.edges
    mid = (e[:-1] + e[1:]) * 0.5
    y = np.full(len(mid), -100)
    events = np.zeros((len(e), EVENTS), np.float32)

    def at(time):
        return int(np.argmin(abs(e - time)))

    for k, s in enumerate(truth):
        if k > 0:
            events[at(s.start), 0] = 1
        if s.label in ROLES:
            label = ROLES.index(s.label)
            y[(mid >= s.start) & (mid < s.end)] = label
            events[at(s.start), 3 + label] = 1
    y[mid >= truth[-1].end] = TAIL
    for run in choruses(raw):
        events[at(run.start), 1] = 1
        events[at(run.end), 2] = 1
    return y, events[:-1]


class Block(nn.Module):
    def __init__(self, width, dilation):
        super().__init__()
        self.conv = nn.Conv1d(width, width, 5, padding=2 * dilation, dilation=dilation)
        self.norm = nn.LayerNorm(width)
        self.drop = nn.Dropout(0.25)

    def forward(self, h, mask):
        x = self.conv(h.transpose(1, 2)).transpose(1, 2)
        return (h + self.drop(torch.relu(self.norm(x)))) * mask


class Net(nn.Module):
    def __init__(self, inputs, linked=True, width=48):
        super().__init__()
        self.linked = linked
        self.start = nn.Sequential(nn.Linear(inputs, width), nn.LayerNorm(width), nn.ReLU())
        self.blocks = nn.ModuleList(Block(width, d) for d in (1, 2, 4, 8, 1))
        if linked:
            self.values = nn.Linear(width, 12)
            self.fuse = nn.Linear(48, width)
        self.output = nn.Linear(width, N + 1 + EVENTS)

    def forward(self, x, links, lengths):
        mask = (torch.arange(x.shape[1])[None, :] < lengths[:, None]).unsqueeze(2)
        h = self.start(x) * mask
        for i, block in enumerate(self.blocks):
            h = block(h, mask)
            if self.linked and i == 1:
                messages = links @ self.values(h)[:, None]
                h = h + self.fuse(messages.transpose(1, 2).flatten(2)) * mask
        return self.output(h)


def batch(rows):
    sizes = torch.tensor([len(t.x) for t, y, z in rows])
    n = int(sizes.max())
    x = torch.zeros(len(rows), n, rows[0][0].x.shape[1])
    links = torch.zeros(len(rows), 4, n, n)
    y = torch.full((len(rows), n), -100)
    z = torch.zeros(len(rows), n, EVENTS)
    for k, (song, labels, events) in enumerate(rows):
        m = len(song.x)
        x[k, :m] = torch.from_numpy(song.x)
        links[k, :, :m, :m] = torch.from_numpy(song.links)
        y[k, :m] = torch.from_numpy(labels)
        z[k, :m] = torch.from_numpy(events)
    return x, links, sizes, y, z


def fit(rows, seed, linked=True, epochs=18):
    torch.manual_seed(seed)
    x, links, sizes, y, z = batch(rows)
    net = Net(x.shape[-1], linked)
    optimizer = torch.optim.AdamW(net.parameters(), lr=0.003, weight_decay=0.03)
    counts = torch.bincount(y[y >= 0], minlength=N + 1).clamp_min(1)
    role_loss = nn.CrossEntropyLoss(weight=counts.float() ** -0.4)
    event_loss = nn.BCEWithLogitsLoss(pos_weight=torch.tensor([6, 14, 14] + [25] * N), reduction="none")
    for epoch in range(epochs):
        if epoch == epochs * 3 // 4:
            optimizer.param_groups[0]["lr"] = 0.001
        for group in torch.randperm(len(rows)).split(16):
            lens = sizes[group]
            n = int(lens.max())
            logits = net(x[group, :n], links[group, :, :n, :n], lens)
            role = role_loss(logits[:, :, : N + 1].transpose(1, 2), y[group, :n])
            events = event_loss(logits[:, :, N + 1 :], z[group, :n])
            mask = torch.arange(n)[None, :] < lens[:, None]
            means = (events * mask.unsqueeze(2)).sum((0, 1)) / mask.sum()
            loss = role + means[0] + 0.45 * means[1:3].sum() + 2 * means[3:].mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
    return net.eval()


@torch.no_grad()
def infer(models, song):
    x = torch.from_numpy(song.x)[None]
    links = torch.from_numpy(song.links)[None]
    lengths = torch.tensor([len(song.x)])
    return torch.stack([m(x, links, lengths)[0] for m in models]).mean(0).numpy()


def train_set(folder, keys, modes=("linked", "local"), seeds=range(3)):
    folder.mkdir(parents=True, exist_ok=False)
    rows = []
    for key in keys:
        song = track(key, corpus.load(corpus.CACHE, key))
        rows.append((song, *targets(song, *references(key))))
    for mode in modes:
        for seed in seeds:
            net = fit(rows, seed, mode == "linked")
            np.savez(folder / f"{mode}-{seed}.npz", **{k: v.numpy() for k, v in net.state_dict().items()})
            print(f"{mode} seed {seed} saved", flush=True)
    (folder / "ids.txt").write_text("".join(k + "\n" for k in keys))
