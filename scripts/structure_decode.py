"""Predict named sections from a local bar-feature file, without reference labels."""

import argparse
import hashlib
import json
import os
import subprocess
from dataclasses import replace
from pathlib import Path

import numpy as np
import torch
from role_data import ROLES, corpus, song_inputs
from scipy.special import expit, logsumexp
from section_metrics import Span
from section_spans import Selector, proposals
from structure_net import C, N, Net, infer, track

DEFAULT = corpus.ROOT / "docs/research/structure/supported.npz"


def transitions():
    """Discourage unlikely neighbors without ruling out unconventional arrangements."""
    intro, pre, post, bridge, outro = map(ROLES.index, ("intro", "prechorus", "postchorus", "bridge", "outro"))
    first = np.zeros(N)
    first[[pre, post, bridge, outro]] -= 1
    last = np.zeros(N)
    last[[pre, post, intro]] -= 1
    pair = np.zeros((N, N))
    pair[:, intro] -= 2
    pair[outro, :] -= 2
    pair[pre, np.arange(N) != C] -= 1.5
    pair[np.arange(N) != C, post] -= 1.5
    return first, pair, last


def support(song, logits, selector):
    """Let neighboring sections compete for the end of a repeated passage."""
    cut, on, off = logits[:, N + 1 : N + 4].T
    inside = logits[:, C] - logsumexp(np.delete(logits[:, : N + 1], C, axis=1), axis=1) + 0.5
    timing = np.column_stack([cut, inside, on, off])

    def mix(old):
        return ((old.astype(float) + timing) / 2).astype(np.float32)

    blended = replace(
        song, timing=mix(song.timing), roles=np.column_stack([mix(song.roles[:, :4]), song.roles[:, 4:]])
    )
    i, j, x, _ = proposals(blended, False)
    prob = expit((x - selector.center) / selector.scale @ selector.coef[1:] + selector.coef[0])
    votes = np.zeros((len(logits) + 1, 2))
    np.maximum.at(votes[:, 0], i, prob)
    np.maximum.at(votes[:, 1], j, prob)
    adjusted = logits.copy()
    adjusted[:, N + 1] += 0.3 * votes[:-1].sum(axis=1)
    adjusted[:, N + 2 : N + 4] = 0.5 * logits[:, N + 2 : N + 4] + 0.5 * (
        adjusted[:, N + 1, None] + 6 * votes[:-1] - 1
    )
    return adjusted


def decode(song, logits, legal, selector=None):
    """Maximize the score over all legal spans and labels, then backtrack.

    enter[i,k] is the best prefix through boundary i, including the onset of
    role k there. A segment pays for disagreement with each bar's best role.
    """
    n = len(logits)
    if selector is not None:
        logits = support(song, logits, selector)
    old = (song.timing + song.roles[:, :4]) / 2
    cut, on, off = (old[:, [0, 2, 3]].T + logits[:, N + 1 : N + 4].T) / 2
    bonus = (
        0.75 * np.clip(np.column_stack([on, off]) - cut[:, None] + 1, -4, 3) if selector is not None else None
    )
    other = np.arange(N) != C
    edge = cut + 0.2 * np.maximum(on, off) - 0.1
    role = logits[:, :N].astype(float)
    role[:, ROLES.index("prechorus")] += 0.275
    role[:, [ROLES.index("postchorus"), ROLES.index("break")]] += 0.55
    relative = role - role.max(1, keepdims=True)
    sums = np.vstack([np.zeros(N), np.cumsum(relative, axis=0)])
    attack = logits[:, N + 4 :] - cut[:, None]
    attack = np.maximum(-5, attack - attack.max(1, keepdims=True))

    first, pair, last = transitions()
    enter = np.full((n, N), -np.inf)
    enter[0] = first + 0.2 * attack[0]
    prev = np.zeros((n, N), int)
    back = np.zeros((n + 1, N), int)
    lengths = np.arange(n + 1)
    long = 0.75 * np.maximum(0, lengths / 12 - 1) ** 2
    penalty = long + 0.75 * np.where(lengths % 8 == 0, 0, np.where(lengths % 4 == 0, 0.6, 2.5))
    for j in range(2, n + 1):
        if j < n and not legal[j]:
            continue
        length = lengths[j:1:-1]
        content = sums[j] - sums[: j - 1]
        score = enter[: j - 1] + content * (0.32 + 0.75 / length[:, None])
        # Pickups and endings are less regular than interior phrases.
        if j < n:
            score -= penalty[length, None]
            score[0] += penalty[j] * 0.75
        else:
            score -= long[length, None]
        back[j] = score.argmax(0)
        best = score.max(0)
        if j < n:
            vals = best[:, None] + pair
            if bonus is not None:
                vals[other, C] += bonus[j, 0]
                vals[C, other] += bonus[j, 1]
            prev[j] = vals.argmax(0)
            enter[j] = vals.max(0) + edge[j] + 0.2 * attack[j]
    label = (best + last).argmax()
    spans = []
    j = n
    while j:
        i = back[j, label]
        end = float(song.edges[j])
        if spans and label == C and spans[-1].label == "chorus":
            end = spans.pop().end
        spans.append(Span(float(song.edges[i]), end, ROLES[label]))
        label = prev[i, label]
        j = i
    return spans[::-1]


