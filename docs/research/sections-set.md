# Sections reference set

For a same-song comparison of v2 through v6, the current failure breakdown and proposed next experiments, see the [Section detection handoff](sections-handoff.md).

## Version 6 and the 500-song fit

**On 100 new songs, v6 matched both ends of 145 out of 296 choruses, up from 130 for v5.** It predicted 293 loops, down from 312. Both precision (42% → 49%) and recall (44% → 49%) improved. See the [per-song scores](sections-holdout.csv).

| Pooled F1, unshifted | v5 on 100 training songs | v5 refit on 500 | v6 on 500 | 95% interval for v6 − original v5 |
|---|---:|---:|---:|---:|
| Internal cuts ±1 s | .675 | .696 | .711 | +.012 to +.058 |
| Internal cuts ±3 s | .744 | .762 | .781 | +.019 to +.056 |
| Chorus starts ±3 s | .599 | .649 | .683 | +.037 to +.131 |
| Chorus ends ±3 s | .609 | .608 | .611 | −.029 to +.034 |
| Chorus loops ±3 s | .428 | .474 | .492 | +.021 to +.111 |
| Chorus time | .733 | .747 | .755 | +.005 to +.041 |
| Verse time | .611 | .632 | .630 | −.008 to +.047 |
| Intro time | .731 | .706 | .724 | −.054 to +.042 |
| Outro time | .459 | .487 | .479 | −.036 to +.077 |

All three models saw identical bar grids and audio at evaluation. The main score uses the annotated times. A loop needs both endpoints within three seconds of the same annotated chorus, matched once. Intervals use unrounded scores and 10,000 paired bootstrap draws of whole songs. Aligning the first musical bar as a sensitivity check gave .395 → .435 loop F1 for the original v5 and v6, with a 95% interval of +.004 to +.077 for the change.

**More training data accounted for most of the loop gain.** Refitting v5 raised loop F1 by .047 (95% interval +.006 to +.089). V6 added another .018 (−.016 to +.053), an uncertain improvement over the refit. The evidence for better cuts at three seconds (+.004 to +.036) and chorus starts (+.002 to +.064) was clearer even against the refit. Median time from cached bar features to sections on the M4 rose from 3.59 ms for the original v5 to 4.07 ms for v6. This excludes separation, beat tracking and feature extraction.

**Remaining errors.** Compared with the original v5, loop F1 improved on 24 songs, fell on 11 and tied on 65. Girls on Film went from zero to three complete loops. Alone With You fell from three to two. V6 missed 95 starts. For the other 56 missed loops it ended 32 early and 24 late. Half of those 56 errors were on the last chorus of a song. V6 also called 11 choruses across four songs without an annotated chorus. Pre-chorus time reached .196 F1 (52% precision, 12% recall). V6 made no post-chorus calls despite 734 annotated seconds. The new labels cannot be relied on for navigation to those parts.

**Room to improve.** With perfect knowledge of the annotations and zero false calls, v6's fixed sections could match 164 loops (.713 F1). Joining adjacent sections raises that to 198 (.802), and recutting on eligible bars to 285 (.981). The next experiment should compare alternative ending points for repeated phrases, particularly on the final chorus, and measure songs without a chorus separately. Use a new test set for that comparison.

### Model and data

We reserved [100 recordings](sections-holdout.txt) before tuning. We used the pinned Harmonix metadata and BigVGAN archive described below. We walked the remaining recording IDs in SHA-256 order, excluding recordings longer than ten minutes and matching primary artist or title strings from the previous 233 or the new holdout. We case-folded the strings, removed punctuation and cut common collaborator and parenthetical suffixes. This reduces overlap but can miss aliases or different release names. The holdout includes 38 pop, 22 hip-hop, 10 dance/electronic, seven country and four metal songs.

The [500 training songs](sections-train.txt) include the previous 100, 48 and 64, plus 288 more in the same order, excluding the reserved artists and titles. Artists can repeat within training. The original 21 uploads remain separate. All 600 recordings in the new comparison use the same reconstructed audio source, local HTDemucs configuration and beat tracker. This tests the change on that source. Performance on user uploads may differ.

V6 adds 16 inputs. Each bar's harmony and vocal spectrum are compared with those one, two, four and eight bars before and after it. The earlier long-distance comparisons remain. A pair of temporal networks with 48 hidden channels and kernels of five and nine bars scores boundaries, chorus membership and both chorus endpoints. Each bar sees 13 bars in total. The phrase search still requires four bars and avoids splitting steady music.

A second pair trained with additional section labels rates the phrases before merging. In development, training a single pair to handle every task cost some complete loops. The naming model can identify an intro at the start or an outro at the end. A pre-chorus must immediately precede a chorus, and a post-chorus must follow one. Strong evidence can trim an outer phrase from a run of chorus phrases. The rule cannot split the middle of the run or remove its only remaining phrase. Thresholds of 1.5 and 1.75 are on the mean model logits for the phrase. Post-choruses were particularly hard to distinguish from a verse or a repeated ending.

### Development results

We trained both versions on four folds of 100 recordings each, rotating the fifth fold through the training list. Entire recordings stay together. We used these results to select inputs, context length, role thresholds and the trimming rule. We also tried adding signed energy changes, emphasizing changes at the same point in other phrases and using longer convolution kernels. Comparing nearby motifs helped most consistently. The final 649 KiB weights reproduced byte for byte in a second CPU fit.

