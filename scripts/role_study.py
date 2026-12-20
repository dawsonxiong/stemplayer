"""Whole-song section naming. All fits and evaluations use cached features only."""

import argparse
import csv
import time
from pathlib import Path

import numpy as np
import torch
from role_data import (
    CACHE,
    DEV,
    ROLES,
    TEST,
    TRAIN,
    VALIDATION,
    analysis,
    corpus,
    references,
    song_inputs,
)
from role_metrics import (
    confusion,
    end_counts,
    phrase_counts,
    reference_cuts,
    transition_limits,
    v6_names,
)
from role_model import (
    Classifier,
    features,
    fit,
    guided,
    labels,
    predict,
    refine,
    targets,
)
from section_metrics import choruses, f1, playable
from section_spans import Selector

MODES = ("local", "order", "graph")
SEEDS = (0, 1, 2)


def train(folder, keys):
    examples = []
    for key in keys:
        song, x, bars = song_inputs(corpus.load(corpus.CACHE, key), cached=folder / f"{key}.npz")
        _, truth = references(key)
        for annotated, cuts in ((True, reference_cuts(song.edges, truth)), (False, song.cuts(False)[0])):
            phrases = features(song, x, bars, cuts)
            examples.append((phrases, targets(song, phrases, truth, annotated)))
    models = {}
    for mode in MODES:
        start = time.perf_counter()
        models[mode] = [fit(examples, mode, seed) for seed in SEEDS]
        weights = {
            f"{k}.{name}": value.detach().numpy()
            for k, m in enumerate(models[mode])
            for name, value in m.state_dict().items()
        }
        np.savez(folder / f"{mode}.npz", **weights)
        print(f"Trained {mode} in {time.perf_counter() - start:.1f}s", flush=True)
    return models


def restore(folder):
    models = {}
    for mode in MODES:
        models[mode] = []
        with np.load(folder / f"{mode}.npz", allow_pickle=False) as weights:
            for k in range(len(SEEDS)):
                model = Classifier(weights[f"{k}.embed.0.weight"].shape[1], mode)
                model.load_state_dict(
                    {name: torch.from_numpy(weights[f"{k}.{name}"]) for name in model.state_dict()}
                )
                models[mode].append(model.eval())
    return models


def score_track(folder, key, weights, selector, models):
    data = corpus.load(corpus.CACHE, key)
    t0 = time.perf_counter()
    song, x, bars = song_inputs(data, weights=weights)
    span = selector.predict(song)
    t1 = time.perf_counter()
    cuts = [0, *np.searchsorted(song.edges, [s.end for s in span]).tolist()]
    locked = features(song, x, bars, cuts)
    locked_logits = {mode: predict(models[mode], locked) for mode in ("local", "graph")}
    guarded = guided((locked_logits["local"] + locked_logits["graph"]) / 2, span)
    result = song.timeline(cuts, guarded)
    t2 = time.perf_counter()
    timings = [(t1 - t0) * 1000, (t2 - t0) * 1000]
    # Only now read reference annotations for the separate naming task.
    raw, truth = references(key)
    oracle_cuts = reference_cuts(song.edges, truth)
    oracle = features(song, x, bars, oracle_cuts)
    regular_cuts = song.cuts(False)[0]
    regular = features(song, x, bars, regular_cuts)
    baseline = song.control(False)
    if song.timeline(regular_cuts, v6_names(song, regular_cuts)) != baseline:
        raise AssertionError(key)
    real = playable(analysis.sections_from_bars(*data, weights=weights, version=6))
    if baseline != real:
        raise AssertionError(f"Baseline mismatch on {key}")
    predictions = {"v6": baseline, "span": span}
    names = {"v6": v6_names(song, oracle_cuts)}
    for mode, nets in models.items():
        names[mode] = labels(predict(nets, oracle))
        predictions[mode] = song.timeline(regular_cuts, labels(predict(nets, regular)))
        if mode not in locked_logits:
            locked_logits[mode] = predict(nets, locked)
        predictions[f"locked-{mode}"] = song.timeline(cuts, labels(locked_logits[mode], span))
    predictions["guided"] = result
    predictions["trim"] = refine(song, x, bars, models["graph"], span, guarded)
    if choruses(predictions["guided"]) != choruses(span):
        raise AssertionError(f"Moved chorus on {key}")
    isolated = {k: confusion(truth, v) for k, v in names.items()}
    end = {k: end_counts(v, truth, raw) for k, v in predictions.items()}
    return isolated, end, names, predictions, truth, timings


