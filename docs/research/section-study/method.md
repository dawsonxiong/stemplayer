# Whole chorus spans and joint segmentation

This is an offline experiment. [The comparison plan](protocol.md) identifies the primary candidate and the one new test set. [The earlier notebook](../sections-set.md) defines the baseline. The scripts leave the player, cached jobs, earlier manifests, model files and analysis schema alone.

## Where v6 loses a phrase

I reproduced the unshifted [100-song benchmark](../sections-handoff.md) on the original features. V6 got 691/987 internal cuts within one second of 958 reference cuts, 760 within three seconds, and 145 complete choruses from 293 calls against 296 references. Its 49.2% loop F1 is consistent with a much higher 75.5% chorus-time F1. Getting most of the middle right is enough for time overlap.

The limits script also reproduced 164 possible hits with existing spans, 198 with merges and 285 with recutting. An oracle can abstain on every uncertain passage. Its F1 is an upper bound, not an achievable score at the same call volume.

I examined predictions on 300 development tracks, with each song scored by a v6 fit that excluded its group. Out of 865 chorus runs there were 449 hits and 416 misses. Among the misses, 149 had the start alone, 105 the end alone and 162 neither. Of 149 wrong endings with a correct start, the bar nearest the intended end was missing from the initial cut list 85 times, present but merged away 37 times, and still visible 27 times. The model's exit score was higher at the reference edge than the chosen exit in 60 cases, counting a missing terminal score as losing to an available reference score. These are diagnostics using nearest bars. They allow different interpretations from the ±3 second metric.

Three observations motivated the experiments.

1. **Boundary order matters.** On Spice Up Your Life, the detector began all three choruses four bars early on this grid, swallowing the pre-choruses. On Now I'm All Messed Up it put the first chorus at bars 22–26 instead of 14–22, exactly on the post-chorus. A repeated passage can be the wrong target every time. Anchoring every decision at the first predicted hook can propagate that error.
2. **Repeats need different lengths.** Of 286 last choruses with an earlier occurrence, only 126 were within one detected bar of the first occurrence's length. For intervening repeats it was 191/286. Adjacent annotations make a meaningful difference. Joining 1,033 chorus phrases produced 865 runs, 140 containing multiple phrases. A fixed repeat length or a trim-only rule would discard valid extensions.
3. **The benchmark rewards omission.** Of the 449 matches, 358 also passed ±1 second, 338 used both nearest musical edges and 346 had the same number of grid intervals as the projected reference. A detector can increase F1 by dropping ambiguous loops or moving by a whole bar. Neither action necessarily gives someone a better loop.

## What the scripts change

All candidates see the same bar grid and features. They reuse v6's timing and role networks. Only the decisions after those scores change. Each decoder returns a complete playable timeline for the musical portion of the song. These scripts do not handle short or gridless inputs outside this research corpus.

- **Average** uses the timing outputs of all four networks. V6 normally discards four outputs from each role network. This control holds the rest of v6 fixed.
- **Span** proposes 4–48 bar runs between the averaged phrase cuts and nearby peaks in the cut, entry or exit scores. It keeps the steady-passage veto. A regularized logistic regression estimates whether *both* ends fit one reference run within three seconds. It sees competing peaks, duration, position, support inside the run and activity on both sides. A dynamic program chooses any number of disjoint runs with at least four intervening bars. Each run earns its predicted probability minus 0.20, with a 0.01 cost per bar of disagreement with v6 membership. Empty selection is allowed. Remaining cuts outside the runs survive if they leave four bars. V6's role rules fill in the names.
- **Unprotected** uses the same fitted classifier at 0.26 with zero coverage cost. This is an operating-point comparison. Both the threshold and the coverage term change. The development sweep isolates them.
- **Aligned** adds explicit comparisons along the two strongest distant shifts in each of the vocal and backing similarity matrices. It tests whether both ends are supported at the same shift and whether the agreement extends outside the proposed phrase.
- **Sequence** learns a semi-Markov conditional random field over an entire song. Its two states are chorus phrase and other phrase. It learns transition costs from edge context and segment scores from duration, position and pooled role evidence. Training maximizes the probability of the annotated sequence using forward and backward passes. Annotations snap to musical bars, later labels win collisions and training phrases over 32 bars split evenly. Viterbi decoding allows longer spans, enforces the four-bar minimum and steady-passage veto, then applies the existing naming and merging rules. Quadratic inference memory makes this implementation a research reference for these song lengths.

