# Finding and naming sections together

**The new model is better at identifying what is playing.** Across 371 artist-grouped predictions it correctly labeled 72.7% of known music, up from 67.8% with [guided naming](../roles/README.md). That adds 62.6 minutes of correct labels in 21.1 hours of annotated material. Every one of the nine role F1 scores rose. The evidence for more accurate complete chorus loops is weaker.

I would use the [new model](supported.npz) for local section previews. Keep the current player unchanged until the loop choices have been tested by ear. The model runs on the Mac. No deployment or player changes were made.

## Try a song locally

Run this from the project root, replacing the path with a local song. The command prints JSON with playable sections in seconds. It needs at least 16 musical bars. It uses the local HTDemucs and beat tracker checkpoints, reads no reference labels and saves no audio.

```sh
PY="$HOME/.cache/stemplayer-sections-eval/structure-v1/venv/bin/python"
"$PY" scripts/structure_decode.py --audio "/path/to/song.wav"
```

For a quick run on cached features, use `"$PY" scripts/structure_decode.py --song 0001_12step`. [Reproduction and model details](method.md)

## What improved

The comparison uses three held-out folds from the previous research corpus. For each fold, all detectors trained on the other four folds, with no shared normalized primary artist, title or nonempty recording IDs across the split. These songs contributed to earlier experiments. The fresh results below give a separate check.

| Pooled score on 371 songs | v6 refit | Guided | Joint | Joint with span evidence |
|---|---:|---:|---:|---:|
| Correctly labeled time | 63.0% | 67.8% | 72.5% | **72.7%** |
| Mean F1 across nine roles | 38.2% | 50.8% | 56.1% | **56.2%** |
| Chorus duration F1, historical mapping | 77.6% | 76.3% | 79.9% | **80.4%** |
| Chorus starts within 3 s | 70.7% | 70.7% | 73.3% | **73.8%** |
| Chorus ends within 3 s | 61.3% | 62.8% | 65.0% | **65.3%** |
| Both ends within 3 s | 50.7% | 53.8% | 54.9% | **55.4%** |
| Both ends within 1 s | 39.7% | 40.5% | 41.7% | **42.2%** |
| Internal cuts within 1 s | 69.1% | 69.8% | **71.0%** | 70.9% |
| Internal cuts within 3 s | 76.2% | 77.6% | **78.2%** | 78.0% |

Relative to guided, mean role F1 improved **5.4 points** (paired 95% song interval +3.4 to +7.5) and correct time **4.9 points** (+3.8 to +6.2). Correct time improved on 218 songs, declined on 92 and tied within 0.001 percentage point on 61. The three folds separately gained 5.3, 4.9 and 4.7 points. Resampling the 248 primary credits instead gave similar intervals. Removing the rare break label left a 5.0-point mean F1 gain.

The model matched 605 of 1,072 chorus runs in 1,114 calls. Guided matched 584 in 1,098 calls. The +1.5 point change in complete-loop F1 has an interval from −0.9 to +3.9. At a one-second tolerance only 461 of the new calls matched. A three-second error can cover several beats.

| Duration F1 | Guided | Joint with span evidence |
|---|---:|---:|
| Intro | 74.1% | 81.9% |
| Verse | 76.2% | 80.9% |
| Pre-chorus | 37.7% | 43.8% |
| Chorus | 77.5% | 81.6% |
| Post-chorus | 12.6% | 17.8% |
| Bridge | 57.8% | 62.4% |
| Instrumental | 52.2% | 53.8% |
| Break | 22.8% | 31.9% |
| Outro | 46.5% | 52.1% |

Post-chorus remains unreliable. The detector found only 416 of 2,878 annotated seconds and called 1,792 seconds. Outro is also overused. Improvements in individual rare labels are uncertain. [All counts and intervals](followup-cross.csv) · [Artist sensitivity](cross-artists.csv)

## What happened on fresh recordings

**First test, 44 recordings by 25 excluded artists.** After [development](dev.csv) and a [123-song check](check.csv), the frozen joint model improved correct time from 74.5% to 77.8% and mean F1 from 53.7% to 58.1%. The latter fell short of the five-point aim. Across artists, the 95% intervals were +0.04 to +6.7 points for correct time and −0.2 to +9.2 for mean F1. Equal-data v6 scored 68.2% and 45.0%. The simpler network without messages between distant passages also scored 77.8% for time and reached 60.5% mean F1. The benefit of those messages remains uncertain.

**The first model lost three complete choruses.** Guided matched 70 in 127 calls and the joint model 67 in 129, against 123 references. Loop F1 fell from 56.0% to 53.2%. The joint model gained two final choruses but lost five earlier ones. Requiring both ends within half a reference beat and the same rounded beat count gave 33 and 35 matches respectively. The earlier listening test compared loop points and cannot establish a preference for these section names.

- **Give Your Heart a Break.** The reference has a chorus at 94–108 s and another at 148–179 s. Guided stretched the first to 125 s and started its last call at 180 s. Joint found 94–109 and 148–180, then correctly labeled a post-chorus. It still carried the opening chorus past 54 s.
- **Numb.** Joint recovered the pre-chorus at 37 s. It carried the first chorus to 76 instead of 68 and ended the second at 145 instead of 153. Correct time rose from 80.0% to 90.8% while complete matches fell from three to one.
- **Saucy Jack.** There is no annotated chorus. Joint called two and guided called one. Across both tracks with no annotated chorus, each model made two calls. This remains too little evidence for a reliable abstention rule.

[First protocol](protocol.md) · [44-song scores](test.csv) · [Song-level results](songs.csv) · [Confusion in seconds](confusion.csv)

**Follow-up, nine more recordings by six excluded artists.** The missed exits motivated [adding evidence from whole spans](followup.md). The 44 were retired from evaluation of that change. On the remaining nine, correct time rose from 70.5% to 77.9% and mean role F1 from 46.6% to 52.7% against guided. Both matched 15 of 27 choruses. The new method made one more call, so F1 fell from 55.6% to 54.5%. Cuts within three seconds fell from 85.2% to 82.6%. Four tracks share an artist. These estimates are imprecise. [Development](followup-dev.csv) · [Last nine](followup-last.csv)

The larger grouped study supports using the new labels. A future listening test should play the full candidate passages and ask which one contains the complete named section. Seam smoothness and correct song structure need separate judgments.
