"""Prepare the additional Harmonix recordings locally. See docs/research/sections-set.md.

Only bar features are cached. Two downloads can overlap a separation and a
CPU analysis. No production services or credentials are needed.
"""

from __future__ import annotations

import argparse
import hashlib
import subprocess
import sys
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "modal"))

import analysis  # noqa: E402

CACHE = Path.home() / ".cache/stemplayer-sections-eval"
TRACKS = (ROOT / "docs/research/sections-100.txt").read_text().splitlines()
FRESH = (ROOT / "docs/research/sections-48.txt").read_text().splitlines()
UNSEEN = (ROOT / "docs/research/sections-64.txt").read_text().splitlines()
# The older splits reproduce v3–v5 only. All four are training data in v6.
TRAIN = (ROOT / "docs/research/sections-train.txt").read_text().splitlines()
HOLDOUT = (ROOT / "docs/research/sections-holdout.txt").read_text().splitlines()
SPLITS = {
    "dev": TRACKS[:40], "test": TRACKS[40:], "fresh": FRESH, "unseen": UNSEEN,
    "train": TRAIN, "holdout": HOLDOUT,
}
FEATURES = "bigvgan-bars-v2"
LEGACY_FEATURES = "bigvgan-bars-v1"
RATE = 44100
CHECKPOINT = "https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/final0.ckpt"
ARCHIVE = (
    "https://huggingface.co/datasets/m-a-p/harmonixset_bigvgan/resolve/"
    "28b5a52a19fe4e0e739405b84031928ebfc1eae3/harmonixset_bigvgan.zip"
)
ARCHIVE_SIZE = 8536715808
REVISION = "64abeb509429e73d74559fb98e621dac866efea1"
HARMONIX = f"https://raw.githubusercontent.com/urinieto/harmonixset/{REVISION}/dataset/segments"


class RemoteZip:
    """A seekable reader for zipfile. Read the directory and selected members
    by range instead of storing the entire 8.5 GB archive on disk."""

    def __init__(self):
        self.pos = self.start = 0
        self.block = b""

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = (0, self.pos, ARCHIVE_SIZE)[whence] + offset
        return self.pos

    def read(self, n=-1):
        end = ARCHIVE_SIZE if n < 0 else min(ARCHIVE_SIZE, self.pos + n)
        if not (self.start <= self.pos and end <= self.start + len(self.block)):
            # The directory is at the end. A member starts with a short header,
            # then normally 7–12 MB of compressed samples.
            tail = ARCHIVE_SIZE - (1 << 20)
            start = min(self.pos, tail)
            stop = min(ARCHIVE_SIZE, max(end, start + (12 << 20)))
            self.block = self._fetch(start, stop)
            self.start = start
        result = self.block[self.pos - self.start : end - self.start]
        self.pos = end
        return result

    @staticmethod
    def _fetch(start, stop):
        request = urllib.request.Request(ARCHIVE, headers={"Range": f"bytes={start}-{stop - 1}"})
        for attempt in range(3):
            try:
                with urllib.request.urlopen(request, timeout=45) as response:
                    expected = f"bytes {start}-{stop - 1}/{ARCHIVE_SIZE}"
                    if response.status != 206 or response.headers.get("Content-Range") != expected:
                        raise OSError("Archive does not support the requested byte range")
                    data = response.read(stop - start)
                    if len(data) != stop - start:
                        raise OSError("Truncated range")
                    return data
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(2 ** attempt)


def annotation(name: str, cache: Path) -> list[tuple[float, str]]:
    path = cache / REVISION / f"{name}.txt"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"{HARMONIX}/{name}.txt", timeout=30) as r:
            path.write_bytes(r.read())
    rows = [line.split() for line in path.read_text().splitlines() if line.strip()]
    return [(float(t), label) for t, label in rows]


def load(cache: Path, key: str):
    path = cache / FEATURES / f"{key}.npz"
    if not path.exists() and (cache / LEGACY_FEATURES / path.name).exists():
        # The first cache still suffices for historical comparisons.
        return read_bars(cache / LEGACY_FEATURES / path.name)
    if not path.exists():
        sys.exit(f"Missing {path}. Run scripts/section_corpus.py first.")
    return read_bars(path)


