import hmac
import json
import modal
import modal.experimental
import os
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

app = modal.App("stem-demucs")

# analysis.py's, which can't be imported here: the image isn't built yet.
BEAT_THIS_SHA256 = "8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331"
# Kimberley Jensen's Mel-Band RoFormer vocal model (MIT), at a pinned
# revision; stemsep.roformer's KIM_URL and KIM_SHA256, checked again on load.
ROFORMER_URL = (
    "https://huggingface.co/KimberleyJSN/melbandroformer/resolve/"
    "ac9b0614ab3cd7f77219e18ba494dfd93956c348/MelBandRoformer.ckpt"
)
ROFORMER_SHA256 = "87201f4d31afb5bc79993230fc49446918425574db48c01c405e44f365c7559e"
ROFORMER_PATH = "/models/MelBandRoformer.ckpt"

SUB_CODE = "bf4e35aff7905c8cd43b8d7365ffd1bcc7d1df02"
SUB_URL = (
    "https://huggingface.co/archimickey/SubRoformer/resolve/"
    "391ad82f0db325724fcefd40850d51ae27a9c115/checkpoints/"
    "subroformer_base_4stem_1400000_ema_perceptual_finetuned_200000_fp16.safetensors"
)
SUB_SHA256 = "c0ac06e4a16ce7e765ea6622b7d58bfa58957a03cab0fc42b15387a399c6c177"
SUB_PATH = "/models/sub.safetensors"

_audio_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg")
    .pip_install(
        # demucs supplies the model and its weights; stemsep (vendored below)
        # runs it. torchaudio isn't used, but demucs imports it.
        "demucs==4.0.1",
        "torch==2.11.0",
        "torchaudio==2.11.0",
        "lameenc==1.8.4",
        # Decodes MP3, WAV, FLAC and Ogg in process; ffmpeg does the rest.
        "soundfile==0.14.0",
        "boto3==1.34.0",
        "requests==2.34.2",
        # Streams the stems to the Worker's live relay as they encode.
        "websocket-client==1.9.2",
        # yt-dlp needs a JavaScript runtime to solve YouTube's challenges. The
        # [default] extra brings the solver scripts, and deno, its default
        # runtime, comes as a wheel with the binary on PATH.
        "yt-dlp[default]==2026.12.12",
        "deno==2.9.9",
        # The song's beats, key and loudness (analysis.py). beat_this's code
        # and weights are MIT; madmom's DBN isn't used, so neither are its
        # non-commercial weights.
        "beat-this==1.1.0",
        "pyloudnorm==0.2.0",
        "scipy==1.16.3",
        "soxr==1.2.0",
    )
    # Pre-download model weights into the image
    .run_commands(
        "python -c \"from demucs.pretrained import get_model; get_model('htdemucs')\"",
        # beat_this's checkpoint, checked against the hash in analysis.py,
        # since torch.load of a swapped file could run code.
        "mkdir -p /models && python -c \"import urllib.request as u; u.urlretrieve("
        "'https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/final0.ckpt', "
        "'/models/beat_this-final0.ckpt')\"",
        f"echo '{BEAT_THIS_SHA256}  /models/beat_this-final0.ckpt' | sha256sum -c -",
        # The vocal model's checkpoint, 913 MB.
        f"python -c \"import urllib.request as u; u.urlretrieve('{ROFORMER_URL}', '{ROFORMER_PATH}')\"",
        f"echo '{ROFORMER_SHA256}  {ROFORMER_PATH}' | sha256sum -c -",
    )
)

def with_analysis(image):
    # Both the GPU job and the CPU backfill use the same small NumPy weights.
    for name in ("section-v4.npz", "section-v6.npz"):
        image = image.add_local_file(os.path.join(os.path.dirname(__file__), name), f"/models/{name}")
    return image.add_local_python_source("stemsep", "analysis")


demucs_image = with_analysis(_audio_image)
sub_image = with_analysis(
    _audio_image.uv_pip_install(
        f"https://github.com/ArchiMickey/SubRoformer/archive/{SUB_CODE}.zip"
    )
    .run_commands(
        f"python -c \"import urllib.request as u; u.urlretrieve('{SUB_URL}', '{SUB_PATH}')\"",
        f"echo '{SUB_SHA256}  {SUB_PATH}' | sha256sum -c -",
    )
)

# For fetch_link: just what downloading needs, so it starts quickly.
fetch_image = (
    modal.Image.debian_slim(python_version="3.11")
    # yt-dlp fixes up HLS AAC downloads with it.
    .apt_install("ffmpeg")
    .pip_install("requests==2.34.2", "yt-dlp[default]==2026.12.12", "deno==2.9.9")
)

api_image = modal.Image.debian_slim(python_version="3.11").pip_install(
    "fastapi[standard]"
)

# WEBHOOK_SECRET, shared with the Worker. It authenticates the Worker's calls
# to this app and this app's callbacks to the Worker.
webhook_secret = modal.Secret.from_name("stemplayer-webhook")

# Matches MAX_DURATION_MINUTES in app/lib/constants.ts, which uploads are
# checked against in the browser.
MAX_DURATION_MINUTES = 10


class UserError(Exception):
    """A failure caused by the song rather than the system, worded for the
    person who asked for it. The Worker shows it as is."""


class YouTubeBlocked(UserError):
    """YouTube refused this server, not the song: worth trying another route,
    and worth the person trying again, since a new run gets a new server."""


# APIFY_TOKEN, for downloading through Apify when YouTube refuses Modal.
apify_secret = modal.Secret.from_name("stemplayer-apify")


_session = None


def _report(webhook_url: str, payload: dict) -> None:
    import requests

    # One session per container, so reports after the first reuse its
    # connection to the Worker instead of a new TLS handshake each (~0.3 s).
    global _session
    if _session is None:
        _session = requests.Session()
    # Twice, since the connection kept from the last song may have been
    # closed by now, and a lost "ready" would leave the song stuck.
    for _ in range(2):
        try:
            _session.post(
                webhook_url,
                json=payload,
                headers={"x-webhook-secret": os.environ["WEBHOOK_SECRET"]},
                timeout=10,
            )
            return
        except requests.ConnectionError:
            continue
        except Exception:
            return


# The live stream's frame types (app/lib/live-protocol.ts). Each frame is
# `u8 type | u8 stem | u32 value | u32 length | payload`, little-endian.
LIVE_HEADER, LIVE_DATA, LIVE_STEM_END, LIVE_END, LIVE_RESET, LIVE_ABORT, LIVE_KEEPALIVE = range(1, 8)
# The most one DATA frame carries. LAME hands over a whole stretch at a time,
# up to ~1.3 MB for a stem's 56 s, more than a WebSocket message should be.
LIVE_PIECE = 64 * 1024