| Five-fold pooled F1 on 500 songs | v5 refit | v6 |
|---|---:|---:|
| Internal cuts ±1 s | .672 | .700 |
| Internal cuts ±3 s | .746 | .768 |
| Chorus starts ±3 s | .690 | .718 |
| Chorus ends ±3 s | .615 | .636 |
| Chorus loops ±3 s | .498 | .520 |
| Chorus time | .774 | .789 |
| Verse time | .608 | .632 |
| Intro time | .678 | .743 |
| Outro time | .428 | .480 |

Allowing the outer phrase of an extended chorus to become a transition raised the number of complete loops from 756 to 765 out of 1,451. Pre-chorus time reached .315 F1 (60% precision and 21% recall). Post-chorus time reached only .033 F1. Across all five development folds, the model identified 56 of 3,285 annotated post-chorus seconds, calling just 74 seconds in total. Those few calls give little evidence about its reliability.

### Reproducing v6

The first two commands prepare and score the independent set using the local model files. The second block fits both models on 500 songs for the data-size comparison. Preparation overlaps two downloads, one separation and CPU analysis, and releases unused MPS allocations between songs. A restart reuses saved bar features.

```sh
uv run --python 3.11 --with beat-this==1.1.0 --with demucs==4.0.1 --with scipy==1.16.3 python scripts/section_corpus.py --split holdout
uv run --python 3.11 --with numpy python scripts/sections-eval.py --split holdout
uv run --python 3.11 --with numpy python scripts/section_limits.py --version 6 --split holdout

uv run --python 3.11 --with beat-this==1.1.0 --with demucs==4.0.1 --with scipy==1.16.3 python scripts/section_corpus.py --split train
uv run --python 3.11 --with torch==2.16.0 --with numpy==2.4.6 python scripts/train_sections.py --validate --output /tmp/section-v6.npz
uv run --python 3.11 --with torch==2.16.0 --with numpy==2.4.6 python scripts/train_sections.py --refit-v5 --output /tmp/v5-refit.npz
uv run --python 3.11 --with numpy python scripts/sections-eval.py --split holdout --refit-v5 /tmp/v5-refit.npz
```

## Version 5 compared with version 4

**V5 matched both ends of 99 of 191 annotated choruses on 64 unseen songs, up from 82.** It predicted 200 loops, up from 183. Precision improved from 44.8% to 49.5% and recall from 42.9% to 51.8%. About half of the suggested loops still miss at least one endpoint by more than three seconds.

| Pooled F1, unshifted | v2 | v3 | v4 | v5 | 95% interval for v5 − v4 |
|---|---:|---:|---:|---:|---:|
| Internal cuts ±1 s | .426 | .563 | .636 | .644 | −.019 to +.034 |
| Internal cuts ±3 s | .575 | .663 | .724 | .734 | −.016 to +.037 |
| Chorus starts ±3 s | .293 | .579 | .626 | .680 | −.0002 to +.114 |
| Chorus ends ±3 s | .293 | .529 | .615 | .670 | +.009 to +.107 |
| Chorus loops ±3 s | .143 | .390 | .439 | .506 | +.009 to +.131 |
| Chorus time | .457 | .711 | .742 | .769 | +.001 to +.056 |
| Verse time | .479 | .557 | .577 | .613 | +.001 to +.072 |
| Intro time | .687 | .689 | .732 | .728 | −.050 to +.039 |
| Outro time | .423 | .318 | .411 | .418 | −.025 to +.045 |

All four versions used identical recordings and grids. We froze v5 before scoring this group. Intervals use 10,000 paired bootstrap draws of whole recordings and unrounded scores. The main result uses timestamps as annotated. Aligning the first musical bar as a sensitivity check gave loop F1 of .422 → .481, with a wider interval for the change (−.001 to +.121). Every recording had an annotated chorus, so this group cannot tell us how often the detector invents one on a song without a chorus.

Loop F1 rose on 16 songs, fell on 8 and tied on 40. Carry On went from zero complete matches to three, while Clumsy went from two to one. See the [per-song results](sections-64.csv). Of the 92 missed choruses, 58 had no matching start. With the right start, 22 ended late and 12 ended early. Twelve of the overruns were four or eight bars long. The next experiment should test whether a second phrase is still the chorus or a transition into the next section. Reserve a new group before evaluating that change.

**How much can labeling alone fix?** With the v5 cuts held fixed, a detector that knew the answers and made no false calls could select 107 correct loops (maximum F1 .718). Allowing adjacent spans to join raises this to 117 (.760). Allowing new cuts on eligible bars raises it to 188 (.992). These are limits on what the boundaries can represent. They assume perfect knowledge of the annotations.

### What changed

V5 compares the isolated vocals in beat order. It groups spectral energy from 80 to 2,000 Hz by semitone, keeping the octave and the four quarters of each bar separate. This captures pitch patterns and vocal harmonics without transcribing notes or lyrics. A repeated line sung more quietly can still match. Very quiet bars get less weight.

For each pair of sufficiently distant bars, the model uses the squared cosine similarity of their vocal spectra. It follows matches over one, two, four and eight bars and measures how quickly they appear and disappear. These 20 cues join v4's 48. The stronger of the learned entry and exit scores contributes to the cut score before the phrase search. The two fits, seven-bar context, four-bar minimum and steady-music veto are unchanged.

