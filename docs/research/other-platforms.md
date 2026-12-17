# What other stem players do, and what to build from it

Research from 2026-12-10 for whoever implements the next features. Read `AGENTS.md` and `docs/handoff.md` first: the data flow, the hard rules (audio state in zustand, one `AudioContext`, styling tokens) and the Modal pipeline all still apply.

Two products were studied:

- **stemkit** (github.com/danielravina/stemkit, MIT). An Electron app that splits YouTube songs on the user's own machine and plays them like a small DAW. Its code may be reused under MIT, with attribution.
- **Stem Desktop 1.2.2** (STEM US Inc, the maker of the real Stem Player). An Electron app with a local Python engine that mirrors STEM's cloud pipeline. Its code was read with the developer's permission, but **its licence is proprietary: take ideas, numbers and file formats, never copy its code.** Write everything from scratch.

## Where stemplayer already stands

Already better than both: live playback during separation, warm GPU containers, reused splits, Spotify/Apple Music links, the YouTube fallback chain, and nothing to install.

Already the same model: both use plain `htdemucs`. Stem Desktop runs it lighter than we do (`shifts=0`, `overlap=0.0125`, 16-bit output), so our stems are at least as good.

Missing, in priority order: a beat grid, tempo-synced effects, key detection and key-preserving pitch shift, better vocals, sections, and an offline export of the mix.

## 1. Beat grid (start here: most of the rest depends on it)

What Stem Desktop does, to reproduce in `modal/app.py` after separation:

- **Beats:** `beat_this` (CPJKU, MIT, `pip install beat-this`), checkpoint `final0`.
- **Downbeats:** madmom's `DBNDownBeatTrackingProcessor` with `transition_lambda=900`, `min_bpm=55`, `max_bpm=215`, `beats_per_bar=[4]`. Allowing `[3, 4]` made slow triplet-feel ballads come out in 3/4 and broke mixing, so force 4/4 and give the user a "shift downbeat" control instead. madmom's code is BSD, but its bundled **model weights are CC BY-NC-SA**; the DBN is pure code and needs none of them. Don't ship or load anything under `madmom/models/`.
- **Output shape:** `[[time_s, is_downbeat], ...]`.
- **Clean-up into bars**, written fresh from this description:
  1. Take the downbeat times and the median gap between them.
  2. Where a gap is over 1.5× the median, insert a bar halfway. Where one is under ⅔ of the median (and not at either end), drop the extra downbeat. Do this once.
  3. Extend the grid backwards to 0 and forwards to the song's end at the median bar length.
  4. If there are under 16 bars and under 22.5 bars a minute, add a bar line halfway between each pair.
  5. BPM = beats per bar × 60 ÷ the interquartile mean of the bar gaps (sort the gaps, average the middle two quarters), rounded.
  6. With fewer than 4 bars or no BPM, fall back to a synthetic 160 BPM grid starting at the first known downbeat.
- **Downbeat sanity check (optional):** for each beat position in the bar, average the short-window RMS (60 ms, starting 15 ms early) of the drums stem band-passed to 40–160 Hz plus the bass stem low-passed below 200 Hz. Full-band drums don't work, because the snare on 2 and 4 dominates. If the strongest position isn't beat 1 by a margin of at least 15%, warn that the downbeat may be off.
- **Plumbing:** store `{ beatgrid, bars, bpm, beatsPerBar }` on the job record (R2, `app/lib/jobs.server.ts`) and return it from `/api/stems`. It doesn't need to be ready for live playback; it can arrive with "ready".
- **Done when:** a test song shows correct bar lines, BPM within ±1 of the true tempo, and the loop button snaps to 1, 2, 4 or 8 beats, with ½× and 2× to halve or double the loop. (`AudioEngine` already has `loop: { start, end }`; quantise it to the grid.)

## 2. Tempo-synced effects with fixed steps

Stem Desktop's effects are a good fit for our LED sliders: every effect has a few fixed steps rather than a continuous knob, applies to one stem or to all of them, and follows the beat clock from §1. Build it as one AudioWorklet (or one per stem) after each stem's gain, inside the existing gain → analyser → bus → effects → master chain in `app/lib/audio/effects.ts`. The phase comes from the beat grid and the current position (remember speed changes it).

