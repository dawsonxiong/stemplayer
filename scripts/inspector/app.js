import { createStore } from "./store.js";

const $ = (id) => document.getElementById(id);
const sides = ["new", "v6"];
const names = { new: "New model", v6: "Player v6" };
const label = (role) =>
  ({ prechorus: "Pre-chorus", postchorus: "Post-chorus" })[role] ??
  role[0].toUpperCase() + role.slice(1);
const clock = (t) => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
const range = (s) => clock(s.start) + " – " + clock(s.end);
const audio = new AudioContext({ sampleRate: 44100 });
const gain = audio.createGain();
gain.connect(audio.destination);
gain.gain.value = 0.65;
$("volumeControl").oninput = (e) =>
  gain.gain.setTargetAtTime(e.target.valueAsNumber / 100, audio.currentTime, 0.01);
const { getState: state, setState: set } = createStore(() => ({
  data: null,
  buffer: null,
  side: "new",
  index: 0,
  source: null,
  preview: null,
  loop: false,
  clip: false,
  offset: 0,
  anchor: 0,
  started: 0,
  busy: false,
}));
const section = () => state().data[state().side][state().index];
let frame;
let review;
const icon = (id) => '<svg aria-hidden="true"><use href="#' + id + '"/></svg>';
const report = (message, error = false) => {
  const target = $(state().data ? "status" : "firstStatus");
  target.textContent = message;
  target.classList.toggle("error", error);
};

