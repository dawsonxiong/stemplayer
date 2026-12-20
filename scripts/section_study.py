"""Local section experiments. See docs/research/section-study/README.md.

Only the explicit prepare command downloads data. All evaluation reads
cached arrays and annotations, never user recordings or production services.
"""

import argparse
import csv
import time
import urllib.request
from pathlib import Path

import numpy as np
import section_corpus as corpus
import section_metrics as metrics
from section_sequence import Sequence, fit_sequence
from section_spans import Selector, Song, analysis, fit

STUDY = corpus.ROOT / "docs/research/section-study"
RESERVE = (STUDY / "reserve.txt").read_text().splitlines()
with (STUDY / "groups.csv").open() as file:
    GROUPS = {row["song"]: int(row["fold"]) for row in csv.DictReader(file)}


def read(key):
    # corpus.annotation falls back to a download, so check the cache first.
    path = corpus.CACHE / corpus.REVISION / f"{key}.txt"
    if not path.is_file():
        raise FileNotFoundError(path)
    return corpus.load(corpus.CACHE, key), metrics.reference(corpus.annotation(key, corpus.CACHE))


def train_example(args, truth, trainer):
    # Mirror section_limits.songs used by train_sections. The saved v6 fit
    # trims silence and rounds bar times before building inputs AND targets.
    edges, features, levels = args
    heard = np.flatnonzero(levels["mix"] > levels["mix"].max() - analysis.SILENT_DB)
    i, j = heard[0], heard[-1] + 1
    musical = {k: v[i:j] for k, v in levels.items()}
    grid = np.round(edges[i : j + 1], 3)
    x = analysis.section_inputs(grid, features[i:j], musical, version=6)[0]
    return x, trainer.targets(grid, truth, 6)


def trained(group, data):
    import train_sections as trainer

    trainer.torch.set_num_threads(2)
    batch = trainer.batch([train_example(args, truth, trainer) for args, truth in data], 6)
    for fold in sorted(set(group)) + [None]:
        indices = np.flatnonzero(group != fold)
        yield fold, trainer.ensemble(batch, indices, 6)


def train(folder, folds, screen=False):
    """Fit the selector only on predictions for omitted artist/title groups."""
    folder.mkdir(parents=True, exist_ok=False)
    keys = [k for k in corpus.TRAIN if GROUPS[k] < folds]
    group = np.array([GROUPS[k] for k in keys])
    data = [read(k) for k in keys]
    examples = [None] * len(keys)
    for fold, weights in trained(group, data):
        if fold is None:
            np.savez(folder / "base.npz", **weights)
            if folds == 5:
                for k, v in analysis.section_weights(6).items():
                    np.testing.assert_array_equal(v, weights[k])
            break
        print("Held out group", fold, flush=True)
        for idx in np.flatnonzero(group == fold):
            args, truth = data[idx]
            examples[idx] = Song.score(*args, weights), truth
    for align in (False, True):
        model = fit(examples, align)
        np.savez(folder / ("aligned.npz" if align else "span.npz"), **vars(model))
    seq = fit_sequence(examples)
    np.savez(folder / "sequence.npz", **vars(seq))
    (folder / "train.txt").write_text("".join(k + "\n" for k in keys))
    if screen:
        development(folder, group, examples)


def development(folder, group, examples):
    """Exploration only. The other folds' base fits saw each held-out fold.
    Only validation and reserve exclude test songs at every stage."""
    results = {}
    for fold in sorted(set(group)):
        train = [row for row, g in zip(examples, group) if g != fold]
        span = fit(train)
        aligned = fit(train, align=True)
        soft = fit(train, blend=0.25)
        sequence = fit_sequence(train)
        for idx in np.flatnonzero(group == fold):
            song, truth = examples[idx]
            predictions = {
                "v6": song.control(False),
                "average": song.control(),
                "unprotected": span.predict(song, 0.26, 0),
                "lower_threshold": span.predict(song, 0.20, 0),
                "overlap_target": soft.predict(song, 0.20, 0),
                "span": span.predict(song),
                "aligned": aligned.predict(song),
                "sequence": sequence.predict(song),
            }
            for name, pred in predictions.items():
                counts = measure(song, pred, truth)
                results.setdefault(name, []).append(list(counts.values()))
    with (folder / "development.csv").open("w", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["method", "metric", "hits", "predicted", "reference", "score"])
        for name, rows in results.items():
            for metric, total in zip(counts, np.sum(rows, axis=0)):
                writer.writerow([name, metric, *total, metrics.f1(total)])


def annotated_beats(key, download=False):
    path = corpus.CACHE / corpus.REVISION / "beats_and_downbeats" / f"{key}.txt"
    if download and not path.exists():
        path.parent.mkdir(exist_ok=True)
        url = corpus.HARMONIX.removesuffix("segments") + "beats_and_downbeats/" + path.name
        with urllib.request.urlopen(url, timeout=30) as response:
            path.write_bytes(response.read())
    beats = np.loadtxt(path, usecols=0)
    if len(beats) < 2 or not np.all(np.diff(beats) > 0):
        raise ValueError(f"Invalid beat timestamps in {path}")
    return beats


