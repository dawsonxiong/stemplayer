# stemplayer

A browser replica of the Stem Player device. Upload a song, it's separated into 4 stems (vocals, drums, bass, other) by Demucs on a serverless GPU, and you mix them in real time by dragging LED sliders on a photorealistic circular device.

Read `PLAN.md` for the full build plan and component specs, and `docs/handoff.md` for the performance work: stemsep, R2 job records, stem gains, GPU prewarm, link downloads on Google Cloud, live playback, and how it was all measured.

Data flow: upload → R2 (presigned PUT) → `/api/separate` → Modal GPU (Demucs) → webhook → job record in R2 → client polls `/api/status` → `/api/stems` serves stem URLs → Web Audio API.

Live playback (behind flags, off by default) plays a song while it's still being separated. It races the flow above and never replaces it:

- The browser opens `GET /api/live/<taskId>` as it posts `/api/separate` with `live: true`. The Worker passes `live` to Modal only when the `LIVE_PLAYBACK` var is `"on"`, and answers `{ live }`.
- Modal's `_Live` (`modal/app.py`) opens a WebSocket to `{webhook origin}/api/live/<taskId>/ingest`, authed with `x-webhook-secret`, and sends each stem's MP3 in order as LAME makes it (`ParallelMP3(on_data=…)`), then `END` with the gains before the upload. It never blocks the encoders; if the relay can't be reached the job carries on and logs `timings.live_error`.
- `LiveRelay` (`worker/live-relay.ts`), a Durable Object per task, holds the frames in memory and streams them to each reader, interleaved by audio time; a reader resumes with `?from=<offsets>&epoch=<n>`. An alarm clears it 2 minutes after the stream ends.
- The framing is `app/lib/live-protocol.ts`: `u8 type | u8 stem | u32 value | u32 length | payload`, little-endian. Types: `HEADER`, `DATA` (value: byte offset), `STEM_END` (value: length), `END`, `RESET` (value: new epoch, when a song is separated again whole), `ABORT`, `KEEPALIVE`. `_Live` packs the same layout.
- In the browser, `LiveSession` (`app/lib/audio/live.ts`) reads the stream, `live-decoder.worker.ts` decodes it with `mpg123-decoder` and posts PCM to one AudioWorklet node (`live-processor.ts`) with an output per stem, through the same gain → analyser → bus → master → loudness → limiter graph. `AudioEngine.mode` is `"live"` then; seek, speed, loop and the recorder work in every mode.
- At "ready", `AudioEngine.completeLive` keeps playing: a stem that streamed whole is its file already; one cut short is filled from its R2 file with a Range GET; one that was rescaled, or whose file doesn't match what streamed, carries on from the file at the frame decoding had reached. If any of that fails, `handOver` loads the files at the same position.
- It's on: `LIVE_PLAYBACK: "on"` in `wrangler.jsonc` (server), and on by default in the browser where it's supported (`app/lib/audio/live-support.ts`). `?live=0` or `localStorage["stemplayer:live"] = "0"` turns it off in one browser; `LIVE_PLAYBACK: "off"` turns it off for everyone, and the browser then waits for the files as before.

Finished songs (cached, from history, or once live playback is off) play through the same worklet player, so the stems stay sample-locked and loops wrap to the sample. `AudioEngine.load` → `loadFiles` hands the stem URLs to the decoder worker, which fetches them itself into `StemBytes` (`app/lib/audio/stem-bytes.ts`): from the start, and with a Range GET from wherever a seek lands ahead of what has arrived, filling the gaps in afterwards. `AudioEngine.mode` is `"files"` then. Four `<audio>` elements (`loadStems`, mode `"media"`) are only the fallback: where `workletSupported()` is false, with `?worklet=0`, if the files don't start within 20 s, or if a fetch fails mid-song.

- The worklet player cuts LAME's encoder delay, 1105 samples (`ENCODER_DELAY` in `engine.ts`, `DEFAULT_ENCODER_DELAY` in the decoder; pinned by `modal/tests/test_encoder_delay.py`), so its time is the separated audio's time, which the beat grid will be measured in. `<audio>` elements play the delay, so `loadStems`'s seek, time and duration are offset by it.
- `AudioEngine.currentTime` is where the player reads, which seeking, pausing and speed changes carry on from. `heardTime` is that less the output latency (0.15–0.3 s on Bluetooth), from the worklet's recent reports: use it for anything shown or for marking a moment (the scrubber, loop points).

