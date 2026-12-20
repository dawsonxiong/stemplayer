"""Loopback-only section comparison. See scripts/inspector/README.md."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE.parent))

import structure_decode as detector
from section_metrics import playable

HOME = detector.corpus.CACHE / "inspector"
STATIC = {
    "/": (HERE / "index.html", "text/html; charset=utf-8"),
    "/app.css": (HERE / "app.css", "text/css"),
    "/app.js": (HERE / "app.js", "text/javascript"),
    "/store.js": (ROOT / "node_modules/zustand/esm/vanilla.mjs", "text/javascript"),
    "/icon.svg": (ROOT / "public/icon.svg", "image/svg+xml"),
}
RATE = detector.corpus.RATE
MAX_BYTES = RATE * 4 * 60 * 15
ISSUES = {"label", "start", "end", "missing"}


class Library:
    def __init__(self, folder):
        self.folder = folder
        folder.mkdir(exist_ok=True, parents=True, mode=0o700)
        self.lock = Lock()
        self.model = detector.load()
        self.analysis = detector.corpus.analysis
        # Keep reviews bound to the exact timelines they described.
        self.version = hashlib.sha256()
        for p in (
            detector.DEFAULT,
            self.analysis.section_weights_path(6),
            Path(detector.__file__),
            HERE.parent / "structure_net.py",
            Path(self.analysis.__file__),
        ):
            self.version.update(p.read_bytes())

    def write(self, data):
        dest = self.folder / (data["id"] + ".json")
        tmp = dest.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2) + "\n")
        tmp.replace(dest)

    def read(self, key):
        if not isinstance(key, str) or not re.fullmatch("[a-f0-9]{64}", key):
            raise ValueError("Invalid track.")
        return json.loads((self.folder / (key + ".json")).read_text())

    def analyze(self, pcm):
        if not pcm or len(pcm) % 4 or len(pcm) > MAX_BYTES:
            raise ValueError("Choose a song up to 15 minutes long.")
        fingerprint = self.version.copy()
        fingerprint.update(pcm)
        key = fingerprint.hexdigest()
        with self.lock:
            if (self.folder / (key + ".json")).is_file():
                return self.read(key)
            with tempfile.TemporaryDirectory(prefix="section-preview-") as folder:
                path = Path(folder) / "audio.wav"
                with wave.open(str(path), "wb") as wav:
                    wav.setparams((2, 2, RATE, 0, "NONE", ""))
                    wav.writeframes(pcm)
                bars = detector.audio_bars(path)
            new = detector.sections(bars, self.model)
            current = playable(self.analysis.sections_from_bars(*bars, version=6))
            result = {
                "id": key,
                "flags": {},
                "revision": 0,
                "new": [s._asdict() for s in new],
                "v6": [s._asdict() for s in current],
            }
            self.write(result)
            return result

    def review(self, payload):
        if not isinstance(payload, dict):
            raise TypeError("Invalid review.")
        with self.lock:
            data = self.read(payload.get("id"))
            if data["revision"] != payload.get("revision"):
                raise ValueError("Feedback changed in another tab. Reopen this song to refresh.")
            model, index = payload.get("model"), payload.get("index")
            if model not in ("new", "v6") or type(index) is not int or not 0 <= index < len(data[model]):
                raise ValueError("Unknown section.")
            key = f"{model}-{index}"
            if payload.get("remove") is True:
                data["flags"].pop(key, None)
            else:
                issues = payload.get("issues")
                note = payload.get("note", "")
                if (
                    not isinstance(issues, list)
                    or not issues
                    or any(not isinstance(s, str) or s not in ISSUES for s in issues)
                ):
                    raise ValueError("Choose what sounds wrong.")
                if not isinstance(note, str) or len(note) > 500:
                    raise ValueError("Keep the note under 500 characters.")
                data["flags"][key] = {"model": model, "index": index, "issues": issues, "note": note.strip()}
            data["revision"] += 1
            self.write(data)
            return data


class Handler(BaseHTTPRequestHandler):
    def valid(self):
        host = f"127.0.0.1:{self.server.server_port}"
        return (
            self.headers.get("Host") == host
            and self.headers.get("Origin", "http://" + host) == "http://" + host
        )

    def respond(self, data, mime="application/json", status=200):
        if not isinstance(data, bytes):
            data = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        )
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.valid():
            return self.send_error(403)
        if self.path in STATIC:
            path, mime = STATIC[self.path]
            return self.respond(path.read_bytes(), mime)
        self.send_error(404)

    def do_POST(self):
        types = {"/analyze": "application/octet-stream", "/review": "application/json"}
        if (
            not self.valid()
            or self.headers.get("X-Inspector") != "1"
            or self.path not in types
            or self.headers.get_content_type() != types[self.path]
        ):
            return self.send_error(403)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= (MAX_BYTES if self.path == "/analyze" else 8192):
                return self.send_error(413)
            raw = self.rfile.read(length)
            if len(raw) != length:
                return self.send_error(400)
            library = self.server.library
            data = library.analyze(raw) if self.path == "/analyze" else library.review(json.loads(raw))
        except (TypeError, ValueError) as error:
            return self.respond({"error": str(error)}, status=422)
        except (OSError, RuntimeError, subprocess.CalledProcessError):
            return self.respond(
                {"error": "Local processing failed. Check the audio and available disk space."}, status=500
            )
        self.respond(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default=4395, type=int)
    parser.add_argument("--folder", type=Path, default=HOME)
    args = parser.parse_args()
    detector.torch.set_num_threads(2)
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.library = Library(args.folder)
        print(f"Listening on http://127.0.0.1:{server.server_port}/", flush=True)
        server.serve_forever()