def read_bars(path):
    with np.load(path, allow_pickle=False) as data:
        levels = {k: data[k] for k in data.files if k not in ("edges", "features")}
        return data["edges"], data["features"], levels


def save_bars(path, edges, features, levels):
    if not all(np.isfinite(x).all() for x in (edges, features, *levels.values())):
        raise ValueError(f"Nonfinite features for {path.stem}")
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp.npz")
    np.savez(temp, edges=edges, features=features, **levels)
    temp.replace(path)


def decode(archive, key):
    audio = archive.read(f"harmonixset_bigvgan/tracks/{key}.wav")
    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", "-", "-ar", str(RATE), "-ac", "2", "-f", "f32le", "-"],
        input=audio, capture_output=True, check=True,
    ).stdout
    return np.frombuffer(pcm, np.float32).reshape(-1, 2).T.copy()


def extract(path, stems, tracker):
    previous = path.parent.parent / LEGACY_FEATURES / path.name
    if previous.exists():
        # Preserve the exact beat grid and cues used for the v4 benchmark.
        edges, features, levels = read_bars(previous)
        levels["melody"] = analysis.vocal_spectrum(stems["vocals"].mean(0), RATE, edges)
        save_bars(path, edges, features, levels)
        print(f"{path.stem}  added vocals to {len(features)} bars", flush=True)
        return
    mix = sum(stems.values())
    duration = mix.shape[1] / RATE
    bars = analysis.beat_grid(*tracker(mix.T, RATE), duration)["bars"]
    edges = np.array([b for b in bars if b < duration] + [duration])
    if len(edges) <= 1:
        raise ValueError(f"No bars for {path.stem}")
    features, levels = analysis.bar_features(stems, RATE, edges)
    save_bars(path, edges, features, levels)
    print(f"{path.stem}  {duration:.1f}s  {len(features)} bars", flush=True)


def prepare(cache: Path, keys: list[str]):
    directory = cache / FEATURES
    directory.mkdir(parents=True, exist_ok=True)
    pending = [k for k in keys if not (directory / f"{k}.npz").exists()]
    if not pending:
        print(f"All {len(keys)} songs cached.")
        return

    import torch
    import stemsep

    checkpoint = cache / "final0.ckpt"
    if not checkpoint.exists():
        urllib.request.urlretrieve(CHECKPOINT, checkpoint)
    if hashlib.sha256(checkpoint.read_bytes()).hexdigest() != analysis.BEAT_THIS_SHA256:
        sys.exit(f"Wrong beat tracker checksum for {checkpoint}")
    torch.set_num_threads(4)
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    separator = stemsep.Separator(config=stemsep.Config(overlap=0.10, batch_size=4), device=device)
    tracker = analysis.beat_tracker("cpu", str(checkpoint))
    # ZipFile serializes reads on a shared file. Give each download its own
    # cursor and reuse it only after its previous read has completed.
    with ExitStack() as stack:
        readers = [stack.enter_context(zipfile.ZipFile(RemoteZip())) for _ in pending[:2]]
        pool = stack.enter_context(ThreadPoolExecutor(3))
        queue = [pool.submit(decode, reader, key) for reader, key in zip(readers, pending)]
        previous = None
        for i, key in enumerate(pending):
            slot = i % len(readers)
            audio = queue[slot].result()
            following = i + len(readers)
            queue[slot] = pool.submit(decode, readers[slot], pending[following]) if following < len(pending) else None
            stems = separator.separate(torch.from_numpy(audio))
            if previous is not None:
                previous.result()
            previous = pool.submit(extract, directory / f"{key}.npz", {k: v.numpy() for k, v in stems.items()}, tracker)
            del audio, stems
            if device == "mps":
                # Each song has a different length. Keeping unused GPU
                # allocations across hundreds of songs crowds out the CPU.
                torch.mps.empty_cache()
        previous.result()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=CACHE)
    parser.add_argument("--split", choices=[*SPLITS, "train100"])
    args = parser.parse_args()
    groups = {**SPLITS, "train100": TRACKS, None: TRAIN + HOLDOUT}
    prepare(args.cache, groups[args.split])
