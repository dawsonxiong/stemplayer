# Reproducing the structure study

The [first protocol](protocol.md) fixes the original comparison. The [follow-up plan](followup.md) explains the additional experiment. All reported numbers use unshifted references. Replaying `scripts/sections-eval.py --split holdout` with the existing weights gave 145 hits from 293 calls against 296 choruses on the historical 100, F1 49.2%. The v6 rows in this study use the same algorithm refitted on each comparison's training data.

## Why change the architecture?

A phrase classifier cannot recover a transition while a frozen chorus occupies those seconds. [Earlier work](../roles/README.md) found 104 of 315 post-chorus seconds already inside locked choruses. A separate concern is that optimizing label duration gives little weight to an error of a few bars at one endpoint. We tested both ideas.

1. [Bar model](../../../scripts/structure_net.py). From the same stems and beat grid used by v6, extract bar features, vocal energy, relative stem levels, changes over one and four bars, position and evidence of repeated passages. Build four matrices comparing a passage to earlier and later music using backing and vocal-plus-backing similarity separately. Fixed shifts compare four bars either side. Five residual convolutions with dilations 1, 2, 4, 8, 1 operate at one vector per bar. After layer two the linked version passes learned features between matched passages. The local control retains all input cues.
2. Supervise the role at the bar midpoint, a trailing class, internal boundaries, chorus entries and exits and individual role starts. Mask ambiguous roles and padding. Use inverse frequency raised to 0.4 for role loss. Train on CPU for 18 epochs with AdamW and average logits from seeds 0, 1 and 2. The trailing class is auxiliary. Playable edges follow the existing silence trim.
3. [Joint search](../../../scripts/structure_decode.py). Use v6 and new event logits equally for cuts. A dynamic program over previous boundary and role scores the entire timeline. It balances within-phrase agreement, onset evidence, likely neighbors and a soft length prior. Legal cuts may be two bars apart. Keep same-name jumps except within a contiguous chorus. A pre-chorus can win even when the old detector would have frozen a longer chorus.
4. [Follow-up](../../../scripts/structure_followup.py). The previous out-of-fold span selector scores plausible chorus intervals using blended timing evidence. Use the best start and end votes to help the search enter and leave chorus. The path can override them. The training distribution of the selector contains v6 scores alone, so treat its outputs as evidence rather than calibrated probabilities.

Guided is the [previous role model](../roles/method.md) with its original merge policy. The keep control restores the span selector's cuts with identical names. Local removes hidden-state exchange. Joint omits the soft span evidence. Supported includes it. Three-seed linked weights, v6 controls and the trained selector for the 617-song fit are in [supported.npz](supported.npz), SHA-256 `41bb024570de25dfcef22a4833b7d8edcd2a980f02844db8f99d65832b5332dd`. Each evaluation uses the corresponding refit. The final nine require a separate 558-song fit because the 617 contain some of their artists.

## Inputs and scoring

[Groups](groups.csv) · [Primary credit clusters](artists.csv) · [First reserve](reserve.csv) · [Final reserve](last.csv) · [Final training list](last-train.txt)

These are reconstructed Harmonix recordings. The [corpus reader](../../../scripts/section_corpus.py) pins the audio archive and annotation revision. The earlier [corpus instructions](../section-study/method.md) and [role study](../roles/method.md) cover the previously cached features. The current Mac has all the required features, reference labels and beat annotations. The overlap audit checked normalized primary artist, normalized title, MusicBrainz ID and AcoustID. Aliases, collaborators and reconstruction artifacts remain possible.

Use the [same role mapping](../../../scripts/role_data.py) and [time counts](../../../scripts/role_metrics.py) as the guided baseline. Hit time is exact overlap. Known duration accuracy divides summed hits by known reference seconds. Macro pools time within each role, calculates F1, then gives each of nine roles equal weight. An absent class scores zero even in bootstrap draws. Extra predictions outside annotated time can reduce F1. Historical chorus time includes predictions during ambiguous sections. The canonical chorus metric excludes those seconds. Complete loops require both endpoints of the same contiguous chorus run, with one-to-one matching.

The columns lower and upper are 95% paired percentile intervals for the difference from guided, in fractions. All variants use identical resamples. The 371-song estimates condition on the three fits. Artist resampling is an additional sensitivity check. No interval captures variation across new training runs, model choices or audio sources.

## Offline replay on this Mac

Run from the repository root. The local Python 3.11 environment uses torch 2.16.0, beat-this 1.1.0, demucs 4.0.1 and scipy 1.16.3. The audio path uses ffmpeg and cached checkpoint hashes. No services or tokens are needed.

```sh
LAB="$HOME/.cache/stemplayer-sections-eval/structure-v1"
PY="$LAB/venv/bin/python"
"$PY" scripts/sections-eval.py --split holdout
for split in dev check test; do "$PY" scripts/structure_study.py "$split"; done
"$PY" scripts/structure_audit.py
for split in dev cross last; do "$PY" scripts/structure_followup.py "$split"; done
```

Replay regenerates the CSVs, per-song counts and prediction timelines in the cache. The copies in this directory are static. The nine-track and 44-track results refer to different candidates. Both sets have now been evaluated.

To refit using cached data, choose a new output folder. Fit commands refuse to overwrite training directories. The first two stages refit v6, the span selector and the guided naming networks on the same data. The selector and naming models train on predictions from held-out groups. The last four fits each train both sides of a comparison.

```sh
OUT=$(mktemp -d "$LAB/refit.XXXXXXXX")
for mode in development full; do "$PY" scripts/structure_data.py "$mode" --out "$OUT"; done
for mode in small final pack dev check test; do "$PY" scripts/structure_study.py "$mode" --out "$OUT"; done
"$PY" scripts/structure_audit.py --out "$OUT"
for mode in pack fit-outer0 fit-outer1 fit-outer2 fit-last dev cross last; do
  "$PY" scripts/structure_followup.py "$mode" --out "$OUT"
done
"$PY" scripts/structure_decode.py --model "$OUT/supported.npz" --song 0001_12step
```

Only explicit preparation needs public data access. For missing reserve data use `structure_data.py prepare` and `structure_followup.py prepare`. Use `structure_audit.py --prepare` after scoring the 44 if their reference beats are missing. These use the same pinned sources. The complete training cache is a prerequisite for refitting.
