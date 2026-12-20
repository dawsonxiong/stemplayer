"""Recording manifests and equal-data refits of the previous detector."""

import argparse
import csv
from pathlib import Path

import numpy as np
import role_study
from role_data import corpus, scores
from section_spans import fit
from section_study import read, trained

ROOT = corpus.ROOT / "docs/research/structure"
CACHE = corpus.CACHE / "structure-v1"


def manifest(name, field):
    with (ROOT / f"{name}.csv").open() as f:
        return {r["song"]: int(r[field]) for r in csv.DictReader(f)}


GROUPS = manifest("groups", "fold")
RESERVE = manifest("reserve", "artist_group")
TRAIN = [k for k, g in GROUPS.items() if g < 3]
DEV = [k for k, g in GROUPS.items() if g == 3]
CHECK = [k for k, g in GROUPS.items() if g == 4]
SPLITS = {"dev": (TRAIN, DEV), "check": (TRAIN, CHECK), "test": (list(GROUPS), list(RESERVE))}


def refit(folder, keys):
    folder.mkdir(parents=True, exist_ok=False)
    groups = np.array([GROUPS[k] for k in keys])
    rows = [read(k) for k in keys]
    examples = [None] * len(keys)
    for held, weights in trained(groups, rows):
        print(folder.name, "v6 excluding", held, flush=True)
        if held is None:
            np.savez(folder / "base.npz", **weights)
            break
        for i in np.flatnonzero(groups == held):
            examples[i] = (scores(folder, keys[i], weights), rows[i][1])
    selector = fit(examples)
    np.savez(folder / "span.npz", **vars(selector))
    (folder / "ids.txt").write_text("".join(k + "\n" for k in keys))
    role_study.train(folder, keys)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "development", "full"])
    parser.add_argument("--out", type=Path, default=CACHE)
    args = parser.parse_args()
    if args.action == "prepare":
        corpus.prepare(corpus.CACHE, list(RESERVE))
        for key in RESERVE:
            corpus.annotation(key, corpus.CACHE)
    else:
        refit(args.out / args.action, TRAIN if args.action == "development" else list(GROUPS))
