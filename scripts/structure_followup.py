"""Evaluate soft whole-chorus evidence on group-held-out tracks and the last nine songs."""

import argparse
import json
from pathlib import Path

import numpy as np
import role_study
import structure_decode as detector
import torch
from role_data import corpus, references
from role_metrics import end_counts
from section_metrics import choruses, matches
from section_spans import Selector
from structure_data import CACHE, DEV, GROUPS, ROOT, TRAIN, manifest, refit
from structure_net import infer, track, train_set
from structure_study import previous, read, report

LAST = manifest("last", "artist_group")
LAST_TRAIN = (ROOT / "last-train.txt").read_text().splitlines()


def split(folder, name):
    if name == "dev":
        return folder / "development", folder / "small", TRAIN, DEV
    if name == "last":
        train, keys = LAST_TRAIN, list(LAST)
    else:
        fold = int(name[-1])
        train = [k for k, g in GROUPS.items() if g != fold]
        keys = [k for k, g in GROUPS.items() if g == fold]
    return folder / name / "old", folder / name / "new", train, keys


def predictions(old, new, train, keys):
    if set(train) & set(keys) or any((p / "ids.txt").read_text().splitlines() != train for p in (old, new)):
        raise ValueError("Training set mismatch")
    weights = read(old / "base.npz")
    selector = Selector(**read(old / "span.npz"))
    nets = role_study.restore(old)
    linked = [detector.restore(read(new / f"linked-{i}.npz")) for i in range(3)]
    for key in keys:
        data = corpus.load(corpus.CACHE, key)
        song, base, _ = previous(data, weights, selector, nets)
        t = track(key, data)
        z = infer(linked, t)
        yield (
            key,
            {
                "guided": base,
                "v6": song.control(False),
                "joint": detector.decode(song, z, t.legal),
                "supported": detector.decode(song, z, t.legal, selector),
            },
        )


def evaluate(folder, action):
    names = ["outer0", "outer1", "outer2"] if action == "cross" else [action]
    outputs = {}
    for name in names:
        outputs.update(predictions(*split(folder, name)))
    if action == "cross" and set(outputs) != set(TRAIN):
        raise ValueError("Incomplete cross-validation")
    rows, clusters = [], []
    for key, variants in outputs.items():
        raw, truth = references(key)
        metrics = []
        for pred in variants.values():
            counts = end_counts(pred, truth, raw)
            counts["Chorus loops ±1s"] = matches(choruses(pred), choruses(raw), 1, loop=True)
            metrics.append(counts)
        rows.append([list(m.values()) for m in metrics])
        clusters.append(LAST[key] if action == "last" else key)
    tag = "followup-" + action
    (folder / f"{tag}-predictions.json").write_text(json.dumps(outputs))
    names = list(metrics[0])
    # The shared scorer expects the nine role counts last.
    names.insert(6, names.pop())
    counts = np.asarray(rows)
    counts = np.concatenate([counts[:, :, :6], counts[:, :, -1:], counts[:, :, 6:-1]], axis=2)
    np.savez(
        folder / f"{tag}-counts.npz",
        counts=counts,
        keys=list(outputs),
        methods=list(variants),
        metrics=names,
        groups=clusters,
    )
    report(folder / f"{tag}.csv", counts, clusters, list(variants), names)
    if action == "cross":
        artists = manifest("artists", "artist_group")
        report(folder / "cross-artists.csv", counts, [artists[k] for k in outputs], list(variants), names)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    fits = ["outer0", "outer1", "outer2", "last"]
    parser.add_argument(
        "action", choices=["prepare", "pack", "dev", "cross", "last", *["fit-" + s for s in fits]]
    )
    parser.add_argument("--out", type=Path, default=CACHE)
    args = parser.parse_args()
    torch.set_num_threads(2)
    root = args.out
    if args.action == "prepare":
        corpus.prepare(corpus.CACHE, list(LAST))
        for k in LAST:
            corpus.annotation(k, corpus.CACHE)
    elif args.action == "pack":
        detector.pack(root, root / "supported.npz", with_spans=True)
    elif args.action.startswith("fit-"):
        old, new, train, _ = split(root, args.action.removeprefix("fit-"))
        refit(old, train)
        train_set(new, train, modes=("linked",))
    else:
        evaluate(root, args.action)
