"""Compare two loop choices at one fixed navigation target. No labels used."""

import argparse
import csv
import hashlib
import json
import wave
from pathlib import Path

import numpy as np
import section_corpus as corpus
from loop_audio import KEYS, LAB, RATE
from section_metrics import choruses
from section_spans import Selector, Song

MODEL = corpus.CACHE / "section-study-20261218/final500/span.npz"
FULL = "section"
ALTERNATIVE = "beat"


def candidate_spans(start, end, n):
    """Keep the meter phase across the seam. Allow a pickup of up to three
    beats and either the same phrase or a shorter complete passage."""
    length = end - start
    lengths = {length + delta for delta in (-4, 0, 4)}
    lengths.update(k for k in (16, 32, 64) if length >= k + 4)
    for size in sorted(lengths):
        if size % 4 or size < min(16, length) or size < length / 3:
            continue
        for anchor in sorted({start, end - size}):
            for a in range(max(0, anchor - 3), min(n - size, anchor + 3) + 1):
                b = a + size
                overlap = min(end, b) - max(start, a)
                if (a, b) != (start, end) and a >= start - 3 and b <= end + 3 and overlap >= 0.75 * size:
                    yield a, b


def choose(beats, start, end, data):
    """Compare what would play after the jump to the natural continuation
    at the exit, and the lead-up to the entry to the outgoing beats."""
    n = len(beats)
    loud = max(1e-9, np.percentile(data["vocal"], 90))

    def cost(pair):
        a, b = pair
        offset = np.arange(max(-4, -a), min(4, n - b))
        x, y = a + offset, b + offset
        harmony = 1 - np.sum(data["fine_chroma"][x] * data["fine_chroma"][y], axis=1)

        def level(stem):
            db = data["fine_" + stem]
            return np.minimum(1, abs(db[x] - db[y]) / 12)

        context = np.mean(0.35 * harmony + 0.30 * level("drums") + 0.20 * level("mix") + 0.15 * level("vocals"))
        vocal = np.sqrt(np.minimum(data["vocal"][[a, b]] / loud, 1)).mean()
        duration = (b - a) / (end - start)
        # Favor recognizable phrases. A shorter interval has to earn its place.
        penalty = 0.09 * abs(1 - duration) + 0.05 * (abs(duration - 1) > 0 and (b - a) % 16 != 0)
        penalty += 0.012 * min(abs(a - start), abs(b - end))
        return float(context + 0.22 * vocal + penalty)

    candidates = sorted(set(candidate_spans(start, end, n - 1)))
    return min(candidates, key=cost) if candidates else None


def cuts(data, selector, last):
    levels = {k[4:]: v for k, v in data.items() if k.startswith("bar_")}
    song = Song.score(data["edges"], data["features"], levels, corpus.analysis.section_weights(6))
    runs = choruses(selector.predict(song))
    if not runs:
        return None
    run = runs[-1 if last else 0]
    beats = data["beats"]
    start, end = [int(np.argmin(abs(beats - t))) for t in run[:2]]
    if end - start < 16 or abs(beats[end] - run.end) > 0.01 or abs(beats[start] - run.start) > 0.01:
        return None
    other = choose(beats, start, end, data)
    if other is None:
        return None
    return {FULL: (start, end), ALTERNATIVE: other}


def render(key, index, selector, out, title):
    with np.load(LAB / "features" / f"{key}.npz", allow_pickle=False) as raw:
        data = dict(raw)
    pair = cuts(data, selector, index % 2)
    if pair is None:
        return None
    pcm = data["pcm"]
    record = {
        "id": key,
        "title": title,
        "occurrence": "last" if index % 2 else "first",
        "pcm_sha256": hashlib.sha256(pcm.tobytes()).hexdigest(),
    }
    for method, (a, b) in pair.items():
        lo, hi = np.rint(data["beats"][[a, b]] * RATE).astype(int)
        if not 0 <= lo < hi <= len(pcm):
            raise ValueError(key)
        # Both variants use identical PCM and gain. No encoder padding,
        # crossfade, fade at the join, or per-variant loudness adjustment.
        path = out / f"{key}-{method}.wav"
        with wave.open(str(path), "wb") as wav:
            wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            wav.writeframes(pcm[lo:hi].tobytes())
        record[method] = {"beats": b - a, "from": int(lo), "to": int(hi)}
    return record


def build(output, weights, keys=KEYS):
    with np.load(weights, allow_pickle=False) as model:
        selector = Selector(**dict(model))
    metadata = LAB / "metadata.csv"
    names = {}
    if metadata.exists():
        with metadata.open() as source:
            names = {row["File"]: f"{row['Title']} · {row['Artist']}" for row in csv.DictReader(source)}
    output.mkdir(parents=True, exist_ok=False)
    pairs = []
    for idx, key in enumerate(keys):
        record = render(key, idx, selector, output, names.get(key, key))
        if record:
            pairs.append(record)
        else:
            print(f"Skipped {key}: no eligible whole-bar pair")
    if not pairs:
        raise ValueError("No eligible pairs")
    manifest = {"rate": RATE, "pairs": pairs}
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Rendered {len(pairs)} pairs from {len(keys)} recordings")


def verify(folder):
    """Read the exported WAVs back and check both against one source."""
    manifest = json.loads((folder / "manifest.json").read_text())
    pairs = manifest["pairs"]
    for pair in pairs:
        key = pair["id"]
        with np.load(LAB / "features" / f"{key}.npz", allow_pickle=False) as data:
            pcm = data["pcm"]
        if hashlib.sha256(pcm.tobytes()).hexdigest() != pair["pcm_sha256"]:
            raise ValueError(f"Recording changed for {key}")
        if pair[FULL] == pair[ALTERNATIVE]:
            raise ValueError(f"Duplicate loop endpoints for {key}")
        for method in (FULL, ALTERNATIVE):
            lo, hi = pair[method]["from"], pair[method]["to"]
            with wave.open(str(folder / f"{key}-{method}.wav"), "rb") as wav:
                if wav.getparams()[:4] != (1, 2, RATE, hi - lo):
                    raise ValueError(f"Incorrect WAV format for {key}")
                if wav.readframes(hi - lo) != pcm[lo:hi].tobytes() or not pcm[lo:hi].any():
                    raise ValueError(f"Incorrect audio for {key}")
    print(f"Verified {2 * len(pairs)} clips against their decoded recordings")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify an existing set without rebuilding")
    parser.add_argument("--output", type=Path, default=LAB / "pairs")
    parser.add_argument("--weights", type=Path, default=MODEL)
    args = parser.parse_args()
    if not args.check:
        build(args.output, args.weights)
    verify(args.output)