def position(beats, t):
    """Interpolate the annotated clock and extrapolate pickups and tails."""
    k = np.clip(np.searchsorted(beats, t) - 1, 0, len(beats) - 2)
    return k + (t - beats[k]) / (beats[k + 1] - beats[k])


def reachable(edges, runs, beats):
    """Loose upper bound. Even an oracle must place both ends somewhere on
    this grid. Ignore minimum length, labels and conflicts between runs."""
    grid = position(beats, edges)
    for run in runs:
        a, b = position(beats, np.array(run[:2]))
        left = grid[abs(grid - a) <= 0.5]
        right = grid[abs(grid - b) <= 0.5]
        yield any(y > x and round(y - x) == round(b - a) for x in left for y in right)


def beat_counts(predicted, actual, beats):
    """The detector never sees this clock. Check length as well as phase."""

    def interval(span):
        a, b = position(beats, np.array(span[:2]))
        return a, b, round(b - a)

    available = list(map(interval, actual))
    hits = 0
    for a, b, length in map(interval, predicted):
        for k, (x, y, target) in enumerate(available):
            if abs(a - x) <= 0.5 and abs(b - y) <= 0.5 and length == target:
                available.pop(k)
                hits += 1
                break
    return hits, len(predicted), len(actual)


def measure(song, ours, truth, beats=None):
    result = metrics.measure(ours, truth)
    predicted, actual = metrics.choruses(ours), metrics.choruses(truth)
    result["Loops ±1s"] = metrics.matches(predicted, actual, 1, loop=True)
    result["Loops ±1 beat"] = metrics.matches(predicted, actual, np.median(np.diff(song.edges)) / 4, loop=True)

    def nearest(spans):
        return [metrics.Span(*(int(np.argmin(abs(song.edges - x))) for x in s[:2]), s.label) for s in spans]

    result["Loops nearest edges"] = metrics.matches(nearest(predicted), nearest(actual), 0, loop=True)
    result["All sections ±1s"] = metrics.matches(ours, truth, 1, loop=True)
    result["All sections ±3s"] = metrics.matches(ours, truth, 3, loop=True)
    # Count a hit on this occurrence even if the detector added a spurious
    # chorus after it. Do not call this last-prediction precision.
    result["Last recall"] = (
        metrics.matches(predicted, actual[-1:], 3, loop=True)[0],
        bool(actual),
        bool(actual),
    )
    if beats is not None:
        result["Annotated beats"] = beat_counts(predicted, actual, beats)
    return result


def audit(key, name, song, ours, truth):
    calls = metrics.choruses(ours)
    runs = metrics.choruses(truth)
    for k, run in enumerate(runs):

        def close(a, b):
            return abs(a - b) <= 3

        left = any(close(s.start, run.start) for s in ours)
        right = any(close(s.end, run.end) for s in ours)
        fits = any(close(s.start, run.start) and close(s.end, run.end) for s in ours)
        status = "rename" if fits else "merge" if left and right else "recut"
        matches = [s for s in calls if close(s.start, run.start) and close(s.end, run.end)]
        if matches:
            status = "hit"
        # A diagnostic association only. Unmatched references can share the
        # same nearest call, so all headline counts use metrics.matches.
        near = min(calls, key=lambda s: max(abs(s.start - run.start), abs(s.end - run.end)), default=None)
        errors = []
        if near:
            errors = [near.start, near.end, round(near.start - run.start, 3), round(near.end - run.end, 3)]
            for x, y in zip(near[:2], run[:2]):
                errors.append(np.argmin(abs(song.edges - x)) - np.argmin(abs(song.edges - y)))
        else:
            errors = [""] * 6
        yield [key, name, k + 1, len(runs), run.start, run.end, status, *errors]


def load(folder, name):
    with np.load(folder / f"{name}.npz", allow_pickle=False) as data:
        return dict(data)


