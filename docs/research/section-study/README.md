# Finding the chorus and choosing a loop

**Use whole-span scoring as the next navigation prototype. Keep v6 in the player while testing loop points separately.** On 74 previously unused songs, the planned candidate found 120 of 207 annotated chorus runs, up from 103 with exactly the same number of calls. Complete-loop F1 within three seconds rose from 49.9% to 58.1%. The gain was **8.2 points** (95% paired song bootstrap interval +1.4 to +15.4). On a stricter test tied to the annotated beats, it gained just one match.

This was a local, offline evaluation after downloading the public recordings and annotations. No production inference, model replacement or deployment. [Method and reproduction](method.md) · [Comparison plan](protocol.md) · [Results and intervals](reserve-results.csv) · [Predictions by song](reserve-songs.csv) · [Signed errors](reserve-errors.csv)

## What changed

V6 commits to a sequence of cuts, labels each phrase and merges adjacent choruses. A correct exit can disappear before the detector decides which span is the chorus. The new selector scores *pairs of edges* for their chance of matching a complete run. It chooses non-overlapping runs across the song, penalizes changes to v6's chorus coverage, and fills in the remaining navigation cuts and names. This allows a missing chorus to appear, one long call to become two, and the last occurrence to have a different length.

The 100-song historical replay reproduced **145 hits / 293 calls / 296 references**. The candidate was chosen using 300 other songs. I kept 200 aside for a grouped rehearsal, then refitted on the original 500. The base weights matched v6 byte for byte. The [74 new songs](reserve.txt) share no normalized primary artist or title with the previous 621 or each other. Collaborations and aliases remain possible. No thresholds changed after development.

## Fresh results

All metrics below are pooled F1 percentages. One hit requires both endpoints to match the same chorus run, with each prediction and reference used at most once. Timing is median milliseconds from cached bars on the Mac.

| Method | Hits / calls | Loops ±3 s | Loops ±1 s | Beat test | Cuts ±1 s | Cuts ±3 s | Chorus time | ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| v6 | 103 / 206 | 49.9 | 37.8 | 22.3 | 69.8 | 78.5 | 77.6 | 3.56 |
| Average four timing heads | 111 / 203 | 54.1 | 39.5 | 22.4 | 69.9 | 78.9 | 78.6 | 3.50 |
| Span without coverage cost¹ | 104 / 161 | 56.5 | 40.8 | 23.9 | 71.3 | 81.8 | 68.2 | 3.99 |
| **Span, planned** | 120 / 206 | 58.1 | 38.7 | 22.8 | 70.6 | 80.9 | 78.1 | 4.89 |
| Span + repeat alignment | 122 / 204 | 59.4 | 40.4 | 23.4 | 71.1 | 81.4 | 77.9 | 5.37 |
| Joint sequence model | 122 / 220 | 57.1 | 38.4 | 23.0 | 70.4 | 81.7 | 79.0 | 3.70 |

¹ Also uses a higher threshold. It calls 45 fewer loops and loses more than nine points of chorus-time F1. The [development sweep](development.csv) separates the two effects.

- **Navigation improved at coarse resolution.** Cuts within three seconds gained 2.4 points (+0.6 to +4.2). Within one second the change was +0.8 (−1.0 to +2.6). Matching both ends of any section, regardless of label, improved from 52.9% to 56.4% at three seconds.
- **Final choruses explain nine of the 17 net gains.** Matches rose from 24 to 33 among 72 final occurrences. Earlier matches rose from 79 to 87. Per-song loop F1 improved on 21 songs, fell on 12 and tied on 41.
- **The change has costs.** The candidate labeled 4,910 seconds as chorus versus 5,472 for v6. Correctly covered time fell from 4,217 to 4,029 seconds. Higher precision kept time F1 similar, but users could still lose a long ending. The old [100-song regression](regression-results.csv) showed a 2.2-point decrease in chorus-time F1, while the [200-song validation](validation-results.csv) was nearly flat.
- **Abstention remains unresolved.** Both methods made six calls across two songs with no annotated chorus. Both references rely heavily on generic section labels. Neither method labeled any of the 432 annotated post-chorus seconds correctly. The evidence is insufficient for reliable post-chorus navigation.
- The repeat-aligned variant scored highest on the primary metric, two additional hits over the planned model. It did not lead in development or validation by a convincing margin. Treat that result as exploratory.

## The grid limits what a loop can mean

The independent beat check requires both endpoints within half an annotated beat and the same rounded number of beats. V6 got 46 matches and span got 47. The F1 change was +0.5 points (−2.5 to +3.6). At ±1 second, matches rose from 78 to 80. These checks do not establish an audible improvement.

The [post-hoc grid audit](grid.csv) found that **only 107 of 207** targets could pass the beat check on any pair of available edges, even ignoring minimum lengths and competing sections. Of the 100 unreachable runs, 87 had a rounded beat count indivisible by four. Even substituting the human downbeats left 86 of those 100 unreachable. A vocal pickup or a hand-marked transition can fall between downbeats. This also means a better downbeat tracker alone cannot resolve the mismatch.

Span gained 29 individual three-second matches and lost 12. **Twenty of the 29 gains** were on runs for which no available edges could pass the beat check. The new decoder frequently identifies the right passage without resolving the exact loop.

| Song | v6 → span | What happened |
|---|---:|---|
| No More Tears | 0 → 3 | V6 began all three calls in the pre-chorus. Span moved them about 21 seconds later. The annotated runs are 34 beats each. None fits the strict grid test. |
| Real Love | 2 → 4 | A 70-second call became two choruses with the bridge between them. |
| Impossible | 3 → 1 | Span shortened the second and last choruses by about 21 seconds each. |
| Everything You Want | 3 → 2 | The final double chorus became a single phrase, ending at 198.5 s instead of 219.0 s. |

## Next decision

I would separate the reference for a **jump** from the reference for a **loop**. On new, edition-matched recordings, mark the perceptual entry (including a vocal pickup) and independently choose acceptable beat-aligned wrap pairs. Compare a full repeated run with a single repeat in a blind listening test. Score jumps at several playback phases and loops across repeated wraps. Include verified chorusless recordings. Treat these 74 as regression data from now on.

The current corpus contains reconstructed audio and structural annotations. It has no independent judgments of seamlessness. All results here concern timestamps and labels.
