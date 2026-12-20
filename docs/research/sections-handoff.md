# Section detection handoff

Updated 2026-12-18. The goal is for **J/K and Loop it to land on the musical phrase the listener expects**. The biggest open question is how to choose the end of the last chorus. A second question is when the player should refrain from calling anything a chorus.

## Brief for a fresh agent

> Evaluate Section v6 independently. Reproduce the baseline, inspect representative mistakes and write down your own explanation before reading the proposed experiments below. Challenge whether the benchmark captures what sounds good to loop. Pick the most promising failure mode, test one simple fix against a different approach and explain which songs benefit or regress. Keep the work local on this Mac, preserve the current workspace and reserve fresh data before tuning. Give us a recommendation backed by measured results.

## Start here

Work in `/Users/dawson/Developer/stemplayer` on the user's Mac. Read the project instructions and [benchmark notebook](sections-set.md). At handoff, the detector, weights, scripts, tests and results are local changes on `main` at `cd8e00f`. They are uncommitted, unpushed and undeployed. A clean checkout at that commit has v2. Use the existing workspace and check `git status --short` because many of the files are untracked.

Keep compute local. The user specifically declined paid Modal runs. No production calls are needed to replay the main benchmark. Don't deploy, commit, push or edit vendored `modal/stemsep/` without separate instructions. Use Node 22 and pnpm for the web project.

These commands take seconds with the current cache. Run them from the repo root.

```sh
uv run --python 3.11 --with numpy python scripts/sections-eval.py --split holdout
uv run --python 3.11 --with numpy python scripts/section_limits.py --version 6 --split holdout
```