| Effect | Steps | Behaviour |
|---|---|---|
| Filter | −6…+6 | step n > 0: high-pass at 75 Hz × 2ⁿ. n < 0: low-pass at 12 kHz ÷ 2^|n|. Resonance rises gently with the step. The cutoff glides on a log scale, and switching between high- and low-pass fades out through the dry signal first. |
| Echo | 1…7 | rising presets from ¼ beat (feedback ≈0.35, wet ≈0.35) through ½ and ¾ to 1 beat (feedback ≈0.65, wet ≈0.65). The delay buffer is about 0.7 s; crossfade when the delay time changes. |
| Gate | 1…7 | chops the signal 2, 4 or 8 times per beat, with on-fractions from 0.75 down to 0.35. Ramp each edge over about 3 ms. |
| Crush | −6…+6 | positive: mild (hold samples 1 + n, 16-step quantisation, 60% wet). Negative: harsh (hold 2 + 2n, coarser quantisation, 100% wet). |
| Pump | −7…+7 | ducks on every beat. Depth = 0.25 + 0.1 × |n|. Positive: a quadratic recovery over the first 0.75 of the beat (sidechain feel). Negative: the opposite curve. |

Ramp every parameter change over about 10 ms so nothing clicks, and put a soft clipper above 0.8 at the end so stacked effects never hard-clip. Store effect state in zustand per stem (`{ filter, echo, gate, crush, pump }`, all integers).

Done when: each effect is audibly in time at 70 and 170 BPM, switching steps doesn't click, and with every effect at 0 the worklet passes audio through unchanged.

## 3. Key detection and pitch shift that keeps speed

- **Key:** both products ship the same simple method: Krumhansl–Kessler profiles correlated against a chroma vector. stemkit's version (`python/key.py`, MIT, reusable) is the better one:
  - analyse four octaves, A2 to G#6
  - average the FFT bins within each note before summing per pitch class
  - give every frame an equal vote
  - feed it every stem except drums

  Run it on Modal after separation, store `{ key, mode }` on the job, and let the user override it. A machine-learned key model would beat both products, but madmom's is non-commercial; look for one with a commercial-use licence before adopting it.
- **Pitch shift:** `signalsmith-stretch` (MIT, a WASM AudioWorklet), which both products use. Put it on the master (or per stem) with formant compensation off: on a full mix it smears the instruments. Bypass it at 0 semitones. When it's switched in or out, shift the playback clock by its reported latency (stemkit's `engine.ts` shows how). Range ±6 semitones. Add a "speed without pitch" mode next to the current turntable speed.
- Done when: the key shows on the player, ±1 semitone steps sound right, and the transport position stays correct when the shifter is switched in and out.

## 4. Better vocals (the one place to beat both on quality)

Mel-Band Roformer vocals (Kimberley Jensen's checkpoint: about 11 dB SDR, against htdemucs's ~8–9) score clearly better. stemkit runs it as an opt-in. On our A10 it costs a few seconds.

Do it better than stemkit, whose stems no longer add up to the song:

1. Roformer → vocals.
2. htdemucs on `mix − vocals` → drums, bass, other. Alternatively take other = mix − vocals − drums − bass.
3. Keep `STEM_GAIN` and `stem_gains` exactly as they are, so `AudioEngine` still reconstructs the song.

**Pin the checkpoint by sha256.** It's a pickle loaded with `weights_only=False`, so an unpinned download is a code-execution risk. The change belongs in stemsep (see `AGENTS.md`: change stemsep, then vendor it), not in `modal/stemsep/`. Run stemsep's benchmarks before and after.

## 5. Loudness before separation

Stem Desktop measures the song's integrated loudness and peak with ffmpeg `ebur128,volumedetect`, then applies one gain toward −14 LUFS, capped so the peak stays at or below −1 dBFS, before separating. Every song then plays at a similar level. Apply the gain to the input on Modal and record it on the job.

## 6. Sections (for "jump to chorus" and later automix)

This needs the bar grid from §1 and runs on the CPU in about a second with no model.