async function request(path, body) {
  const response = await fetch(
    path,
    body
      ? {
          method: "POST",
          headers: {
            "Content-Type":
              typeof body === "string" ? "application/json" : "application/octet-stream",
            "X-Inspector": "1",
          },
          body,
        }
      : {},
  );
  if (!response.headers.get("Content-Type")?.includes("application/json"))
    throw new Error("The inspector could not read this request.");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

// Send the exact samples used by Web Audio, so encoder padding cannot shift a cut.
function stereo(buffer) {
  const pcm = new Int16Array(buffer.length * 2);
  const a = buffer.getChannelData(0),
    b = buffer.getChannelData(buffer.numberOfChannels > 1 ? 1 : 0);
  for (let i = 0; i < a.length; i++) {
    pcm[2 * i] = Math.max(-32768, Math.min(32767, Math.round(32768 * a[i])));
    pcm[2 * i + 1] = Math.max(-32768, Math.min(32767, Math.round(32768 * b[i])));
  }
  return pcm;
}

async function load(file) {
  if (state().busy) return;
  pause();
  set({ busy: true });
  document.body.classList.add("busy");
  $("pick").disabled = $("choose").disabled = true;
  $("deck").inert = true;
  document.querySelector(".columns").inert = true;
  report("Opening audio…");
  try {
    const bytes = await file.arrayBuffer();
    const buffer = await audio.decodeAudioData(bytes);
    if (buffer.duration > 900) throw new Error("Choose a song up to 15 minutes long.");
    if (buffer.sampleRate !== 44100) throw new Error("This browser could not decode at 44.1 kHz.");
    report("Separating stems and finding sections on this Mac…");
    const data = await request("/analyze", stereo(buffer));
    set({ buffer, data, side: "new", index: 0, offset: 0, anchor: 0, loop: false, clip: false });
    $("picker").hidden = true;
    $("actions").hidden = false;
    $("workspace").hidden = false;
    $("title").textContent = file.name.replace(/\.[^.]+$/, "");
    $("description").textContent = "Local audio · " + clock(buffer.duration);
    $("duration").textContent = "/ " + clock(buffer.duration);
    $("scroll").scrollLeft = 0;
    $("wave").setAttribute("aria-valuemax", buffer.duration);
    build();
    report("");
  } catch (error) {
    report(
      error instanceof DOMException
        ? "Couldn’t decode that file. Try a WAV or MP3."
        : error.message,
      true,
    );
  } finally {
    set({ busy: false });
    $("pick").disabled = $("choose").disabled = false;
    $("deck").inert = !state().data;
    document.querySelector(".columns").inert = false;
    document.body.classList.remove("busy");
  }
}

function at(side, t) {
  const list = state().data[side];
  return Math.max(
    0,
    list.findLastIndex((s) => s.start <= t),
  );
}
function position() {
  const s = state();
  if (!s.source) return s.offset;
  const t = s.offset + Math.max(0, audio.currentTime - s.started);
  if (s.loop) {
    const part = section();
    return part.start + ((t - part.start) % (part.end - part.start));
  }
  return Math.min(t, s.clip ? section().end : s.buffer.duration);
}
function pause() {
  const { source } = state();
  if (!source) return;
  const offset = position();
  source.onended = null;
  source.stop();
  source.disconnect();
  cancelAnimationFrame(frame);
  set({ source: null, offset });
  update();
}
function start() {
  pause();
  const { buffer, clip, loop } = state();
  if (!buffer) return;
  const part = section();
  let offset = position();
  if (clip || loop) {
    if (offset < part.start || offset >= part.end) offset = part.start;
  } else if (offset >= buffer.duration) offset = 0;
  audio.resume().catch(() => report("Press Play to allow audio.", true));
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(gain);
  source.loop = loop;
  source.loopStart = part.start;
  source.loopEnd = part.end;
  source.onended = () => {
    if (source !== state().source) return;
    cancelAnimationFrame(frame);
    source.disconnect();
    set({ source: null, offset: clip ? part.start : 0, index: clip ? state().index : 0 });
    update();
  };
  set({ source, offset, started: audio.currentTime });
  if (clip && !loop) source.start(0, offset, part.end - offset);
  else source.start(0, offset);
  update();
  frame = requestAnimationFrame(tick);
}
function choose(side, index, anchor) {
  pause();
  const part = state().data[side][index];
  set({
    side,
    index,
    offset: part.start,
    clip: true,
    anchor: anchor ?? (part.start + part.end) / 2,
  });
  paint();
  start();
}
function compare(side) {
  const anchor = state().clip ? state().anchor : position();
  choose(side, at(side, anchor), anchor);
}
function seek(time) {
  const resume = !!state().source;
  pause();
  const { buffer, side } = state();
  const offset = Math.min(buffer.duration - 0.001, Math.max(time, 0));
  set({ offset, index: at(side, offset), clip: false, loop: false, anchor: offset });
  update();
  if (resume) start();
}
function tick() {
  const { clip, side, index, loop, source } = state();
  if (!source) return;
  const t = position();
  if (!clip && !loop && index !== at(side, t)) {
    set({ index: at(side, t) });
    update();
  }
  cursor(t);
  frame = requestAnimationFrame(tick);
}
function cursor(t) {
  const x = (t / state().buffer.duration) * $("plot").clientWidth;
  $("cursor").style.left = Math.min(x, $("plot").clientWidth - 2) + "px";
  $("position").textContent = clock(t);
  $("wave").setAttribute("aria-valuenow", t.toFixed(2));
  $("wave").setAttribute("aria-valuetext", clock(t));
}
function reveal() {
  const x = (position() / state().buffer.duration) * $("plot").clientWidth;
  const pane = $("scroll");
  if (x < pane.scrollLeft || x > pane.scrollLeft + pane.clientWidth - 10)
    pane.scrollLeft = Math.max(0, x - pane.clientWidth * 0.25);
}
function update() {
  const { data, side, index, source, loop } = state();
  if (!data) return;
  const part = section();
  $("section").textContent = (side === "new" ? "A" : "B") + " · " + label(part.label);
  $("range").textContent = range(part);
  $("toggle").setAttribute("aria-label", source ? "Pause" : "Play");
  $("toggle")
    .querySelector("use")
    .setAttribute("href", source ? "#pause" : "#play");
  $("loop").setAttribute("aria-pressed", loop);
  $("prev").disabled = index === 0;
  $("next").disabled = index === data[side].length - 1;
  for (const key of sides) {
    document.querySelector('[data-side="' + key + '"]').setAttribute("aria-pressed", side === key);
    data[key].forEach((item, i) => {
      const active = side === key && i === index;
      const id = key + "-" + i;
      const flagged = !!data.flags[id];
      $(id).classList.toggle("selected", active);
      $("block-" + id).classList.toggle("marked", flagged);
      $("block-" + id).setAttribute("aria-pressed", active);
      $("flag-" + id).classList.toggle("marked", flagged);
      $("flag-" + id).setAttribute("aria-pressed", flagged);
      $("play-" + id)
        .querySelector("use")
        .setAttribute("href", active && source ? "#pause" : "#play");
    });
  }
  const count = Object.keys(data.flags).length;
  $("count").value = count;
  $("export").disabled = !count;
  $("export").setAttribute("aria-label", "Export flags (" + count + ")");
  cursor(position());
  reveal();
}

function build() {
  const { data, buffer } = state();
  for (const key of sides) {
    $(key).replaceChildren();
    $(key + "List").replaceChildren();
    $(key + "Count").textContent = data[key].length + " sections";
    data[key].forEach((s, i) => {
      const id = key + "-" + i;
      const text = label(s.label);
      const desc = names[key] + " " + text + " " + range(s);
      const block = document.createElement("button");
      block.id = "block-" + id;
      block.className = s.label;
      block.title = desc;
      block.setAttribute("aria-label", desc);
      block.style.left = (100 * s.start) / buffer.duration + "%";
      block.style.width = (100 * (s.end - s.start)) / buffer.duration + "%";
      block.innerHTML = "<span>" + text + "</span>";
      block.onclick = () => choose(key, i);
      $(key).append(block);
      const row = document.createElement("div");
      row.className = "item " + s.label;
      row.id = id;
      row.innerHTML =
        '<button class="listen">' +
        icon("play") +
        text +
        "<small>" +
        range(s) +
        '</small></button><button class="flag">' +
        icon("flag") +
        "</button>";
      const [listen, flag] = row.children;
      listen.id = "play-" + id;
      listen.setAttribute("aria-label", "Listen to " + desc);
      listen.onclick = () =>
        state().source && state().side === key && state().index === i ? pause() : choose(key, i);
      flag.id = "flag-" + id;
      flag.setAttribute("aria-label", "Flag " + desc);
      flag.title = "Flag this section";
      flag.onclick = () => openReview(key, i);
      $(key + "List").append(row);
    });
  }
  // Give short sections a reachable tap target, including on a narrow screen.
  const min = Math.min(...sides.flatMap((key) => data[key].map((s) => s.end - s.start)));
  $("plot").style.minWidth = Math.max(580, Math.min(4500, (buffer.duration / min) * 46)) + "px";
  update();
  paint();
}
function paint() {
  const { data, side, buffer } = state();
  if (!buffer) return;
  const wave = $("wave"),
    ctx = wave.getContext("2d");
  const w = wave.clientWidth,
    h = wave.clientHeight;
  if (!w) return;
  wave.width = w * devicePixelRatio;
  wave.height = h * devicePixelRatio;
  ctx.scale(devicePixelRatio, devicePixelRatio);
  const step = [1, 2, 5, 10, 15, 30, 60, 120].find((t) => (t * w) / buffer.duration >= 62) ?? 120;
  ctx.font = '12px "Helvetica Neue", sans-serif';
  const mid = (h + 22) / 2;
  for (let t = 0; t < buffer.duration; t += step) {
    const x = (t / buffer.duration) * w;
    ctx.fillStyle = "#bcbdb6";
    if (x < w - 32) ctx.fillText(clock(t), x, 11);
    ctx.fillStyle = "#ffffff22";
    ctx.fillRect(x, 21, 1, h - 23);
  }
  const list = data[side];
  const samples = buffer.getChannelData(0);
  const bins = Math.floor(w / 3);
  const values = new Float32Array(bins);
  let peak = 0.0001;
  for (let k = 0; k < bins; k++) {
    const firstSample = Math.floor((samples.length * k) / bins),
      end = Math.floor((samples.length * (k + 1)) / bins);
    let power = 0;
    for (let j = firstSample; j < end; j += 8) power += samples[j] ** 2;
    values[k] = Math.sqrt(power);
    peak = Math.max(peak, values[k]);
  }
  const colors = list.map((_, i) =>
    getComputedStyle($("block-" + side + "-" + i)).getPropertyValue("--color"),
  );
  for (let k = 0; k < bins; k++) {
    const height = Math.max(2, (values[k] / peak) * (h - 32));
    ctx.fillStyle = colors[at(side, (k / bins) * buffer.duration)];
    ctx.fillRect((k * w) / bins, mid - height / 2, 2, height);
  }
  cursor(position());
}
new ResizeObserver(paint).observe($("plot"));

function openReview(model, index) {
  pause();
  const data = state().data,
    part = data[model][index];
  const flag = data.flags[model + "-" + index];
  review = { id: data.id, revision: data.revision, model, index };
  $("problem").textContent = "";
  $("reviewInfo").textContent = names[model] + " · " + label(part.label) + " · " + range(part);
  $("reviewTitle").textContent = flag ? "Edit flag" : "Flag section";
  $("note").value = flag?.note ?? "";
  $("remove").hidden = !flag;
  document
    .querySelectorAll("fieldset input")
    .forEach((el) => (el.checked = flag?.issues.includes(el.value) ?? false));
  $("review").showModal();
}
// Play both sides of the cut without moving the main transport or its loop.
function stopPreview() {
  const preview = state().preview;
  if (!preview) return;
  const { source, button } = preview;
  source.onended = null;
  source.stop();
  source.disconnect();
  button.setAttribute("aria-pressed", "false");
  button.querySelector("use").setAttribute("href", "#play");
  set({ preview: null });
}
for (const edge of ["start", "end"]) {
  const button = $(edge + "Preview");
  button.onclick = () => {
    const active = state().preview?.button === button;
    stopPreview();
    if (active) return;
    const { buffer, data } = state();
    const t = data[review.model][review.index][edge];
    const from = Math.max(0, t - 2.5);
    audio.resume();
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    source.onended = stopPreview;
    button.setAttribute("aria-pressed", "true");
    button.querySelector("use").setAttribute("href", "#pause");
    set({ preview: { source, button } });
    source.start(0, from, Math.min(buffer.duration, t + 2.5) - from);
  };
}
$("review").onclose = stopPreview;

async function save(remove) {
  const issues = [...document.querySelectorAll("fieldset input:checked")].map((el) => el.value);
  if (!remove && !issues.length) {
    $("problem").textContent = "Choose what sounds wrong.";
    return;
  }
  $("saveFlag").disabled = $("remove").disabled = true;
  try {
    const data = await request(
      "/review",
      JSON.stringify({ ...review, issues, remove, note: $("note").value }),
    );
    if (data.id === state().data.id) {
      set({ data });
      update();
    }
    $("review").close();
  } catch (error) {
    $("problem").textContent = error.message;
  } finally {
    $("saveFlag").disabled = $("remove").disabled = false;
  }
}
$("feedback").onsubmit = (e) => {
  e.preventDefault();
  save(false);
};
$("remove").onclick = () => save(true);
$("cancel").onclick = () => $("review").close();
$("export").onclick = () => {
  const { data } = state();
  const title = $("title").textContent;
  const json = JSON.stringify({ title, ...data }, null, 2);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  a.download = title + " - section flags.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
$("toggle").onclick = () => (state().source ? pause() : start());
$("loop").onclick = () => {
  const playing = !!state().source;
  pause();
  set({ loop: !state().loop, clip: true, anchor: position() });
  if (playing || state().loop) start();
  else update();
};
$("prev").onclick = () => choose(state().side, state().index - 1);
$("next").onclick = () => choose(state().side, state().index + 1);
for (const button of document.querySelectorAll("[data-side]")) {
  button.setAttribute("aria-label", "Compare " + names[button.dataset.side]);
  button.onclick = () => compare(button.dataset.side);
}
$("wave").onclick = (e) => {
  if (state().buffer) {
    const rect = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - rect.left) / rect.width) * state().buffer.duration);
  }
};
$("wave").onkeydown = (e) => {
  if (!state().buffer) return;
  const times = {
    ArrowRight: position() + 2,
    ArrowLeft: position() - 2,
    Home: 0,
    End: state().buffer.duration,
  };
  if (Object.hasOwn(times, e.key)) {
    e.preventDefault();
    seek(times[e.key]);
  }
};
document.onkeydown = (e) => {
  if (
    e.altKey ||
    e.metaKey ||
    e.ctrlKey ||
    state().busy ||
    !state().data ||
    $("review").open ||
    e.target instanceof HTMLInputElement
  )
    return;
  const shortcuts = {
    " ": "toggle",
    a: "a",
    b: "b",
    l: "loop",
    j: "prev",
    k: "next",
    f: "flag-" + state().side + "-" + state().index,
  };
  const id = shortcuts[e.key.toLowerCase()];
  if (!id) return;
  e.preventDefault();
  if (e.repeat) return;
  if (id === "a" || id === "b") compare(id === "a" ? "new" : "v6");
  else $(id).click();
};
$("choose").onclick = () => $("file").click();
$("file").onchange = (e) => {
  const file = e.target.files[0];
  if (file) load(file);
  e.target.value = "";
};
$("pick").onclick = $("choose").onclick;
document.ondragover = (e) => {
  e.preventDefault();
  if (!state().busy && !$("review").open && e.dataTransfer.types.includes("Files"))
    $("drop").hidden = false;
};
document.ondragleave = (e) => {
  if (!e.relatedTarget) $("drop").hidden = true;
};
document.ondrop = (e) => {
  e.preventDefault();
  $("drop").hidden = true;
  if (!$("review").open && e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
};