def save_csv(path, header, rows):
    with path.open("w", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(header.split(","))
        writer.writerows(rows)


def evaluate(folder, keys, models):
    with np.load(folder / "base.npz") as data:
        weights = dict(data)
    with np.load(folder / "span.npz") as data:
        selector = Selector(**dict(data))
    tables, counts, phrases, timelines, limits = [], [], [], [], []
    times = []
    for key in keys:
        tbls, end, names, pred, truth, timings = score_track(folder, key, weights, selector, models)
        times.append([key, *timings])
        limits.extend([key, *row] for row in transition_limits(pred["span"], truth))
        tables.append(tbls)
        counts.append(end)
        for i, s in enumerate(truth):
            phrases.append([key, s.start, s.end, s.label, *[v[i] for v in names.values()]])
        for mode, sections in pred.items():
            timelines.extend([key, mode, *s] for s in sections)
    save_csv(folder / "timings.csv", "song,span_ms,guided_ms", times)
    save_csv(folder / "limits.csv", "song,role,seconds,inside_chorus,adjacent", limits)
    save_csv(folder / "phrases.csv", "song,start,end,reference," + ",".join(names), phrases)
    save_csv(folder / "timelines.csv", "song,model,start,end,label", timelines)
    save_csv(
        folder / "confusion.csv",
        "model,reference," + ",".join(ROLES),
        (
            [mode, label, *row]
            for mode in tbls
            for label, row in zip(ROLES, np.sum([t[mode] for t in tables], axis=0))
        ),
    )
    isolated = {k: np.stack([phrase_counts(t[k]) for t in tables]) for k in tbls}
    full = {k: np.array([list(e[k].values()) for e in counts]) for k in end}
    metrics = list(end["v6"])
    save_csv(
        folder / "by-song.csv",
        "song,task,model,metric,hits,predicted,reference",
        (
            [key, task, method, metric, *values]
            for task, variants, labels_ in (("given", isolated, ROLES), ("detected", full, metrics))
            for method, data in variants.items()
            for key, item in zip(keys, data)
            for metric, values in zip(labels_, item)
        ),
    )
    report(folder, isolated, full, metrics)


def report(folder, isolated, full, metrics):
    output = []
    shared = [i for i, role in enumerate(ROLES) if role != "bridge"]
    n = len(next(iter(full.values())))
    draws = np.random.default_rng(42).choice(n, size=(10000, n))
    weights = np.stack([np.bincount(row, minlength=n) for row in draws])
    for task, variants, keys in (("given", isolated, ROLES), ("detected", full, metrics)):
        print(task, *keys)
        pooled = {m: c.sum(0) for m, c in variants.items()}

        def summary(counts, task=task):
            values = f1(counts)
            roles = values[..., -len(ROLES) :]
            extra = [roles.mean(-1), roles[..., shared].mean(-1)]
            if task == "given":
                extra.append(counts[..., 0].sum(-1) / counts[..., 2].sum(-1))
            return np.concatenate([values, np.stack(extra, axis=-1)], axis=-1)

        labels_ = [*keys, "macro", "shared macro"] + (["accuracy"] if task == "given" else [])
        samples = {
            k: summary((weights @ c.reshape(n, -1)).reshape(len(draws), len(keys), 3))
            for k, c in variants.items()
        }
        for method, total in pooled.items():
            values = summary(total)
            print(method, values.round(3))
            baselines = ["v6"]
            if method.startswith("locked-") or method in ("guided", "trim"):
                baselines.append("span")
                if method != "locked-local":
                    baselines.append("locked-local")
            elif method in ("graph", "order"):
                baselines.append("local")
            if method == "graph":
                baselines.append("order")
            for baseline in baselines:
                delta = values - summary(pooled[baseline])
                ci = np.quantile(samples[method] - samples[baseline], [0.025, 0.975], axis=0).T
                for i, metric in enumerate(labels_):
                    counts = total[i] if i < len(keys) else ("", "", "")
                    output.append([task, method, metric, *counts, values[i], baseline, delta[i], *ci[i]])
    save_csv(
        folder / "results.csv", "task,model,metric,hits,predicted,reference,score,baseline,delta,lo,hi", output
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("development", "full"))
    parser.add_argument("--restore", action="store_true")
    parser.add_argument("--out", type=Path, default=CACHE)
    args = parser.parse_args()
    folder = args.out / args.phase
    training, test = (DEV, VALIDATION) if args.phase == "development" else (TRAIN, TEST)
    if training != (folder / "ids.txt").read_text().splitlines() or set(training) & set(test):
        raise ValueError("Training manifest mismatch")
    torch.set_num_threads(2)
    fitted = restore(folder) if args.restore else train(folder, training)
    evaluate(folder, test, fitted)
