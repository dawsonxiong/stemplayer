# How the role models work

The question is whether knowing the rest of a song helps name a phrase. The [protocol](protocol.md) fixes the split, the primary comparison and the labels assessed. All models receive the same bar grid, local HTDemucs stems and reconstructed Harmonix recordings as the [section study](../section-study/method.md). The 465-song refits exclude training artists that also appear on the test list. Scores for this smaller refit on a new test set are not directly comparable to the earlier 500-song scores.

## Two tasks

**Given boundaries.** Preserve each human phrase, including adjacent choruses, in its supplied order. Project internal starts to the nearest musical bar, reserving at least one bar per remaining phrase. The first and last phrases extend to the playable edges. This removes the decision about how many phrases exist and where to separate them, subject to bar resolution. Each known reference phrase has one vote. Compare v6's naming rules with three learned models before any merging. The [confusion table](confusion.csv) reads from reference rows to predicted columns.

**Detected boundaries.** Make a complete timeline from audio features. Measure exact seconds shared with each label. Duration F1 is twice the overlap divided by total predicted plus reference seconds for that role, pooled across tracks. Macro F1 averages the nine role scores equally. Shared macro omits bridge, which the existing detector cannot emit. A class with neither predictions nor references scores zero under the project's convention, including in bootstrap draws. Also score jumps and complete chorus runs using the earlier mapping and one-to-one, unshifted endpoint tests. The rows called “chorus seconds” keep that mapping. The rows called “chorus” apply the study's exclusion of ambiguous times.

The role mapping groups numbered variants, miniverses with verses, solos and named instrument passages with instrumentals, and breakdowns with breaks. It retains the prior chorus definition. Generic labels and unrecognized names are unknown. Their annotated intervals contribute neither positive nor negative examples to the role metrics. All of their internal cuts still count for navigation. See [data preparation](../../../scripts/role_data.py) and [metrics](../../../scripts/role_metrics.py).

## Models

The base networks are refitted v6. For each training song, first-stage predictions come from a fit excluding its entire artist/title group. The second-stage training examples consist of both annotated phrase cuts and these held-out v6 cuts before merging. A detected interval gets a training label only when a known role covers at least half its duration. The same feature builder runs on both kinds of cuts.

Each phrase has position and duration, stem levels relative to the song, pooled bar features and v6 evidence inside and at its ends. Each learned variant sees this same input, uses inverse square-root class weights, trains for 14 epochs on CPU and averages logits across three initializations. “Local” still gets v6 scores and repetition cues that already use some song-wide information.

| Model | How phrases share information |
|---|---|
| Local | One independent classifier per phrase |
| Order | A bidirectional GRU reads the phrase sequence forward and backward |
| Graph | Compares each pair of phrases at eight relative positions using ordered vocal spectra, chroma, stem levels, drum texture, length and distance. Learned weights pool messages from earlier and later phrases separately before the bidirectional GRU. |

The pairwise network uses similarity to inform naming. It does not output or independently validate motif clusters. [Classifier source](../../../scripts/role_model.py) and [training and scoring](../../../scripts/role_study.py).

For end-to-end scores, the free versions name the original unmerged v6 phrases. The “locked” versions preserve all and only the chorus runs from the previous span selector, allowing the models to name the intervening material. **Guided** averages the local and graph models on those same spans. It requires a neighboring chorus for pre/post labels and adds one logit to instrumental when the original stem heuristic also favors it. **Trim** can reopen an internal phrase boundary to take a high-ranking pre- or post-chorus off the outside of a longer run. Adjacent equal labels merge under the existing rules. The code checks that guided kept the exact chorus runs and that the v6 control matched the runtime on every track.

## Development evidence

On 279 development tracks, the held-out v6 fits with supplied phrases correctly named only 25 of 256 pre-choruses and 1 of 112 post-choruses. They labeled 162 of 218 bridges as verse. In the [186-song validation](validation.csv), supplying the phrase cuts brought v6 to 66.4% accuracy. The local, order and graph models reached 73.1%, 74.2% and 74.0%. With detected cuts, the graph alone raised nine-role macro F1 from the span selector's 41.2% to 50.9%, but lowered complete chorus F1 from 53.5% to 48.6%. Guided reached 51.1% while retaining 53.5% on loops. Trimming gave 51.6% for roles and 51.1% for loops. That tradeoff motivated the planned choice of guided.

On the same validation tracks, 54% of reference post-chorus seconds were already inside the selector's chorus runs. Just 32% were in the immediately following spans eligible for the post-chorus label. These percentages are recall constraints for this particular naming rule, independent of how accurately it rates an eligible phrase.

## Reproduction

The run used the existing local cache under `~/.cache/stemplayer-sections-eval`. Fitted arrays and complete per-song outputs are in `roles-study-v1/development` and `roles-study-v1/full`. No files in the production model directory change. To replay the final results on this Mac with those assets and the cached Python environment, run from the project root.

```sh
run=(uv run --offline --python 3.11 --with beat-this==1.1.0 --with demucs==4.0.1 --with scipy==1.16.3 python -u)
"${run[@]}" scripts/role_study.py development --restore
"${run[@]}" scripts/role_study.py full --restore
```

For a refit, use a new directory. The previous training features and annotations are required. Only the optional `prepare` step fetches missing public test recordings and annotations. It uses the pinned archive, weights and beat tracker from earlier work. Invoke it before fitting if the 40 recordings are missing.

```sh
out=$(mktemp -d /tmp/role-study.XXXXXXXX)
for phase in development full; do
  "${run[@]}" scripts/role_data.py "$phase" --out "$out"
  "${run[@]}" scripts/role_study.py "$phase" --out "$out"
done
```

The local Python environment was Python 3.11 with NumPy 2.4.6, SciPy 1.16.3 and Torch 2.16.0. See [unit tests](../../../modal/tests/test_roles.py). Wall times in the generated CSV start at loaded bar arrays, exclude separation and disk access and include all model stages for the named method.

After evaluation, run `scripts/role_audit.py` with the same interpreter to derive the navigation view from saved timelines and check sensitivity to rare classes. This step reads the saved results, performs no inference and leaves the primary results intact. For a custom run, pass the path to its `full` folder. On the original machine, uv and Torch were using `/tmp/sections-next.Qz5R52Ka/uv` and `/tmp/sections-next.Qz5R52Ka/torch` as their respective cache roots. If present, set `UV_CACHE_DIR` and `TORCH_HOME` to those paths for offline replay.
