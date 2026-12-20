import { createStore } from "./store.js";

const el = (id) => document.getElementById(id);
const sides = ["A", "B"];
const canvas = document.querySelector("canvas");
const pen = canvas.getContext("2d");
const progress = document.querySelector("progress");
const audio = new AudioContext({ sampleRate: 44100 });
const master = audio.createGain();
master.connect(audio.destination);
master.gain.value = Number(el("volume").value) / 100;
el("volume").oninput = () =>
  master.gain.setTargetAtTime(Number(el("volume").value) / 100, audio.currentTime, 0.01);

const store = createStore(() => ({
  buffers: null,
  last: "A",
  playing: null,
  mode: "join",
  heard: {},
  busy: true,
}));
const { getState, setState } = store;
let session;
let frame;
let waveform;

function paint(phase) {
  const { buffers, last, playing, mode } = getState();
  const width = canvas.width,
    height = canvas.height;
  pen.clearRect(0, 0, width, height);
  if (!buffers) return;
  const buffer = buffers[last];
  // Keep a constant time scale around the seam to avoid hinting at length.
  // Zoom out to a full cycle once the playhead leaves the window.
  const middle = width / 2;
  const y = height * 0.56;
  const seconds = (phase > 0.5 ? phase - 1 : phase) * buffer.duration;
  const span =
    mode === "join" && Math.abs(seconds) < 2.5 ? Math.min(5, buffer.duration) : buffer.duration;
  if (waveform?.buffer !== buffer || waveform.width !== width || waveform.span !== span) {
    const samples = buffer.getChannelData(0);
    const count = 2 * Math.floor(canvas.clientWidth / 7);
    const peaks = new Float32Array(count);
    const frames = Math.round(span * buffer.sampleRate);
    for (let i = 0; i < frames; i++) {
      const k = Math.floor((i / frames) * count);
      const sample = samples[(samples.length + i - Math.floor(frames / 2)) % samples.length];
      peaks[k] += sample * sample;
    }
    const max = Math.max(1e-6, ...peaks);
    for (const [i, power] of peaks.entries()) peaks[i] = Math.sqrt(power / max);
    waveform = { buffer, width, peaks, span };
  }
  const step = width / waveform.peaks.length;
  const marker = width * (seconds / span + 0.5);
  for (const [index, peak] of waveform.peaks.entries()) {
    const size = Math.max(2, peak * height * 0.36);
    const x = index * step;
    pen.fillStyle = playing && x <= marker ? "#4cc2db" : "#e8e3d4";
    pen.fillRect(x, y - size, step * 0.63, 2 * size);
  }
  const ratio = width / canvas.clientWidth;
  pen.textAlign = "center";
  pen.font = "500 " + 11 * ratio + "px system-ui";
  pen.fillStyle = "#da66d6";
  pen.fillText("Loop join", middle, 12 * ratio);
  pen.fillRect(middle - ratio, 17 * ratio, ratio * 2, height - 17 * ratio);
  if (playing) {
    pen.fillStyle = "#4cc2db";
    pen.fillRect(marker - ratio, 17 * ratio, 2 * ratio, height - 17 * ratio);
    pen.beginPath();
    pen.arc(marker, height - 4 * ratio, 4 * ratio, 0, Math.PI * 2);
    pen.fill();
  }
}

function resize() {
  if (!canvas.clientWidth) return;
  canvas.width = Math.round(canvas.clientWidth * window.devicePixelRatio);
  canvas.height = Math.round(canvas.clientHeight * window.devicePixelRatio);
  paint(0);
}
new ResizeObserver(resize).observe(canvas);

function render() {
  const { buffers, playing, heard, busy, mode, last } = getState();
  const canVote = heard.A && heard.B;
  const ready = buffers && !busy;
  for (const side of sides) {
    const button = el(side);
    const active = playing && side === last;
    button.disabled = !ready;
    button.textContent = (active ? "Stop " : "Play ") + side;
    button.classList.toggle("active", Boolean(active));
    button.classList.toggle("heard", Boolean(heard[side]));
  }
  for (const name of ["full", "join"]) {
    el(name).disabled = !ready;
    el(name).setAttribute("aria-pressed", String(name === mode));
  }
  el("playing").textContent = playing
    ? "Playing " + last
    : buffers
      ? "Loop " + last
      : busy
        ? "Loading audio…"
        : "Audio unavailable";
  el("repeat").disabled = !ready;
  el("votes").disabled = !canVote || !ready;
  el("skip").disabled = busy;
  el("undo").disabled = busy || !session?.done || Boolean(session.results);
  el("reveal").disabled = busy;
  el("hint").textContent = canVote
    ? "Choose the loop you’d keep. Your vote saves and advances."
    : heard.A
      ? "Now listen to B across the join."
      : heard.B
        ? "Now listen to A across the join."
        : "Hear both loops cross the center line to vote.";
}
store.subscribe(render);

