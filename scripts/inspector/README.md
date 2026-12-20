# Local section inspector

Open [the inspector](http://127.0.0.1:4395/) on this Mac. To restart from the project root, use the [structure study environment](../../docs/research/structure/method.md).

```sh
"$HOME/.cache/stemplayer-sections-eval/structure-v1/venv/bin/python" scripts/inspector/server.py
```

Choose **Open song** or drop a browser-decodable file onto the page to inspect your music. The model needs at least 16 musical bars. The inspector accepts up to 15 minutes per file. Longer files require more memory.

- **A** uses the [new detector](../../docs/research/structure/README.md) and **B** uses the player's actual v6 weights. Both run on the same stem features and bar grid. This is a listening comparison. Their training sets differ.
- Click a colored block or a row to hear only that section. A and B replay each model's section containing the same point, initially the midpoint of the selected section. This lets you switch back and forth when the two lengths differ.
- Click the waveform to seek in the full song. Space plays or pauses. J and K select adjacent sections. L toggles a loop. A and B from full-song playback compare the section at the playhead.
- Press F or click a flag. **Hear start** and **Hear end** play up to 2.5 seconds on either side of the cut. Select the issues you hear and optionally describe a correction. Reopen the flag to edit or remove it.
- **Export flags** saves the current track title, predicted timelines and feedback to JSON. Feedback never changes the model automatically.

The browser decodes the song at 44.1 kHz and sends stereo PCM to a loopback-only Python process. The temporary WAV is removed after feature extraction. The original file stays where it was. The inspector stores JSON files with predictions and flags in `~/.cache/stemplayer-sections-eval/inspector`. Reopening identical decoded samples with the same detector restores flags. Export important notes before clearing the cache or changing models.

## Verification

With the local Chromium installation available to Playwright, run `pnpm test:e2e --config scripts/inspector/playwright.config.mjs`. This uses a separate cache and port 4396. Only the tests generate synthetic audio. The first run uses both detectors on the test WAV. Subsequent runs reuse predictions.
