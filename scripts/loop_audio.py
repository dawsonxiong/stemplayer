"""Prepare the local listening study. Downloads only the pinned public archive."""

import hashlib
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import section_corpus as corpus

HERE = Path(__file__).with_name("listening")
LAB = corpus.CACHE / "loop-listening-v1"
KEYS = (HERE / "songs.txt").read_text().splitlines()
RATE = corpus.RATE
analysis = corpus.analysis


def extract(key, audio, stems, tracker):
    mix = sum(stems.values())
    duration = mix.shape[1] / RATE
    grid = analysis.beat_grid(*tracker(mix.T, RATE), duration)
    edges = np.array([t for t in grid["bars"] if t < duration] + [duration])
    beats = np.array([t for t, _ in grid["beats"]])
    if len(edges) < 17 or len(beats) < 16:
        raise ValueError(f"Insufficient grid on {key}")
    features, levels = analysis.bar_features(stems, RATE, edges)
    # Keep the beat grid and evidence from the same decode used for both
    # conditions. No reference sections or manually annotated beats.
    _, fine = analysis.bar_features(stems, RATE, np.r_[beats, duration])
    voice = stems["vocals"].mean(0)
    boundaries = np.rint(beats * RATE).astype(int)
    # RMS of the vocal across the cut, and the level immediately around it.
    radius = round(RATE * 0.060)
    vocal = np.array([np.mean(voice[max(0, t - radius) : t + radius] ** 2) for t in boundaries])
    pcm = np.rint(np.clip(audio.mean(0), -1, 1) * 32767).astype("<i2")
    root = LAB / "features"
    path = root / f"{key}.npz"
    tmp = path.with_suffix(".tmp.npz")
    np.savez(
        tmp,
        pcm=pcm,
        beats=beats,
        vocal=vocal,
        edges=edges,
        features=features,
        **{f"fine_{k}": fine[k] for k in ("chroma", "drums", "mix", "vocals")},
        **{f"bar_{k}": v for k, v in levels.items()},
    )
    tmp.replace(path)
    print(key, len(edges) - 1, "bars", flush=True)


def prepare():
    import stemsep
    import torch

    root = LAB / "features"
    root.mkdir(parents=True, exist_ok=True)
    pending = [k for k in KEYS if not (root / f"{k}.npz").exists()]
    if not pending:
        return
    checkpoint = corpus.CACHE / "final0.ckpt"
    if hashlib.sha256(checkpoint.read_bytes()).hexdigest() != analysis.BEAT_THIS_SHA256:
        raise ValueError("Expected the pinned beat_this checkpoint in the research cache")
    torch.set_num_threads(4)
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    separator = stemsep.Separator(config=stemsep.Config(overlap=0.10, batch_size=4), device=device)
    tracker = analysis.beat_tracker("cpu", str(checkpoint))
    with zipfile.ZipFile(corpus.RemoteZip()) as archive, ThreadPoolExecutor(2) as pool:
        missing = set(pending) - {Path(k).stem for k in archive.namelist()}
        if missing:
            raise ValueError(f"Missing recordings: {missing}")
        print(f"Preparing {len(pending)} on {device}", flush=True)
        fetch = pool.submit(corpus.decode, archive, pending[0])
        job = None
        for i, key in enumerate(pending):
            audio = fetch.result()
            if i + 1 < len(pending):
                fetch = pool.submit(corpus.decode, archive, pending[i + 1])
            stems = separator.separate(torch.from_numpy(audio))
            if job:
                job.result()
            job = pool.submit(extract, key, audio, {k: v.numpy() for k, v in stems.items()}, tracker)
            del audio, stems
            if device == "mps":
                torch.mps.empty_cache()
        job.result()


if __name__ == "__main__":
    prepare()