On the M4, the median time from cached bar features to sections rose from 2.35 to 2.98 ms over the 64 songs. Extracting the additional vocal features took about 0.25 s on a separate four-minute synthetic mono signal at 44.1 kHz. Both timings exclude separation and beat tracking.

### Development results

We used the same [100 songs](sections-100.txt) and the same five folds for both versions, retraining both on four folds at a time. We tested several ways of weighting the vocal similarity, emphasizing eight-bar spans, changing the spacing of the convolution and giving the entry and exit scores a say in the cuts. We chose the model on these songs. A second pair of random initializations also favored the vocal cues for loops (.453 → .476).

| Five-fold pooled F1 | v4 | v5 |
|---|---:|---:|
| Internal cuts ±1 s | .647 | .671 |
| Internal cuts ±3 s | .709 | .738 |
| Chorus starts ±3 s | .640 | .668 |
| Chorus ends ±3 s | .591 | .616 |
| Chorus loops ±3 s | .450 | .485 |
| Chorus time | .753 | .777 |
| Verse time | .626 | .641 |

We reserved [64 new recordings](sections-64.txt) before tuning. We used the same pinned archive, metadata, annotations and SHA-256 ordering as before. We skipped recordings longer than ten minutes and excluded matching artist and title strings across the previous 169 and within the new group. We ignored case, punctuation and common suffixes such as featured credits. Different aliases can still slip through. The group includes 19 pop, 14 hip-hop and 10 dance/electronic tracks. All ran locally with the same HTDemucs and beat tracker as before. These are reconstructed recordings and the results may differ on user uploads.

### Reproducing v5

The cache at `~/.cache/stemplayer-sections-eval/bigvgan-bars-v2` adds vocal spectra. If v1 features exist, preparation reuses those exact bars and extracts only the missing vocal features after separation. Two downloads can overlap one separation and one CPU analysis. The v5 comparison refuses a cache missing vocal data. The training command below writes to a temporary path. A second local CPU fit reproduced the model file byte for byte.

```sh
# Only the first line is needed to prepare an independent evaluation.
uv run --python 3.11 --with beat-this==1.1.0 --with demucs==4.0.1 --with scipy==1.16.3 python scripts/section_corpus.py --split unseen
uv run --python 3.11 --with numpy python scripts/sections-eval.py --v5 --split unseen
uv run --python 3.11 --with numpy python scripts/section_limits.py --version 5 --split unseen
# Optional training and five-fold comparison
uv run --python 3.11 --with beat-this==1.1.0 --with demucs==4.0.1 --with scipy==1.16.3 python scripts/section_corpus.py --split train100
uv run --python 3.11 --with torch==2.16.0 --with numpy==2.4.6 python scripts/train_sections.py --version 5 --validate --output /tmp/section-v5.npz
```

## Version 4 compared with version 3

**On 48 fresh recordings, v4 matched 267 of 425 internal cuts within a second, up from 227.** It made 435 predictions, down from 460. Both precision (.49 → .61) and recall (.53 → .63) improved. The clearest benefit is more accurate section navigation.

| Fresh recordings, pooled F1 | v2 | v3 | v4 | 95% interval for v4 − v3 |
|---|---:|---:|---:|---:|
| Internal cuts ±1 s | .418 | .513 | .621 | +.061 to +.163 |
| Internal cuts ±3 s | .594 | .637 | .714 | +.043 to +.109 |
| Chorus starts ±3 s | .338 | .521 | .529 | −.055 to +.074 |
| Chorus loops ±3 s | .137 | .339 | .358 | −.051 to +.093 |
| Chorus time | .457 | .673 | .681 | −.022 to +.037 |
| Verse time | .476 | .526 | .554 | −.013 to +.069 |
| Intro time | .522 | .608 | .691 | −.010 to +.181 |
| Outro time | .422 | .441 | .474 | −.081 to +.130 |

All three versions used the same features and unshifted timestamps. We resampled whole recordings in 10,000 paired bootstrap draws. Differences use unrounded scores. The model and thresholds were fixed before evaluating this group. An independent check shifting the first annotated musical instant onto the first playable bar gave .610 → .649 for cuts within three seconds and .306 → .319 for complete loops.

**Chorus loops are still unreliable.** V4 found both ends within three seconds on 46 of 127 annotated choruses, up from 41. It called 130 choruses versus 115, so loop precision stayed around .35. Loop F1 improved on 11 songs, fell on seven and tied on 30. Cupid Shuffle improved from zero to two correct loops and Sweet Disposition lost its one correct loop. The interval includes zero. On four recordings there was no annotated chorus. No songs were removed from scoring.

There is more room to improve the cut locations than the names. Even with perfect labels only 52 existing spans fit both ends. A next experiment could use a separate melody representation for the isolated vocal, test whether the same vocal line restarts after an instrumental break, and vary the length of a final repeat. Reserve a different group for that test. On the M4 the median time from cached features to sections was 1.7 ms for v3 and 2.9 ms for v4 on these 48 songs, excluding separation and feature extraction.

### How it works

The model scores each bar for a cut, chorus membership, chorus entry and chorus exit. It uses the same four stems and beat grid as v3. The 48 inputs include changes across one, two, four and eight bars, changes in repetition, stem levels, drums, position and bar duration. Two small temporal convolutional networks trained from different seeds each see seven bars at a time. The repetition inputs still compare passages across the whole song.