Loading the page wakes the Modal API (`/api/wake` → its `/health`), a small container that sleeps after 20 idle minutes and takes 3–6 s to start. Picking a song (choosing, dropping or pasting it, before Split) also asks Modal to start a GPU container (`/api/warm` → `app/lib/warm.server.ts` → the Modal API's `/warm`), so it boots while the person presses Split and the song uploads or is looked up. Modal starts at most one a minute however often it's asked.

Each song is also analysed: its beats and bars, key, loudness, sections, and an overview for the scrubber (`modal/analysis.py`, schema `app/lib/analysis-schema.ts`).

- In the GPU job, after the stems are encoded and beside their upload: beats from beat_this (MIT, checkpoint `final0` baked into the image and checked by sha256) on the GPU, smoothed between its 20 ms frames and cleaned up into bars of four; key from a whole-song chroma against Albrecht–Shanahan profiles (adapted from stemkit, see `THIRD_PARTY_NOTICES.md`; measured on `docs/research/analysis-set.md`); loudness by pyloudnorm, with the gain to -14 LUFS capped at a -1 dBFS peak; sections cut on bar lines by dynamic programming over per-bar features of the stems, the chorus being the loudest part whose harmony repeats (measured against the Harmonix Set's annotations in `docs/research/sections-set.md`). Times are the separated audio's, which is the worklet player's clock.
- It's written to `stems/<taskId>/analysis.json`. "ready" never waits for it: the report carries `analysis: "pending"` (or "ready" if it won the race), and an analysis-only webhook (`{ task_id, analysis }`, no `status`) follows.
- The browser (`app/hooks/useSongAnalysis.ts` → `app/lib/analysis.ts`) asks `POST /api/analyze/<taskId>` once a song is playable. It answers where analysis.json is; for a song from before there was any, it also has Modal's `analyze_job` (CPU) make one from the stored MP3s, with the job record as the lock. The browser polls the URL until it's there. A song whose analysis.json is an older `version` plays it, and `?upgrade=1` has Modal analyse it again (`analysisUpgradeAt` on the job is the lock; a failed upgrade keeps the old file and its "ready"); the browser swaps the new one in when it's written.
- Sections show as gaps in the scrubber (named on hover, double-click loops one) and in the Section row (previous, next, loop it); J and K jump between them, landing at the same point in the bar while playing (`app/lib/sections.ts`).
- Uses so far: BPM and bar.beat beside the time, the overview in the scrubber, every song at about the same loudness (always, `AudioEngine.setLoudnessGain`), and the grid:
  - Positions on it are in beats (`app/lib/beats.ts`), and run on past both ends at the nearest beat's length.
  - L (or the loop button) loops 4 beats from the beat just heard; the Loop row, `,` and `.` set ½ to 32 (`store.beatLoop`, `app/lib/loop.ts`). Shift+L, or L on a song with no grid, is the loop by hand.
  - A scrubber click while playing, and Shift+← →, land on a beat at the same point in it as now (`app/lib/seek.ts`), so the music keeps time.
- Don't use madmom's DBN or anything under `madmom/models/`: those weights are non-commercial.

Effects are per stem and set on the device, as on the real one: E (or the Effects switch) puts the grooves in effects mode, Q W R T Y U (or the picker) choose filter, echo, gate, crush, pump or reverb, and dragging a groove sets that stem's step of it. They play only in effects mode: turning it off silences them, and turning it on brings back the steps.

- The steps and what each sounds like are `app/lib/audio/dsp/steps.ts`; the DSP is plain classes in `app/lib/audio/dsp/stem-fx.ts`, run per stem inside the worklet player (`live-processor.ts`) after it undoes the stem's stored level. Every setting glides over ~10 ms, and at step 0 samples pass through untouched (Vitest checks both).
- Echo, gate and pump follow the song's beat grid (`AudioEngine.setGrid`, from the analysis), and 120 BPM until it arrives. Reverb is one `ConvolverNode` each stem sends to after its level.
- The `<audio>` fallback (`?worklet=0`) has only the reverb.
- LEDs: at 0 none light. A bipolar effect (filter, crush, pump) lights out from the middle of the four: up to two toward the rim in cyan above 0, toward the hub in magenta below. The others fill from the hub in cyan. The shader takes them as `uFx*` uniforms in `DeviceCanvas.tsx`.

Export (the footer's Export: Mix, Loop, Stems) renders the song as it's set to play, faster than real time, to 16-bit WAV (`app/lib/export/`). It decodes each stem as the player does (`mpg123-decoder`, the encoder delay cut), runs the same `StemFx` on it at the same beat positions, then the same graph in an `OfflineAudioContext`: volume, reverb send, speed, the pitch shifter (its latency cut), loudness gain and limiter, capped at -1 dBFS. A loop renders twice and keeps the second pass, so its echoes and reverb wrap round. Stems leave out the volumes and the limiter, and are scaled together if one would peak past -1 dBFS, so they still add up; they go in a stored ZIP (`zip.ts`). The real-time recorder (Record, `.webm`) stays.

Pitch: the Key row (or - and =) transposes the song −6 to +6 semitones and shows where it takes the analysed key (`A maj → B♭ maj · 11B → 6B`). Keep pitch holds the pitch when the speed changes. Tapping the key picks the song's key by hand, kept per song in localStorage (`stemplayer:key:<taskId>`).

- The shifter is Signalsmith Stretch (`signalsmith-stretch`, WASM in its own AudioWorklet) in live-input mode, between the bus and reverb and the master (`app/lib/audio/shifter.ts`). Its shift is `transpose − 12·log2(rate)` with keep pitch, else `transpose` (`app/lib/key.ts`).
- It joins the path only when a song is first shifted, crossfading from the dry path, and stays for the session so crossing 0 doesn't jump. It holds the sound back 120 ms: `heardTime` adds its latency, and `getAnalyserData` returns the levels from that long ago so the LEDs don't lead.
- Its worklet is built from the library's own source with `toString()`, which bundling breaks: `shifter.ts` imports the file `?url` and loads it from there, page and worklet both.

A song link skips the upload: `/api/link` parses it (`app/lib/links.ts`) and looks it up (`app/lib/links.server.ts`) → `/api/separate` → the Modal job has `fetch_link`, a small CPU function on Google Cloud, download the audio with yt-dlp, then carries on as above. Link audio that libsndfile can't read (YouTube's Opus and AAC) streams into separation through ffmpeg.

- YouTube and SoundCloud are downloaded directly; oEmbed gives the title, and for SoundCloud the numeric track ID. A YouTube title is read as "Artist - Song" unless the channel or a Deezer search (its free API, 1.5 s at most) says the artist is second (`app/lib/utils/title.ts`). yt-dlp's `track` and `artist` are empty for most videos, so they don't help.
- Spotify and Apple Music are DRM-protected, so the job searches YouTube for the artist and title and keeps a result within a few seconds of the song's length. Apple's metadata comes from the schema.org JSON-LD on the song's music.apple.com page, because the iTunes Lookup API answers 403 to Cloudflare's addresses (it works from a laptop, so test Apple links on the deployed Worker or with `wrangler dev --remote`). Spotify's comes from the `__NEXT_DATA__` on its embed page. Neither is a published API, and either can break without warning.
- YouTube asks containers on AWS, Azure and Oracle (where Modal's A10s run) to sign in for many videos ("Sign in to confirm you're not a bot"), whatever the yt-dlp client or PO token. It refuses Google Cloud far less often outside its Ashburn region: on 2026-10-09 production's `fetch_link` was refused once for a video it downloaded minutes later from another container. So `fetch_link` runs on `cloud="gcp"`, `region="us-central"`. Refusals follow the address, and containers in one region often share one, so when it's refused, stand-ins in us-east, us-west and eu-west (`fetch_link_east`, `_west`, `_eu`) try at once and the first download wins; a refused container takes no more songs. Pasting a YouTube, Spotify or Apple Music link warms the stand-ins (`/api/warm?youtube=1` → the Modal API's `/warm?youtube=1`), so a refused song gets one in ~2.5 s instead of ~6 s cold. Refusals follow the address and drift over time; on 2026-10-11 us-central, us-west and eu-west let 12 of 12 containers through, us-east 2 of 4, and Tokyo and Singapore none, so don't add Asian regions. Neither a newer yt-dlp, PO tokens nor IPv6 (Modal containers have none) gets past a refused address. `.github/workflows/bump-yt-dlp.yml` proposes a yt-dlp bump every Monday, since YouTube's changes break old versions in other ways (403s, missing formats). When every one is refused, `fetch_link_proxy` tries through IPFoxy's rotating residential proxy (currently out of data: it sees the 407 and gives up in ~2 s; an empty `PROXY_URL` turns it off; don't delete the secret, which the deploy needs) (`PROXY_URL`, as `http://user:pass@host:port` or `host:port:user:pass`, best through its US gateway `gate-us.ipfoxy.io`): two sticky sessions race, a third joins at 15 s, 60 s at most. A session keeps one home address so the lookup and the download match, as YouTube requires. On 2026-10-12, 6 of 8 sessions got a refused video in 4.2–6.5 s. yt-dlp is silenced through the proxy, since its errors can carry the proxy URL and password. When that fails too, it falls back to the Apify actor `lurkapi~youtube-to-mp3-audio-downloader` with residential proxies, which returns a link to the audio file. That takes 44–168 s and 5–8.5¢ a song, and the Apify account is capped at $5 a month. It needs the Modal secret `stemplayer-apify` (`APIFY_TOKEN`).
- Modal only ever gets IDs or search terms, never a URL to fetch.
- Repeat songs reuse their stems via a `link:<version>:<provider>:<id>` index in KV.

## Commands

```sh
pnpm dev          # secrets from 1Password (.env.op), plus a webhook tunnel for Modal
pnpm dev:staging  # the same, with jobs sent to the staging Modal app (below)
pnpm dev:ui       # UI only: no secrets, so upload and separation won't work
pnpm preview      # production build served by workerd
pnpm typecheck
pnpm lint
pnpm format
pnpm build
pnpm run deploy
pnpm wrangler tail
modal deploy modal/app.py
modal deploy --name stem-demucs-staging modal/app.py  # staging, for pnpm dev:staging; stop it after
pnpm test         # Vitest: pure code, app/**/*.test.ts
pnpm test:e2e     # Playwright smoke tests of the production build, API stubbed in the browser
uv run --python 3.11 --with-requirements modal/tests/requirements.txt pytest -q modal/tests
uv run --python 3.11 --with numpy --with lameenc==1.8.4 scripts/make-test-stems.py  # regenerate tests/fixtures/stems
# then their analysis.json (needs beat_this's checkpoint; see the script)
```

The e2e fixtures are synthetic stems encoded with lameenc as production encodes them. Don't swap in ffmpeg-made MP3s: their Xing frame would count as audio in `app/lib/audio/mp3-frames.ts`. `.github/workflows/test.yml` runs all of the above on every push and pull request.

Use the shared `playwright` MCP to explore a running Stemplayer instance when available. Use the project's `pnpm test:e2e` command for replayable browser verification.

## Stack — do not swap without asking

**vinext, not Next.js, and not Vercel.** vinext reimplements the Next.js 16 API on Vite 8; the `next` package is not installed. Do not apply `next16-app` hosting defaults. Follow `cf-workers`.

- App Router via vinext (`vinext()` in `vite.config.ts`). `app/layout.tsx` and `app/page.tsx` are server components; the player is one client tree under `app/components/Home.tsx` (`"use client"`). API endpoints are route handlers in `app/api/**/route.ts`, not server actions.
- Cloudflare Workers — `wrangler.jsonc` points `main` at `worker/index.ts`, which routes `/api/live/<taskId>` and `/api/live/<taskId>/ingest` to the `LIVE` Durable Object (`LiveRelay`, migration `v1`, SQLite-backed but storing nothing) and hands everything else to vinext's `vinext/server/fetch-handler`. Durable Objects must be exported from that file. Route handlers read bindings with `import { env } from "cloudflare:workers"`. wrangler + `@cloudflare/vite-plugin`.
- `pnpm typecheck` runs `vinext typegen`, which writes `next-env.d.ts` and `.next/types` (`RouteContext<"/api/...">`). Both are generated and gitignored.
- R2 (`AUDIO_BUCKET`) for uploads, stems and job records (`stems/<taskId>/job.json`, via `app/lib/jobs.server.ts`); KV (`JOBS`) for the stem cache index and rate limits. Keep all R2 objects indefinitely, including `uploads/`, `stems/`, job records and analysis. The bucket has no lifecycle rules. The hash and link indexes have no TTL. Rate limits still expire.
- Modal (`modal/app.py`) runs Demucs 4.0.1's `htdemucs` on an A10 through stemsep, a faster runner for it, vendored at `modal/stemsep/` from `dawsonxiong/stemsep`. Don't edit the vendored copy: change stemsep, then run its `scripts/vendor.sh ../stemplayer/modal/stemsep`. Its benchmarks and the reasons behind `SEPARATOR_CONFIG` and `VOCALS_CONFIG` live there.
  - The MP3s encode in ~15 s segments on `ENCODER_THREADS` LAMEs, spliced at the bit reservoir into one file (`ParallelMP3`). The encoder delay is still 1105.
- **Cleaner vocals**, a checkbox under the song field (`UploadZone`), is a second way to split. It's kept per browser in `localStorage["stemplayer:cleaner-vocals"]` and read at Split (`app/lib/separation-pref.ts`).
  - The vocals come from Kimberley Jensen's Mel-Band RoFormer (MIT checkpoint, baked into the image and checked by sha256; `stemsep/roformer.py`). `htdemucs` separates drums and bass from the song without them, and other is what's left, so the stems still add up to the song (`Hybrid`).
  - On 12 MUSDB18 songs its vocals score 12.9 dB median SDR against 9.5. It costs ~4 s more on a 4-minute song, and first live audio comes ~0.7 s later.
  - The models are `SEPARATION_MODELS` in `app/lib/separation-model.ts` and `MODELS` in `modal/app.py`, kept in step; `htdemucs` is the default, `roformer` the cleaner mode.
  - `model` goes to `/api/upload` and `/api/link` (for their cache lookups), `/api/separate` (to Modal) and `/api/warm` (to ready it). Every route refuses a model not on the list. The job record keeps it, so the webhook files the stems under that model's keys.
  - Each model has its own output version, so the stem cache (`hash:<version>:<sha256>`) and the link index (`link:<version>:<provider>:<id>`) never serve a song split one way for the other. The default's version is `htdemucs-mp3-192`, as before. Changing a model or the output format means bumping its version in `OUTPUT_VERSIONS`.
  - A GPU container loads the RoFormer from its image onto the GPU only the first time it's asked for the cleaner mode (`Separator._cleaner`): by `/api/warm?model=roformer` when a song is picked with the box ticked, or by the song itself. Default songs never wait for it. Its weights aren't in the memory snapshot, which made every cold start ~0.6–1 s slower.
  - The route tests (`app/api/separation-model.test.ts`) run the handlers in Node against in-memory bindings (`app/test-stubs/`, aliased in `vitest.config.ts`).
- Three.js via `@react-three/fiber` + drei; zustand; framer-motion; aws4fetch; `mpg123-decoder` (WASM MP3 decoding for live playback, in a Worker).
- Tailwind v4 via `@tailwindcss/vite`. No shadcn/ui.
- pnpm.

## Styling

The design system lives in the `@theme` block of `app/app.css`. Tailwind's default colour, type and radius scales are switched off, so only these tokens exist:

- Text: `text-wordmark` / `text-wordmark-compact` (phones), `text-headline` (song title on phones), `text-display` (headlines, song title), `text-body`, `text-caption`, `text-micro` (caps labels). Each sets its own line height and tracking.
- Colour: `page`, `raised`, `ink`, `ink-muted`, `line`, `line-strong`, `well`, `led-cyan`, `led-magenta`, `cyan-ink` (on), `magenta-ink` (focus, errors), `record`.
- Radius: `rounded-panel`, `rounded-row`, `rounded-key`, `rounded-full`.
- Buttons: `btn-primary`, `btn-secondary`, `btn-icon` (`btn-icon-sm` for the play bar's loop and record, the size of play).

Use classes, not inline `style` or arbitrary values like `text-[13px]`. If nothing fits, add a token to `app.css` first.

## Hard rules

- Audio state lives in zustand, never in React state. Never re-create the `AudioContext`. With live playback it's created in the Split click by `AudioEngine.prime()`, at 44.1 kHz, which iOS needs to start audio and to play through the silent switch.
- A `fetch` of a stem URL an `<audio>` element is already loading waits for that load in Chrome: use `cache: "no-store"` (as `completeLive` does).
- Secrets are wrangler secrets, not vars: `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `WEBHOOK_SECRET`.
- Modal secrets: `r2-creds`, `stemplayer-webhook` (`WEBHOOK_SECRET`), `stemplayer-apify` (`APIFY_TOKEN`), `stemplayer-proxy` (`PROXY_URL`). A missing one fails the Modal deploy.
- Verify the webhook secret in `app/api/webhook/route.ts` against `WEBHOOK_SECRET`. The same secret is the bearer token the Worker sends to Modal (Modal secret `stemplayer-webhook`).
- The browser never talks to Modal directly.
- Uploads go straight to R2 via presigned URL, not through the Worker.
- `/api/status/<id>?since=<status>:<progress>` long-polls: the Worker re-reads the R2 record every 250 ms and answers when it changes (or after 20 s), and the client asks again.
- Stems are stored 6 dB down (`STEM_GAIN` in `modal/app.py`) and the job reports each stem's stored gain (`stem_gains` → `stemGains` on the job → `gains` from `/api/stems`). `AudioEngine` plays each stem at 1 / its gain, so the stems add up to the song. Jobs from before have no gains and play as stored.
- Job records live in R2, not KV. KV caches each key per location for up to a minute, so status written where Modal's webhook lands reached a person elsewhere 7–50 s late. KV is fine for the cache index and rate limits, where staleness costs nothing.
- Do not hand-edit `worker-configuration.d.ts`.

## Git

- Name branches `dawson/<short-name>`: a few words, kebab-case (`dawson/cache-fix`).
- Commit messages follow Conventional Commits, lowercase: `fix: ...`, `feat: ...`.
