"""How many chorus loops could fit if we knew the answers? Run after section_corpus.py.

    uv run --python 3.11 --with numpy python scripts/section_limits.py
"""

import argparse

import numpy as np

import section_corpus as corpus
import section_metrics as metrics

analysis = corpus.analysis
MINIMUM = analysis.MIN_SECTION_BARS


def songs(split, version=3):
    for key in corpus.SPLITS[split]:
        edges, features, levels = corpus.load(corpus.CACHE, key)
        reference = metrics.reference(corpus.annotation(key, corpus.CACHE))
        if version >= 5 and "melody" not in levels:
            raise SystemExit(f"Missing vocal features for {key}. Run scripts/section_corpus.py --split {split}.")
        predicted = metrics.playable(analysis.sections_from_bars(edges, features, levels, version=version))
        # Use only the musical bars. Silence isn't a reachable section.
        first = np.argmin(abs(edges - predicted[0].start))
        last = np.argmin(abs(edges - predicted[-1].end))
        yield (
            np.round(edges[first:last + 1], 3), features[first:last],
            {name: values[first:last] for name, values in levels.items()}, predicted, reference,
        )


def max_loops(edges, runs, permitted, *, single=False, minimum=MINIMUM):
    """Maximum simultaneous one-to-one matches at ±3 seconds. Each intervening
    non-chorus section, including at the ends if present, needs room too."""
    n = len(edges) - 1
    cuts = sorted(i for i in permitted if i in (0, n) or minimum <= i <= n - minimum)
    # Earliest possible end after k matches. Keeping only this end is safe
    # because finishing earlier leaves at least as much space for later runs.
    ends = [-minimum]
    for run in runs:
        previous = ends.copy()
        for index, start in enumerate(cuts):
            if abs(edges[start] - run.start) > 3:
                continue
            candidates = cuts[index + 1 : index + 2] if single else cuts[index + 1 :]
            for end in candidates:
                if end - start < minimum or abs(edges[end] - run.end) > 3:
                    continue
                for count, last in enumerate(previous):
                    if start - last >= minimum:
                        if count + 1 == len(ends):
                            ends.append(end)
                        else:
                            ends[count + 1] = min(ends[count + 1], end)
    return len(ends) - 1


def max_time_f1(spans, reference_seconds):
    """With fixed cuts, the optimal selection is a prefix in descending
    chorus fraction. Adding a span helps iff its fraction exceeds F1 / 2."""
    ranked = sorted(spans, key=lambda row: row[0] / row[1], reverse=True)
    hits, called = np.cumsum(ranked, axis=0).T
    return float(np.max(2 * hits / (reference_seconds + called)))


def report(split, version):
    counts = []
    spans = []
    seconds = 0.0
    for edges, features, levels, predicted, reference in songs(split, version):
        runs = metrics.choruses(reference)
        called = metrics.choruses(predicted)
        seconds += sum(r.end - r.start for r in runs)
        for s in predicted:
            overlap = sum(max(0, min(s.end, r.end) - max(s.start, r.start)) for r in runs)
            spans.append((overlap, s.end - s.start))
        current = [0, *np.searchsorted(edges, [s.end for s in predicted])]
        boundary, _ = analysis.section_scores(features, levels)
        legal = set(np.flatnonzero(np.isfinite(boundary))) | {0, len(boundary)}
        counts.append([
            len(runs), len(called), metrics.matches(called, runs, 3, loop=True)[0],
            max_loops(edges, runs, current, single=True),
            max_loops(edges, runs, current),
            max_loops(edges, runs, legal),
            max_loops(edges, runs, range(len(edges)), minimum=1),
        ])
    truth, predicted, actual, *limits = np.sum(counts, axis=0)
    print(f"{split} v{version}: {actual}/{truth} loops matched from {predicted} calls, F1 {2 * actual / (truth + predicted):.3f}")
    for name, hits in zip(("Existing spans", "Allow merges", "Recut on eligible bars", "Any bar, no minimum"), limits):
        print(f"  {name}: {hits}/{truth}, oracle F1 {2 * hits / (truth + hits):.3f}")
    print(f"  Fixed cuts, oracle chorus-time F1 {max_time_f1(spans, seconds):.3f}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--split", choices=corpus.SPLITS)
    parser.add_argument("--version", type=int, choices=(3, 4, 5, 6), default=3)
    args = parser.parse_args()
    for split in [args.split] if args.split else ("train", "holdout"):
        report(split, args.version)