class _Live:
    """Streams each stem's MP3 to the Worker's LiveRelay as it's encoded, so
    the browser can start playing long before the files are uploaded.

    Over a WebSocket to `{webhook origin}/api/live/<task_id>/ingest`, from a
    thread of its own, opened when the job starts so the handshake is done by
    the time there's audio. Never blocks the encoders: frames queue, and if
    the relay can't be reached they're dropped and the job carries on. The
    browser then waits for the finished files as it did before."""

    def __init__(self, webhook_url: str, task_id: str):
        import queue
        import threading
        from urllib.parse import urlsplit

        parts = urlsplit(webhook_url)
        scheme = "wss" if parts.scheme == "https" else "ws"
        self.url = f"{scheme}://{parts.netloc}/api/live/{task_id}/ingest"
        self.started = time.perf_counter()
        self.first_data: float | None = None
        self.error: str | None = None
        # Each stem's bytes sent in this epoch. Each is only touched by its
        # own encoder thread, and by reset once they've all stopped.
        self.offsets = {name: 0 for name in STEMS}
        self.epoch = 0
        self._queue = queue.Queue()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def _put(self, kind: int, stem: int = 0, value: int = 0, payload: bytes = b"") -> None:
        import struct

        if self.error is None:
            self._queue.put(struct.pack("<BBII", kind, stem, value, len(payload)) + payload)

    def header(self, **info) -> None:
        self._put(LIVE_HEADER, payload=json.dumps(info).encode())

    def data(self, name: str, chunk: bytes) -> None:
        """ParallelMP3's on_data, called with each stem's bytes in order on
        an encoder thread."""
        if self.error is not None:
            return
        if self.first_data is None:
            self.first_data = time.perf_counter()
        stem = STEMS.index(name)
        for start in range(0, len(chunk), LIVE_PIECE):
            piece = chunk[start : start + LIVE_PIECE]
            self._put(LIVE_DATA, stem, self.offsets[name], piece)
            self.offsets[name] += len(piece)

    def reset(self) -> None:
        """The song is being separated again from the start: what was sent
        is void. Only once the encoders have stopped."""
        self.epoch += 1
        self.offsets = {name: 0 for name in STEMS}
        self._put(LIVE_RESET, value=self.epoch)

    def finish(self, gains: dict, rescaled) -> None:
        """Everything's encoded. A rescaled stem's stream stopped short, and
        its file is a fresh encoding at the gain it reports."""
        for i, name in enumerate(STEMS):
            if name not in rescaled:
                self._put(LIVE_STEM_END, i, self.offsets[name])
        self._put(
            LIVE_END,
            payload=json.dumps(
                {"gains": gains, "rescaled": sorted(rescaled), "bytes": self.offsets}
            ).encode(),
        )

    def abort(self, reason: str) -> None:
        self._put(LIVE_ABORT, payload=reason[:300].encode())

    def close(self, wait: float = 5.0) -> None:
        """Sends what's queued and closes, waiting at most `wait` seconds."""
        self._queue.put(None)
        self._thread.join(wait)

    def timings(self) -> dict:
        out = {"live_bytes": sum(self.offsets.values())}
        if self.first_data is not None:
            out["live_first_data"] = round(self.first_data - self.started, 3)
        if self.error is not None:
            out["live_error"] = self.error
        return out

    def _run(self) -> None:
        import queue

        import websocket

        ws = None
        try:
            ws = websocket.create_connection(
                self.url,
                header={"x-webhook-secret": os.environ["WEBHOOK_SECRET"]},
                timeout=10,
            )
            while True:
                try:
                    frame = self._queue.get(timeout=15)
                except queue.Empty:
                    # A link can take a minute to download before any audio.
                    frame = bytes([LIVE_KEEPALIVE]) + bytes(9)
                if frame is None:
                    break
                ws.send_binary(frame)
        except Exception as e:
            self.error = repr(e)[:300]
            # Drain, so what's queued is freed and close() returns.
            while self._queue.get() is not None:
                pass
        finally:
            if ws is not None:
                try:
                    ws.close(timeout=2)
                except Exception:
                    pass


def _sha256(path: str) -> str:
    import hashlib

    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


DOWNLOAD_FAILED = (
    "That song couldn’t be downloaded. It may be private, age-restricted or "
    "blocked in some regions. Try another link, or upload the song as a file."
)


AGE_RESTRICTED = (
    "That video is age-restricted, so it can’t be downloaded. "
    "Try another link, or upload the song as a file."
)

YOUTUBE_REFUSED = (
    "YouTube isn’t letting us download right now. Try a SoundCloud link, "
    "or upload the song as a file."
)


class _Silent:
    """A yt-dlp logger that says nothing."""

    def debug(self, msg): pass
    def info(self, msg): pass
    def warning(self, msg): pass
    def error(self, msg): pass