See [span selection](../../../scripts/section_spans.py), [sequence model](../../../scripts/section_sequence.py) and [runner](../../../scripts/section_study.py). [Tests](../../../modal/tests/test_section_study.py) enumerate every segmentation of two tiny songs and compare the partition function and both gradients, among other checks.

## Data separation

The previous 500 training recordings contain the earlier 100, 48 and 64. I grouped the 500 by connected components of shared normalized primary artist or title. The 266 groups were sorted largest first, with ties in salted hash order, and assigned to the smallest fold. [The five folds](groups.csv) have 100 recordings each. Folds 0–2 were available for exploration. Folds 3–4 were withheld from every stage of the 300-song fit. All 500 were used before this study. The old 100-song holdout serves only as a regression check.

The fresh list was selected from the local copy of [Harmonix metadata](https://github.com/urinieto/harmonixset/blob/64abeb509429e73d74559fb98e621dac866efea1/dataset/metadata.csv) before tuning. Of 912 rows, 621 were already used, including the original 21 uploads. There were 290 other recordings up to ten minutes with usable artist and title strings. Excluding prior names left 79. I walked them in ascending SHA-256 order of the UTF-8 string `phrase-study-1:<File>`, skipping further matches within the new set. All [74 selected files](reserve.txt) existed in the same pinned BigVGAN archive. No replacement or exclusion was needed.

Names were case-folded, decomposed to ASCII, trimmed before common collaboration markers or parenthetical suffixes, stripped of leading “the ” and reduced to letters and digits. This limits overlap on the main credit. Aliases, side projects and featured performers can cross groups. John Mayer, for instance, is a featured performer on one reserved song and the primary artist on another. No nonempty MusicBrainz or AcoustID from the 74 matched a row outside the reserve. The sample includes 26 pop, 12 hip-hop, 10 dance/electronic, nine alternative and four country tracks. The source is reconstructed audio. No manually verified user uploads or listening panel entered the test.

## Development and validation

Every second-stage fit used predictions made by withholding whole groups from its base networks. The exploratory screen rotates those predictions across the first three folds. A training fold's predictions can come from a base model that saw another development fold. This makes the screen useful for choosing candidates only. The separate 200-song validation and 74-song reserve exclude their test songs and groups from every fit.

On those first 300 songs, the unprotected span selector moved from v6's 449/867 hits/calls to 423/705, raising F1 from .518 to .539 while losing hits. Lowering the threshold to .20 gave 449/791. Adding the .01 disagreement cost at that threshold gave 467/855 (.543). Adding alignment features gave 466/850. Mixing 25% interval intersection-over-union into the training target at .20 without a coverage term gave 419/788 (.507). I also screened 50% overlap, thresholds .15–.30 and coverage costs .01, .02 and .04. The modest coverage penalty preserved useful calls. There was little reason to pay for extra repeat features. These choices were frozen before comparing on new songs.

The [200-song rehearsal](validation-results.csv) improved from 292/581 to 310/568 against 586 runs. The change was +3.7 F1 points (paired 95% interval +1.5 to +6.0). F1 rose on 31 songs, fell on 14 and tied on 155. Cuts within a second rose from .695 to .705. Chorus-time F1 went from .777 to .779. Final chorus recall rose from 82/196 to 86/196. The interval for that change includes zero. I discarded a preliminary run after verifying that its base trainer had omitted v6's silence trimming and rounding. The corrected inputs and targets agree on all 500 songs.

- **Heard ’Em All** went from zero to two hits. One 51.5–110.2 s call became 51.5–71.1 and 90.7–110.2, leaving the annotated post-chorus out of the loop.
- **Sensual Seduction** went from one to three. The second and third calls had begun 16 and 32 seconds early. Both kept their ends and moved their starts.
- **Gives You Hell** fell from two to one. The selector dropped 120.1–139.3 even though the annotation is 119.5–139.3.
- **No chorus annotation** is a noisy negative class. Both methods made 11 calls across four validation tracks with no annotated chorus. Three of the four use generic “section” throughout most of the song. Unprotected selection cut that to seven, while going silent on 16 tracks overall.

## What the stricter checks mean

Scores use raw times and one-to-one matches. Pooled F1 is twice the matched count divided by calls plus references. For duration metrics the units are seconds. The intervals resample complete song pairs using the existing helper. They condition on the fitted models. They do not include variation from refitting. Only the planned primary contrast is confirmatory.

- “All sections” tests both ends regardless of name, including unmerged annotated phrases. “Loops nearest edges” projects onto available musical edges, clipping times outside the music. “Loops ±1 beat” uses one quarter of that song's median detected bar length.
- “Annotated beats” uses the independent Harmonix beats on the 74 new songs. It interpolates fractional beat positions and extrapolates the first and last beat intervals. Both ends must be within half a beat and rounded beat counts must agree. The loose ceiling checks whether *any* two available edges can pass that test, ignoring competing calls and minimum lengths. It is a recall ceiling.
- “Last recall” asks whether any call fits the last annotated run. The output duplicates the number of eligible songs in both denominator columns so the common F1 bootstrap computes recall. No-chorus songs do not contribute to this row.
- The error CSV records signed prediction minus reference in seconds and nearest-edge indices. Its closest call minimizes the larger endpoint error. It can be shared by two misses. Only the one-to-one metric is used for scores.

[The player](../../../app/lib/sections.ts) preserves phase during a playing jump. Loop endpoints round to beats. Internal musical edges are already downbeats to rounding precision. The final duration may fall between beats. The cache lacks the complete player beat timestamps, so a duration clamp, a playing jump, pickup syllables and audible wrap quality remain untested. A three-second hit cannot establish that a loop sounds clean.

## Reproduction

Run from the repository root. The [existing corpus instructions](../sections-set.md#reproducing-v6) cover the first 600 recordings. The new list, the fold assignments and the pinned feature pipeline are the inputs. The 500-song stage checks every fitted array against the existing v6 file. The evaluator checks its baseline timeline against the runtime implementation on every song.

The commands below assume the Python packages and features are already cached. On this Mac the original preparation used a separate uv cache and Torch home. The training runs used Python 3.11, NumPy 2.4.6, SciPy 1.16.3 and Torch 2.16.0. Only the optional `prepare` action fetches missing reserve data. It requires ffmpeg, the same Demucs weights and beat tracker as the original run. Each fit requires a new folder and leaves existing weights alone.

```sh
out=$(mktemp -d /tmp/section-study.XXXXXXXX)
study=(uv run --offline --python 3.11 --with beat-this==1.1.0 --with demucs==4.0.1 --with scipy==1.16.3 python -u scripts/section_study.py)

# Only if the public reserve is missing
# "${study[@]}" prepare

# The optional --screen includes the exploratory three-fold table
"${study[@]}" fit300 "$out/validation" --screen
"${study[@]}" validation "$out/validation"
"${study[@]}" fit500 "$out/full"
cmp "$out/full/base.npz" modal/section-v6.npz
"${study[@]}" regression "$out/full"
"${study[@]}" reserve "$out/full"
"${study[@]}" grid "$out/full"
```

The folders contain separate model files, the training IDs, pooled scores and intervals, individual calls, per-reference errors and timings. Timings cover one pass per track starting with loaded bar arrays, excluding audio preparation, file I/O, annotation scoring and training. They are descriptive and depend on concurrent load. The scores use all tracks. For later work the 74 are now regression data.

## Regression check on the previous 100

[All scores](regression-results.csv) use the full 500-song fits. Span gained 14 hits while making nine fewer calls. Its complete-loop F1 went from .492 to .548 (change +.056, paired interval +.025 to +.089). The changes in navigation were smaller, .711 to .727 for cuts within one second and .781 to .796 for cuts within three seconds. Final recall was 33/96 versus 35/96. Per-song loop F1 improved on 22, fell on five and tied on 73.

One cost was less chorus coverage. Span dropped from .755 to .733 chorus-time F1 (change −.022, interval −.045 to −.001). The unprotected selector reached .576 loop F1 yet fell to .687 for chorus time. It made 228 calls against 296 references. The aligned variant reached .552 and .746. These numbers show how choosing based on this set alone could favor a different method. I kept the original choice for the clean test.