The player averages the two models' scores, keeps v3's veto on cuts in steady music, and chooses a sequence of phrases with dynamic programming. It combines the predicted chorus membership with v3's score and evidence for both endpoints. Unlike the earlier refinement experiment, this can change the number of choruses. Short passages and incomplete inputs still use the simpler detector. The existing upgrade path keeps older analyses usable until the replacement arrives.

### Training and evaluation

The previous [100 recordings](sections-100.txt) are now **training data**, including the 60 formerly held out for v3. We chose the architecture and settings using five folds on those 100, holding out every fifth song and rotating the fold. All bars of a recording stay together. We tried jointly optimizing labels and cuts, adding more repetition features, and weighting the chorus entry and exit scores. The simpler two-stage approach performed well. The five-fold numbers are development results because they influenced model selection.

| F1 | v3 on 100 | v4 five-fold on 100 | v3 on 21 uploads | v4 on 21 uploads |
|---|---:|---:|---:|---:|
| Internal cuts ±1 s | .582 | .647 | .376 | .444 |
| Internal cuts ±3 s | .649 | .709 | .526 | .599 |
| Chorus starts ±3 s | .522 | .640 | .516 | .632 |
| Chorus loops ±3 s | .332 | .450 | .250 | .316 |
| Chorus time | .708 | .753 | .712 | .748 |
| Verse time | .595 | .626 | .560 | .611 |
| Intro time | .657 | .716 | .608 | .628 |
| Outro time | .355 | .387 | .469 | .547 |

The original 21 uploads helped shape v3. We used them as a regression check. For the independent evaluation, we reserved [48 more recordings](sections-48.txt) before training. Starting from the same SHA-256 order of Harmonix IDs, we excluded recordings over ten minutes and repeated artist or title strings across the previous sets and new selections. We compared case-folded strings up to common featured-artist and parenthetical suffixes. This reduces overlap but cannot detect every alias. The same pinned audio archive and local separation pipeline were used throughout the additional sets.

### Reproducing v4

The shipped NumPy weights are about 52 KiB. PyTorch is only needed for separation, beat tracking and model training. The trainer also compares NumPy inference with PyTorch on every song before exporting. A repeat CPU fit on the same Mac produced an identical file.

```sh
# To train locally, also prepare --split train100 as above.
uv run --python 3.11 --with beat-this==1.1.0 --with demucs==4.0.1 --with scipy==1.16.3 python scripts/section_corpus.py --split fresh
# Optional training and validation. Use --output to keep the shipped weights unchanged.
uv run --python 3.11 --with torch==2.16.0 --with numpy==2.4.6 python scripts/train_sections.py --version 4 --validate --output /tmp/section-v4.npz
# Score the checked-in model against v3, on the fresh set and the older uploads.
uv run --python 3.11 --with numpy python scripts/sections-eval.py --compare --split fresh
uv run --python 3.11 --with numpy python scripts/sections-eval.py --compare
```

## Version 3 compared with version 2

Version 3 scores how the music changes across a bar line and where a repeated passage begins or ends. Version 2 is the detector at `cd8e00f`. We tested both on identical bar features, with no adjustment to the human timestamps. A chorus loop counts only when **both** ends are within three seconds of the same annotated chorus. These are timestamp comparisons. The player also snaps loop points to beats and preserves the current position within a bar on a jump during playback.

### Held-out results, 60 recordings

**Version 3 found 320 of 565 internal boundaries within one second, up from 251.** Time labeled chorus improved on 40 recordings, declined on 15 and tied on five. Precision and recall both improved for chorus time, from .57 and .45 to .67 and .71.

| Measure | v2 F1 | v3 F1 | v3 precision | v3 recall | 95% interval for Δ F1 |
|---|---:|---:|---:|---:|---:|
| Internal cuts ±1 s | .443 | .557 | .55 | .57 | +.057 to +.171 |
| Internal cuts ±3 s | .594 | .627 | .62 | .64 | −.017 to +.084 |
| Chorus starts ±3 s | .381 | .494 | .51 | .48 | −.001 to +.229 |
| Chorus loops ±3 s | .214 | .286 | .29 | .28 | −.018 to +.163 |
| Chorus time | .505 | .690 | .67 | .71 | +.105 to +.273 |
| Verse time | .492 | .601 | .49 | .77 | +.062 to +.162 |
| Intro time | .501 | .635 | .71 | .58 | +.015 to +.246 |
| Outro time | .301 | .331 | .29 | .38 | −.047 to +.108 |

F1 combines precision and recall using pooled counts or seconds. Intervals come from 10,000 paired bootstrap draws of whole recordings (seed 42). The strongest evidence is for more precise cuts and better time labels. The intervals for chorus starts and whole loops include zero. Aligning the first musical bar as a sensitivity check gives .500 → .680 for chorus time and .167 → .226 for loops.

**The next problem is where a chorus ends.** Of 173 human chorus runs, v3 matched 83 starts and 48 whole loops (v2 matched 57 and 32). Even ignoring labels, only 58 individual spans fit both ends, compared with 59 before. Better naming explains much of the gain. Test combining adjacent sections and trimming a repeated passage at the point its music diverges. Score wrong starts and wrong ends separately on a new set. No Hands went from zero to three complete matches out of four. Need You Now fell from two to zero out of three.

Another failure mode is predicting a chorus on every recording. Two references had no chorus label, including one using generic “section” labels almost throughout. Both count against precision. Add examples with verified absence of a chorus to test whether to withhold the label.

### How much can better labels alone fix?