def _download(
    url: str, tmpdir: str, proxy: str | None = None, stop=None
) -> dict:
    """Fetch a page's best audio stream, through `proxy` if given. Returns
    yt-dlp's info, with the file at info["requested_downloads"][0]["filepath"].
    `stop`, a threading.Event, cancels a download under way once it's set
    (raising yt_dlp.utils.DownloadCancelled)."""
    import yt_dlp

    def cancel_when_stopped(_progress) -> None:
        if stop is not None and stop.is_set():
            raise yt_dlp.utils.DownloadCancelled("another session got it first")

    opts = {
        # A single file over HLS. SoundCloud offers both for most tracks, and
        # bestaudio picks its 160k AAC in ~50 HLS fragments: 0.9–8.4 s to
        # download, against 0.07–1.1 s for the one 128k MP3 file, which also
        # decodes while it separates. YouTube's audio is a single file anyway.
        "format": "bestaudio[protocol^=http]/bestaudio/best",
        # For a track that's only on HLS, fetch its fragments 8 at a time.
        "concurrent_fragment_downloads": 8,
        "outtmpl": os.path.join(tmpdir, "input_audio.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        # Through a proxy, yt-dlp prints nothing at all: its errors can carry
        # the proxy's URL, password and all.
        **({"proxy": proxy, "socket_timeout": 15, "logger": _Silent()} if proxy else {}),
        **({"progress_hooks": [cancel_when_stopped]} if stop is not None else {}),
    }
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            # Look first, so a long song, a stream or a preview is turned away
            # before any of it downloads.
            info = ydl.extract_info(url, download=False)
            if info.get("is_live"):
                raise UserError("That’s a live stream. Try a regular video.")
            if (info.get("duration") or 0) > MAX_DURATION_MINUTES * 60:
                raise UserError(
                    f"That song is over {MAX_DURATION_MINUTES} minutes. Try a shorter one."
                )
            # SoundCloud serves Go+ tracks to everyone else as a 30-second clip.
            formats = info.get("formats") or []
            if formats and all("preview" in (f.get("format_id") or "") for f in formats):
                raise UserError(
                    "SoundCloud only plays a 30-second preview of that track. "
                    "Try a YouTube link to it instead."
                )
            return ydl.process_ie_result(info, download=True)
    except yt_dlp.utils.DownloadError as e:
        # YouTube asks servers it distrusts to sign in. That's about this
        # server, not the song, so say so rather than blame the link.
        if "confirm you’re not a bot" in str(e) or "confirm you're not a bot" in str(e):
            raise YouTubeBlocked(YOUTUBE_REFUSED) from e
        # Or it lets the server look the video up and then refuses the audio.
        if "youtube.com" in url and "HTTP Error 403" in str(e):
            raise YouTubeBlocked(YOUTUBE_REFUSED) from e
        if "confirm your age" in str(e):
            raise UserError(AGE_RESTRICTED) from e
        # The detail goes to the logs, not the person.
        raise UserError(DOWNLOAD_FAILED) from e


# Last resort after regional and proxy downloads fail. The actor writes
# audio into an Apify key-value store. Only accept that specific API path.
APIFY_ACTOR = "johnvc~youtube-download-api"


def _download_via_apify(video_id: str, tmpdir: str) -> dict:
    import re
    import requests

    token = os.environ.get("APIFY_TOKEN")
    if not token:
        raise YouTubeBlocked(YOUTUBE_REFUSED)
    headers = {"Authorization": f"Bearer {token}"}
    try:
        res = requests.post(
            f"https://api.apify.com/v2/acts/{APIFY_ACTOR}/run-sync-get-dataset-items",
            params={"timeout": 240}, headers=headers,
            json={
                "videoUrls": [f"https://www.youtube.com/watch?v={video_id}"],
                "format": "audio", "audioFormat": "m4a", "audioQuality": "high",
                "maxMinutes": MAX_DURATION_MINUTES,
            },
            timeout=270, allow_redirects=False,
        )
        res.raise_for_status()
        items = res.json()
        item = items[0] if isinstance(items, list) and items else None
        if not isinstance(item, dict):
            raise YouTubeBlocked(YOUTUBE_REFUSED)
        if (item.get("durationSeconds") or 0) > MAX_DURATION_MINUTES * 60:
            raise UserError(
                f"That song is over {MAX_DURATION_MINUTES} minutes. Try a shorter one."
            )
        url = item.get("fileUrl")
        # Drop actor-supplied query credentials. Authenticate the validated
        # record path only with our own bearer header.
        if isinstance(url, str):
            url = url.partition("?")[0]
        if item.get("resultType") != "file" or not isinstance(url, str) or not re.fullmatch(
            r"https://api[.]apify[.]com/v2/key-value-stores/[a-zA-Z0-9_-]+/records/[a-zA-Z0-9_.-]+[.]m4a", url
        ):
            raise YouTubeBlocked(YOUTUBE_REFUSED)
        path = os.path.join(tmpdir, "input_audio.m4a")
        with requests.get(url, headers=headers, stream=True, timeout=120, allow_redirects=False) as audio:
            if audio.status_code != 200:
                raise YouTubeBlocked(YOUTUBE_REFUSED)
            with open(path, "wb") as f:
                for chunk in audio.iter_content(1 << 20):
                    if f.tell() + len(chunk) > 50 * 1024 * 1024:
                        raise UserError("That download is over 50MB. Try a shorter song.")
                    f.write(chunk)
                if not f.tell():
                    raise YouTubeBlocked(YOUTUBE_REFUSED)
    except (requests.RequestException, ValueError, TypeError):
        raise YouTubeBlocked(YOUTUBE_REFUSED) from None
    return {"title": item.get("title"), "requested_downloads": [{"filepath": path}]}


# How fetch_link and its stand-ins run. For a video YouTube gates, it asked
# every container on AWS, Azure and Oracle (where the A10s are) to sign in,
# 21 of 21, and let most on Google Cloud through. It refuses an address, not
# a video, and containers in one region often share an address, so the
# stand-ins are in other regions. Apify is
# for when every one is refused (see _fetch).
FETCH_FUNCTION = dict(
    image=fetch_image, cloud="gcp", cpu=1.0, memory=1024, timeout=300, scaledown_window=60
)


def _fetch_link(url: str | None) -> dict:
    """A song link's audio as {"data", "ext", "title"}, or the UserError it
    met as {"error", "blocked", "cause"}, for _fetch to raise again. No
    url: nothing, to start a container ahead of a song."""
    if not url:
        return {}
    with tempfile.TemporaryDirectory() as tmpdir:
        try:
            info = _download(url, tmpdir)
        except UserError as e:
            if isinstance(e, YouTubeBlocked):
                # YouTube refuses an address, not a video, so this container
                # takes no more songs, which would only meet the same refusal.
                modal.experimental.stop_fetching_inputs()
            return {
                "error": str(e),
                "blocked": isinstance(e, YouTubeBlocked),
                "cause": repr(e.__cause__),
            }
        path = info["requested_downloads"][0]["filepath"]
        with open(path, "rb") as f:
            data = f.read()
    return {
        "data": data,
        "ext": os.path.splitext(path)[1],
        "title": info.get("title"),
        # For the live stream's scrubber, until the stems are done.
        "duration": info.get("duration"),
    }


# Pinning a narrow region costs 1.75x, on a second or two of one CPU.
@app.function(region="us-central", **FETCH_FUNCTION)
def fetch_link(url: str | None, youtube_id: str | None = None) -> dict:
    # `youtube_id` is unused, kept for GPU containers from before a deploy,
    # which go on taking songs for a while and still pass it.
    return _fetch_link(url)


@app.function(region="us-east", **FETCH_FUNCTION)
def fetch_link_east(url: str | None) -> dict:
    return _fetch_link(url)


@app.function(region="us-west", **FETCH_FUNCTION)
def fetch_link_west(url: str | None) -> dict:
    return _fetch_link(url)


@app.function(region="eu-west", **FETCH_FUNCTION)
def fetch_link_eu(url: str | None) -> dict:
    return _fetch_link(url)


# The proxy in the Modal secret `stemplayer-proxy` (PROXY_URL), as
# http://user:pass@host:port or the provider's host:port:user:pass.
# IPFoxy's rotating residential pool, through its US gateway: a session
# (`sessid-<n>` in the username) keeps one home address for a while, so a
# song's lookup and download come from the same one, as YouTube requires.
# On 2026-10-12, 6 of 8 sessions downloaded a video YouTube refuses from
# Oracle, in 4.2–6.5 s; one address was refused, one errored, and one took
# 254 s. Through a byte-counting proxy, a session costs its audio (4–6 MB)
# plus ~200 KB, and a refused one ~200 KB; losers are stopped as soon as one
# wins, which halved a race's data. In production that day, half the
# addresses were refused, mostly
# within 2–6 s. So two sessions run at a time, a failed one is replaced at
# once (five in all at most), a spare joins at 15 s if both are just slow,
# and 60 s is the limit.
PROXY_SESSIONS = 2
PROXY_MAX_SESSIONS = 5
PROXY_SPARE_AFTER = 15
PROXY_DEADLINE = 60


def _proxy_url(session: int) -> str:
    """PROXY_URL as a URL, with its own sticky session."""
    import re
    from urllib.parse import quote

    raw = os.environ["PROXY_URL"].strip()
    scheme = "http"
    if "://" in raw:
        scheme, raw = raw.split("://", 1)
    if "@" in raw:
        userinfo, hostport = raw.rsplit("@", 1)
        user, password = userinfo.split(":", 1)
        host, port = hostport.rsplit(":", 1)
    else:
        host, port, user, password = raw.split(":", 3)
    user = re.sub(r"sessid-[0-9]+", f"sessid-{session}", user)
    return f"{scheme}://{quote(user, safe='')}:{quote(password, safe='')}@{host}:{port}"


def _proxy_unusable(error) -> bool:
    """Whether a session's error was the proxy provider turning us away (407:
    a wrong login, or the plan's data used up) or its gateway being
    unreachable, rather than one home address or YouTube failing."""
    text = str(error)
    return any(
        sign in text
        for sign in ("407", "Proxy Authentication Required", "Unable to connect to proxy")
    )


@app.function(
    region="us-central",
    secrets=[modal.Secret.from_name("stemplayer-proxy")],
    # Its sessions run at once, and each solves YouTube's JavaScript
    # challenge: on one core they held each other up.
    **{**FETCH_FUNCTION, "cpu": 2.0},
)
def fetch_link_proxy(url: str) -> dict:
    """A refused YouTube link, through home addresses instead of Google's:
    what fetch_link returns, from whichever session gets the audio first.
    Errors never carry the proxy's password, which is in its URL.

    Without a usable proxy (PROXY_URL empty or malformed, the provider
    refusing our login with a 407 as when the plan's data is used up, or its
    gateway unreachable) it says so at once, and the song goes on to Apify."""
    import queue
    import random
    import threading

    unavailable = {"error": YOUTUBE_REFUSED, "blocked": True, "cause": "proxy: unavailable"}
    try:
        _proxy_url(0)
    except Exception:
        return unavailable  # no proxy configured: nothing to try

    found: dict = {}
    done = threading.Event()
    # The provider turned us away, not YouTube: every session would be too.
    unusable = threading.Event()
    lock = threading.Lock()
    # Each attempt that ends without the audio says so here.
    ended: queue.Queue = queue.Queue()

    started = time.perf_counter()

    def attempt(n: int) -> None:
        proxy = _proxy_url(random.randrange(10**9, 10**10))

        def log(outcome: str) -> None:
            # The outcome only: never the proxy, whose URL holds the password.
            print(json.dumps({"proxy_attempt": n, "outcome": outcome,
                              "s": round(time.perf_counter() - started, 1)}))

        with tempfile.TemporaryDirectory() as tmpdir:
            try:
                # Stopped once another session has the audio: a loser left to
                # finish downloaded the whole song again, on proxy data.
                info = _download(url, tmpdir, proxy=proxy, stop=done)
                path = info["requested_downloads"][0]["filepath"]
                with open(path, "rb") as f:
                    data = f.read()
            except YouTubeBlocked:
                log("refused")
                ended.put(n)
                return  # this address was refused; another may not be
            except UserError as e:
                if str(e) == DOWNLOAD_FAILED:
                    if _proxy_unusable(e.__cause__):
                        log("proxy unusable")
                        unusable.set()
                        ended.put(n)
                        return
                    # yt-dlp says the same for a dropped connection or a
                    # timeout through this address as for a private video:
                    # another address may do.
                    log("failed")
                    ended.put(n)
                    return
                # The song, not the address: too long, live, age-restricted.
                # The first refusal never got far enough to say; say it now.
                log("song error")
                with lock:
                    if not found:
                        found.update(error=str(e), blocked=False, cause="proxy")
                        done.set()
                        ended.put(n)  # wake the loop: it's won
                return
            except Exception as e:
                log("stopped" if done.is_set() else "error " + type(e).__name__)
                ended.put(n)
                return  # this address failed, or lost; another may not
        log("ok")
        with lock:
            if not found:
                found.update(
                    data=data,
                    ext=os.path.splitext(path)[1],
                    title=info.get("title"),
                    duration=info.get("duration"),
                )
                done.set()
                ended.put(n)  # wake the loop: it's won

    count = 0
    running = 0

    def start() -> None:
        nonlocal count, running
        threading.Thread(target=attempt, args=(count,), daemon=True).start()
        count += 1
        running += 1

    for _ in range(PROXY_SESSIONS):
        start()
    spare_at = started + PROXY_SPARE_AFTER
    deadline = started + PROXY_DEADLINE
    while not done.is_set():
        now = time.perf_counter()
        if now >= deadline:
            break
        wake = min(deadline, spare_at) if spare_at else deadline
        try:
            ended.get(timeout=max(0.05, wake - now))
        except queue.Empty:
            # Both still going and slow: one more beside them, once.
            if spare_at and time.perf_counter() >= spare_at:
                if count < PROXY_MAX_SESSIONS:
                    start()
                spare_at = 0
            continue
        if done.is_set() or unusable.is_set():
            break
        running -= 1
        if count < PROXY_MAX_SESSIONS:
            start()  # a dead address: another in its place, at once
        elif running == 0:
            break  # every session tried and none got it
    with lock:
        if found:
            return dict(found)
    if unusable.is_set():
        return unavailable
    return {"error": YOUTUBE_REFUSED, "blocked": True, "cause": "proxy: no session got the audio"}


# Where a refused YouTube download is tried again, all at once, before
# Apify. On 2026-10-10, with us-central refusing two videos on 2 of 3
# containers, us-east and eu-west let 3 of 3 through and us-west 2 of 3. A
# refusal comes back in ~1–1.7 s and a cold container downloads in ~5–7 s.
FETCH_STAND_INS = (fetch_link_east, fetch_link_west, fetch_link_eu)


def _fetch(
    url: str, youtube_id: str | None, tmpdir: str
) -> tuple[str, str | None, float | None]:
    """Download a link's audio through fetch_link, retrying a YouTube refusal
    in other regions, then through home addresses (fetch_link_proxy), then
    through Apify. Returns its path, title and length in seconds, when the
    site says."""
    from concurrent.futures import as_completed

    try:
        got = fetch_link.remote(url)
    except Exception:
        if not youtube_id:
            raise
        # A failed regional RPC should still get the alternate regions.
        got = {"blocked": True}
    if got.get("blocked") and youtube_id:
        pool = ThreadPoolExecutor(len(FETCH_STAND_INS))
        tries = [pool.submit(fn.remote, url) for fn in FETCH_STAND_INS]
        for done in as_completed(tries):
            try:
                result = done.result()
            except Exception:
                continue  # one container failing isn't the song's fault
            # Only the audio itself wins: a stand-in can fail for its own
            # reasons, as a video blocked in its region, and the first
            # refusal already says the song itself is fine.
            if "data" in result:
                got = result
                break
        # The others finish on their own; the song doesn't wait for them.
        pool.shutdown(wait=False, cancel_futures=True)
    if got.get("blocked") and youtube_id:
        try:
            result = fetch_link_proxy.remote(url)
        except Exception:
            result = {}  # the proxy's trouble, not the song's: on to Apify
        # The audio, or what's wrong with the song (too long, age-restricted).
        if "data" in result or (result.get("error") and not result.get("blocked")):
            got = result
    if got.get("blocked") and youtube_id:
        print(json.dumps({"link_fallback": "apify"}))
        info = _download_via_apify(youtube_id, tmpdir)
        return info["requested_downloads"][0]["filepath"], info.get("title"), None
    if "error" in got:
        error = YouTubeBlocked if got["blocked"] else UserError
        raise error(got["error"]) from RuntimeError(got["cause"])
    path = os.path.join(tmpdir, "input_audio" + got["ext"])
    with open(path, "wb") as f:
        f.write(got["data"])
    return path, got["title"], got.get("duration")


# Words that mark a different recording of a song: only a problem when the
# song's own title doesn't have them.
OTHER_VERSIONS = (
    "live", "cover", "karaoke", "instrumental", "sped up", "slowed", "nightcore",
    "8d", "remix", "reverb", "acoustic", "extended", "1 hour", "loop",
)


def _find_on_youtube(artist: str, title: str, duration_ms: int) -> dict:
    """The YouTube video most likely to be this exact recording.

    Searched by artist and title, then kept only if its length is within a few
    seconds of the song's, which rules out live takes, music videos with
    intros, and edits. Of those, official uploads win."""
    import yt_dlp

    target = duration_ms / 1000
    tolerance = max(3.0, target * 0.03)
    wanted = f"{artist} {title}".lower()

    with yt_dlp.YoutubeDL(
        {"quiet": True, "no_warnings": True, "extract_flat": True}
    ) as ydl:
        results = ydl.extract_info(f"ytsearch10:{artist} - {title}", download=False)

    best, best_score = None, None
    for rank, entry in enumerate(results.get("entries") or []):
        duration = entry.get("duration")
        video_title = (entry.get("title") or "").lower()
        channel = (entry.get("channel") or entry.get("uploader") or "").lower()
        if not entry.get("id") or duration is None or abs(duration - target) > tolerance:
            continue
        if any(word in video_title and word not in wanted for word in OTHER_VERSIONS):
            continue
        score = -rank
        # Auto-generated "Artist - Topic" uploads are the label's own audio.
        if channel.endswith(" - topic") or "vevo" in channel:
            score += 6
        if artist.lower() in channel:
            score += 4
        if title.lower() in video_title:
            score += 2
        score -= abs(duration - target)
        if best_score is None or score > best_score:
            best, best_score = entry, score

    if best is None:
        raise UserError(
            "That song couldn’t be found on YouTube. Paste a YouTube link to it instead."
        )
    return best


STEMS = ("vocals", "drums", "bass", "other")


# How stemsep runs Demucs, chosen by benchmark (github.com/dawsonxiong/stemsep):
# chunks batched 8 to a pass, half precision, and 10% overlap between chunks
# rather than demucs's 25%. On an A10 a 4-minute song separates in 1.9 s,
# against 5.5 s for demucs's apply_model, and on 12 full MUSDB18 songs its
# SDR is within 0.02 dB of demucs's.
SEPARATOR_CONFIG = dict(overlap=0.10, batch_size=8, precision="fp16")

# What a song can be separated with, the default first. Kept in step with
# SEPARATION_MODELS in app/lib/separation-model.ts.
# - "htdemucs": Demucs alone.
# - "roformer", the old cleaner mode: the vocals come from a Mel-Band
#   RoFormer, and Demucs separates the drums and bass from the song without
#   them; other is what's left, so the stems still add up to the song
#   (stemsep's Hybrid). On 12 MUSDB18 songs the vocals' SDR went from 9.5 to
#   12.9 dB, other's from 6.4 to 7.2, and drums and bass rose a little. It
#   costs ~4 s of GPU on a 4-minute song, and first live audio comes ~0.7 s
#   later (stemsep results/p7/).
# - "subroformer": Cleaner vocals. A dedicated pool for all four stems.
MODELS = ("htdemucs", "roformer", "subroformer")
DEFAULT_MODEL = MODELS[0]

# The RoFormer's weights in half precision, 10% overlap between its 8 s
# chunks, 4 to a pass, and 1 in the first so live audio starts sooner.
VOCALS_CONFIG = dict(overlap=0.10, batch_size=4, precision="fp16", first_batch=1)

# Stems are stored 6 dB down and turned back up by the player. Loud masters'
# stems peak past full scale (a commercial track's drums at 1.64), and
# demucs's way of keeping them from clipping, scaling each such stem down on
# its own, left the drums 4.4 dB too quiet against the rest and had to wait
# for the whole stem before encoding it. At 0.5 they fit, at a cost of 0.015
# dB in the MP3's fidelity. A stem past ~2 is still scaled down, and its
# reported gain says by how much, so the mix still adds up to the song.
STEM_GAIN = 0.5

# LAME threads per job, shared by the four stems' segments (stemsep's
# ParallelMP3). More than the 4 cores the container asks for: Modal lets it
# burst past them, and 8 threads on 4 requested cores came within 0.08 s of 8
# cores (stemsep results/p7/), where 4 threads were slower than one LAME per
# stem, as the drums' segments queued behind the rest.
ENCODER_THREADS = 8

UNREADABLE = "That file couldn’t be read as audio. Try another file, or a link to the song."


def _decode(separator, input_path: str, uploaded: bool):
    """The song as a [channels, length] tensor at the model's sample rate."""
    from stemsep.audio import DecodeError, decode

    try:
        return decode(input_path, separator.samplerate, separator.audio_channels)
    except DecodeError as e:
        # An upload that won't decode is the person's file. A download that
        # won't is ours to retry, so it stays a plain error.
        if uploaded:
            raise UserError(UNREADABLE) from e
        raise


def _probe_seconds(path: str) -> float | None:
    """The file's length from its header, or None if ffprobe can't tell."""
    import subprocess

    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "csv=p=0", path],
            capture_output=True, text=True, timeout=10,
        ).stdout  # fmt: skip
        return float(out.split()[0])
    except (IndexError, ValueError, subprocess.TimeoutExpired):
        return None


