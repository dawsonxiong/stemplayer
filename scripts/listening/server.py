"""Local single-listener study. Run with python3 scripts/listening/server.py."""

import argparse
import hashlib
import json
import re
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock

HERE = Path(__file__).resolve().parent
LAB = Path.home() / ".cache/stemplayer-sections-eval/loop-listening-v1"
ROOT = HERE.parents[1]
STATIC = {
    "/": (HERE / "index.html", "text/html; charset=utf-8"),
    "/app.css": (HERE / "app.css", "text/css"),
    "/listen.js": (HERE / "listen.js", "text/javascript"),
    "/store.js": (ROOT / "node_modules/zustand/esm/vanilla.mjs", "text/javascript"),
    "/icon.svg": (ROOT / "public/icon.svg", "image/svg+xml"),
}
CHOICES = ("A", "B", "equal", "neither", "skip")
REASONS = ("Rhythm", "Vocals", "Harmony", "Length", "Click")


class Study:
    def __init__(self, folder, save):
        self.folder, self.save = folder, save
        raw = (folder / "manifest.json").read_bytes()
        manifest = json.loads(raw)
        self.pairs = manifest["pairs"]
        self.rate = manifest["rate"]
        fingerprint = hashlib.sha256(raw).hexdigest()
        if save.exists():
            self.data = json.loads(save.read_text())
            if self.data["manifest"] != fingerprint:
                raise ValueError("This listener belongs to another recording set. Use a new --listener.")
        else:
            # Balance which method is on the left. Keep both the map and
            # trial order off the wire until the listener explicitly reveals.
            rng = secrets.SystemRandom()
            order = list(range(len(self.pairs)))
            rng.shuffle(order)
            swap = [bool((i + order[0]) % 2) for i in range(len(order))]
            rng.shuffle(swap)
            self.commit(
                {
                    "manifest": fingerprint,
                    "order": order,
                    "swap": swap,
                    "answers": [],
                    "revealed": False,
                    "revision": 0,
                }
            )

    def commit(self, data):
        self.save.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.save.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2) + "\n")
        tmp.replace(self.save)
        self.data = data

    def method(self, index, side):
        return ("section", "beat")[(side == "B") ^ self.data["swap"][index]]

    def audio(self, revision, side):
        index = len(self.data["answers"])
        if index >= len(self.pairs) or revision != self.data["revision"] or side not in ("A", "B"):
            return None
        key = self.pairs[self.data["order"][index]]["id"]
        return self.folder / f"{key}-{self.method(index, side)}.wav"

    def public(self):
        result = {
            "done": len(self.data["answers"]),
            "count": len(self.pairs),
            "revision": self.data["revision"],
        }
        if self.data["revealed"]:
            details = []
            for i, answer in enumerate(self.data["answers"]):
                choice = answer["choice"]
                winner = self.method(i, choice) if choice in ("A", "B") else choice
                pair = self.pairs[self.data["order"][i]]
                details.append({**pair, **answer, "A": self.method(i, "A"), "winner": winner})
            result.update({"results": details, "sampleRate": self.rate, "manifest": self.data["manifest"]})
        return result

    def update(self, body):
        if not isinstance(body, dict) or body.get("revision") != self.data["revision"] or self.data["revealed"]:
            raise ValueError("This session has changed. Reload to resume.")
        answers = self.data["answers"].copy()
        action = body.get("choice")
        complete = len(answers) == len(self.pairs)
        if action == "undo" and answers:
            answers.pop()
        elif action == "reveal" and complete:
            pass
        elif not complete and action in CHOICES:
            reason = body.get("reason", "")
            if reason and reason not in REASONS:
                raise ValueError("Unknown reason.")
            answers.append({"choice": action, "reason": reason if action != "skip" else ""})
        else:
            raise ValueError("Invalid choice.")
        self.commit(
            {
                **self.data,
                "revision": self.data["revision"] + 1,
                "answers": answers,
                "revealed": action == "reveal",
            }
        )
        return self.public()


class Handler(BaseHTTPRequestHandler):
    def respond(self, payload, mime="application/json", status=200):
        if not isinstance(payload, bytes):
            payload = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; object-src 'none'"
        )
        self.end_headers()
        self.wfile.write(payload)

    def local(self):
        host = f"127.0.0.1:{self.server.server_port}"
        return (
            self.headers.get("Host") == host
            and self.headers.get("Origin", f"http://{host}") == f"http://{host}"
        )

    def do_GET(self):
        if not self.local():
            return self.send_error(403)
        if self.path in STATIC:
            path, mime = STATIC[self.path]
            return self.respond(path.read_bytes(), mime)
        with self.server.lock:
            if self.path == "/state":
                return self.respond(self.server.study.public())
            match = re.fullmatch(r"/audio/(\d{1,9})/([AB])\.wav", self.path)
            path = self.server.study.audio(int(match[1]), match[2]) if match else None
        if path and path.is_file():
            return self.respond(path.read_bytes(), "audio/wav")
        self.send_error(404)

    def do_POST(self):
        if not self.local() or self.path != "/vote" or self.headers.get_content_type() != "application/json":
            return self.send_error(403)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 1024:
                return self.send_error(400)
            body = json.loads(self.rfile.read(size))
            with self.server.lock:
                result = self.server.study.update(body)
        except ValueError as error:
            return self.respond({"error": str(error)}, status=409)
        except OSError:
            return self.respond({"error": "Could not save locally. Try again."}, status=500)
        self.respond(result)


def serve(folder, save, port):
    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        server.lock = Lock()
        server.study = Study(folder, save)
        print(f"Listening on http://127.0.0.1:{server.server_port}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4391)
    parser.add_argument("--listener", default="local")
    parser.add_argument("--pairs", type=Path, default=LAB / "pairs")
    args = parser.parse_args()
    if not re.fullmatch("[a-zA-Z0-9_-]{1,64}", args.listener):
        parser.error("Use letters, numbers, dashes or underscores for --listener")
    if not (args.pairs / "manifest.json").is_file():
        parser.error("Run scripts/loop_pairs.py to prepare the audio first.")
    if not STATIC["/store.js"][0].is_file():
        parser.error("Run pnpm install first.")
    serve(args.pairs, LAB / "sessions" / f"{args.listener}.json", args.port)
