# Blind loop listening test

Run `python3 scripts/listening/server.py` at the repository root and open [the local test](http://127.0.0.1:4391/). The prepared recordings and votes are on this Mac. The server binds only to 127.0.0.1. It needs the project's installed Zustand module and no production credentials.

## Listening

Press **A** or **B** to hear the last two seconds of a loop followed by the start. Leave it playing for another pass or choose **Replay join**. **From start** plays the whole phrase from the beginning. The magenta line marks the wrap, with the end of the loop on its left and the start on its right. Space toggles playback when the page has focus.

Hear both joins before choosing. Which version would you keep repeating? Listen for a beat slipping, a clipped syllable, an abrupt chord change or a phrase that ends too soon. Choose **Both good** if either works, **Neither** if both have problems, or **Skip pair** if unsure. Pick an optional reason before voting. Votes advance automatically.

Reload to resume. **Undo last** is available until **Reveal results**. After reveal you can download JSON with the chosen side, reason, method, song, selection and source frame offsets. Use `--listener another-name` for a separate randomized session. Keep one server per listener. The default response file is `~/.cache/stemplayer-sections-eval/loop-listening-v1/sessions/local.json`. Reading that file or the pair manifest before finishing would unblind the test.

## What is being compared?

The [section experiment](../../docs/research/section-study/README.md) showed that finding the right passage and choosing a loop can be different tasks. Here both choices start from the same predicted chorus, alternating the first and last predicted occurrence by original list index. The full condition uses the complete section from the planned span selector. The beat condition tries nearby cuts and shorter phrases, scoring harmony, drum and mix levels, vocal continuity and how much voice crosses the cut. It must propose a distinct pair, with a multiple of four beats. This tests an alternative even when the full loop may already be best.

Both WAVs are lossless excerpts of the same 44.1 kHz mono PCM with identical gain. Only starting and stopping playback ramps the gain. The actual join has no added fade. Near-join view shows five seconds around the seam and zooms out when playback leaves that window. Method assignments are balanced across A and B, shuffled with song order and saved on the server. The page receives anonymous audio and progress until reveal. The machine owner can inspect the files, so this is listener blinding, not tamper protection.

The fixed [recordings](songs.txt) come from the earlier pinned Harmonix BigVGAN archive. I excluded the 695 IDs used so far, normalized title matches, matching nonempty MusicBrainz or AcoustID fields, recordings longer than six minutes and duplicate primary artists within this set. The order is by SHA-256 of `wrap-1:<File>`. Some artists appear in prior research. No ground-truth section or beat labels enter this experiment. These are reconstructed recordings, so compare the two clips within a song. Treat skipped or ineligible pairs separately and report ties and neither votes alongside wins. Human preferences are the outcome. No preference is inferred from the acoustic score.

## Reproduction

The server above needs no scientific Python packages. To regenerate pairs from the cached arrays, use the pinned Python environment from the [section study](../../docs/research/section-study/method.md). To regenerate the features too, first run `scripts/loop_audio.py` in the same environment. That step fetches missing public recordings and uses local Demucs and beat_this. Everything else is offline. The optional metadata CSV in the cache supplies titles only after reveal.

```sh
run=(uv run --python 3.11 --with beat-this==1.1.0 --with demucs==4.0.1 --with scipy==1.16.3 python)
"${run[@]}" scripts/loop_audio.py
"${run[@]}" scripts/loop_pairs.py --check
# For a new output folder, omit --check and use --output PATH.
# Use --weights PATH for a different copy of the 500-song span.npz.
pnpm test:e2e --config scripts/listening/playwright.config.mjs
```

The browser test uses synthetic audio and a temporary session. The listening server sits outside the app and is excluded from the production route tree.
