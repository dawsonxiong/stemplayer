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
