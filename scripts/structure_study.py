"""Fit and evaluate the frozen joint detector against equal-data controls."""

import argparse
import csv
import json
from pathlib import Path
from time import perf_counter

import numpy as np
import role_study
import structure_decode as detector
import torch
from role_data import ROLES, analysis, corpus, references, song_inputs
from role_metrics import end_counts
from role_model import features, guided, predict
from section_metrics import f1, playable
from section_spans import Selector
from structure_data import CACHE, RESERVE, SPLITS
from structure_net import N, infer, track, train_set


def read(path):
    with np.load(path, allow_pickle=False) as data:
        return dict(data)


def previous(data, weights, selector, nets):
    song, x, bars = song_inputs(data, weights=weights)
    span = selector.predict(song)
    cuts = [0, *np.searchsorted(song.edges, [v.end for v in span]).tolist()]
    locked = features(song, x, bars, cuts)
    guarded = guided((predict(nets["local"], locked) + predict(nets["graph"], locked)) / 2, span)
    return song, song.timeline(cuts, guarded), [s._replace(label=k) for s, k in zip(span, guarded, strict=True)]


def evaluate(root, split):
    train, keys = SPLITS[split]
    full = split == "test"
    old = root / ("full" if full else "development")
    new = root / ("final" if full else "small")
    if set(train) & set(keys) or any((p / "ids.txt").read_text().splitlines() != train for p in (old, new)):
        raise ValueError("Training set mismatch")
    selector = Selector(**read(old / "span.npz"))
    nets = role_study.restore(old)
    weights = read(old / "base.npz")

    def models(mode):
        return [detector.restore(read(new / f"{mode}-{i}.npz"), mode == "linked") for i in range(3)]

    linked, local = models("linked"), models("local")
    bundle = detector.load(root / "detector.npz") if full else (weights, linked, None)
    rows, times, recordings = [], [], {}
    for key in keys:
        data = corpus.load(corpus.CACHE, key)
        start = perf_counter()
        song, base, kept = previous(data, weights, selector, nets)
        mid = perf_counter()
        primary = detector.sections(data, bundle)
        times.append([mid - start, perf_counter() - mid])
        t = track(key, data)
        if full and primary != detector.decode(song, infer(linked, t), t.legal):
            raise ValueError("Packed and original models disagree")
        variants = {
            "guided": base,
            "keep": kept,
            "v6": playable(analysis.sections_from_bars(*data, weights=weights, version=6)),
            "local": detector.decode(song, infer(local, t), t.legal),
            "joint": primary,
        }
        raw, truth = references(key)
        metrics = [end_counts(p, truth, raw) for p in variants.values()]
        rows.append([list(m.values()) for m in metrics])
        recordings[key] = variants
    print("median ms guided, joint", np.median(times, axis=0) * 1000)
    (root / f"{split}-predictions.json").write_text(json.dumps(recordings))
    clusters = [RESERVE[k] for k in keys] if full else list(range(len(keys)))
    counts = np.array(rows)
    names = list(metrics[0])
    np.savez(
        root / f"{split}-counts.npz",
        counts=counts,
        keys=keys,
        methods=list(variants),
        metrics=names,
        groups=clusters,
    )
    report(root / f"{split}.csv", counts, clusters, list(variants), names)


def scores(counts):
    values = f1(counts)
    roles = values[..., -N:]
    hit, _, ref = np.moveaxis(counts[..., -N:, :].sum(axis=-2), -1, 0)
    common = np.delete(roles, ROLES.index("break"), axis=-1)
    return np.concatenate(
        [values, roles.mean(-1, keepdims=True), (hit / ref)[..., None], common.mean(-1, keepdims=True)], axis=-1
    )


def intervals(counts, clusters):
    _, index = np.unique(clusters, return_inverse=True)
    n = int(index.max()) + 1
    pooled = np.zeros((n, *counts.shape[1:]))
    np.add.at(pooled, index, counts)
    draws = np.random.default_rng(42).multinomial(n, np.full(n, 1 / n), size=10000)
    sampled = (draws @ pooled.reshape(n, -1)).reshape(len(draws), *counts.shape[1:])
    values = scores(sampled)
    return np.quantile(values - values[:, :1], [0.025, 0.975], axis=0)


def report(path, counts, clusters, methods, names):
    names = [*names, "macro", "correct", "macro without break"]
    totals = counts.sum(0)
    values = scores(totals)
    low, high = intervals(counts, clusters)
    print(" ".join(names))
    with path.open("w", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(
            ["method", "metric", "score", "vs_guided", "lower", "upper", "hit", "called", "reference"]
        )
        for k, method in enumerate(methods):
            print(method, *(f"{100 * v:.1f}" for v in values[k]), totals[k, 4])
            for j, name in enumerate(names):
                nums = [values[k, j], values[k, j] - values[0, j], low[k, j], high[k, j]]
                if j < totals.shape[1]:
                    nums.extend(totals[k, j])
                writer.writerow([method, name, *[round(v, 6) for v in nums], *([""] * (7 - len(nums)))])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["small", "final", "pack", *SPLITS])
    parser.add_argument("--out", type=Path, default=CACHE)
    args = parser.parse_args()
    torch.set_num_threads(2)
    if args.action in ("small", "final"):
        keys = SPLITS["dev" if args.action == "small" else "test"][0]
        train_set(args.out / args.action, keys)
    elif args.action == "pack":
        detector.pack(args.out, args.out / "detector.npz")
    else:
        evaluate(args.out, args.action)
