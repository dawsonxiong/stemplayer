"""Build artist-disjoint v6 scores and phrase proposals for the role study."""

import argparse
import re
from pathlib import Path

import numpy as np
import section_corpus as corpus
import section_metrics as metrics
from section_spans import Song, fit
from section_study import GROUPS, read, trained

ROOT = corpus.ROOT / "docs/research/roles"
TRAIN = (ROOT / "train.txt").read_text().splitlines()
TEST = (ROOT / "reserve.txt").read_text().splitlines()
DEV = [k for k in TRAIN if GROUPS[k] < 3]
VALIDATION = [k for k in TRAIN if GROUPS[k] >= 3]
ROLES = ("intro", "verse", "prechorus", "chorus", "postchorus", "bridge", "instrumental", "break", "outro")
CACHE = corpus.CACHE / "roles-study-v1"
analysis = corpus.analysis


def canonical(label):
    """Pool numbered variants and instrument names. Keep ambiguous roles unknown."""
    label = re.sub(r"\d+[a-z]?$", "", label)
    if label in ("inst", "solo", "guitar", "guitarsolo", "gtr", "mainriff", "synth"):
        return "instrumental"
    if label == "breakdown":
        return "break"
    if label in ("miniverse", "verseinst", "verse_slow"):
        return "verse"
    return label if label in ROLES else "unknown"


def references(key):
    path = corpus.CACHE / corpus.REVISION / f"{key}.txt"
    if not path.is_file():
        raise FileNotFoundError(path)
    raw = metrics.reference(corpus.annotation(key, corpus.CACHE))
    return raw, [s._replace(label=canonical(s.label)) for s in raw]


def scores(folder, key, weights):
    edges, features, levels = corpus.load(corpus.CACHE, key)
    song = Song.score(edges, features, levels, weights)
    np.savez(folder / f"{key}.npz", timing=song.timing, roles=song.roles)
    return song


def song_inputs(data, *, weights=None, cached=None):
    """Score a new song, or use the held-out logits when training."""
    edges, features, levels = data
    heard = np.flatnonzero(levels["mix"] > levels["mix"].max() - analysis.SILENT_DB)
    i, j = heard[0], heard[-1] + 1
    levels = {k: v[i:j] for k, v in levels.items()}
    grid = edges[i : j + 1]
    x, b, h = analysis.section_inputs(grid, features[i:j], levels, version=6)
    if cached is not None:
        with np.load(cached, allow_pickle=False) as z:
            timing, roles = z["timing"], z["roles"]
    else:
        role_weights = {k.removeprefix("role_"): v for k, v in weights.items() if k.startswith("role_")}
        timing = analysis.section_logits(x, weights)
        roles = analysis.section_logits(x, role_weights)
    song = Song(np.array([round(float(t), 3) for t in grid]), levels, timing, roles, b, h)
    return song, x, features[i:j]


def prepare(folder, keys):
    folder.mkdir(parents=True, exist_ok=False)
    groups = np.array([GROUPS[k] for k in keys])
    rows = [read(k) for k in keys]
    examples = [None] * len(keys)
    for held, weights in trained(groups, rows):
        print("v6 fit excluding group", held, flush=True)
        if held is None:
            np.savez(folder / "base.npz", **weights)
            break
        for i in np.flatnonzero(groups == held):
            examples[i] = (scores(folder, keys[i], weights), rows[i][1])
    selector = fit(examples)
    np.savez(folder / "span.npz", **vars(selector))
    (folder / "ids.txt").write_text("".join(k + "\n" for k in keys))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "development", "full"))
    parser.add_argument("--out", type=Path, default=CACHE)
    args = parser.parse_args()
    if args.action == "prepare":
        corpus.prepare(corpus.CACHE, TEST)
        for key in TEST:
            corpus.annotation(key, corpus.CACHE)
    else:
        prepare(args.out / args.action, DEV if args.action == "development" else TRAIN)