def _ffmpeg_blocks(path: str, samplerate: int, channels: int, seconds: float = 2.0):
    """decode_blocks for what libsndfile can't read, as YouTube's Opus and
    AAC: ffmpeg decodes on a pipe, so separating starts at its first block
    (0.4–0.7 s) rather than after the whole song (0.5–1.2 s). At the song's
    own rate, then resampled by soxr's streaming resampler, which gives the
    same samples, to the bit, as decode's one-shot soxr: YouTube's Opus is
    48 kHz. Remixed as decode does."""
    import subprocess

    import numpy as np
    import torch
    from stemsep.audio import RESAMPLE_QUALITY, NotStreamable

    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0",
         "-show_entries", "stream=channels,sample_rate", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    )  # fmt: skip
    try:
        rate, src = (int(v) for v in probe.stdout.split()[0].split(",")[:2])
    except (IndexError, ValueError):
        raise NotStreamable("ffprobe found no audio")
    if channels != 2:
        raise NotStreamable(f"{channels} channels")
    # Mono to both sides, and only the first two of more, as decode does.
    pan = f"pan=stereo|c0=c0|c1={'c0' if src == 1 else 'c1'}"
    proc = subprocess.Popen(
        ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-i", path,
         "-map", "0:a:0", "-af", pan,
         "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )  # fmt: skip
    stream = None
    if rate != samplerate:
        import soxr

        stream = soxr.ResampleStream(rate, samplerate, channels, dtype="float32",
                                     quality=RESAMPLE_QUALITY)  # fmt: skip
    frame = 4 * channels
    size = int(seconds * rate) * frame
    got = 0
    with proc:
        while buf := proc.stdout.read(size):
            buf = buf[: len(buf) // frame * frame]
            got += len(buf)
            block = np.frombuffer(buf, "<f4").reshape(-1, channels)
            if stream is not None:
                block = stream.resample_chunk(block, last=False)
                if not len(block):
                    continue
            yield torch.from_numpy(block.T.copy())
        err = proc.stderr.read()
    # Either way the song is decoded again whole, which reports the error.
    if proc.returncode:
        raise NotStreamable(err.decode(errors="replace")[-500:])
    if not got:
        raise NotStreamable("no audio")
    if stream is not None:
        block = stream.resample_chunk(np.zeros((0, channels), np.float32), last=True)
        if len(block):
            yield torch.from_numpy(block.T.copy())


def _blocks(path: str, samplerate: int, channels: int, seconds: float = 2.0):
    """decode_blocks, or ffmpeg's if libsndfile can't open the file."""
    from stemsep.audio import NotStreamable, decode_blocks

    blocks = decode_blocks(path, samplerate, channels, seconds)
    try:
        first = next(blocks)
    except NotStreamable:
        yield from _ffmpeg_blocks(path, samplerate, channels, seconds)
        return
    except StopIteration:
        return
    yield first
    yield from blocks


def _prefetch(blocks):
    """`blocks`, produced on a thread as fast as it can, so the next is
    usually ready when it's asked for. An exception reaches the reader."""
    import queue
    import threading

    q = queue.Queue()
    end = object()

    def produce():
        try:
            for block in blocks:
                q.put(block)
            q.put(end)
        except BaseException as e:
            q.put(e)

    def read():
        while (item := q.get()) is not end:
            if isinstance(item, BaseException):
                raise item
            yield item

    # Started here, not on the first read: a generator's body only runs
    # once it's asked for a block, which is after the warm-up.
    threading.Thread(target=produce, daemon=True).start()
    return read()


class _Cleaner:
    """The cleaner mode's separator before its RoFormer has loaded: what
    `_separate` reads up front (the rate and channels, Demucs's), and once the
    warm-up it waits for has joined, the Hybrid itself."""

    def __init__(self, demucs):
        self.samplerate = demucs.samplerate
        self.audio_channels = demucs.audio_channels
        self.sources = demucs.sources
        self.hybrid = None
        self.error: Exception | None = None
        self.load_s: float | None = None
        self.warm_s: float | None = None

    def ready(self, hybrid, load_s: float) -> None:
        self.hybrid, self.load_s = hybrid, round(load_s, 3)

    def failed(self, error: Exception) -> None:
        self.error = error

    def _get(self):
        if self.hybrid is None:
            raise RuntimeError(f"the RoFormer didn't load: {self.error!r}")
        return self.hybrid

    def separate(self, *args, **kwargs):
        return self._get().separate(*args, **kwargs)

    def separate_stream(self, *args, **kwargs):
        return self._get().separate_stream(*args, **kwargs)

    def timings(self) -> dict:
        out = {}
        if self.load_s is not None:
            out["cleaner_load"] = self.load_s
        if self.warm_s is not None:
            out["cleaner_ready"] = self.warm_s
        return out


def _run_demucs(separator, wav=None, blocks=None, sink=None) -> dict:
    """Split a song into its stems with the separator's model, on whichever
    device it's on, handing each stretch to `sink` as it's finished. The
    song is `wav`, or `blocks` of it as they're decoded."""
    from stemsep.audio import NotStreamable

    try:
        if blocks is not None:
            return separator.separate_stream(blocks, sink=sink)
        return separator.separate(wav, sink=sink)
    except NotStreamable:
        raise  # the decoder's, not the GPU's: decode it whole instead
    except Exception:
        # A GPU error can leave CUDA unusable for the rest of the process, and
        # the model stays loaded for later songs. So this container finishes
        # this song and takes no more, and the next song gets a fresh one.
        modal.experimental.stop_fetching_inputs()
        raise


class _BeatTracker:
    def _load_beats(self):
        import numpy as np

        from analysis import beat_tracker

        try:
            beats = beat_tracker("cuda")
            beats(np.zeros((44100 * 10, 2), np.float32), 44100)  # its CUDA kernels
            self.beats = beats
        except Exception as e:
            print(json.dumps({"beat_tracker_error": repr(e)[:500]}))

    def beat_tracker(self):
        self.beats_loaded.join()
        return self.beats


@app.cls(
    image=demucs_image,
    # A 4-minute song takes ~5.7 s on an A10 from decoding to the last MP3,
    # against ~8.1 s on an L4 and ~8.5 s on a T4: most of a job is now
    # decoding and encoding on the CPU, and A10 hosts have faster ones. At
    # about 0.21¢ a song it costs within 10% of a T4, and less than an L4.
    # The cleaner mode's RoFormer adds ~4 s of GPU, ~0.14¢.
    gpu="A10",
    # Left to choose, Modal put A10s in Frankfurt, where the bucket (eastern
    # North America) and the webhook were far enough away to make a split
    # ~2 s slower: 10.4 s from Split to playable against 8.4 s pinned here.
    # It costs 15% more per GPU-second, about 0.03¢ a song.
    region="us",
    # Decoding, MP3 encoding and uploads run on the CPU. The encoders use
    # ENCODER_THREADS, bursting past these 4 while a song finishes encoding.
    cpu=4.0,
    timeout=900,
    # An idle A10 costs ~0.04¢ a second, more than a song every 6 seconds:
    # the wait after the last song was most of the bill. A GPU now starts as
    # soon as a song is picked, so a cold one costs ~1–2 s by the time it's
    # needed. A minute covers songs split back to back; after listening to
    # one, the next would have found the GPU gone anyway.
    scaledown_window=60,
    memory=8192,
    secrets=[modal.Secret.from_name("r2-creds"), webhook_secret, apify_secret],
    # A cold start restores torch and the loaded model from a snapshot
    # instead of importing and loading them again.
    enable_memory_snapshot=True,
)
class Separator(_BeatTracker):
    @modal.enter(snap=True)
    def load_model(self):
        from stemsep import Config, Separator as Stemsep

        # No GPU while the snapshot is taken, so the model loads on the CPU.
        self.separator = Stemsep("htdemucs", Config(**SEPARATOR_CONFIG), device="cpu")
        # The cleaner mode's RoFormer loads only when it's asked for
        # (_cleaner). With its weights in the snapshot too, a cold start took
        # ~0.6–1 s longer for every song.
        import stemsep.roformer  # noqa: F401
        self.cleaner = _Cleaner(self.separator)
        # Imported into the snapshot, so a cold start doesn't pay for it.
        import beat_this.inference  # noqa: F401

    @modal.enter(snap=False)
    def move_to_gpu(self):
        import threading

        # Kept on the GPU between songs.
        self.separator.to("cuda")
        # A container's first separation spends ~1.2 s loading CUDA kernels
        # and setting up its libraries. Doing that on a throwaway clip now,
        # alongside the first song's download and decoding, takes it off
        # that song's wait.
        self.warmup = threading.Thread(target=self._warm_up, daemon=True)
        self.warmup.start()
        # The beat tracker loads beside it, on its own thread, so the first
        # song's separation never waits for it; only its analysis might.
        self.beats = None
        self.beats_loaded = threading.Thread(target=self._load_beats, daemon=True)
        self.beats_loaded.start()
        self.cleaner_ready = None
        self.cleaner_lock = threading.Lock()

    def _cleaner(self):
        """The thread that readies the RoFormer, started the first time the
        cleaner mode is asked for (a warm-up from a pick with it on, or a
        song): loaded onto the GPU, then through a throwaway clip for its
        CUDA kernels. Not at start, so Demucs-only songs, the default, start
        and run as they did without it."""
        import threading

        with self.cleaner_lock:
            if self.cleaner_ready is None:
                self.cleaner_ready = threading.Thread(target=self._ready_cleaner, daemon=True)
                self.cleaner_ready.start()
        return self.cleaner_ready

    def _ready_cleaner(self):
        import torch
        from stemsep.roformer import Hybrid, RoformerConfig, RoformerVocals, load_kim

        # After Demucs's own warm-up, which a default song may be waiting on.
        self.warmup.join()
        start = time.perf_counter()
        try:
            # The image's build checked the file's sha256, and it can't change
            # since, so it isn't hashed again here (~2 s).
            model = load_kim(ROFORMER_PATH, check=False)
            # Straight to the GPU, where casting it to half precision is quick.
            vocals = RoformerVocals(model, RoformerConfig(**VOCALS_CONFIG), device="cuda")
            hybrid = Hybrid(self.separator, vocals)
            self.cleaner.ready(hybrid, time.perf_counter() - start)
        except Exception as e:
            self.cleaner.failed(e)
            return
        try:
            hybrid.separate(torch.randn(2, 44100 * 20) * 0.1, sink=lambda _: None)
        except Exception:
            pass  # the song's own separation will meet any real problem
        self.cleaner.warm_s = round(time.perf_counter() - start, 3)

    def _warm_up(self):
        import torch

        try:
            # Short, so its own GPU time stays small: the kernels it loads
            # are what the song needs, at any batch size.
            self.separator.separate(torch.randn(2, 44100 * 20) * 0.1, sink=lambda _: None)
        except Exception:
            pass  # the song's own separation will meet any real problem

    @modal.method()
    def warm(self, hold: float = 0, model: str = DEFAULT_MODEL) -> None:
        """Nothing: getting a container started, and so loaded and warmed
        up, before the song it's for has finished uploading is the point.
        With the cleaner mode's `model`, its RoFormer gets ready too.

        `hold` keeps it busy that long, so that calls made together each get
        a container of their own (see .github/workflows/deploy-modal.yml)."""
        if model == "roformer":
            self._cleaner()
        time.sleep(min(hold, 30))

    @modal.method()
    def separate(
        self,
        task_id: str,
        webhook_url: str,
        live: bool = False,
        model: str = DEFAULT_MODEL,
        **song,
    ):
        """Fetch the song, separate it with `model` (one of MODELS), upload
        stems, report back via webhook.

        The song (`song`, one of `input_r2_key`, `youtube_id`, `soundcloud_id`
        or `match`) is an upload in R2, a YouTube video, a SoundCloud track,
        or a Spotify or Apple Music song found on YouTube by artist, title and
        length.

        R2 credentials and the webhook secret come from Modal secrets, not the
        request body. With `live`, the stems also stream to the browser as
        they encode (see _Live).
        """
        separator, warmup = self.separator, self.warmup
        if model == "roformer":
            # Waits for the RoFormer only once the song is decoding, as the
            # default waits for Demucs's warm-up.
            separator, warmup = self.cleaner, self._cleaner()
        elif model != DEFAULT_MODEL:
            raise ValueError(f"unknown model {model!r}")
        result = _separate(
            separator,
            task_id,
            webhook_url,
            warmup=warmup,
            live=live,
            beat_tracker=self.beat_tracker,
            model=model,
            **song,
        )
        if model == "roformer" and isinstance(result, dict):
            # How long readying it took this container, the first song's wait
            # at most: to load it, and with its warm-up.
            result.setdefault("timings", {}).update(self.cleaner.timings())
        return result


@app.cls(
    image=sub_image, gpu="H100", region="us", cpu=4, memory=8192,
    timeout=900, scaledown_window=20,
    secrets=[modal.Secret.from_name("r2-creds"), webhook_secret, apify_secret],
    enable_memory_snapshot=True,
    experimental_options={"enable_gpu_snapshot": True},
)
class SubSeparator(_BeatTracker):
    """Isolate opt-in jobs so the default never waits for this checkpoint."""

    @modal.enter(snap=True)
    def load(self):
        import torch
        from stemsep.sub import SubRoformer

        torch.set_num_threads(3)
        self.separator = SubRoformer(SUB_PATH, batch_size=8, suppress_bleed=True)
        self.separator.separate(torch.randn(2, 44100 * 20) * 0.1, sink=lambda _: None)
        torch.cuda.synchronize()

    @modal.enter(snap=False)
    def start_analysis(self):
        import threading

        self.beats = None
        self.beats_loaded = threading.Thread(target=self._load_beats, daemon=True)
        self.beats_loaded.start()

    @modal.method()
    def warm(self, model: str = "subroformer") -> None:
        pass

    @modal.method()
    def separate(self, task_id: str, webhook_url: str, live: bool = False,
                 model: str = "subroformer", **song):
        if model != "subroformer":
            raise ValueError(f"unexpected model: {model}")
        return _separate(
            self.separator, task_id, webhook_url, live=live,
            beat_tracker=self.beat_tracker, model=model, **song,
        )


def _pool(model):
    return SubSeparator() if model == "subroformer" else Separator()


def _separate(
    separator,
    task_id: str,
    webhook_url: str,
    warmup=None,
    input_r2_key: str | None = None,
    youtube_id: str | None = None,
    soundcloud_id: str | None = None,
    match: dict | None = None,
    live: bool = False,
    beat_tracker=None,
    model: str = DEFAULT_MODEL,
):
    import boto3
    from stemsep.audio import NotStreamable, ParallelMP3

    # Seconds per stage, logged with each job and returned to the caller.
    timings: dict[str, float | int | str] = {"model": model}

    # Opened first, so the relay's connection is up before there's audio.
    streamer = _Live(webhook_url, task_id) if live else None

    @contextmanager
    def timed(stage: str):
        start = time.perf_counter()
        try:
            yield
        finally:
            timings[stage] = round(time.perf_counter() - start, 3)

    # Progress reports go out from one thread, in order, while the job carries
    # on. They're drained before the final report, so a late "processing"
    # can't land after "ready" or "error".
    reporter = ThreadPoolExecutor(1)
    # The analysis runs after encoding, beside the upload, and "ready" never
    # waits for it (see _analyze_and_store).
    analyzer = ThreadPoolExecutor(1)
    analyzed = None

    def progress(pct: int):
        reporter.submit(
            _report,
            webhook_url,
            {"task_id": task_id, "status": "processing", "progress": pct},
        )

    try:
        with timed("r2_client"):
            s3 = boto3.client(
                "s3",
                endpoint_url=os.environ["R2_ENDPOINT"],
                aws_access_key_id=os.environ["R2_ACCESS_KEY"],
                aws_secret_access_key=os.environ["R2_SECRET_KEY"],
                region_name="auto",
            )

        bucket = os.environ["R2_BUCKET"]

        with tempfile.TemporaryDirectory() as tmpdir:
            title = None
            matched = None

            progress(5)
            if match:
                matched = _find_on_youtube(
                    match["artist"], match["title"], match["duration_ms"]
                )
                youtube_id = matched["id"]
            if youtube_id:
                url = f"https://www.youtube.com/watch?v={youtube_id}"
            elif soundcloud_id:
                url = f"https://api.soundcloud.com/tracks/{soundcloud_id}"
            else:
                url = None

            with timed("fetch"):
                if url:
                    input_path, title, duration = _fetch(url, youtube_id, tmpdir)
                else:
                    input_path = os.path.join(tmpdir, "input_audio")
                    if not 0 < s3.head_object(Bucket=bucket, Key=input_r2_key)["ContentLength"] <= 50 * 1024 * 1024:
                        raise UserError("Upload must be a non-empty file up to 50MB.")
                    s3.download_file(bucket, input_r2_key, input_path)
                    duration = None
                    # The browser checks a file's length, but only if it can
                    # read it, and a 50 MB MP3 can run for an hour.
                    probed = _probe_seconds(input_path)
                    if probed and probed > MAX_DURATION_MINUTES * 60:
                        raise UserError(
                            f"That song is over {MAX_DURATION_MINUTES} minutes. "
                            "Trim it or choose a shorter one."
                        )
                input_sha256 = _sha256(input_path)
            progress(15)

            if streamer:
                if not duration:
                    try:
                        import soundfile

                        duration = soundfile.info(input_path).duration
                    except Exception:
                        duration = None  # m4a and webm; the scrubber grows instead
                streamer.header(
                    stems=list(STEMS),
                    samplerate=separator.samplerate,
                    channels=separator.audio_channels,
                    bitrate=192,
                    gain=STEM_GAIN,
                    durationHint=duration,
                    title=title,
                )

            # The stems encode to MP3 as they come off the GPU rather than
            # all after it, and with `streamer` go to the browser as they
            # do. Each stem is cut into ~15 s segments that encode at once on
            # ENCODER_THREADS LAMEs and are spliced back in order, so the
            # encoding left once separation ends is a segment's, not the
            # drums' backlog: 1.1 s → 0.3 s on an A10.
            separating = [time.perf_counter()]

            def on_data(name: str, chunk: bytes) -> None:
                # When the first MP3 bytes came, from the start of separating:
                # the job's part in how soon live playback starts, live or not.
                if "first_mp3" not in timings:
                    timings["first_mp3"] = round(time.perf_counter() - separating[0], 3)
                if streamer:
                    streamer.data(name, chunk)

            def new_encoder():
                return ParallelMP3(
                    STEMS,
                    separator.samplerate,
                    separator.audio_channels,
                    gain=STEM_GAIN,
                    on_data=on_data,
                    workers=ENCODER_THREADS,
                    # The first SubRoformer stride finalizes 1.8 seconds.
                    first_segment=0.8 if model == "subroformer" else 6.0,
                )

            # Songs decode while they separate, on a thread from now, so a
            # new container's warm-up overlaps it too: MP3, WAV, FLAC and Ogg
            # in process, anything else through ffmpeg. One libsndfile would
            # read short, or ffmpeg fails on, is decoded whole first.
            blocks = _prefetch(
                _blocks(
                    input_path, separator.samplerate, separator.audio_channels,
                    # Leave enough for the streaming resampler's filter delay.
                    2.1 if model == "subroformer" else 2.0,
                )
            )
            encoder = new_encoder()
            try:
                with timed("warmup_wait"):
                    if warmup is not None:
                        warmup.join()
                separating[0] = time.perf_counter()
                with timed("separate"):
                    try:
                        stems = _run_demucs(separator, blocks=blocks, sink=encoder.feed)
                    except NotStreamable as e:
                        stems = None
                        # Why it's decoded whole after all, which costs ~0.6 s:
                        # the decoder's reason and what kind of file it was.
                        print(json.dumps({
                            "task_id": task_id,
                            "not_streamable": str(e)[-500:],
                            "input": os.path.splitext(input_path)[1] or "upload",
                            "bytes": os.path.getsize(input_path),
                        }))  # fmt: skip
                # Outside the except, so the aborted try's GPU buffers, which
                # its traceback would keep alive, are freed first.
                if stems is None:
                    encoder.close()
                    # Whatever streamed came from the aborted pass; the browser
                    # keeps what it's played and takes the rest from this one.
                    if streamer:
                        streamer.reset()
                    encoder = new_encoder()
                    with timed("decode"):
                        wav = _decode(separator, input_path, uploaded=not url)
                    with timed("separate_whole"):
                        stems = _run_demucs(separator, wav, sink=encoder.feed)
                progress(80)
                with timed("encode"):
                    mp3s = encoder.finish(stems)
                # Before the upload, so the browser learns the gains early.
                if streamer:
                    streamer.finish(encoder.gains, encoder.rescaled)
            finally:
                encoder.close()

            analyzed = analyzer.submit(
                _analyze_and_store,
                s3,
                bucket,
                task_id,
                {name: stems[name].numpy() for name in STEMS},
                separator.samplerate,
                beat_tracker,
            )

            timings["stem_bytes"] = sum(map(len, mp3s.values()))
            stem_keys = {name: f"stems/{task_id}/{name}.mp3" for name in STEMS}

            def upload(name: str) -> None:
                s3.put_object(
                    Bucket=bucket, Key=stem_keys[name], Body=mp3s[name],
                    ContentType="audio/mpeg",
                )

            with timed("upload"), ThreadPoolExecutor(len(STEMS)) as pool:
                list(pool.map(upload, STEMS))

            with timed("report_ready"):
                # Progress still queued is moot now; the one in flight finishes.
                reporter.shutdown(wait=True, cancel_futures=True)
                _report(
                    webhook_url,
                    {
                        "task_id": task_id,
                        "status": "ready",
                        "stems": stem_keys,
                        # Lets the Worker recognise the same song uploaded again.
                        "input_sha256": input_sha256,
                        # What each stem was stored at, for the player to undo.
                        "stem_gains": encoder.gains,
                        # Usually still running: a report of its own follows.
                        "analysis": _analysis_status(analyzed),
                        **({"title": title} if title else {}),
                        # The video a Spotify or Apple Music song was found as,
                        # shown so a wrong match is obvious, and cached so
                        # pasting that video reuses these stems.
                        **(
                            {
                                "matched_youtube_id": youtube_id,
                                "matched_title": title,
                            }
                            if matched
                            else {}
                        ),
                    },
                )

        if streamer:
            # Long since sent, as a rule: END went before the upload. Not
            # waited on for long, so a slow relay can't hold the GPU.
            streamer.close(wait=0.5)
            timings.update(streamer.timings())
        if analyzed is not None:
            sent = _analysis_status(analyzed)
            try:
                timings["analysis"] = analyzed.result(timeout=ANALYSIS_TIMEOUT)
            except Exception as e:
                timings["analysis_error"] = repr(e)[:300]
            if sent == "pending":
                _report(webhook_url, {"task_id": task_id, "analysis": _analysis_status(analyzed)})
        print(json.dumps({"task_id": task_id, "timings": timings}))
        return {"task_id": task_id, "status": "complete", "timings": timings}

    except Exception as e:
        if streamer:
            # Playback may have started; the browser stops on the error.
            streamer.abort(str(e))
        reporter.shutdown(wait=True, cancel_futures=True)
        _report(
            webhook_url,
            {
                "task_id": task_id,
                "status": "error",
                "error": str(e.__cause__ or e),
                **({"user_error": str(e)} if isinstance(e, UserError) else {}),
                # Only a refusal might go differently next time; a song that's
                # too long or age-restricted won't.
                **({"retryable": True} if isinstance(e, YouTubeBlocked) else {}),
            },
        )
        return {"task_id": task_id, "status": "error", "error": str(e)}

    finally:
        # Modal's cancellation of an input isn't an Exception, so it skips the
        # handler above; don't leave its reports to mix with the next song's.
        reporter.shutdown(wait=False, cancel_futures=True)
        analyzer.shutdown(wait=False, cancel_futures=True)
        if streamer:
            streamer.close(wait=0)


# Longer than any song's analysis takes (~1–5 s), short enough that a stuck
# one can't hold a GPU container for long.
ANALYSIS_TIMEOUT = 60


def _analysis_status(future) -> str:
    if future is None or not future.done():
        return "pending"
    return "error" if future.exception() else "ready"


def _analyze_and_store(s3, bucket, task_id, stems, samplerate, beat_tracker=None) -> float:
    """analysis.py on the stems as separated, written to
    stems/<task_id>/analysis.json beside them. Returns the seconds it took."""
    from analysis import analyze

    start = time.perf_counter()
    beats = beat_tracker() if beat_tracker else None
    result = analyze(stems, samplerate, beats=beats)
    s3.put_object(
        Bucket=bucket,
        Key=f"stems/{task_id}/analysis.json",
        Body=json.dumps(result, separators=(",", ":")).encode(),
        ContentType="application/json",
    )
    return round(time.perf_counter() - start, 3)


# The 1105 samples of LAME's encoder delay and mpg123's decoder delay that
# start every decoded stem (modal/tests/test_encoder_delay.py).
ENCODER_DELAY = 1105


@app.function(
    image=demucs_image,
    cpu=4.0,
    memory=4096,
    timeout=300,
    secrets=[modal.Secret.from_name("r2-creds"), webhook_secret],
)
def analyze_job(task_id: str, webhook_url: str, stems: dict, gains: dict, upgrade: bool = False) -> dict:
    """The analysis for a song separated before there was one, or (`upgrade`)
    analysed at an older version: its stored MP3s, decoded and turned back
    up, on the CPU. Reports `analysis` to the webhook as a finished job does,
    except a failed upgrade, which leaves the old analysis.json and its
    "ready"."""
    import io

    import boto3
    import numpy as np
    import soundfile

    from analysis import beat_tracker

    s3 = boto3.client(
        "s3",
        endpoint_url=os.environ["R2_ENDPOINT"],
        aws_access_key_id=os.environ["R2_ACCESS_KEY"],
        aws_secret_access_key=os.environ["R2_SECRET_KEY"],
        region_name="auto",
    )
    bucket = os.environ["R2_BUCKET"]
    status = "error"
    try:

        def load(name: str):
            body = s3.get_object(Bucket=bucket, Key=stems[name])["Body"].read()
            audio, rate = soundfile.read(io.BytesIO(body), dtype="float32", always_2d=True)
            gain = gains.get(name) or 1.0
            return audio[ENCODER_DELAY:].T / gain, rate

        with ThreadPoolExecutor(len(STEMS)) as pool:
            decoded = dict(zip(STEMS, pool.map(load, STEMS)))
        rate = decoded[STEMS[0]][1]
        seconds = _analyze_and_store(
            s3, bucket, task_id, {n: a for n, (a, _) in decoded.items()}, rate,
            lambda: beat_tracker("cpu"),
        )  # fmt: skip
        status = "ready"
        print(json.dumps({"task_id": task_id, "backfill_analysis": seconds}))
        return {"task_id": task_id, "analysis": status, "seconds": seconds}
    finally:
        if not (upgrade and status == "error"):
            _report(webhook_url, {"task_id": task_id, "analysis": status})


def _valid_input(given: dict) -> bool:
    import re

    if "input_r2_key" in given:
        return isinstance(given["input_r2_key"], str)
    if "youtube_id" in given:
        return bool(re.fullmatch(r"[A-Za-z0-9_-]{11}", str(given["youtube_id"])))
    if "soundcloud_id" in given:
        return bool(re.fullmatch(r"\d+", str(given["soundcloud_id"])))
    match = given["match"]
    return (
        isinstance(match, dict)
        and isinstance(match.get("artist"), str)
        and isinstance(match.get("title"), str)
        and isinstance(match.get("duration_ms"), int)
        and 0 < match["duration_ms"] <= MAX_DURATION_MINUTES * 60_000
    )


# Every song goes through this endpoint before a GPU starts, and a cold one
# took 3–6 s to answer against ~0.65 s warm. It's a sliver of CPU, so it
# stays up 20 minutes after a request, for ~0.2¢. (A memory snapshot saved
# under a second on a cold start, and cost 7–10 s whenever it was retaken.)
@app.function(image=api_image, secrets=[webhook_secret], scaledown_window=1200)
@modal.asgi_app()
def separate_api():
    """
    Called by the Cloudflare Worker to enqueue a separation job, with
    `Authorization: Bearer <WEBHOOK_SECRET>`.

    Payload from Worker:
    {
        "task_id": "uuid",
        "input_r2_key": "uploads/uuid/input.mp3",   # an upload, or
        "youtube_id": "dQw4w9WgXcQ",                # a YouTube video, or
        "soundcloud_id": "293",                     # a SoundCloud track, or
        "match": {"artist": "...", "title": "...",  # a song to find on YouTube
                  "duration_ms": 213573},
        "webhook_url": "https://stemplayer.xxx.workers.dev/api/webhook",
        "live": true,                               # optional: stream to the browser
        "model": "roformer"                         # optional: one of MODELS
    }

    Spawns the GPU job and returns immediately — the Worker must not block
    for the full separation.
    """
    import threading

    from fastapi import FastAPI, Header, HTTPException

    web = FastAPI()
    # Under the GPU's and fetch_link's 60 s scaledown, so a warm-up skipped as
    # a repeat still finds the last one's containers up.
    WARM_EVERY = 45
    # Per model: a pick with the cleaner mode on readies its RoFormer even
    # just after a default pick started the container.
    last_warm = dict.fromkeys(MODELS, 0.0)
    last_stand_in_warm = 0.0
    # FastAPI runs these handlers on a thread pool.
    warm_lock = threading.Lock()

    def authorized(authorization: str) -> None:
        expected = f"Bearer {os.environ['WEBHOOK_SECRET']}"
        if not hmac.compare_digest(authorization.encode(), expected.encode()):
            raise HTTPException(status_code=401, detail="Unauthorized")

    @web.get("/health")
    def health():
        """Nothing: a page load calls it so this container is up by the time
        someone picks a song, rather than starting cold in front of it."""
        return {"ok": True}

    @web.post("/warm", status_code=202)
    def warm(youtube: bool = False, model: str = DEFAULT_MODEL, authorization: str = Header("")):
        """Called when someone picks a song, so a GPU container starts while
        it uploads. At most every WARM_EVERY seconds: a burst of picks
        shouldn’t start a crowd. The opt-in pool can scale down sooner
        than this limit, so prewarm is best effort.

        With `youtube`, a song that downloads from YouTube, the downloaders in
        other regions start too (as often). When YouTube refuses the
        first, a warm stand-in answers in ~1–3 s instead of ~5–7 s cold.

        The requested model selects the pool to warm."""
        nonlocal last_stand_in_warm
        authorized(authorization)
        if model not in MODELS:
            raise HTTPException(status_code=400, detail="Unknown model")
        with warm_lock:
            now = time.monotonic()
            gpu = now - last_warm[model] >= WARM_EVERY
            if gpu:
                last_warm[model] = now
            stand_ins = youtube and now - last_stand_in_warm >= WARM_EVERY
            if stand_ins:
                last_stand_in_warm = now
        if gpu:
            # Only named when it isn't the default, as with `live` below.
            _pool(model).warm.spawn(**({} if model == DEFAULT_MODEL else {"model": model}))
            # A cold fetch_link adds ~5 s to a link's download; warm, ~0.5 s.
            fetch_link.spawn(None)
        if stand_ins:
            for stand_in in FETCH_STAND_INS:
                stand_in.spawn(None)
        return {"status": "warming"}

    @web.post("/")
    def enqueue(item: dict, authorization: str = Header("")):
        authorized(authorization)

        try:
            task_id, webhook_url = item["task_id"], item["webhook_url"]
        except KeyError as e:
            raise HTTPException(status_code=400, detail=f"Missing {e}")
        # Each input is checked against its own shape: this endpoint builds
        # the URL yt-dlp fetches, so it never follows one it's handed.
        inputs = {
            "input_r2_key": item.get("input_r2_key"),
            "youtube_id": item.get("youtube_id"),
            "soundcloud_id": item.get("soundcloud_id"),
            "match": item.get("match"),
        }
        given = {k: v for k, v in inputs.items() if v}
        if len(given) != 1:
            raise HTTPException(status_code=400, detail="Give exactly one input")
        if not _valid_input(given):
            raise HTTPException(status_code=400, detail="Invalid input")

        # Only a literal true: a Worker from before never sends it. And only
        # passed when true: GPU containers from before a deploy go on taking
        # songs for a while, and don't know the argument.
        live = {"live": True} if item.get("live") is True else {}
        # The same for the model: absent means the default.
        model = item.get("model", DEFAULT_MODEL)
        if model not in MODELS:
            raise HTTPException(status_code=400, detail="Unknown model")
        chosen = {} if model == DEFAULT_MODEL else {"model": model}
        _pool(model).separate.spawn(task_id, webhook_url, **live, **chosen, **given)
        return {"task_id": item["task_id"], "status": "queued"}

    @web.post("/analyze", status_code=202)
    def enqueue_analysis(item: dict, authorization: str = Header("")):
        """A finished song's analysis, for one from before there was any:
        {task_id, webhook_url, gains: {stem: gain}, upgrade?: true}. Only that
        task's own stems are read."""
        import re

        authorized(authorization)
        task_id, webhook_url = item.get("task_id"), item.get("webhook_url")
        uuid = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
        if not isinstance(task_id, str) or not re.fullmatch(uuid, task_id):
            raise HTTPException(status_code=400, detail="Invalid task_id")
        if not isinstance(webhook_url, str):
            raise HTTPException(status_code=400, detail="Missing webhook_url")
        given = item.get("gains") if isinstance(item.get("gains"), dict) else {}
        gains = {
            name: float(given[name])
            for name in STEMS
            if isinstance(given.get(name), (int, float)) and 0 < given[name] <= 1
        }
        stems = {name: f"stems/{task_id}/{name}.mp3" for name in STEMS}
        # Only passed when true, for containers from before a deploy.
        upgrade = {"upgrade": True} if item.get("upgrade") is True else {}
        analyze_job.spawn(task_id, webhook_url, stems, gains, **upgrade)
        return {"task_id": task_id, "status": "queued"}

    return web
