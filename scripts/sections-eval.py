"""Scores modal/analysis.py's sections against the Harmonix Set's human
annotations (github.com/urinieto/harmonixset) on the songs listed in
docs/research/sections-set.md: fetches each song's stems and bar lines from
production, runs `sections` on them as `analyze` does, and prints the table.

    uv run --python 3.11 --with numpy --with scipy python scripts/sections-eval.py --compare

--compare measures the player's jump points, chorus starts and loops, and
time by label for the original and revised detectors on identical features.
Use --split holdout for v5 vs v6 on 100 new recordings.
Use --split unseen --v5 for v4 vs v5 on the previous 64 recordings. Use
--split fresh for v3 vs v4 on the 48 earlier recordings. Add --v3 for
the historical comparison between v2 and v3 on --split dev or --split test.
Without --compare, reproduce the original benchmark:

- Boundaries: an annotated boundary inside the song (not its first or last)
  is found if one of ours is within 3 s, each of ours matching once. P is
  the share of ours that match, R the share of the annotation's we find.
- Chorus: of the time we call chorus, the share annotated as one (P), and of
  the annotated chorus, the share we call chorus (R), at 0.5 s steps.

An upload can start a little earlier or later than the annotated audio
(silence trimmed, a longer fade-in): each song is scored at the fixed offset,
within ±MAX_OFFSET s, that lines our boundaries up best, and the offset is
printed. A song that needs a big one is probably a different edit.

A song is looked up by its YouTube link through /api/link, which answers with
the cached task without splitting it again; one that isn't cached is skipped.
Stems are kept in --cache, so later runs only re-score.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

import numpy as np

import section_corpus as corpus
import section_metrics as metrics

SAMPLERATE = corpus.RATE
ENCODER_DELAY = 1105  # modal/tests/test_encoder_delay.py
STEMS = ("vocals", "drums", "bass", "other")
HEADERS = {"user-agent": "stemplayer-sections-eval", "content-type": "application/json"}
TOLERANCE = 3.0
MAX_OFFSET = 10.0


def reference_songs() -> list[tuple[str, str, str]]:
    """(title, link, Harmonix file) from the doc's table, whose link is a
    YouTube id or an Apple Music song link."""
    songs = []
    for line in (corpus.ROOT / "docs/research/sections-set.md").read_text().splitlines():
        cells = [c.strip().strip("`") for c in line.strip().strip("|").split("|")]
        if len(cells) < 4 or not re.fullmatch(r"\d{4}_\w+", cells[3]):
            continue
        link = cells[2]
        if re.fullmatch(r"[\w-]{11}", link):
            link = f"https://www.youtube.com/watch?v={link}"
        songs.append((cells[0], link, cells[3]))
    return songs


def request(url: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    with urllib.request.urlopen(urllib.request.Request(url, data, HEADERS)) as r:
        return json.load(r)


def song_folder(cache: Path, url: str) -> Path:
    return cache / re.sub(r"\W+", "_", url.split("://")[-1])[-60:]


def fetch(base: str, url: str, cache: Path) -> tuple[dict[str, np.ndarray], dict] | None:
    folder = song_folder(cache, url)
    meta_file = folder / "meta.json"
    if not (meta_file.exists() and all((folder / f"{s}.f32").exists() for s in STEMS)):
        link = request(f"{base}/api/link", {"url": url})
        if not link.get("cached"):
            return None
        task = link["taskId"]
        stems = request(f"{base}/api/stems/{task}")
        folder.mkdir(parents=True, exist_ok=True)
        for name in STEMS:
            mp3 = folder / f"{name}.mp3"
            urllib.request.urlretrieve(stems["stems"][name], mp3)
            pcm = subprocess.run(
                ["ffmpeg", "-v", "error", "-i", str(mp3), "-ac", "1", "-ar", str(SAMPLERATE), "-f", "f32le", "-"],
                check=True,
                capture_output=True,
            ).stdout
            # The analysis's clock, at the song's own level.
            gain = float((stems.get("gains") or {}).get(name, 1))
            audio = np.frombuffer(pcm, np.float32)[ENCODER_DELAY:] / gain
            audio.astype(np.float32).tofile(folder / f"{name}.f32")
            mp3.unlink()
        found = request(f"{base}/api/analyze/{task}", {})
        with urllib.request.urlopen(found["url"]) as r:
            data = json.load(r)
        meta_file.write_text(json.dumps({"bars": data["bars"], "duration": data["duration"]}))
    stems = {s: np.fromfile(folder / f"{s}.f32", np.float32) for s in STEMS}
    length = min(a.size for a in stems.values())
    return {s: a[None, :length] for s, a in stems.items()}, json.loads(meta_file.read_text())


def label_at(spans: list[tuple[float, float, str]], t: float) -> str:
    return next((label for start, end, label in spans if start <= t < end), "")


def boundary_hits(ours: list[float], theirs: list[float]) -> int:
    used: set[int] = set()
    for t in theirs:
        gaps = [(abs(o - t), k) for k, o in enumerate(ours) if k not in used]
        if gaps and min(gaps)[0] <= TOLERANCE:
            used.add(min(gaps)[1])
    return len(used)


def best_offset(found: list[dict], truth: list[tuple[float, str]]) -> float:
    """The shift of the annotation onto our clock that lines up the most
    boundaries; the smallest such shift on a tie."""
    ours = [s["start"] for s in found[1:]]
    theirs = [t for t, _ in truth[1:-1]]
    shifts = np.arange(-MAX_OFFSET, MAX_OFFSET + 0.05, 0.1)
    hits = [boundary_hits(ours, [t + d for t in theirs]) for d in shifts]
    best = max(hits)
    return float(min((abs(d), d) for d, h in zip(shifts, hits) if h == best)[1])


def score(found: list[dict], truth: list[tuple[float, str]], duration: float) -> dict[str, int]:
    ours = [s["start"] for s in found[1:] if s["start"] < duration - 1]
    theirs = [t for t, _ in truth[1:-1]]
    hits = boundary_hits(ours, theirs)
    grid = np.arange(0, duration, 0.5)
    truth_spans = [(t, truth[i + 1][0] if i + 1 < len(truth) else duration, label) for i, (t, label) in enumerate(truth)]
    our_spans = [(s["start"], s["end"], s["label"]) for s in found]
    is_chorus = np.array([label_at(truth_spans, t).startswith("chorus") for t in grid])
    called = np.array([label_at(our_spans, t) == "chorus" for t in grid])
    return {
        "hits": hits,
        "ours": len(ours),
        "theirs": len(theirs),
        "both": int((is_chorus & called).sum()),
        "called": int(called.sum()),
        "chorus": int(is_chorus.sum()),
    }


def ratio(a: float, b: float) -> str:
    return f"{a / b:.2f}" if b else "–"


def original_inputs(base: str, cache: Path, url: str):
    path = song_folder(cache, url) / "bars-v1.npz"
    if path.exists():
        return corpus.read_bars(path)
    got = fetch(base, url, cache)
    if got is None:
        return None
    stems, meta = got
    duration = min(meta["duration"], stems["drums"].shape[1] / SAMPLERATE)
    edges = np.array([b for b in meta["bars"] if b < duration] + [duration])
    features, levels = corpus.analysis.bar_features(stems, SAMPLERATE, edges)
    corpus.save_bars(path, edges, features, levels)
    return edges, features, levels


def compare(base: str, cache: Path, split: str, soft: bool, after_version: int, refit_v5: Path | None) -> None:
    results = {"Unshifted": [], "First music aligned": []}
    per_song = ("Cuts ±3s", "Chorus starts ±3s", "Chorus loops ±3s", "chorus seconds")
    songs = reference_songs() if split == "original" else [(key, "", key) for key in corpus.SPLITS[split]]
    before_version = 2 if soft else after_version - 1
    if soft:
        after_version = 2
    baseline = f"v{before_version}"
    weights = None
    if refit_v5:
        with np.load(refit_v5, allow_pickle=False) as data:
            weights = dict(data)
        baseline = "v5 refit"
    candidate = "16-bar penalty" if soft else f"v{after_version}"
    print(f"Unshifted F1 ({split}), {baseline} → {candidate}. The shift applies only to the second summary.\n")
    print("| Song | Shift | Cuts ±3s | Chorus starts | Chorus loops | Chorus time |")
    print("|---|---|---|---|---|---|")
    for title, url, name in songs:
        inputs = original_inputs(base, cache, url) if url else corpus.load(cache, name)
        if inputs is None:
            sys.exit(f"{title} missing from cache, cannot compare the full set")
        if after_version >= 5 and "melody" not in inputs[2]:
            sys.exit(f"Missing vocal features for {name}. Rebuild the feature cache before comparing v5.")
        truth = metrics.reference(corpus.annotation(name, cache))
        original = corpus.analysis.sections_from_bars(*inputs, version=before_version, weights=weights)
        revised = corpus.analysis.sections_from_bars(*inputs, version=after_version, soft_limit_bars=16 if soft else None)
        variants = [metrics.playable(original), metrics.playable(revised)]
        # Align once at the first musical bar, never by optimizing internal cuts.
        shift = variants[0][0].start - truth[0].start if variants[0] else 0
        for clock, offset in (("Unshifted", 0), ("First music aligned", shift)):
            scores = [metrics.measure(v, truth, offset) for v in variants]
            results[clock].append(scores)
        before, after = results["Unshifted"][-1]
        cells = " | ".join(
            f"{metrics.f1(np.array(before[k])):.3f} → {metrics.f1(np.array(after[k])):.3f}" for k in per_song
        )
        print(f"| {title} | {shift:+.2f}s | {cells} |")

    for clock, rows in results.items():
        if not rows:
            sys.exit("No reference songs found")
        print(f"\n{clock}, {len(rows)} songs. {baseline} → {candidate}\n")
        labels = list(rows[0][0])
        counts = np.array([[[variant[k] for k in labels] for variant in pair] for pair in rows])
        current, revised = counts.sum(axis=0)
        intervals = metrics.paired_interval(counts)
        print(
            "| Metric | Baseline hits / predicted / reference | P | R | F1 | Candidate hits / predicted "
            "| P | R | F1 | Δ F1 (95% paired interval) |"
        )
        print("|---|---|---|---|---|---|---|---|---|---|")
        for label, a, b, (lo, hi) in zip(labels, current, revised, intervals):
            print(
                f"| {label} | {a[0]:.1f} / {a[1]:.1f} / {a[2]:.1f} | {ratio(a[0], a[1])} | {ratio(a[0], a[2])} "
                f"| {metrics.f1(a):.3f} | {b[0]:.1f} / {b[1]:.1f} | {ratio(b[0], b[1])} | {ratio(b[0], b[2])} "
                f"| {metrics.f1(b):.3f} | {metrics.f1(b) - metrics.f1(a):+.3f} ({lo:+.3f}, {hi:+.3f}) |"
            )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="https://stemplayer.dawsonxiong.workers.dev")
    parser.add_argument("--cache", type=Path, default=corpus.CACHE)
    parser.add_argument("--compare", action="store_true", help="compare the revised detector to the original")
    parser.add_argument("--split", choices=["original", *corpus.SPLITS], default="original")
    parser.add_argument("--refit-v5", type=Path, help="compare a 500-song v5 fit with v6 on the holdout")
    versions = parser.add_mutually_exclusive_group()
    versions.add_argument("--v3", dest="version", action="store_const", const=3, help="compare v2 and v3")
    versions.add_argument("--v5", dest="version", action="store_const", const=5, help="compare v4 and v5")
    versions.add_argument("--v6", dest="version", action="store_const", const=6, help="compare v5 and v6")
    versions.add_argument("--soft", action="store_true", help="compare the earlier 16-bar experiment instead")
    args = parser.parse_args()
    if args.refit_v5 and (args.split != "holdout" or args.soft or args.version not in (None, 6)):
        parser.error("--refit-v5 requires the v6 comparison on --split holdout")
    if args.compare or args.version or args.soft or args.split != "original":
        version = args.version or {"unseen": 5, "train": 6, "holdout": 6}.get(args.split, 4)
        compare(args.base, args.cache, args.split, args.soft, version, args.refit_v5)
        return

    total: dict[str, int] = {}
    print("| Song | Offset | Boundaries P | R | Chorus P | R | Sections |\n|---|---|---|---|---|---|---|")
    for title, url, harmonix in reference_songs():
        inputs = original_inputs(args.base, args.cache, url)
        if inputs is None:
            print(f"| {title} | not cached, skipped | | | | | |")
            continue
        duration = inputs[0][-1]
        found = corpus.analysis.sections_from_bars(*inputs, version=2)
        truth = corpus.annotation(harmonix, args.cache)
        offset = best_offset(found, truth)
        s = score(found, [(t + offset, label) for t, label in truth], duration)
        for k, v in s.items():
            total[k] = total.get(k, 0) + v
        names = " ".join(f["label"] for f in found)
        print(
            f"| {title} | {offset:+.1f} s | {ratio(s['hits'], s['ours'])} | {ratio(s['hits'], s['theirs'])} "
            f"| {ratio(s['both'], s['called'])} | {ratio(s['both'], s['chorus'])} | {names} |"
        )
    if total:
        p, r = total["hits"] / max(total["ours"], 1), total["hits"] / max(total["theirs"], 1)
        f = 2 * p * r / (p + r) if p + r else 0.0
        print(
            f"\nBoundaries: P {p:.2f}, R {r:.2f}, F {f:.2f}. "
            f"Chorus: P {ratio(total['both'], total['called'])}, R {ratio(total['both'], total['chorus'])}."
        )


if __name__ == "__main__":
    main()