function tick() {
  const { playing, last, heard } = getState();
  if (!playing) return;
  const latency = (audio.outputLatency || 0) + (audio.baseLatency || 0);
  const elapsed = Math.max(0, audio.currentTime - playing.when - latency);
  const duration = playing.node.buffer.duration;
  paint(((playing.offset + elapsed) % duration) / duration);
  if (!heard[last] && elapsed >= duration - playing.offset + 0.65) {
    setState({ heard: { ...heard, [last]: true } });
  }
  frame = requestAnimationFrame(tick);
}

function stop() {
  const { playing } = getState();
  if (!playing) return;
  cancelAnimationFrame(frame);
  playing.gain.gain.setTargetAtTime(0, audio.currentTime, 0.004);
  playing.node.stop(audio.currentTime + 0.024);
  setState({ playing: null });
  paint(0);
}

function play(side, restart = false) {
  const { playing, buffers, busy, last, mode } = getState();
  if (busy || !buffers) return;
  stop();
  if (playing && side === last && !restart) return;
  audio.resume().catch(() => fail("Could not start audio. Check playback permissions."));
  const node = audio.createBufferSource();
  node.buffer = buffers[side];
  node.loop = true;
  const gain = audio.createGain();
  node.connect(gain).connect(master);
  const when = audio.currentTime + 0.025;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(1, when + 0.012);
  const duration = node.buffer.duration;
  const offset = mode === "join" ? duration - Math.min(2, duration / 2) : 0;
  node.start(when, offset);
  setState({ last: side, playing: { node, gain, when, offset } });
  tick();
}

function fail(message) {
  stop();
  el("error").textContent = message;
  el("error").hidden = false;
  setState({ busy: false });
}

function report() {
  el("summary").textContent =
    "Your responses are saved on this Mac. Revealing the methods ends voting.";
  if (!session.results) return;
  const labels = {
    section: "Full section",
    beat: "Beat alternative",
    equal: "Both good",
    neither: "Neither",
    skip: "Skipped",
  };
  const totals = Object.fromEntries(Object.keys(labels).map((k) => [k, 0]));
  const body = document.querySelector("tbody");
  for (const item of session.results) {
    totals[item.winner]++;
    const row = body.insertRow();
    for (const value of [
      item.title,
      item.choice === "A" || item.choice === "B" ? item.choice : "—",
      labels[item.winner],
    ]) {
      row.insertCell().textContent = value;
    }
  }
  el("summary").textContent =
    "Each pair compared the full section with a beat-aligned alternative.";
  const list = document.querySelector("dl");
  for (const [key, count] of Object.entries(totals)) {
    const name = document.createElement("dt");
    const value = document.createElement("dd");
    name.textContent = labels[key];
    value.textContent = String(count);
    list.append(name, value);
  }
  el("report").hidden = false;
  el("reveal").hidden = true;
  el("undo").hidden = true;
}

async function loadPair(next) {
  session = next;
  const { done, count, revision } = session;
  const finished = done === count;
  el("position").textContent = finished
    ? count + " reviewed"
    : "Pair " + (done + 1) + " of " + count;
  progress.max = count;
  progress.value = done;
  el("trial").hidden = finished;
  el("finish").hidden = !finished;
  el("reason").value = "";
  el("error").hidden = true;
  setState({ last: "A", heard: {}, buffers: null, busy: true });
  waveform = null;
  paint(0);
  if (finished) {
    report();
    setState({ busy: false });
    return;
  }
  const buffers = await Promise.all(
    sides.map(async (side) => {
      const response = await fetch("/audio/" + revision + "/" + side + ".wav");
      if (!response.ok) throw new Error("Could not load the pair. Reload to resume.");
      return audio.decodeAudioData(await response.arrayBuffer());
    }),
  );
  setState({ buffers: { A: buffers[0], B: buffers[1] }, busy: false });
  resize();
}

async function vote(choice) {
  if (getState().busy) return;
  stop();
  setState({ busy: true });
  try {
    const response = await fetch("/vote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ choice, revision: session.revision, reason: el("reason").value }),
    });
    const next = await response.json();
    if (!response.ok) throw new Error(next.error);
    await loadPair(next);
  } catch (error) {
    fail(error.message);
  }
}

for (const side of sides) el(side).onclick = () => play(side);
for (const mode of ["full", "join"]) {
  el(mode).onclick = () => {
    setState({ mode });
    if (getState().playing) play(getState().last, true);
    else paint(0);
  };
}
el("repeat").onclick = () => {
  setState({ mode: "join" });
  play(getState().last, true);
};
for (const button of document.querySelectorAll("[data-vote]")) {
  button.onclick = () => vote(button.dataset.vote);
}
for (const action of ["skip", "undo", "reveal"]) el(action).onclick = () => vote(action);
el("download").onclick = () => {
  const file = new Blob([JSON.stringify(session, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = "loop-listening-results.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
document.addEventListener("keydown", (event) => {
  if (
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.target.matches("input,select") ||
    el("trial").hidden
  )
    return;
  const key = event.key.toUpperCase();
  if (key === " " && event.target.matches("button:not(.keys button)")) return;
  if (key === " " || sides.includes(key)) {
    event.preventDefault();
    play(key === " " ? getState().last : key);
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stop();
});
window.addEventListener("pagehide", stop);
fetch("/state")
  .then((response) => response.json())
  .then(loadPair)
  .catch((error) => fail(error.message));
