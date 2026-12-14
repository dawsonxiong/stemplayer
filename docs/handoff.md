# Handoff: performance work (2026-10-08 to 2026-10-12)

## Where things stand
Everything below is merged into `main` and deployed by CI.
- **First pass** (#6, #7, #8): stemsep on an A10, job records in R2, stems stored 6 dB down.
- **Second pass** (#10–#17): measured against the old stack in real browsers, then:
  - the GPU is pinned to the US;
  - uploads start when a song is picked;
  - links download on Google Cloud;
  - songs play while they separate (live playback), which is on in production.
- **Third pass** (#18–#23): YouTube refusals and the processing steps.
  - Pasting a YouTube link warms the downloaders in other regions.
  - A weekly workflow proposes yt-dlp bumps.
  - A residential proxy sits between the regions and Apify. It's out of data and won't be topped up for now; see "Open".
  - The processing steps show measured times; the GPU start is ~5 s, not "up to 30 s".
- **Fifth pass** (2026-12, this branch; stemsep `dawson/stemsep-v2`): a Cleaner vocals mode (RoFormer), parallel MP3 encoding, soxr. See "Fifth pass" below.
- **Real users, 2026-10-12:** 4 link splits, 2 with live playback. One video (`UGTHKx15WXA`) was refused and a stand-in region got it in 5.2 s, with no Apify. No crashes and no live-playback errors.

Other places:
- **stemsep** (`dawsonxiong/stemsep`): the separation engine and every benchmark. It's vendored at `modal/stemsep/`; change it there and run its `scripts/vendor.sh ../stemplayer/modal/stemsep`. Never edit the vendored copy. Its README's "Fourth pass" covers the browser measurements behind this pass.
- **Plans:** `docs/plans/progressive-playback.md` is the live playback plan and its phase-0 probe results. Phase 5 is still open.
- **Leftover branches:** every other branch on GitHub belongs to a merged PR, and those are safe to delete.
  - `dawson/fetch-on-cpu` on GitHub: a dropped experiment, safe to delete.
  - `claude/wonderwall-upload-loading-94tnwo` on GitHub: from another session, not this work.
  - `dawson/transport-buttons`, local only: the owner's quieter transport buttons, not reviewed or pushed. Smaller icon buttons (2.5 → 2.25 rem), no outline at rest with a soft fill on hover, and a tighter transport bar.
- **No test infrastructure is running.** The bench Workers, their KV namespaces and Modal apps, and the live-playback probe were all deleted. "Measuring" below says how to bring a bench back.

## What a split takes now
Split → all four stems playable in the browser. Medians unless noted; all from Toronto.

| | Old stack (387164c) | Now |
|---|---|---|
| Warm upload, 4 min MP3 | 60.6 s | 7.6 s production (n=2), 6.4 s on a pinned bench |
| Cold upload | 59.9 s | 9.3 s |
| First sound, with live playback | n/a | 1.5 s warm in Chromium (5.9 s without it) |
| YouTube link that YouTube refused | 47.6–60.8 s, via Apify | 9.4–21.1 s, via another region |

- **Old stack:** most of its ~60 s was KV caching the job status for a minute.
- **Live playback:**
  - The agent's runs gave a median of 1.49 s (1.36–1.59) against 5.94 s.
  - After rebasing onto #14 it was 2.9 s against 9.2 s, on a colder, differently placed bench.
  - On production right after turning it on: 6.8 s to sound, files ready at 11.4 s, with the GPU still cold from the deploy.

**Uploads are now bound by the person's uplink.** Simulated conditions, 3 splits each, 10 MB MP3 unless noted (`stemsep/results/browser/matrix.jsonl`):

| Condition | Upload done | Playable |
|---|---|---|
| Fast connection | before Split | 6.4–6.9 s |
| Home 50/20 Mbps | 2.8 s | 9.4 s |
| Same, Split 5 s after picking | before Split | 6.7 s |
| 4G 20/8 Mbps, or a phone with a 4× slower CPU | 8.8–8.9 s | 15.4–15.6 s |
| Slow home 25/5 Mbps | 15.0 s | 21.9 s |
| Poor mobile 5/1.5 Mbps (5.9 MB) | 30.2 s | 37.0 s |
| Home, 45 MB WAV | 17.4 s | 24.5 s |

- Once the upload is in, the rest takes ~6.5 s whatever the latency, CPU or browser.
- These runs predate live playback. With it, sound comes ~4 s sooner, but never before the upload is done.

## Second pass, PR by PR
- **#10 `region="us"`, upload on pick, snapshots after deploy.**
  - **GPU placement:** left to choose, Modal put the A10 in Frankfurt, far from the bucket and the webhook. Warm splits went from 10.4 s to 8.4 s once pinned (+15% per GPU-second, ~0.03¢ a song).
  - **Upload on pick:** the R2 upload starts when a file is picked (`uploadPicked` in `app/lib/api.ts`), and replacing or removing the file aborts it. At 20 Mbps up with Split pressed 2 s after the pick: 10.9 s → 8.8 s.
  - **Snapshots after deploy:** a deploy discards the GPU's memory snapshots, and Modal keeps one per kind of machine. The first split after a deploy had waited 18 s. The deploy workflow now warms 6 containers at once (`warm(hold=20)`, ~20¢). That covers most of the snapshots, not all.
- **#11 links on Google Cloud.**
  - **Why:** Modal's A10s run on Oracle, where YouTube asks most containers to sign in, and every refusal went to Apify (44–168 s, 5–8.5¢ a song, account capped at $5 a month). Links now download in `fetch_link`, a 1-CPU function on `cloud="gcp"`, `region="us-central"`.
  - **SoundCloud:** one-file formats come first (`bestaudio[protocol^=http]`), and HLS fragments download 8 at a time. Downloads went from 0.9–8.4 s (one took 22 s) to 0.07–1.1 s.
  - **Streaming decode:** link audio that libsndfile can't read (Opus, AAC/m4a) is stream-decoded through ffmpeg (`_ffmpeg_blocks`), bit-identical to `decode`.
- **#12 logs why a song falls back to decoding whole** (`not_streamable` in the job log). One Apify `.m4a` did this once in production. Fragmented and plain m4a stream fine locally, so check those logs if it happens again.
- **#13 (layout):** the device stays centred once a song's title appears.
- **#14 retries refused YouTube downloads in other regions.**
  - **Why:** refusals follow the IP address, and containers in one region often share one. us-central refused two videos on 2 of 3 containers, while us-east and eu-west let 3 of 3 through.
  - **How:** when `fetch_link` is refused, `fetch_link_east`, `_west` and `_eu` try at once. Only an actual download wins, not another error. A refused container takes no more songs (`stop_fetching_inputs`).
  - **403s:** a YouTube 403 on the audio itself also counts as a refusal.
  - **Apify** only runs if every region is refused.
- **#15 (Safari):** the vignette only shows on wide screens. It darkened the page against Safari's bars on iPhone, which showed as a line (checked in the iOS simulator).
- **#16 live playback**, phases 1–4 of the plan; **#17 turns it on.**
  - **Modal → relay:** the GPU job streams each stem's MP3 frames over a WebSocket (`_Live` in `modal/app.py`) to `LiveRelay`, one Durable Object per task (`worker/live-relay.ts`, routed by `worker/index.ts`).
  - **Relay → browser:** the browser reads them as one streaming GET, interleaved by audio time (`app/lib/audio/live.ts`), and decodes them with `mpg123-decoder` in a worker (`live-decoder.worker.ts`). One AudioWorklet plays all four stems in step (`live-processor.ts`).
  - **At "ready":** a stem that streamed whole is already its file, and one cut short is filled from R2 with a Range GET. A rescaled stem is spliced from its new encoding at the current frame. If anything fails, playback switches to the media elements at the same spot (`completeLive` and `handOver` in `engine.ts`).
  - **Checked on the bench:**
    - a real iPhone (iOS 26.6), including silent mode and a locked screen;
    - a loud song whose drums had to be re-encoded mid-song;
    - no AudioWorklet, as on old browsers, which falls back to today's player;
    - a job failing after playback started: it stops and shows the error.
  - **Firefox is untested.** Playwright's Firefox can't start its content processes on this Mac.
  - **To switch it off:** `LIVE_PLAYBACK: "off"` in `wrangler.jsonc` turns it off for everyone, and `?live=0` for one browser.

## First pass (#6–#8)
**stemsep**, the engine:
- `model.py` splits `HTDemucs.forward` into fp32 `pre` (STFT, normalisation), `Core` and fp32 `post` (mask, iSTFT), so only `Core` changes per backend.
- `engine.py` batches chunks 8 to a pass under fp16 autocast with 10% overlap, cross-faded with demucs's window.
  - `sink=` streams finished stretches, and `first_batch=2` gets the first one out sooner.
  - `separate_stream` separates while the song is still decoding.
- `audio.py`:
  - `decode` and `decode_blocks` (libsndfile, ffmpeg fallback);
  - `StreamingMP3`, which encodes with LAME q5 at 192 kbps as stems come off the GPU, with `gain=`, `gains`, `rescaled` and the `on_data` hook that live playback uses.
- Quality: within 0.02 dB SDR of demucs on 12 MUSDB18-HQ songs.

**stemplayer:**
- **Modal:** A10 with 4 CPUs and 8 GiB, `scaledown_window=60` and a CPU memory snapshot. A background warm-up runs after restore. Stems are stored at `STEM_GAIN = 0.5` and each reports its actual gain.
- **Worker:**
  - job records moved from KV to R2 (`stems/<taskId>/job.json`, ETag-conditional writes), because KV's per-location cache delayed status 7–50 s;
  - `/api/status/<id>?since=` long-polls R2;
  - `/api/wake` and `/api/warm` start the Modal API and a GPU early.
- **Browser:** `AudioEngine` plays each stem at 1 / its gain, through a limiter that only acts above 0 dBFS.
- **Results:**
  - a warm job went from 18.4 s to 5–6 s, and separating alone from 5.47 s to 1.88 s;
  - "ready" reached the browser ~0.25 s after the job finished, instead of 7–50 s;
  - ~0.15–0.30¢ a song.
- **Tried and dropped** (details in stemsep `results/deployed.md`):
  - `torch.compile`, ONNX/TensorRT, GPU memory snapshots, VBR and custom LAME builds;
  - R2 client tweaks, multipart stem uploads, link downloads on a CPU container (in Oracle's cloud, which YouTube refused);
  - T4s, which cold-start in 17.5 s.

## Tried and dropped (second pass)
- **Retrying in the same region:** a fresh container in us-central often lands on the same refused IP. Two videos were refused 4 of 4 times.
- **Preconnecting to the stem host:** stems take ~0.2 s to load after "ready".
- **A Media Source Extensions player:** on iPhone (and Playwright's WebKit), MSE audio passed through `createMediaElementSource` reaches Web Audio as silence.
- **A chunked POST from Modal to the relay:** Cloudflare's edge buffers the whole request body before the Worker runs. WebSocket ingest streams, at ~50 ms from Modal to the browser.
- **One warm-up call after a deploy:** it only takes the snapshot for one kind of machine.

## Fifth pass (2026-12)
Two ways to split now: the default, htdemucs alone, and **Cleaner vocals**, a checkbox under the song field that takes the vocals from a Mel-Band RoFormer and the drums and bass from htdemucs on the rest. Both got the parallel MP3 encoding and soxr.

Measured on an A10, warm, 245 s song (stemsep `bench/job.py`, `results/p7/`, README "Fifth pass"); vocal SDR is the median on 12 MUSDB18-HQ songs:

| | whole job | first MP3 bytes | vocals SDR |
|---|--:|--:|--:|
| before: htdemucs, one LAME per stem | 3.55 s | 0.30 s | 9.48 dB |
| default now: htdemucs, `ParallelMP3` | 2.86 s | 0.28 s | 9.48 dB |
| Cleaner vocals: RoFormer + htdemucs, `ParallelMP3` | 6.97 s | 0.94 s | **12.89 dB** |

On staging, on 2026-12-12, this branch and `main` ran as two staging apps side by side, with a 3:33 YouTube song:

| | `main` | default | Cleaner vocals |
|---|--:|--:|--:|
| separate + encode, warm | 3.47–3.49 s | 2.45–2.47 s | 6.02–6.04 s |
| first MP3 bytes after separating starts, warm | 0.61–0.64 s | 0.48–0.51 s | 1.06–1.09 s |
| cold start (`warm()`), fastest of 4 | 2.35 s | 2.59 s | – |

- **Cold starts** vary from 2 s to over 30 s in both apps, depending on Modal's capacity, and four of each can't tell them apart.
  - The first try kept the RoFormer's weights in the memory snapshot. Its fastest restores were 2.2–3.3 s, against 1.5–1.7 s for `main`, so the weights now load on first use instead.
  - Loading them takes 2.0–2.3 s, or 3.0 s with the warm-up.
  - A pick with the box ticked starts that load (`/api/warm?model=roformer`), and a link's download hides it. No song in these runs waited for it.
- **The cleaner mode's other stems** improved too, by median SDR: other 6.44 → 7.19, drums 7.70 → 8.10, bass 9.02 → 9.26. It passed the gate set for a default, at most 5 s more per job and first audio within 1.5 s, but stays opt-in.
- **Cost:** the cleaner mode costs ~0.14¢ more GPU time per song, and the image is 913 MB bigger.
- **Cache keys:** each mode has its own output version: `htdemucs-mp3-192`, unchanged, and `mbr-htdemucs-mp3-192`. Songs split before stay cached for the default, and a song cached in one mode is split again when asked for in the other.
- **`ParallelMP3`.**
  - Each stem is encoded in segments on 8 threads, then spliced at LAME's bit reservoir.
  - The result is within ±0.01 dB of one encode.
  - The encoder delay is unchanged (1105), so neither the job record nor the live HEADER changed.
- **soxr.**
  - `decode` and `_ffmpeg_blocks` decode at the file's own rate and resample with soxr HQ.
  - `decode_blocks` now streams 48 kHz and mono files instead of decoding them whole, bit-identical to `decode`.
- **`GrowingFile`** in stemsep. `decode_blocks` can read it while it's still being written, for separating during an upload. stemplayer doesn't use it yet.
- **Tried and dropped: `torch.compile` with Inductor's mega-cache in a Volume.**
  - Warm, it was 0.85 s faster.
  - Every cold container still spent 67–138 s autotuning in its first call. AOTInductor is the next thing to try.

### Fifth pass follow-up (2026-12-12)

The older brief was from before #53. Re-ran the current app (5f7243e) and
stemsep (3cf6fc4) on staging. [Raw runs and scripts in stemsep #2](https://github.com/dawsonxiong/stemsep/tree/e0ee7d5/results/audit).
No new production changes. Medians on the 245 s MP3 for speed and 12 full
MUSDB18-HQ songs for quality. Hardware and model both changed in this comparison.

| target | A10 default | H100 Cleaner vocals | goal |
|---|---:|---:|---:|
| overall SDR | 8.44 dB | 9.76 (+1.21 paired) | +1.50 |
| vocal SDR | 9.48 dB | 12.89 (+3.33 paired) | +2.00 |
| warm R2 → R2 | 3.84 s | 2.99 s | <2 s, <4 if heavier |
| first sound in Chromium | 2.17 s | 1.98 s | <1 s |
| files ready in Chromium | 5.73 s | 5.06 s | <3 s |
| cold, after scale-down | 3.66 s | 7.78 s | <3 s |
| first after deploy | 18.32 s | insufficient runs | <3 s |
| warm job plus 60 s idle | 2.64¢ | 9.48¢ | ≤2.64¢ |

- Whole-song Demucs still scores 8.54 dB. The streaming chunk grid and
  normalization differ. Pair against the streamed default.
- Cleaner vocals on A10 took 8.08 s R2 to R2. The H100 passed the 4 s
  ceiling for that mode but would have to idle only 12.86 s to match the
  default budget, before any extra cold starts. Keep A10.
- Chrome from Split after upload, five warm default and six warm Cleaner
  splits. Short-lived presigned URLs issued in advance on a private bench.
  One Cleaner split still took the old container's time after deploy and
  another waited for model warm-up. Both excluded, both in the raw rows.
  Even on H100 the first live data took 1.75 s. Time dispatch and the relay
  separately before changing the GPU.
- SubRoformer gained +2.13 dB overall and +3.73 on vocals on MUSDB.
  On AlbumDB, +1.88 and +4.08, but more drum bleed into vocals. At 33.59 s
  before encoding, with training overlap and weight rights unresolved, it
  stays research-only. The fine-tuned Demucs hybrid buffered the whole song.
- One AOTInductor package load took 13.72 s. Overlapping an R2 GET with
  decoding and giving the first chunk more lookahead got all four stems'
  first bytes in 0.29 s against 0.56 in isolation. Still needs the duration
  guard, fallback and browser test. No vendored changes.

## Sixth pass (2026-12-13)

**Keep HTDemucs as default.** Cleaner vocals on this branch runs the
four-output perceptual SubRoformer with the continuous bleed filter.
The filter reduces quiet estimates relative to the mix over 100 ms
windows and interpolates the gain across blocks. No directional pair
regressed by median on either set. The previous Kim hybrid still works
for old clients and jobs. Production is unchanged.

The player sends `subroformer` on pick, upload or link, and Split. Its
cache version `sub-perceptual-o10-filter-v1-mp3-192` separates both hash
and link lookups from unfiltered results. Deploy Modal before the Worker
if adopted. The H100 runs one 2 s window first and then batches of eight
at 10% overlap. The first filtered comparison favoured eight (7.48 s)
over sixteen (7.73 s). Pooling the two batch-eight rounds gives 7.70 s.
The sink returns stereo 44.1 kHz blocks to the usual encoders, gain
handling, clip guard and live relay. The first MP3 segment is 0.8 s.
The pool can sleep after 20 s, before another prewarm is allowed.

### What someone waits for

Five warm splits per browser on the 244.9 s upload. Times in seconds
from Split are medians with ranges. The file was already in R2. The
first split per browser is excluded. These trials use the filtered
model and its new cache key.

| Browser | First sound | All four files ready | Ready within 10 s |
|---|---:|---:|---:|
| Chromium | 2.064 (1.761–2.625) | 8.619 (8.423–8.947) | 5/5 |
| WebKit | 2.089 (1.823–2.152) | 8.276 (7.889–9.086) | 5/5 |

The audit's default Chromium medians were 2.169 s to sound and 5.732 s
to ready. First sound varies around the 2 s target. The first Chromium
split after deployment took 23.288 s to sound and 30.628 s to ready.

- Five warm R2 jobs took **7.953 s** median (7.599–11.954). The slowest
  included a 5.031 s upload. Storage latency can push a split past 10 s.
  The seven-second GPU job cutoff has been dropped.
- Estimated warm cost through analysis plus 20 s idle was **4.34¢**
  (4.33–4.64¢), below 5¢ in all five jobs. A minute idle would cost
  10.14¢. This excludes cold starts, unused prewarms and network charges.
  One RPC after verifying zero tasks took **10.463 s** through startup.
- In the earlier filtered runs the slowest cumulative prefix at a sink
  callback was 11.04× real time. The longest gap was 358 ms. Seeking
  straight to 80% buffered for 2.578 s in Chromium and 4.641 s in WebKit
  (one each). The confirmation runs measured uninterrupted playback.

### Which estimates held up

Paired median SDR change in dB against streamed HTDemucs, in order
**overall / vocals / drums / bass / other**. Twelve full MUSDB18-HQ
songs and ten AlbumDB songs. A grid shift moves scores by about ±0.02 dB.
Worse pairs count positive median leakage changes on each set. AlbumDB
corroborates the direction on one artist. Private training lists leave
overlap unresolved. SubRoformer's authors list 500 internal tracks and
the checkpoint lacks explicit weight terms.

A10 unless marked. BS is BS-RoFormer, mel is the ViperX Mel-Band vocal
checkpoint, scnet is SCNet XL, mdx is MDX23C and ft is htdemucs_ft.
Sub uses batch 8 at 10% unless marked (audit 50% used batch 2).
A10 scores carry over to the same recipe on other cards. R2 marks whole
jobs. Other times cover separation, with ~ for summed serial estimates
from cached blends. Costs include 60 s idle except H100 R2 at 20 s.
Dashes mean unmeasured.

| Candidate | MUSDB | AlbumDB | Worse pairs M/A | Separate (s) | Cost (¢) |
|---|---|---|---:|---:|---:|
| HTDemucs | 0 / 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 / 0 | 0/12, 0/12 | 3.84 R2 | 2.64 R2 |
| Kim hybrid | +1.21 / +3.33 / +0.35 / +0.12 / +0.83 | +1.32 / +2.99 / +0.49 / +0.16 / +1.24 | 2/12, 3/12 | 8.08 R2 | 2.80 R2 |
| Sub 50% | +2.13 / +3.73 / +1.67 / +0.51 / +2.36 | +1.88 / +4.08 / +0.98 / +0.23 / +2.33 | 1/12, 2/12 | 33.59 | 3.72 |
| scnet | +1.74 / +2.50 / +1.61 / +0.46 / +1.62 | +1.33 / +3.01 / +1.46 / -0.07 / +0.98 | 9/12, 10/12 | 10.24 | 2.79 |
| bs | +1.46 / +2.67 / +1.68 / -0.02 / +1.35 | +0.57 / +1.07 / +1.51 / -0.83 / +0.34 | 0/12, 2/12 | 9.85 | 2.77 |
| mel | – / +1.93 / – / – / – | – / +2.00 / – / – / – | 0/3, 1/3 | 14.66 | 2.96 |
| mdx | -0.63 / +0.89 / -0.98 / -2.30 / -0.09 | -1.90 / -0.02 / -2.49 / -3.58 / -1.60 | 12/12, 12/12 | 4.04 | 2.54 |
| sub | +1.98 / +3.47 / +1.53 / +0.32 / +2.16 | +1.82 / +4.01 / +0.86 / +0.09 / +2.30 | 1/12, 3/12 | 18.43 | 3.11 |
| scnet+bs | +2.11 / +3.00 / +2.02 / +1.06 / +2.02 | +1.37 / +2.66 / +1.94 / +0.10 / +1.14 | 7/12, 8/12 | ~20.09 | ~3.18 |
| scnet+mel | +1.77 / +2.81 / +1.61 / +0.46 / +1.62 | +1.52 / +3.09 / +1.46 / -0.07 / +1.22 | 8/12, 10/12 | ~24.90 | ~3.37 |
| scnet+mdx | +1.14 / +2.31 / +0.81 / -0.29 / +1.18 | +0.30 / +2.11 / -0.06 / -1.31 / +0.46 | 12/12, 11/12 | ~14.29 | ~2.95 |
| scnet+sub | +2.37 / +3.76 / +2.14 / +0.96 / +2.52 | +2.31 / +4.16 / +1.66 / +0.51 / +2.25 | 7/12, 7/12 | ~28.67 | ~3.52 |
| bs+mel | +1.57 / +2.78 / +1.68 / -0.02 / +1.31 | +0.87 / +2.48 / +1.51 / -0.83 / +0.69 | 1/12, 4/12 | ~24.51 | ~3.36 |
| bs+mdx | +0.96 / +2.29 / +0.86 / -0.38 / +1.16 | -0.08 / +1.02 / +0.12 / -1.57 / -0.01 | 12/12, 12/12 | ~13.89 | ~2.93 |
| bs+sub | +2.31 / +3.66 / +2.19 / +0.98 / +2.35 | +1.86 / +3.21 / +1.69 / +0.18 / +1.90 | 0/12, 3/12 | ~28.28 | ~3.51 |
| mel+mdx | -0.28 / +2.10 / -0.98 / -2.30 / +0.10 | -1.50 / +1.86 / -2.49 / -3.58 / -0.77 | 12/12, 12/12 | ~18.70 | ~3.13 |
| mel+sub | +1.83 / +3.60 / +1.53 / +0.32 / +1.94 | +1.67 / +3.74 / +0.86 / +0.09 / +1.96 | 4/12, 5/12 | ~33.09 | ~3.70 |
| mdx+sub | +1.26 / +2.86 / +0.97 / -0.18 / +1.59 | +0.59 / +2.44 / -0.20 / -1.25 / +1.00 | 11/12, 12/12 | ~22.47 | ~3.28 |
| sub-A10-b8-o25 | +2.07 / +3.65 / +1.62 / +0.34 / +2.28 | +1.80 / +3.97 / +0.89 / +0.18 / +2.28 | 1/12, 1/12 | 22.20 | 3.26 |
| ft | +0.25 / +0.32 / +0.24 / +0.27 / +0.18 | +0.23 / +0.23 / +0.24 / +0.30 / +0.19 | 2/12, 5/12 | 9.00 | 2.74 |
| picks | +2.35 / +3.65 / +2.24 / +1.06 / +2.63 | +2.05 / +3.97 / +1.67 / +0.10 / +2.48 | 4/12, 3/12 | ~42.28 | ~4.06 |
| three | +2.54 / +3.89 / +2.29 / +1.31 / +2.64 | +2.28 / +4.16 / +1.87 / +0.49 / +2.24 | 5/12, 3/12 | ~42.28 | ~4.06 |
| soft | +2.53 / +3.89 / +2.30 / +1.27 / +2.64 | +2.28 / +4.16 / +1.86 / +0.48 / +2.23 | 0/12, 0/12 | ~42.28 | ~4.06 |
| soft-single | +1.99 / +3.47 / +1.55 / +0.32 / +2.16 | +1.84 / +4.02 / +0.87 / +0.10 / +2.31 | 0/12, 0/12 | ~18.43 | ~3.11 |
| Sub H100 unfiltered | +1.98 / +3.47 / +1.53 / +0.32 / +2.16 | +1.82 / +4.01 / +0.86 / +0.09 / +2.30 | 1/12, 3/12 | 6.68 R2 | 4.19 R2 |
| sub-L40S-b8-o10 | +1.98 / +3.47 / +1.53 / +0.32 / +2.16 | +1.82 / +4.01 / +0.86 / +0.09 / +2.30 | 1/12, 3/12 | 11.76 | 5.14 |
| stream-filter b8 initial | +1.99 / +3.48 / +1.55 / +0.32 / +2.16 | +1.83 / +4.02 / +0.87 / +0.09 / +2.31 | 0/12, 0/12 | 7.48 R2 | 4.35 R2 |
| **Cleaner · H100 stream-filter b8** | +1.99 / +3.48 / +1.55 / +0.32 / +2.16 | +1.83 / +4.02 / +0.87 / +0.09 / +2.31 | 0/12, 0/12 | 7.95 R2 | 4.34 R2 |
| stream-filter b16 timing | — | — | —, — | 7.73 R2 | 4.30 R2 |
| SCNet + Sub H100 concurrent | +2.37 / +3.76 / +2.14 / +0.96 / +2.52 | +2.31 / +4.16 / +1.66 / +0.51 / +2.25 | 7/12, 7/12 | 8.14 | 9.89 |
| FP8 H100 timing | — | — | —, — | 6.36 | 9.63 |

- Cleaner improves every stem on both sets. It misses +2.5 overall by
  0.51 and 0.67 dB and +4 vocals by 0.52 on MUSDB. AlbumDB vocals clear
  it by 0.02, about the noise floor. Unfiltered Sub increased bleed on
  one pair on MUSDB and three on AlbumDB. Filtering removed those median
  regressions without a clear SDR penalty.
- The filtered three-model blend (soft) beats the audit Sub on overall
  SDR on both sets. It misses vocals on MUSDB by 0.11 dB and overall
  on AlbumDB by 0.22. Even the two-model SCNet/Sub blend took 8.14 s
  concurrently on H100 before encoding and increased bleed. SCNet and
  BS lost bass on AlbumDB, MDX regressed overall, and neither FT nor
  ViperX matched the existing hybrid's vocal gain.
- Going from 50% to 25% to 10% brought A10 separation from 33.59 to
  22.20 to 18.43 s with the changed batching and windowing. At 10%,
  A10, L40S and H100 cost 1.53, 2.28 and 3.61¢ for separation plus
  20 idle seconds. Only H100 left room for encoding and storage inside
  10 s. Keep fp16 eager attention. CUDA graph capture moved separation
  plus encode from 6.105 to 5.918 s with filtering. FP8 took 6.36 s against 5.58 s
  for fp16 in the concurrency harness. No further compiler build or
  training ran.

**Next** measure the dispatch and upload tails and prioritize the
window at a seek. The [student plan](https://github.com/dawsonxiong/stemsep/blob/dawson/sixth-models/docs/sixth-student.md) budgets
$116.61. It targets lower inference cost with no promise of reaching
the quality bar.

**Modal spend** was $7.00 by the conservative runtime meter,
including AlbumDB preparation and $1.14 of the $1.86 rerun reserve.
The latter includes two failed setup attempts. The lagging billing
snapshot showed $4.63. Even with the additional $1 contingency this
stays below the $10 stop. All staging apps stopped.
[Methods, listening notes and raw files](https://github.com/dawsonxiong/stemsep/blob/dawson/sixth-models/results/sixth/README.md)
and [checkpoint manifest](https://github.com/dawsonxiong/stemsep/blob/dawson/sixth-models/bench/checkpoints.json).

## Open
- **Uploads on slow connections:** the biggest remaining wait (see the table). Options: start separating while the file uploads (chunked presigned PUTs that the job reads as they land), or shrink WAV and FLAC in the browser before sending.
- **Loud songs:** a stem that clips in its first stretch stops streaming, so the song gets no early start and plays from the files. Phase 5 of the plan (`StreamingMP3(stream_through_rescale=True)` in stemsep) fixes that.
- **Rescaled-stem splice:** it downloads the whole stem rather than a Range from the current frame. Rare, and only costs bandwidth.
- **Apify's cap:** $5 a month is ~60–80 refused songs. With the region stand-ins it should rarely run; check `modal app logs stem-demucs` for refusals.
- **YouTube refusals, researched 2026-10-11:**
  - **Per address, all or nothing:** on 24 Google Cloud containers, a refused IP was refused for all 5 gated videos and an accepted one for none. us-central, us-west and eu-west let 12 of 12 through, us-east 2 of 4, Tokyo and Singapore 0 of 8.
  - **What doesn't help:** the newest yt-dlp made no difference, Modal containers have no IPv6, and PO tokens no longer get past the check according to their maintainers.
  - **What's done:** the stand-ins are now warmed when a YouTube link is pasted (2.5 s instead of 6 s), and a weekly workflow proposes yt-dlp bumps. It opens an issue instead of a PR until the repo allows Actions to create PRs.
  - **Residential proxy** (#19–#23): IPFoxy's rotating residential pool, $1.99/GB, in the Modal secret `stemplayer-proxy` (`PROXY_URL`). It's the step between the region stand-ins and Apify (`fetch_link_proxy`).
    - **Out of data now, and the owner isn't topping it up for now.** The 200 MB trial went on testing. IPFoxy answers 407 when there's no data.
    - **Working as intended without it:** the proxy step sees the 407 and gives up at ~2 s, and the song goes on to Apify. Staging, with every region refused: proxy unusable at 1.9 s, Apify had the song at 98.8 s.
    - **To turn it off entirely:** set `PROXY_URL` empty (0.0 s). Don't delete the secret: a missing one fails the Modal deploy.
    - **To bring it back:** buy data on the same IPFoxy account; nothing else changes. Prefer `gate-us.ipfoxy.io` (~5 s a song) over `gate-sg` (~15 s).
    - **How it races:**
      - two sticky sessions, each on a different home address, with a failed one replaced at once (5 at most);
      - a spare at 15 s if both are just slow, and 60 s at most;
      - losers stop as soon as one has the audio;
      - a song-level error (too long, live, age-restricted) ends it at once.
    - **Measured through `gate-us`:**
      - 6 of 8 sessions downloaded a refused video in 4.2–6.5 s; one address was refused, one errored, and one took 254 s.
      - In production, about half the addresses were refused.
      - Each session costs its audio plus ~200 KB, and a refused one ~200 KB, so ~5–7 MB a refused song (~1¢).
    - **Never log the proxy URL:** it holds the password. yt-dlp is silenced through the proxy, and attempts log only `{"proxy_attempt", "outcome", "s"}`.
  - Raw rows are in stemsep `results/youtube-refusals.jsonl`.
- **Real-user timing:** none is collected. Everything here was measured from one Mac with simulated networks; Modal's job log (`timings`, `live_first_data`, `proxy_attempt`) is the only view of real use.
- **KV fallback, from 2026-10-22:** `getJob` and `updateJob` (`app/lib/jobs.server.ts`) still read KV for job records from before they moved to R2 on 2026-10-08. Those songs' stems expire 14 days after splitting, so after 10-22 the fallback is dead code and can go.
- **yt-dlp bumps arrive as issues,** not PRs, until "Allow GitHub Actions to create and approve pull requests" is turned on in the repo's Actions settings.

## Measuring
- **The harness is in stemsep's `bench/browser/`, not this repo:**
  - `run.mjs` and `matrix.sh` time splits under simulated conditions;
  - `live.mjs` measures live playback;
  - `refusal_probe.py` probes YouTube refusals by region.

  `stemsep/results/browser/README.md` explains them. Their bench URLs point at deleted Workers, so redeploy a bench first. In short:
  - pick a uniquely tagged copy of the song, so the stem cache never hits (`ffmpeg -c copy -metadata comment=<uuid>`);
  - throttle with CDP `Network.emulateNetworkConditions`;
  - count four `canplay` events on wrapped `Audio` elements, or for live playback, RMS on an analyser tapped off the limiter.
- **Bench copy of the app:**
  - Create a KV namespace, then patch a throwaway copy of `wrangler.jsonc`: `name`, the KV id, `MODAL_ENDPOINT` → `https://dawsonxiong--stem-demucs-<name>-separate-api.modal.run`, and `SEPARATIONS_PER_HOUR` → 1000.
  - Deploy Modal with `modal deploy --name stem-demucs-<name> modal/app.py`.
  - Copy the Worker secrets with `op run --no-masking --account my.1password.com --env-file=.env.op -- node -e '…print the three as JSON…' | wrangler secret bulk --name <worker>`. Without `--no-masking`, 1Password replaces the values with `<concealed by 1Password>`.
- **Safari:** the iOS Simulator (iPhone 17 Pro, iOS 26.3) runs real Safari; open URLs with `simctl`.

## Gotchas
- **Old containers after a Modal deploy.** For about a minute after a deploy, Modal keeps sending calls to containers still running the old code. A new argument must be optional on the receiving side, and only passed when it's needed. This caught `warm(hold=…)` and `fetch_link(url, youtube_id)`, and would have caught `separate(live=…)`.
- **macOS has no `timeout`:** use `perl -e 'alarm N; exec @ARGV' cmd`.
- **Wrangler:**
  - `kv` commands use local storage unless given `--remote`.
  - `wrangler delete <name>` takes the name as an argument, so run it outside the repo with `CLOUDFLARE_ACCOUNT_ID` set, or a slip deletes production.
- **Staging Modal:** `modal deploy --name stem-demucs-staging modal/app.py`, then `pnpm dev:staging` sends local jobs to it (it sets `MODAL_ENDPOINT`, which process.env can override because `wrangler.jsonc` declares secrets). It shares production's secrets and R2 bucket. Stop it afterwards with `modal app stop stem-demucs-staging`. Merging to `main` deploys production.
- **Local Worker runs:** `pnpm build`, a dummy `.dev.vars` in `dist/server/`, then `vite preview`.
- **Bench apps** (in stemsep): don't use `from __future__ import annotations` with `modal.parameter`. The shared `images` module has to be shipped with `add_local_python_source`.
