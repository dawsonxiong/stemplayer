"""Short synthetic playback for Playwright. Never touch a real listener file."""

import json
import math
import struct
import wave
from pathlib import Path
from tempfile import TemporaryDirectory

from server import serve

with TemporaryDirectory() as tmp:
    directory = Path(tmp)
    pairs = []
    for name in ("First", "Second"):
        pairs.append({"id": name, "title": name, "beat": {}, "section": {}})
        for method, frequency in (("beat", 330), ("section", 440)):
            pcm = b"".join(
                struct.pack("<h", round(1000 * math.sin(i * math.tau * frequency / 44100)))
                for i in range(44100)
            )
            with wave.open(str(directory / f"{name}-{method}.wav"), "wb") as audio:
                audio.setparams((1, 2, 44100, 0, "NONE", "not compressed"))
                audio.writeframes(pcm)
    (directory / "manifest.json").write_text(json.dumps({"pairs": pairs, "rate": 44100}))
    serve(directory, directory / "answers.json", 4393)
