"""Writes the Playwright fixture stems: tests/fixtures/stems/<stem>.mp3.

A synthetic 10 s track at 120 BPM, so no recorded music is checked in:
clicks on every beat (accented on the downbeat) for drums, a 55 Hz line for
bass, a held chord for other and a gliding tone for vocals. Encoded the way
production encodes stems: lameenc, 192 kbps CBR, quality 5, stored at 0.5
gain, with no tag frame (which `app/lib/audio/mp3-frames.ts` relies on).

    uv run --python 3.11 --with numpy --with lameenc==1.8.4 scripts/make-test-stems.py
"""

from __future__ import annotations

from pathlib import Path

import lameenc
import numpy as np

RATE = 44100
SECONDS = 10.0
BPM = 120
STEM_GAIN = 0.5
OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "stems"


def drums(t: np.ndarray) -> np.ndarray:
    beat = 60 / BPM
    out = np.zeros_like(t)
    for i, start in enumerate(np.arange(0, SECONDS, beat)):
        n = t - start
        hit = (n >= 0) & (n < 0.05)
        level = 0.9 if i % 4 == 0 else 0.5
        out[hit] += level * np.exp(-n[hit] * 80) * np.sin(2 * np.pi * 1000 * n[hit])
    return out


def bass(t: np.ndarray) -> np.ndarray:
    return 0.5 * np.sin(2 * np.pi * 55 * t)


def other(t: np.ndarray) -> np.ndarray:
    return sum(0.15 * np.sin(2 * np.pi * f * t) for f in (220.0, 277.18, 329.63))


def vocals(t: np.ndarray) -> np.ndarray:
    freq = 440 + 20 * np.sin(2 * np.pi * 5 * t)
    phase = 2 * np.pi * np.cumsum(freq) / RATE
    return 0.3 * np.sin(phase)


def encode(mono: np.ndarray) -> bytes:
    stereo = np.stack([mono, mono], axis=1) * STEM_GAIN
    pcm = (np.clip(stereo, -1, 1) * 32767).astype(np.int16)
    enc = lameenc.Encoder()
    enc.set_bit_rate(192)
    enc.set_in_sample_rate(RATE)
    enc.set_channels(2)
    enc.set_quality(5)
    return bytes(enc.encode(pcm.tobytes()) + enc.flush())


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    t = np.arange(int(RATE * SECONDS)) / RATE
    for name, make in {"vocals": vocals, "drums": drums, "bass": bass, "other": other}.items():
        data = encode(make(t))
        (OUT / f"{name}.mp3").write_bytes(data)
        print(f"{name}.mp3  {len(data):,} bytes")


if __name__ == "__main__":
    main()
