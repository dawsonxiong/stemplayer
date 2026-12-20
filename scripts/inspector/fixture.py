"""Generate test audio for the browser suite."""

import wave

import numpy as np

RATE = 44100


def render(path):
    rng = np.random.default_rng(123)
    # 48 bars at 120 BPM. The two hooks use the same high, syncopated line.
    mix = np.zeros((RATE * 96, 2))

    def add(at, y, pan=0):
        start = round(at * RATE)
        part = mix[start : start + len(y)]
        part += y[: len(part), None] * np.array([1 - pan, 1 + pan])

    def tone(at, note, length, volume, pan=0, soft=False):
        t = np.arange(round(length * RATE)) / RATE
        phase = 2 * np.pi * 440 * 2 ** ((note - 69) / 12) * t
        env = (
            (1 - np.exp(-t / (0.045 if soft else 0.005)))
            * np.exp(-t * 2 / length)
            * np.minimum(1, (length - t) * 16)
        )
        y = (
            (np.sin(phase) + 0.32 * np.sin(2 * phase) + 0.13 * np.sin(3.004 * phase) + 0.08 * np.sin(5 * phase))
            * env
            * volume
        )
        add(at, y, pan)
        if note > 60:
            add(at + 0.375, y * 0.27, -pan)

    t = np.arange(RATE // 3) / RATE
    kick = np.sin(2 * np.pi * (48 * t - 2.4 * np.exp(-t * 48))) * np.exp(-12 * t)
    for bar in range(48):
        start = 2 * bar
        hook = 12 <= bar < 20 or 36 <= bar < 44
        verse = 4 <= bar < 12 or 20 <= bar < 28
        chords = [(50, 53, 57, 60), (46, 50, 53, 57), (53, 57, 60, 64), (48, 52, 55, 59)]
        chord = chords[(bar + (2 if hook else 0)) % 4]
        for j, note in enumerate(chord):
            tone(start, note + 12, 2.1, 0.086 if hook else 0.06, (j - 1.5) * 0.33, True)
            tone(start + j * 0.25 + 0.125, note + 12, 0.39, 0.07, 0.4)
        if hook or verse:
            for beat in [0, 1, 2, 3] if hook else [0, 1.75, 2.5]:
                add(start + beat * 0.5, kick * 0.76)
            for beat in (1, 3):
                add(
                    start + beat * 0.5,
                    (rng.standard_normal(len(t)) * 0.165 + 0.16 * np.sin(t * 1170)) * np.exp(-t * 19),
                    -0.1,
                )
            for beat in range(8):
                h = np.diff(rng.standard_normal(len(t) + 1))
                add(start + beat * 0.25, h * (0.055 if beat % 2 else 0.024) * np.exp(-t * 42), 0.38)
            for beat in [0, 0.75, 1.5, 2, 2.75, 3.5] if hook else [0, 1.75, 2.5]:
                tone(start + beat * 0.5, chord[0] - 12, 0.37, 0.31)
        if hook:
            for j, note in enumerate([81, 79, 77, 72, 74, 77, 74, 72]):
                tone(start + j * 0.25, note + (0 if bar % 2 == 0 else -2), 0.31, 0.13, -0.23)
        elif verse:
            for j, note in enumerate([0, 2, 1]):
                tone(start + [0.25, 0.625, 1.25][j], chord[note] + 12, 0.55, 0.1, -0.22)
        elif 28 <= bar < 36:
            tone(start, chord[0] - 12, 1.9, 0.2)
            tone(start + 0.5, chord[2] + 12, 1.3, 0.13, -0.4, True)
    mix[-2 * RATE :] *= np.linspace(1, 0, 2 * RATE)[:, None]
    with wave.open(str(path), "wb") as f:
        f.setparams((2, 2, RATE, 0, "NONE", ""))
        f.writeframes((np.tanh(mix * 1.35) * 27500).astype("<i2").tobytes())


if __name__ == "__main__":
    from pathlib import Path

    path = Path(__file__).resolve().parents[2] / ".cache/inspector-test/fixture.wav"
    path.parent.mkdir(parents=True, exist_ok=True)
    render(path)