On the same 60 recordings, an oracle that knows the annotations can pick only correct loops and omit every false positive. The numbers below are **upper bounds for each set of permitted edits** at ±3 s, with the song's existing bar grid and silence trim. They describe what we could represent if we knew the answers. They do not estimate performance on new music.

| Allowed edits | Complete loops out of 173 | Maximum loop F1 |
|---|---:|---:|
| Pick individual existing sections | 58 | .502 |
| Also join neighboring sections | 78 | .622 |
| Recut on eligible bars with the four-bar minimum | 167 | .982 |
| Recut on any bar with a one-bar minimum | 173 | 1.000 |

The oracle keeps each chorus separate, including room for an intervening non-chorus section. With zero false positives, F1 equals twice the number of hits divided by hits plus 173. For a different metric, **chorus time**, choosing which existing sections to label chorus can reach .863 F1. Long stretches of correct chorus time can coexist with unusable loops.

### Offline endpoint experiment

We fitted a logistic regression on the 40 development recordings to score candidate spans of 4–32 bars. Its inputs include the v3 scores at both ends, local changes in the stems, phrase length and whether a repeating passage diverges beyond its edges. For each v3 call we allowed up to four bars of adjustment at either end, penalized loss of overlap with the original, and kept four bars between runs. We selected these settings with five-fold comparisons within the development group. The probe returns chorus spans only. It does not change the player's sections.

On a **retrospective** replay of the previous 60, the same 163 predictions went from 48 to 54 correct loops. Loop F1 went from .286 to .321, with a paired 95% interval for the change of −.006 to +.079. Eight songs gained at least one match and three lost one or more. Chorus start F1 went from .494 to .512 and chorus time from .690 to .697. This is a lead to verify on fresh recordings. It still leaves the number of chorus calls fixed and can't recover a missed chorus.

```sh
uv run --python 3.11 --with numpy python scripts/section_limits.py --split test
uv run --python 3.11 --with numpy --with scipy==1.16.3 python scripts/section_refinement.py
```

### Data and split