def pack(folder, path, *, with_spans=False):
    """Combine the timing ensemble and the three linked nets without pickle."""
    with np.load(folder / "full/base.npz", allow_pickle=False) as data:
        weights = dict(data)
    for i in range(3):
        with np.load(folder / f"final/linked-{i}.npz", allow_pickle=False) as data:
            weights.update({f"net{i}.{k}": v for k, v in data.items()})
    if with_spans:
        with np.load(folder / "full/span.npz", allow_pickle=False) as data:
            weights.update({f"span.{k}": v for k, v in data.items()})
    with path.open("xb") as out:
        np.savez_compressed(out, **weights)


def restore(weights, linked=True):
    net = Net(weights["start.0.weight"].shape[1], linked)
    net.load_state_dict({k: torch.from_numpy(v) for k, v in weights.items()})
    return net.eval()


def load(path=DEFAULT):
    with np.load(path, allow_pickle=False) as data:
        weights = dict(data)
    nets = []
    for i in range(3):
        prefix = f"net{i}."
        nets.append(
            restore({k.removeprefix(prefix): weights.pop(k) for k in list(weights) if k.startswith(prefix)})
        )
    span = {k.removeprefix("span."): weights.pop(k) for k in list(weights) if k.startswith("span.")}
    return weights, nets, Selector(**span) if span else None


def audio_bars(path):
    """Decode and separate a local file. Require both weights already on disk."""
    import stemsep

    if not path.is_file():
        raise FileNotFoundError(path)
    checkpoint = corpus.CACHE / "final0.ckpt"
    os.environ.setdefault("TORCH_HOME", str(corpus.CACHE / "structure-v1/torch"))
    demucs = Path(os.environ["TORCH_HOME"]) / "hub/checkpoints/955717e8-8726e21a.th"
    for file, expected in [
        (checkpoint, corpus.analysis.BEAT_THIS_SHA256),
        (demucs, "8726e21a993978c7ba086d3872e7608d7d5bfca646ca4aca459ffda844faa8b4"),
    ]:
        if not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != expected:
            raise ValueError(f"Missing or mismatched local checkpoint {file}")
    rate = corpus.RATE
    pcm = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-protocol_whitelist",
            "file",
            "-i",
            str(path.resolve()),
            "-ar",
            str(rate),
            "-ac",
            "2",
            "-f",
            "f32le",
            "-",
        ],
        stdout=subprocess.PIPE,
        check=True,
    ).stdout
    audio = np.frombuffer(pcm, np.float32).reshape(-1, 2).T.copy()
    if audio.shape[1] < rate or not np.isfinite(audio).all() or not np.any(audio):
        raise ValueError("Expected non-silent audio of at least one second")
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    separator = stemsep.Separator(config=stemsep.Config(overlap=0.10, batch_size=4), device=device)
    stems = {k: v.numpy() for k, v in separator.separate(torch.from_numpy(audio)).items()}
    tracker = corpus.analysis.beat_tracker("cpu", str(checkpoint))
    mix = sum(stems.values())
    duration = mix.shape[1] / rate
    bars = corpus.analysis.beat_grid(*tracker(mix.T, rate), duration)["bars"]
    edges = np.array([b for b in bars if b < duration] + [duration])
    if len(edges) < 17:
        raise ValueError("The detector needs at least 16 bars")
    return edges, *corpus.analysis.bar_features(stems, rate, edges)


def sections(data, model):
    weights, nets, selector = model
    if "melody" not in data[2] or len(data[1]) < 16:
        raise ValueError("Expected 16 or more bars with vocal features")
    t = track("", data)
    song, _, _ = song_inputs(data, weights=weights)
    return decode(song, infer(nets, t), t.legal, selector)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--audio", type=Path, help="Local audio file, using cached checkpoints and ffmpeg")
    source.add_argument("--song", help="Cached benchmark ID")
    source.add_argument("--input", type=Path, help="NPZ created by section_corpus.save_bars")
    parser.add_argument("--model", type=Path, default=DEFAULT)
    args = parser.parse_args()
    torch.set_num_threads(2)
    try:
        if args.audio:
            data = audio_bars(args.audio)
        elif args.input:
            data = corpus.read_bars(args.input)
        else:
            data = corpus.load(corpus.CACHE, args.song)
        print(json.dumps([s._asdict() for s in sections(data, load(args.model))], indent=2))
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