Expect **145 matches, 293 predictions and 296 reference choruses**. Use the unshifted results. The original evaluation mode without a split can contact production and fit offsets to the answers. The [reproduction instructions](sections-set.md#reproducing-v6) include feature extraction, training and refitting v5.

## How far we got

All rows below use the **same 100 songs**. We replayed v2 through v6 at handoff. Earlier comparisons in the notebook used different song lists, which explains why v5 previously scored 50.6% on loops. The [per-song CSV](sections-holdout.csv) compares v5, the larger v5 fit and v6.

| Pooled F1 | Cuts ±1 s | Cuts ±3 s | Chorus starts ±3 s | Chorus ends ±3 s | Complete loops ±3 s | Chorus time |
|---|---:|---:|---:|---:|---:|---:|
| v2 | 46.5% | 61.1% | 33.8% | 31.1% | 20.0% | 48.1% |
| v3 | 56.4% | 67.2% | 50.2% | 51.6% | 35.0% | 68.3% |
| v4 | 66.8% | 73.0% | 55.2% | 58.3% | 40.3% | 69.9% |
| v5, 100 training songs | 67.5% | 74.4% | 59.9% | 60.9% | 42.8% | 73.3% |
| v5, 500 training songs | 69.6% | 76.2% | 64.9% | 60.8% | 47.4% | 74.7% |
| v6, 500 training songs | 71.1% | 78.1% | 68.3% | 61.1% | 49.2% | 75.5% |

One prediction can match one annotation. A loop needs **both ends** within three seconds of the same chorus run. Adjacent chorus annotations count as one run. Chorus time measures duration overlap. These metrics do not measure whether the audio sounds seamless when it wraps.

V6 gained 6.5 loop F1 points over the original v5, with a 95% paired interval of +2.1 to +11.1 points. More training data alone gained 4.7 points. The remaining 1.8 points over the larger v5 fit are uncertain (−1.6 to +5.3). V6 more clearly improved cuts and starts. Chorus ending F1 barely moved.

## What changed and what we tried

- **v2** used bar-level stem changes, dynamic programming and loud repeated harmony. A soft penalty on long sections improved chorus-time overlap on 21 uploads but recovered only one more exact loop. We dropped it.
- **v3** added phrase lengths, changes in long-distance repetition and better label rules. A [separate endpoint experiment](../../scripts/section_refinement.py) nudged existing calls by up to four bars. Its gain was uncertain and it could never recover a missing call.
- **v4** learned cuts, chorus membership, entry and exit from 48 bar features using two small temporal convolutional networks. The runtime uses NumPy. Training checks the exported scores against PyTorch.
- **v5** added 20 cues from isolated vocal spectra, preserving octave and beat order, and used entry and exit evidence when choosing cuts.
- **v6** added 16 nearby harmony and vocal comparisons at distances of 1, 2, 4 and 8 bars. Two networks score timing and two score phrase roles. The search favors four- and eight-bar phrases, requires four bars and vetoes cuts in steady passages. A strong transition score can trim the outside of a multi-phrase chorus. Older analyses remain playable during background upgrades. The player names and numbers pre- and post-choruses separately.
- **Development trials** included wider context, different repetition weights, directional changes in stem levels, phrase alignment and a shared loss for all roles. Several promising small-set gains shrank on larger samples. Compare alternatives on identical folds and retain simple baselines.

## Where v6 fails

| Of 296 annotated choruses | Start missed | Start matched, end missed | Both matched |
|---|---:|---:|---:|
| Earlier choruses | 60 | 28 | 112 |
| Last chorus of each song | 35 | 28 | 33 |
| Total | 95 | 56 | 145 |

Among correctly started choruses, 33/61 final choruses ended correctly versus 112/140 earlier ones. Of the 56 end errors, 32 were early and 24 late. Thirteen overruns were four or eight bars long. Check whether the last occurrence is extended, fades out, changes into a post-chorus, or simply comes from a different edit. These are hypotheses.

**Of the 151 missed loops, 19 already had an individual section fitting both ends, 34 more could be made by joining existing sections and 98 needed a different cut.** With perfect knowledge and no false positives, fixed spans allow at most 71.3% loop F1, merges 80.2%, and recutting at eligible bars 98.1%. These are representation limits. They do not predict generalization.

Pre-chorus time was 52% precise with 12% recall. There were **zero predicted post-choruses** against 734 annotated seconds. The label is supported but unproven. The four songs with no annotated chorus received 11 calls. Inspect Tennessee Me, Planet Rock, King of Rock and Swing before assuming all missing annotations reflect musical absence. For regressions, compare Girls on Film (0 → 3 complete matches) and Alone With You (3 → 2).

## Suggested next work, in order

1. **Audit the target before choosing a model.** Build a small error report on out-of-fold predictions from the training set. Save predicted and reference times, signed errors in seconds and bars, first/middle/last position, and whether a rename, merge or new cut could fix it. Listen to a sample of exact recordings where available. Check the beat grid, edits and annotation ambiguity. Verify how often the actual beat-snapped player loop sounds right. The cache stores features, so listening requires the matching source audio.
2. **Reserve a new evaluation set before tuning.** All prior test groups have been inspected. Keep the current 100 as a fixed regression set. Look for unused artist- and title-disjoint recordings and report how many survive deduplication. Favor exact upload editions and independently marked boundaries where possible. Include songs without choruses, instrumental music, extended endings and quieter hooks. Keep any deliberately difficult subset separate from representative scores.
3. **Compare distinct ideas.** First benchmark joining or trimming adjacent spans with v6 starts fixed. Then try making a chorus a whole-song decision by aligning the other occurrences and scoring where the vocal and backing parts diverge. Let the final repeat have a different length. Include a simple rule as a control. A fresh agent should challenge this direction if the audit finds a bigger cause. Preserve v6 weights and write candidates to separate paths.
4. **Test abstention and rare labels separately.** Compare a no-chorus option against the current calls. Track false calls per chorusless song alongside recall on songs with choruses. Evaluate whether showing pre/post labels helps listeners. Lowering a threshold alone produced many false post-choruses in development.
5. **Validate once on fresh songs.** Report true positives, calls, references, pooled F1, paired song-level intervals and representative wins and losses. Keep ±1 s navigation, chorus-time overlap, false positives and runtime visible. Suggested stretch targets are 55–60% complete-loop F1 and 80% cuts within three seconds. Treat them as planning estimates. If the gain is inconclusive, keep v6 as the baseline and document the experiment.

## Working files and checks

- [Runtime](../../modal/analysis.py) follows `bar_features` → `section_inputs` → `section_logits` → `learned_phrases` → `phrase_cuts`, `phrase_labels`, `phrase_roles` → `merge_sections`. [Model packaging](../../modal/app.py) includes v6 and the v4 fallback. Keep the Python and [browser](../../app/lib/analysis-schema.ts) versions in sync when promoting a detector. Inspect [player behavior](../../app/lib/sections.ts) and [upgrade handling](../../app/hooks/useSongAnalysis.ts).
- [Trainer](../../scripts/train_sections.py), [preparation](../../scripts/section_corpus.py), [metrics](../../scripts/section_metrics.py), [comparison](../../scripts/sections-eval.py) and [upper bounds](../../scripts/section_limits.py). The trainer defaults to writing the local model. Use `--output /tmp/section-candidate.npz` for experiments.
- [Training IDs](sections-train.txt) include the old 100, 48 and 64 plus 288 more. [Holdout IDs](sections-holdout.txt) add 100. The original 21 uploads are separate. The 600 reconstructed recordings use Harmonix annotations, BigVGAN audio, HTDemucs and beat_this. Results may differ on real uploads. All 600 feature files were present in `~/.cache/stemplayer-sections-eval/bigvgan-bars-v2` at handoff. Reuse them. Two downloads overlap one MPS separation and CPU analysis. A second CPU separation slowed the Mac. Unused MPS allocations are released between tracks.
- Repeated v6 training reproduced the 649 KiB weights byte for byte. Median cached inference was 4.07 ms on the M4. The last full verification passed 60 Python, 102 Vitest and 34 Chromium tests. A Cleaner Vocals timeout cleared on the full two-worker rerun. Typecheck and production build passed. Lint had warnings and repository formatting flagged the untouched `app/components/Home.tsx`. See [project commands](../../AGENTS.md). The handoff rechecked the cached v6 scores and limits.