- **21 original uploads** for development, listed below. These use cached production MP3s and production bar grids. Some recordings have different amounts of silence or different edits from the annotated audio.
- **100 additional recordings** (about 6 h 11 min) from [M-A-P's Harmonix BigVGAN archive](https://huggingface.co/datasets/m-a-p/harmonixset_bigvgan/tree/28b5a52a19fe4e0e739405b84031928ebfc1eae3). We matched track IDs to [Nieto et al.'s Harmonix Set](https://github.com/urinieto/harmonixset/tree/64abeb509429e73d74559fb98e621dac866efea1/dataset) and used its original segment annotations. The archive uses different source audio from production. For example, Gold is 22.05 kHz mono. We decoded to 44.1 kHz stereo and ran the project's HTDemucs and beat_this locally. No annotated beats went into either detector.
- [The fixed list](sections-100.txt) is in ascending order of the SHA-256 of the Harmonix file ID, keeping the first song for each exact artist credit after excluding credits on the original 21. The first 40 are for development and the last 60 were reserved before tuning. Credits can differ across collaborations or remixes. Both versions of Let It Rock are in the test group. The test songs include 23 pop, 10 hip-hop and 8 dance/electronic recordings, so the scores mostly describe popular music.
- Keep the three groups separate. The original uploads and the new recordings differ in alignment and source quality. A score on the 60 test songs estimates performance on that source. It doesn't measure the fraction of all uploads that would sound correct. The test group has now been evaluated. Reserve another group before selecting a future detector.

### Reproduce

Run from the repo root with ffmpeg on PATH. The preparation step needs no site credentials or cloud compute. It fetches the selected WAVs by byte range, verifies the beat tracker checkpoint, and uses the vendored separator with 10% overlap, batches of four and float32 on MPS (CPU fallback). Downloads and CPU analysis overlap with the next separation. It keeps only bar features, grids and the beat tracker checkpoint in the benchmark cache. Interrupting and rerunning skips completed tracks. Use `--split dev` to prepare just the first 40.

```sh
uv run --python 3.11 --with beat-this==1.1.0 --with demucs==4.0.1 --with scipy==1.16.3 python scripts/section_corpus.py --split train100
uv run --python 3.11 --with numpy python scripts/sections-eval.py --v3 --split dev
uv run --python 3.11 --with numpy python scripts/sections-eval.py --v3 --split test
uv run --python 3.11 --with numpy python scripts/sections-eval.py --v3
```

The last command replays the **original 21**. The script caches human annotations on first use. It prints per-song results and pooled counts, precision, recall and F1 with paired bootstrap intervals. The separate first-music alignment check never searches for the best internal matches. The older `bigvgan-bars-v1` cache and the original uploads' `bars-v1.npz` files under `~/.cache/stemplayer-sections-eval` still work for comparisons through v4.

On an M4 the first 23 recordings used download prefetch and serial separation and analysis. The other 77 also overlapped analysis on the CPU with separation on the GPU. Excluding the first track of each batch, throughput rose from 15.2 to 19.3 seconds of music per second of processing. The batches contain different recordings, so this is an observed throughput comparison. Replaying the detector comparison with cached features needs only NumPy.

### How the detector changed

1. Each bar is compared with distant bars using chroma, vocal level and mix level. A column follows a fixed time shift in bars. A strong run in a column means the same passage occurs elsewhere. A drop can mark the end of the passage even if both parts have the same volume.
2. The cut score combines changes in those runs, changes in stem levels, drum activity, harmony and brightness, and evidence from changes four or eight bars away. An almost constant passage cannot split on phrase length alone. Dynamic programming favors four- and eight-bar phrases and allows a pickup or short ending.
3. The chorus score favors the two strongest repeats, discounting similarities shared by the entire song. It also considers stem levels and position. The intro and outro rules apply to the outermost sections instead of swallowing every quiet verse at the ends.

We estimated initial weights by regularized logistic regression on development examples (nearest bar to an internal start, or bar midpoint inside a chorus). We rounded and adjusted the weights using the original uploads and development recordings. They are fixed in `section_scores`. The score thresholds are operating points, not probabilities. Short passages under 16 musical bars and incomplete feature sets keep the earlier method. The existing background upgrade path lets older analyses play while version 3 is computed.

### Development results

| Pooled F1 | Original 21, v2 → v3 | Additional 40, v2 → v3 |
|---|---:|---:|
| Internal cuts ±1 s | .321 → .376 | .497 → .621 |
| Internal cuts ±3 s | .507 → .526 | .617 → .684 |
| Chorus starts ±3 s | .342 → .516 | .457 → .560 |
| Chorus loops ±3 s | .205 → .250 | .248 → .395 |
| Chorus time | .609 → .712 | .550 → .737 |
| Verse time | .491 → .560 | .463 → .583 |
| Intro time | .606 → .608 | .651 → .699 |
| Outro time | .553 → .469 | .355 → .397 |

The original 21 lost outro recall (.81 → .52). On the 40 development tracks, Moves Like Jagger went from one complete chorus match to three. Not Myself Tonight regressed from .800 to zero loop F1. On the Mac, the median time to go from cached bar features to sections across the 61 development recordings was 2.62 ms for v2 and 1.65 ms for v3 (three passes each). This excludes audio decoding, separation, beat tracking and feature extraction.

## Original 21 recordings

Songs from the [Harmonix Set](https://github.com/urinieto/harmonixset), whose sections were annotated by people, used to measure `modal/analysis.py`'s sections. `scripts/sections-eval.py` reads this table, fetches the stems from production and the annotations from GitHub, and scores them. Each was picked so that the version linked is the length of the one annotated: an Apple Music link has the job find a YouTube upload within a few seconds of the album version.

| Song | Genre | Link | Harmonix |
|---|---|---|---|
| Rolling in the Deep (Adele) | Pop | `rYEDA3JcQqw` | `0485_rollinginthedeep` |
| Just the Way You Are (Bruno Mars) | Pop | `wGUKBXpfU1o` | `0427_justthewayyouare` |
| Wonderwall (Oasis) | Rock | `FVdjZYfDuLE` | `0321_wonderwall` |
| Gangnam Style (PSY) | Dance | `bbrkFYjhyAE` | `0388_gangnamstyle` |
| Blackened (Metallica) | Metal | `https://music.apple.com/us/song/blackened/1433827898` | `0027_blackened` |
| Our Song (Taylor Swift) | Country | `https://music.apple.com/gb/song/our-song/1440803024` | `0852_oursong` |
| Bring Me to Life (Evanescence) | Rock | `oNQCJwf779U` | `0038_bringmetolife` |
| Hips Don't Lie (Shakira) | Latin pop | `H2wKAjN8Y7w` | `0719_hipsdontlie` |
| Times Like These (Foo Fighters) | Alternative | `https://music.apple.com/us/song/334812020` | `0292_timeslikethese` |
| Boogie Wonderland (Earth, Wind & Fire) | Funk/disco | `https://music.apple.com/us/song/boogie-wonderland/206175402` | `0352_boogiewonderland` |
| Love the Way You Lie (Eminem) | Hip-hop | `https://music.apple.com/us/song/love-the-way-you-lie-feat-rihanna/1446626463` | `0439_lovethewayyoulie` |
| I Got Mine (The Black Keys) | Rock | `https://music.apple.com/us/song/1052967340` | `0134_igotmine` |
| Fell On Black Days (Soundgarden) | Grunge | `https://music.apple.com/us/song/fell-on-black-days/1440855431` | `0091_fellonblackdays` |
| Call Me Maybe (Carly Rae Jepsen) | Pop | `https://music.apple.com/us/song/call-me-maybe/1440874008` | `0043_callmemaybe` |
| E.T. (Katy Perry) | Hip-hop | `https://music.apple.com/us/song/e-t-feat-kanye-west/716085557` | `0379_et` |
| Alejandro (Lady Gaga) | Dance | `https://music.apple.com/us/song/alejandro/1476727671` | `0332_alejandro` |
| Good Feeling (Flo Rida) | Hip-hop | `https://music.apple.com/us/song/good-feeling/613867349` | `0396_goodfeeling` |
| Rehab (Rihanna) | Pop | `https://music.apple.com/us/song/rehab/1441154568` | `0876_rehab` |
| Somebody That I Used to Know (Gotye) | Pop | `https://music.apple.com/xk/song/somebody-that-i-used-to-know-feat-kimbra/1445886556` | `0494_somebodythatiusedtoknow` |
| S&M (Rihanna) | Dance | `https://music.apple.com/us/song/s-m/1440895995` | `0492_sm` |
| Titanium, radio edit (David Guetta) | Dance | `4-4aylT23Ng` | `0519_titanium` |

## Earlier experiment, 2026-12-17

Run the comparison from the repo root with

```sh
uv run --python 3.11 --with numpy --with scipy python scripts/sections-eval.py --soft
```

This run used all 21 songs, the detector at `cd8e00f`, cached decoded production MP3s and bar grids, and [Harmonix annotations at 64abeb5](https://github.com/urinieto/harmonixset/tree/64abeb509429e73d74559fb98e621dac866efea1/dataset/segments). The script caches annotations and stems under `~/.cache/stemplayer-sections-eval`. A cold run needs ffmpeg and access to the already split songs. Comparison stops if a song is missing. The benchmark measures the detector's timestamps on those grids. It doesn't rerun separation, measure playback latency or simulate the phase-preserving seek while playing.

**The player offers 200 internal jumps. 106 are within three seconds of a human boundary and 67 are within one second.** Of 49 predicted chorus spans, 20 start within three seconds of an annotated chorus and 12 match at both ends.

### Version 2 vs. a penalty for long sections

The primary scores use the timestamps as supplied. Precision is the fraction of predictions that match, recall the fraction of the reference recovered. F1 is their harmonic mean, using counts or seconds pooled across songs. The last column shows the change in F1 over 10,000 paired bootstrap samples of whole songs (seed 42, 2.5th to 97.5th percentile).

| Measure | v2 precision | v2 recall | v2 F1 | Candidate F1 | 95% interval for change |
|---|---:|---:|---:|---:|---:|
| Internal cuts ±1 s | .34 | .31 | .321 | .326 | −.010 to +.025 |
| Internal cuts ±3 s | .53 | .49 | .507 | .512 | −.013 to +.024 |
| Chorus starts ±3 s | .41 | .29 | .342 | .410 | −.015 to +.173 |
| Chorus loops, both ends ±3 s | .24 | .18 | .205 | .213 | −.022 to +.049 |
| Time labeled chorus | .68 | .55 | .609 | .657 | +.011 to +.102 |
| Time labeled verse | .39 | .67 | .491 | .520 | −.021 to +.086 |
| Time labeled intro | .44 | .97 | .606 | .606 | 0 |
| Time labeled outro | .42 | .81 | .553 | .553 | 0 |

Version 2 can put almost a whole song into one section. In Bring Me to Life it labels about 163 seconds as one verse, and in Rehab about 168. The candidate adds `8 × max(0, bars / 16 − 1)²` to each span's cost during segmentation. A 32-bar span costs one extra cut. A long span can still win, and the usual label merging still runs. Only the benchmark opts in.

The candidate matches 25 of 68 chorus starts and 13 complete loops. It recovers about 127 additional seconds of chorus. All six songs whose chorus overlap changes improve, including Bring Me to Life (.000 → .626) and Rehab (.000 → .351). Neither gains a complete loop. It also adds 12 internal cuts for just four extra matches. We dropped this candidate. The 21 songs informed both the original tuning and the choice of penalty, so these intervals describe variation within this sample. They don't establish the gain on unseen songs.

### Lessons from the first experiment

1. **Check the recording and timing first.** Uploads can start at different points. As a sensitivity check the script also shifts the first annotated musical instant onto the first playable bar, once for both variants. Version 2 → candidate F1 becomes .569 → .581 for cuts within three seconds, .410 → .492 for chorus starts, .274 → .295 for loops, and .622 → .663 for chorus time. Neither clock resolves a different edit. Hand-check the audio editions and mark chorus endpoints on a fresh set of exact uploads, including songs with no chorus. Freeze those references before tuning.
2. **Find the end of the repeated passage.** Ignoring labels, 40 of 68 chorus starts have a playable start within three seconds, but just 20 have a single playable span matching both ends. That caps what renaming existing sections can recover. Test extending and trimming across neighboring cuts where the same sequence of vocal and backing chords repeats in other choruses. Rank changes by both-end F1 and check that ±1 s boundary precision holds up.
3. **Separate naming errors from missing cuts.** Only 20 of those 40 starts carry the chorus label. Compare the repeated vocal melody across candidate spans before choosing the loudest group. Check quiet sung openings separately. The v2 intro rule labels 639 seconds as intro against 292 annotated.

### Scoring details

- Drop the player's start/end silence and the reference's silence/end markers. Compare all remaining internal starts one-to-one, including separate annotated phrases with the same label. The first musical section can be a chorus but isn't an internal cut.
- For chorus targets only, join adjacent chorus phrases. Include `chorusinst`, exclude pre- and post-choruses. A loop must match both endpoints of the same run. This tolerance measures approximate musical structure, not sample accuracy.
- Compare label durations by exact interval overlap. Count `verse2` as verse. Harmonix has additional labels such as bridge, solo and pre-chorus. A prediction of verse over a bridge counts against verse precision. There is no single overall label accuracy here.

## Original benchmark with fitted offsets

`scripts/sections-eval.py` runs `analysis.sections` on each song's stems and bar lines, as the GPU job does, and compares it with the annotation:

- **Boundaries.** An annotated boundary inside the song (not its first or last) is found if one of ours is within 3 s of it, each of ours matching once. P is the share of ours that match, R the share of the annotation's we find.
- **Chorus.** At 0.5 s steps: of the time we call chorus, the share annotated as one (P), and of the annotated chorus, the share we call chorus (R).
- **Offset.** Uploads trim or keep silence the annotated audio didn't, so each song is scored at the fixed shift, within ±10 s, that lines up the most boundaries. Most need under 3 s; a bigger one suggests a different edit.

Harmonix's labels are finer than ours (pre-chorus, post-chorus, bridge, solo): only the chorus is compared by name.

## Results

| | Boundaries P | R | F | Chorus P | R | F | No chorus |
|---|---|---|---|---|---|---|---|
| First version, 13 songs tuned on | 0.65 | 0.60 | 0.62 | 0.71 | 0.39 | 0.50 | 5 |
| First version, 8 held out | 0.64 | 0.68 | 0.66 | 0.78 | 0.47 | 0.59 | 2 |
| First version, all 21 | 0.65 | 0.63 | 0.64 | 0.74 | 0.42 | 0.54 | 7 |
| **Version 2, 13 tuned on** | 0.65 | 0.59 | 0.62 | 0.60 | 0.53 | 0.56 | 1 |
| **Version 2, 8 held out** | 0.65 | 0.67 | 0.66 | 0.80 | 0.59 | 0.68 | 1 |
| **Version 2, all 21** | 0.65 | 0.62 | 0.63 | 0.68 | 0.55 | **0.61** | 2 |

Per song with version 2 and fitted offsets

| Song | Offset | Boundaries P | R | Chorus P | R |
|---|---|---|---|---|---|
| Rolling in the Deep (Adele) | -0.7 s | 0.80 | 0.67 | 0.93 | 0.96 |
| Just the Way You Are (Bruno Mars) | -0.0 s | 0.83 | 0.71 | 0.80 | 0.64 |
| Wonderwall (Oasis) | -2.3 s | 0.67 | 0.36 | 0.70 | 0.83 |
| Gangnam Style (PSY) | +0.6 s | 0.53 | 0.82 | 0.23 | 0.32 |
| Blackened (Metallica) | -0.2 s | 0.39 | 0.70 | 0.09 | 0.10 |
| Our Song (Taylor Swift) | +6.8 s | 0.50 | 0.50 | 0.51 | 0.49 |
| Bring Me to Life (Evanescence) | -0.0 s | 0.60 | 0.27 | – | 0.00 |
| Hips Don't Lie (Shakira) | -0.0 s | 0.69 | 1.00 | 1.00 | 0.37 |
| Times Like These (Foo Fighters) | -1.8 s | 0.83 | 0.36 | 0.57 | 0.81 |
| Boogie Wonderland (Earth, Wind & Fire) | -0.1 s | 0.73 | 0.50 | 0.16 | 0.15 |
| Love the Way You Lie (Eminem) | +0.9 s | 0.82 | 1.00 | 0.95 | 0.69 |
| I Got Mine (The Black Keys) | -1.9 s | 0.92 | 0.73 | 0.81 | 0.88 |
| Fell On Black Days (Soundgarden) | -2.1 s | 0.50 | 0.36 | 0.18 | 0.08 |
| Call Me Maybe (Carly Rae Jepsen) | -0.8 s | 0.75 | 0.60 | 0.74 | 0.83 |
| E.T. (Katy Perry) | -0.1 s | 0.88 | 0.78 | 0.70 | 0.96 |
| Alejandro (Lady Gaga) | -0.0 s | 0.73 | 0.80 | 0.98 | 0.94 |
| Good Feeling (Flo Rida) | -0.0 s | 0.54 | 0.88 | 1.00 | 0.33 |
| Rehab (Rihanna) | -0.0 s | 0.60 | 0.25 | – | 0.00 |
| Somebody That I Used to Know (Gotye) | -0.0 s | 0.60 | 0.38 | 0.86 | 1.00 |
| S&M (Rihanna) | -1.3 s | 0.81 | 1.00 | 0.95 | 0.58 |
| Titanium, radio edit (David Guetta) | +9.8 s | 0.38 | 0.67 | 0.00 | 0.00 |

Boundaries: P 0.65, R 0.62, F 0.63. Chorus: P 0.68, R 0.55.

Blackened has long instrumental passages and is cut too often. Bring Me to Life and Rehab get no chorus. Our Song and Titanium need the largest fitted shifts (+6.8 s and +9.8 s), which may indicate different edits. The fitted shift uses the boundaries being scored, so this result is optimistic for navigation.

## What changed while tuning

The first version cut on what's playing (stem levels, drum bands and onsets, chords, the brightness of the other stem) and called the chorus the loudest part whose bar-by-bar chords repeat at 0.97 or more. In rock, distorted guitars flatten the chords until every pair of sections matches at 0.85–0.97, so it found no repeated part, and no chorus in 7 of 21 songs.

Tuned on the first 13 songs, then checked on the last 8:

- **Repetition as a cutting feature** (Serrà et al. 2012's lag matrix). Boundary R on the 13 went from 0.60 to 0.76, but on the 8 it cut pop choruses apart, and chorus F there fell from 0.59 to 0.43. Dropped.
- **Parts by shared repetition, alone.** Same result: better on the 13 (chorus F 0.66), worse on the 8.
- **Kept: the strict chord match first, shared repetition when it finds nothing.** Two sections are the same part when half or more of their bars repeat each other (each bar's chords over the next 4 bars, less the song's average, matched with its nearest 6% of bars both ways), the share rising to 0.9 until the loudest repeated part is under 60% of the song. The only version better than the first on both the 13 and the 8.

Also tried and dropped: a lower cut cost (5 or 6), scoring parts by the voice's level or how often they repeat as well as loudness, and placing the 4-bar context behind or around the bar. Choosing between these few fixed versions used the 8 as well, so they aren't a fully clean check.
