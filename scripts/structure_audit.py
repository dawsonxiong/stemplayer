"""Additional timing and failure checks after freezing the detector."""

import argparse
import csv
import json
from pathlib import Path

import numpy as np
from role_data import ROLES, references
from section_metrics import Span, choruses, f1, matches
from section_study import annotated_beats, beat_counts
from structure_data import CACHE, RESERVE
from structure_study import read, scores


def confusion(predicted, truth):
    table = np.zeros((len(ROLES), len(ROLES)))
    for t in truth:
        if t.label not in ROLES:
            continue
        for p in predicted:
            seconds = max(0, min(t.end, p.end) - max(t.start, p.start))
            table[ROLES.index(t.label), ROLES.index(p.label)] += seconds
    return table


def audit(root):
    data = read(root / "test-counts.npz")
    saved = json.loads((root / "test-predictions.json").read_text())
    assert list(RESERVE) == data["keys"].tolist() == list(saved)
    strict = []
    tables = []
    rows = []
    for key, counts in zip(RESERVE, data["counts"], strict=True):
        raw, truth = references(key)
        beats = annotated_beats(key)
        truth_runs = choruses(raw)
        calls = [[Span(*s) for s in saved[key][a]] for a in data["methods"]]
        runs = list(map(choruses, calls))
        tables.append([confusion(p, truth) for p in calls])
        strict.append(
            [
                [
                    matches(p, truth_runs, 1, loop=True),
                    beat_counts(p, truth_runs, beats),
                    matches(p, truth_runs[-1:], 3, loop=True),
                ]
                for p in runs
            ]
        )
        row = [key, RESERVE[key], len(truth_runs)]
        for k in (0, -1):
            row.extend(
                [round(scores(counts[k])[-2], 5), *counts[k, 4, :2].astype(int), *np.array(strict[-1])[k, :, 0]]
            )
        rows.append(row)
    titles = ["correct", "hits", "calls", "hits_1s", "beat_hits", "last_hits"]
    with (root / "songs.csv").open("w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(
            ["song", "artist_group", "choruses", *[f"{m}_{k}" for m in ("guided", "joint") for k in titles]]
        )
        w.writerows(rows)
    with (root / "confusion.csv").open("w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["method", "truth", *ROLES])
        for name, table, counts in zip(data["methods"], np.sum(tables, 0), np.sum(strict, 0), strict=True):
            print(name, counts.tolist(), f1(counts)[:2])
            for k, row in zip(ROLES, table, strict=True):
                w.writerow([name, k, *np.round(row, 3)])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=CACHE)
    parser.add_argument("--prepare", action="store_true", help="Download pinned beat annotations")
    args = parser.parse_args()
    if args.prepare:
        for key in RESERVE:
            annotated_beats(key, download=True)
    audit(args.out)