def grid_audit(folder):
    """Post-hoc diagnostic on saved calls. No new fits or shifted times."""
    with (folder / "reserve-songs.csv").open() as source:
        calls = {
            (row["id"], row["method"]): [
                metrics.Span(*map(float, pair.split("-")), "chorus") for pair in row["choruses"].split()
            ]
            for row in csv.DictReader(source)
        }
    with (folder / "grid.csv").open("w", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(
            [
                "id",
                "start",
                "end",
                "beats",
                "grid",
                "reference_downbeats",
                "v6",
                "span",
                "v6_strict",
                "span_strict",
            ]
        )
        for key in RESERVE:
            (edges, _, levels), truth = read(key)
            heard = np.flatnonzero(levels["mix"] > levels["mix"].max() - analysis.SILENT_DB)
            grid = np.array([round(float(t), 3) for t in edges[heard[0] : heard[-1] + 2]])
            beats = annotated_beats(key)
            path = corpus.CACHE / corpus.REVISION / "beats_and_downbeats" / f"{key}.txt"
            downbeats = beats[np.loadtxt(path, usecols=1) == 1]
            predictions = [calls[key, name] for name in ("v6", "span")]
            for run in metrics.choruses(truth):
                a, b = position(beats, np.array(run[:2]))
                possible = [int(next(reachable(g, [run], beats))) for g in (grid, downbeats)]
                hits = [metrics.matches(p, [run], 3, loop=True)[0] for p in predictions]
                strict = [beat_counts(p, [run], beats)[0] for p in predictions]
                writer.writerow([key, run.start, run.end, round(b - a), *possible, *hits, *strict])


def evaluate(folder, split):
    keys = {
        "validation": [k for k in corpus.TRAIN if GROUPS[k] >= 3],
        "reserve": RESERVE,
        "regression": corpus.HOLDOUT,
    }[split]
    expected = [k for k in corpus.TRAIN if split != "validation" or GROUPS[k] < 3]
    if (folder / "train.txt").read_text().splitlines() != expected or set(expected) & set(keys):
        raise ValueError("Wrong training set for this evaluation")
    weights = load(folder, "base")
    span = Selector(**load(folder, "span"))
    aligned = Selector(**load(folder, "aligned"))
    seq = Sequence(**load(folder, "sequence"))
    variants = {
        "v6": lambda s: s.control(False),
        "average": lambda s: s.control(),
        "unprotected": lambda s: span.predict(s, 0.26, 0),
        "span": span.predict,
        "aligned": aligned.predict,
        "sequence": seq.predict,
    }
    results, errors, rows, timings = [], [], [], []
    for key in keys:
        args, truth = read(key)
        beats = annotated_beats(key) if split == "reserve" else None
        base = metrics.playable(analysis.sections_from_bars(*args, weights=weights, version=6))
        scores = []
        for name, predict in variants.items():
            start = time.perf_counter()
            song = Song.score(*args, weights)
            prediction = predict(song)
            timings.append((name, (time.perf_counter() - start) * 1000))
            if name == "v6" and prediction != base:
                raise AssertionError(f"Baseline mismatch for {key}")
            counts = measure(song, prediction, truth, beats)
            scores.append(list(counts.values()))
            errors.extend(audit(key, name, song, prediction, truth))
            rows.append(
                [
                    key,
                    name,
                    *counts["Chorus loops ±3s"],
                    counts["Loops ±1s"][0],
                    counts["Loops nearest edges"][0],
                    counts["Last recall"][0],
                    " ".join(f"{s.start:g}-{s.end:g}" for s in metrics.choruses(prediction)),
                    counts["Annotated beats"][0] if beats is not None else "",
                    sum(reachable(song.edges, metrics.choruses(truth), beats)) if beats is not None else "",
                ]
            )
        results.append(scores)
    results = np.array(results)
    totals = results.sum(0)
    summary = []
    for j, name in enumerate(variants):
        intervals = metrics.paired_interval(results[:, [0, j]])
        for metric, values, score, delta, ci in zip(
            counts, totals[j], metrics.f1(totals[j]), metrics.f1(totals[j]) - metrics.f1(totals[0]), intervals
        ):
            summary.append([name, metric, *values, score, delta, *ci])
        hits, calls, refs = totals[j, 3]
        ms = np.median([t for model, t in timings if model == name])
        print(f"{name:12} {hits:.0f}/{calls:.0f}/{refs:.0f}  {metrics.f1(totals[j, 3]):.4f}  {ms:.2f} ms")
    for suffix, header, records in [
        ("results", "method,metric,hits,predicted,reference,score,delta,lo,hi", summary),
        ("songs", "id,method,hits,calls,refs,hits_1s,nearest,last_hit,choruses,beat_hits,beat_reachable", rows),
        (
            "errors",
            "id,method,occurrence,total,start,end,status,near_start,near_end,start_s,end_s,start_bars,end_bars",
            errors,
        ),
        ("timings", "method,ms", timings),
    ]:
        with (folder / f"{split}-{suffix}.csv").open("w", newline="") as out:
            writer = csv.writer(out, lineterminator="\n")
            writer.writerow(header.split(","))
            writer.writerows(records)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action", choices=("prepare", "fit300", "fit500", "validation", "reserve", "regression", "grid")
    )
    parser.add_argument("folder", type=Path, nargs="?")
    parser.add_argument("--screen", action="store_true", help="also replay development trials on fit300")
    args = parser.parse_args()
    if args.screen and args.action != "fit300":
        parser.error("--screen applies only to fit300")
    if (
        set(GROUPS) != set(corpus.TRAIN)
        or len(set(RESERVE)) != 74
        or set(RESERVE) & (set(GROUPS) | set(corpus.HOLDOUT))
    ):
        parser.error("Unexpected splits")
    if args.action == "prepare":
        for key in RESERVE:
            corpus.annotation(key, corpus.CACHE)
            annotated_beats(key, download=True)
        corpus.prepare(corpus.CACHE, RESERVE)
    elif not args.folder:
        parser.error("Specify a separate experiment folder")
    elif args.action.startswith("fit"):
        train(args.folder, 3 if args.action == "fit300" else 5, args.screen)
    elif args.action == "grid":
        grid_audit(args.folder)
    else:
        evaluate(args.folder, args.action)
