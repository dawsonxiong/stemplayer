"""Writes tests/fixtures/stems/analysis.json: modal/analysis.py run on the
fixture stems (scripts/make-test-stems.py) as Modal's backfill runs it, for
the Playwright tests. Needs beat_this and its checkpoint:

    uv run --python 3.11 --with beat-this==1.1.0 --with pyloudnorm==0.2.0 \\
      --with scipy==1.16.3 --with soundfile python scripts/make-test-analysis.py \\
      path/to/beat_this-final0.ckpt
"""

import json
import sys
from pathlib import Path

import soundfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "modal"))

from analysis import analyze, beat_tracker  # noqa: E402

ENCODER_DELAY = 1105  # modal/tests/test_encoder_delay.py
GAIN = 0.5  # what make-test-stems.py stores them at
STEMS = ("vocals", "drums", "bass", "other")

stems = {}
for name in STEMS:
    audio, rate = soundfile.read(ROOT / f"tests/fixtures/stems/{name}.mp3", dtype="float32", always_2d=True)
    stems[name] = audio[ENCODER_DELAY:].T / GAIN

result = analyze(stems, rate, beats=beat_tracker("cpu", sys.argv[1]))
out = ROOT / "tests/fixtures/stems/analysis.json"
out.write_text(json.dumps(result, separators=(",", ":")))
print(out, result["bpm"], result["key"], result["loudness"], len(result["bars"]), "bars")