1. For each bar, build a feature vector from the stems:
   - each stem's level in dB, clipped 30 dB below its loudest bar
   - the drums' energy in three bands (20–150 Hz, 150 Hz–2 kHz, 5–16 kHz)
   - drum onset flux (how busy the drums are)
   - the 12 pitch classes of other + vocals, normalised to unit length
   - the spectral centroid of other, in octaves

   Scale each feature by a "unit of change": 6 dB for stem level, 9 dB for drum bands, 0.5 for flux, 0.35 for chroma, 0.5 octave for brightness.
2. Use dynamic programming to cut the bars into sections. The cost is the squared distance from each section's mean plus a fixed price per cut (about 12). Cuts fall only on bar lines, a section is at least 4 bars, and lengths that aren't multiples of 8 or 4 pay extra (except the last section).
3. Label each section:
   - silence before the first musical bar → start; after the last → end
   - sections without drums or at least 3 dB under the song's typical level → intro at the start, outro at the end, break in between
   - the loudest tier (at least 1.5 dB above the rest, at most 60% of the bars) → chorus
   - no vocals in a song that has them → instrumental
   - the rest → verse

Show the sections as marks on the scrubber.

## 7. Smaller features worth copying

- **Presets** (stemkit): All, Karaoke (everything but vocals), Acapella, Drums + Bass. Number keys 1–4 mute a stem. Add these to `KeyboardShortcuts.tsx`.
- **Export what you hear** (stemkit `exporter.ts`, MIT): render the selected stems in an `OfflineAudioContext` through the same gain and pan as live playback, plus pitch shift, trim the shifter's latency, cap the peak, and save a WAV. Our recorder only captures real time to `.webm`. Mind `STEM_GAIN`: render each stem at 1 / its stored gain.
- **Tests** (stemkit has unit tests for the engine, exporter and pitch, plus a cross-platform smoke run): we have none. A start is a Vitest suite for the beat-grid clean-up (§1) and the effect parameter mapping (§2), both pure functions.

## Later: two-song mixing (Stem 2's model)

Stem 2 is a two-deck DJ device: a "seed" track and a "mix" track. Each has its own loop state (held, locked, ½×/2×, beats), effects can target any of 6 things (4 stems + seed + mix), speed and transpose are global, and automix uses a zone start and end, a mark point and a handover time in ms, landing on section boundaries. Its key matching has three modes: match key, keep original, off. It suggests partner tracks by key compatibility (Camelot wheel) and tempo. This needs §1, §3 and §6 first.

## Device file formats (only if we ever export to real hardware)

- **Stem 1:** `1.mp3` to `4.mp3` in the order other, vocals, bass, drums, 44.1 kHz, 192 kbps.
- **Stem 2:** one "combi" file:
  - the four stems as AAC in ADTS frames, interleaved per 1024-sample block in the order other, vocals, bass, drums
  - 48 kHz, 96 kbps; every ADTS frame at most 640 bytes (step a stem down 80 → 64 → 56 → 48 kbps if it overflows); at least 50 combined frames
  - then zero padding to a 32 KiB boundary, a seek table of one `uint16` per combined frame (its total length), and a 16-byte little-endian footer: `"STEM"`, total audio bytes, sample rate, frame count
  - the firmware expects it named `combi.mp4`, with `audioFmt = MP4` in `meta.dat`

## Mistakes in stemkit not to repeat

- Splitting a song again for different stems replaced the library's stem list instead of merging it, and cancelling deleted a folder the library still pointed to.
- Untrusted third-party scripts (the YouTube iframe API) ran in a privileged page.
- Model files were loaded as pickles without a hash check, and dependencies weren't pinned.
- Video sync tolerated 0.4 s of drift. Nudging the video's `playbackRate` tracks much more closely.

## Source locations (on this machine, not in the repo)

- stemkit clone: `/private/tmp/claude-501/s/746260449146/scratchpad/stemkit-src` (or clone github.com/danielravina/stemkit again).
- Stem Desktop engine: `/Applications/Stem Desktop.app/Contents/Resources/engine/python/lib/python3.12/site-packages/stem_engine/`. Don't copy from it.
- The scratchpad folder may be cleared; the descriptions above are meant to stand without it.
