"""Scores modal/analysis.py's key detection on the reference songs in
docs/research/analysis-set.md: fetches each song's stems from production,
decodes them with ffmpeg, runs `detect_key` on them as `analyze` does, and
prints the table. A relative major or minor counts half.

    uv run --python 3.11 --with numpy python scripts/key-eval.py

Each song is looked up by its YouTube link through /api/link, which answers
with the cached task without splitting it again. A song that isn't cached is
skipped (the lookup leaves an unused job record, which expires with the
bucket's rules). Stems are kept in --cache, so later runs only re-score.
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

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "modal"))

import analysis  # noqa: E402

SAMPLERATE = 44100
TONAL = ("vocals", "bass", "other")  # what analyze() hands detect_key
HEADERS = {"user-agent": "stemplayer-key-eval", "content-type": "application/json"}


def reference_songs() -> list[tuple[str, str, int, str]]:
    """(title, YouTube id, tonic, mode) from the doc's table."""
    songs = []
    for line in (ROOT / "docs/research/analysis-set.md").read_text().splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < 3 or not re.fullmatch(r"`[\w-]{11}`", cells[1]):
            continue
        note, mode = cells[2].split(",")[1].split()
        songs.append((cells[0], cells[1].strip("`"), analysis.NOTE_NAMES.index(note), mode))
    return songs


def request(url: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    with urllib.request.urlopen(urllib.request.Request(url, data, HEADERS)) as r:
        return json.load(r)


def fetch(base: str, youtube: str, cache: Path) -> Path | None:
    folder = cache / youtube
    if all((folder / f"{s}.f32").exists() for s in TONAL):
        return folder
    link = request(f"{base}/api/link", {"url": f"https://www.youtube.com/watch?v={youtube}"})
    if not link.get("cached"):
        return None
    stems = request(f"{base}/api/stems/{link['taskId']}")
    folder.mkdir(parents=True, exist_ok=True)
    for name in TONAL:
        mp3 = folder / f"{name}.mp3"
        urllib.request.urlretrieve(stems["stems"][name], mp3)
        pcm = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(mp3), "-ac", "1", "-ar", str(SAMPLERATE), "-f", "f32le", "-"],
            check=True,
            capture_output=True,
        ).stdout
        # Back to the song's own level: stems are stored at their gain.
        gain = float((stems.get("gains") or {}).get(name, 1))
        (np.frombuffer(pcm, np.float32) / gain).astype(np.float32).tofile(folder / f"{name}.f32")
        mp3.unlink()
    return folder


def verdict(tonic: int, mode: str, true_tonic: int, true_mode: str) -> tuple[float, str]:
    if (tonic, mode) == (true_tonic, true_mode):
        return 1.0, "✓"
    relative = (true_tonic + 3) % 12 if true_mode == "minor" else (true_tonic - 3) % 12
    if mode != true_mode and tonic == relative:
        return 0.5, "relative (½)"
    if tonic == true_tonic:
        return 0.0, "parallel"
    if (tonic - true_tonic) % 12 in (5, 7):
        return 0.0, "fifth"
    return 0.0, "✗"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="https://stemplayer.dawsonxiong.workers.dev")
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache/stemplayer-key-eval")
    args = parser.parse_args()

    total, scored = 0.0, 0
    print("| Song | Published | Analysed | Key | Confidence |\n|---|---|---|---|---|")
    for title, youtube, true_tonic, true_mode in reference_songs():
        published = f"{analysis.NOTE_NAMES[true_tonic]} {true_mode}"
        folder = fetch(args.base, youtube, args.cache)
        if folder is None:
            print(f"| {title} | {published} | not cached, skipped | | |")
            continue
        mono = sum(np.fromfile(folder / f"{s}.f32", np.float32) for s in TONAL)
        key = analysis.detect_key(mono, SAMPLERATE)
        points, why = verdict(key["tonic"], key["mode"], true_tonic, true_mode)
        total, scored = total + points, scored + 1
        print(f"| {title} | {published} | {key['name']} | {why} | {key['confidence']} |")
    print(f"\nKey: {total:g} of {scored}")


if __name__ == "__main__":
    main()
