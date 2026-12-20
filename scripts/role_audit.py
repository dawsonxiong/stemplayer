"""Post-hoc checks on saved counts and timelines only. No model fits."""

import argparse
import csv
from collections import defaultdict
from pathlib import Path

import numpy as np
from role_data import CACHE, ROLES
from section_metrics import Span, choruses, f1


def split_back(original, named):
    """Return a view with the same durations per role as the merged timeline
    and all jump positions from the span detector. Never guess across cuts."""
    result = []
    for span in original:
        (match,) = [s for s in named if s.start <= span.start and s.end >= span.end]
        result.append(span._replace(label=match.label))
    if choruses(result) != choruses(original):
        raise ValueError("The alternative changed a chorus")
    return result


def read(path):
    with path.open() as data:
        return list(csv.DictReader(data))


def audit(folder):
    timelines = defaultdict(list)
    for row in read(folder / "timelines.csv"):
        timelines[row["song"], row["model"]].append(Span(float(row["start"]), float(row["end"]), row["label"]))
    keys = [k for k, m in timelines if m == "span"]
    restored = 0
    with (folder / "navigation.csv").open("w", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["song", "start", "end", "previous", "guided"])
        for k in keys:
            old = timelines[k, "span"]
            merged = timelines[k, "guided"]
            restored += len(old) - len(merged)
            for a, b in zip(old, split_back(old, merged), strict=True):
                writer.writerow([k, a.start, a.end, a.label, b.label])
    print(restored, "internal navigation cuts would survive if labels were kept separate")
    rows = {
        (r["model"], r["song"], r["metric"]): [float(r[f]) for f in ("hits", "predicted", "reference")]
        for r in read(folder / "by-song.csv")
        if r["task"] == "detected"
    }
    draws = np.random.default_rng(42).choice(len(keys), size=(10000, len(keys)))
    weights = np.stack([np.bincount(r, minlength=len(keys)) for r in draws])
    keep = [i for i, k in enumerate(ROLES) if k not in ("bridge", "break")]

    def summary(v):
        return np.stack([f1(v)[..., keep].mean(-1), v[..., 0].sum(-1) / v[..., 2].sum(-1)], axis=-1)

    results = {}
    for m in ("span", "guided", "graph", "order"):
        data = np.array([[rows[m, k, r] for r in ROLES] for k in keys])
        samples = (weights @ data.reshape(len(keys), -1)).reshape(len(draws), len(ROLES), 3)
        results[m] = summary(data.sum(0)), summary(samples)
    for a, b in (("guided", "span"), ("graph", "order")):
        print(a, b, "macro excluding bridge and break, fraction of known time correctly labeled")
        print(results[a][0], results[b][0], np.quantile(results[a][1] - results[b][1], [0.025, 0.975], axis=0))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", nargs="?", type=Path, default=CACHE / "full")
    audit(parser.parse_args().folder)
