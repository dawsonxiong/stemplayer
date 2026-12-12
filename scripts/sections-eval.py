"""Scores modal/analysis.py's sections against the Harmonix Set's human
annotations (github.com/urinieto/harmonixset) on the songs listed in
docs/research/sections-set.md: fetches each song's stems and bar lines from
production, runs `sections` on them as `analyze` does, and prints the table.

    uv run --python 3.11 --with numpy --with scipy python scripts/sections-eval.py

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

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "modal"))

import analysis

SAMPLERATE = 44100
ENCODER_DELAY = 1105  # modal/tests/test_encoder_delay.py
STEMS = ("vocals", "drums", "bass", "other")
HEADERS = {"user-agent": "stemplayer-sections-eval", "content-type": "application/json"}
HARMONIX = "https://raw.githubusercontent.com/urinieto/harmonixset/master/dataset/segments/{}.txt"
TOLERANCE = 3.0
MAX_OFFSET = 10.0


def reference_songs() -> list[tuple[str, str, str]]:
    """(title, link, Harmonix file) from the doc's table, whose link is a
    YouTube id or an Apple Music song link."""
    songs = []
    for line in (ROOT / "docs/research/sections-set.md").read_text().splitlines():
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


def fetch(base: str, url: str, cache: Path) -> tuple[dict[str, np.ndarray], dict] | None:
    folder = cache / re.sub(r"\W+", "_", url.split("://")[-1])[-60:]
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


def annotation(name: str) -> list[tuple[float, str]]:
    with urllib.request.urlopen(HARMONIX.format(name)) as r:
        rows = [line.split() for line in r.read().decode().splitlines() if line.strip()]
    return [(float(t), label) for t, label in rows]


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


def ratio(a: int, b: int) -> str:
    return f"{a / b:.2f}" if b else "–"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="https://stemplayer.dawsonxiong.workers.dev")
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache/stemplayer-sections-eval")
    args = parser.parse_args()

    total: dict[str, int] = {}
    print("| Song | Offset | Boundaries P | R | Chorus P | R | Sections |\n|---|---|---|---|---|---|---|")
    for title, url, harmonix in reference_songs():
        got = fetch(args.base, url, args.cache)
        if got is None:
            print(f"| {title} | not cached, skipped | | | | | |")
            continue
        stems, meta = got
        duration = min(meta["duration"], stems["drums"].shape[1] / SAMPLERATE)
        found = analysis.sections(stems, SAMPLERATE, meta["bars"], duration)
        truth = annotation(harmonix)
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
