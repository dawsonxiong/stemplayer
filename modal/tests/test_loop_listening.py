"""Local-only tests. No downloads or user data."""

import json
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

from listening.server import Study
from loop_pairs import candidate_spans, choose


def test_candidate_must_be_distinct_and_in_bounds():
    for start, end in [(0, 16), (6, 38), (18, 82), (64, 96)]:
        options = set(candidate_spans(start, end, 96))
        assert options
        assert (start, end) not in options
        for i, j in options:
            assert 0 <= i < j <= 96 and (j - i) % 4 == 0
            assert i >= start - 3 and j <= end + 3
            assert min(j, end) - max(i, start) >= 0.75 * (j - i)


def test_acoustic_score_avoids_clipping_a_loud_syllable():
    beats = np.arange(100)
    data = {
        "fine_chroma": np.ones((100, 1)),
        "fine_drums": beats * 0,
        "fine_mix": beats * 0,
        "fine_vocals": beats * 0,
        "vocal": np.ones(100),
    }
    data["vocal"][[19, 51]] = 0
    assert choose(beats, 20, 52, data) == (19, 51)


def test_blind_progress_reload_and_final_export(tmp_path):
    pairs = [{"id": f"id-{i}", "title": str(i)} for i in range(4)]
    (tmp_path / "manifest.json").write_text(json.dumps({"pairs": pairs, "rate": 44100}))
    path = tmp_path / "answer.json"
    study = Study(tmp_path, path)
    assert study.public() == {"done": 0, "count": 4, "revision": 0}
    first = study.audio(0, "A")
    assert first != study.audio(0, "B")
    with pytest.raises(ValueError):
        study.update({"revision": 0, "choice": "reveal"})
    study.update({"revision": 0, "choice": "A"})
    with pytest.raises(ValueError):
        study.update({"revision": 0, "choice": "A"})
    study = Study(tmp_path, path)
    assert study.public() == {"done": 1, "count": 4, "revision": 1}
    assert study.audio(0, "A") is None
    study.update({"revision": 1, "choice": "undo"})
    assert study.audio(2, "A") == first
    for i, choice in enumerate(["A", "B", "equal", "skip"]):
        assert "results" not in study.update({"revision": i + 2, "choice": choice})
    assert study.audio(6, "A") is None
    final = study.update({"revision": 6, "choice": "reveal"})
    assert Study(tmp_path, path).public() == final
    results = final["results"]
    assert len({r["id"] for r in results}) == 4
    assert sum(r["A"] == "beat" for r in results) == 2
    assert results[0]["winner"] == results[0]["A"]
    assert results[1]["winner"] != results[1]["A"]
    assert [r["winner"] for r in results[2:]] == ["equal", "skip"]
    with pytest.raises(ValueError):
        study.update({"revision": 7, "choice": "undo"})
