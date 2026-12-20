# What changes when a model can read the whole song?

**On 40 fresh songs the new naming stage correctly labeled 68.9% of the annotated music by duration, up from 64.6%.** It found bridges the player previously called verses. It also overused bridge on some late verses. I would prototype the new names with the previous navigation points and keep post-chorus labels experimental.

This study changes naming. It uses the [previous span detector](../section-study/README.md) for the chorus runs. The listening test's loop-point selector plays no part here. All models were refitted on the same 465 songs, excluding artists represented in the new test set by normalized primary credit. The production player was left untouched.

[Protocol](protocol.md) · [Method and replay commands](method.md) · [All scores and paired intervals](results.csv) · [Per-song navigation comparison](navigation.csv)

## When the phrase boundaries are supplied

The whole-song classifier assigned the correct role to **309 of 390** known phrases. The v6 rules got 272 right. Accuracy improved by 9.5 points (paired 95% interval +4.1 to +14.7). I counted adjacent chorus phrases individually in this test and excluded 23 ambiguous labels. The detector still has to work with the bar grid, so a reference phrase is represented by the bars closest to it.

| Classifier | Accuracy | Mean F1 across nine roles |
|---|---:|---:|
| v6 naming rules | 69.7% | 52.3% |
| Independent phrase classifier | 78.5% | 64.8% |
| Phrase sequence, both directions | 78.5% | 65.2% |
| Sequence and pairwise audio comparisons | 79.2% | 67.9% |

Most of the accuracy gain came from **learning to name each phrase directly**. Comparing phrases across the whole song added three correct decisions over the independent classifier. The interval for that difference spans −2.0 to +3.6 points. The graph identified 22 of 33 bridges and 124 of 136 chorus phrases. It identified only six of 18 post-choruses and six of 18 instrumentals. See [every phrase](phrases.csv) and [the confusion matrices](confusion.csv).

## When the detector has to find the sections too

The planned method combines the independent and whole-song models, preserves the span selector's choruses and limits transition names to their neighbors. **Mean duration F1 rose from 42.8% to 56.1%** across the nine roles. The gain was 13.3 points (95% interval +7.8 to +17.2). Each role has equal weight here, even a rare one. The percentage of time correctly labeled in the opening paragraph instead gives every annotated second equal weight.

| Role | Reference phrases | Previous span detector | Guided naming |
|---|---:|---:|---:|
| Intro | 34 | 65.5% | 63.3% |
| Verse | 97 | 66.0% | 73.3% |
| Pre-chorus | 29 | 50.1% | 51.3% |
| Chorus | 136 | 81.4% | 81.4% |
| Post-chorus | 18 | 0.0% | 23.3% |
| Bridge | 33 | 0.0% | 59.3% |
| Instrumental | 18 | 37.1% | 36.8% |
| Break | 3 | 22.8% | 57.9% |
| Outro | 22 | 62.6% | 58.6% |

**How much rests on rare labels?** Bridge is new. Over just the eight previously supported roles, mean F1 rose from 48.2% to 55.7% (+1.8 to +11.4 points for the change). Break occurred in three songs. Excluding both bridge and break in a post-hoc check shrank the gain to 3.6 points (−0.4 to +8.0). The overall gain is real on these recordings, but improvement across common labels is less certain. Only nine songs had a post-chorus.

**Where does the music get mislabeled?** On You Found Me the new stage recovers the bridge from about 139 to 177 seconds. On Ching-a-Ling it invents two pre-choruses inside annotated verses and calls part of the third verse a bridge. On Ordinary World it calls an interior passage an intro. The model needs a better way to handle a return of opening material in the middle of a song.

**Why are post-choruses still hard?** Of 315 seconds annotated as post-chorus, 104 were already inside a frozen chorus, and just 158 were in eligible following sections. Guided naming found 57 seconds from 172 called, about 33% precision and 18% recall. Allowing the graph to trim outer phrases raised post-chorus F1 from 23.3% to 26.2%, but cost five complete choruses. [Per-recording constraints](limits.csv)

## Navigation and the next prototype

- **Chorus loops stayed fixed.** Both versions got 70 of 118 complete runs from 120 calls at ±3 seconds (58.8% F1). The refitted v6 control got 64 from 124 (52.9%). The span improvement over v6 alone is uncertain on these 40 tracks. The whole-song classifier with unrestricted v6 phrase cuts reached 59.6% mean role F1, but only 53.1% complete chorus F1.
- **Some useful jumps disappeared.** Merging neighboring phrases that now share a name removed 12 internal cuts. Cut F1 at three seconds slipped from 80.3% to 79.5%. The [post-hoc navigation view](navigation.csv) restores the original jump points and shows both names for every interval. It preserves all chorus runs and label durations by construction. It was derived from saved timelines and has not been tested in the player.
- **Inference cost was small on this Mac.** Median time from loaded bar arrays was 5.02 ms for span and 6.28 ms with guided naming. This excludes feature extraction, model loading and audio processing.

The pre-chorus score passed the 50% planning threshold on this set, but the previous detector also reached 50.1%. The other targets remain open. I would preserve navigation boundaries independently of display names, evaluate bridge false positives, and let a post-chorus exist as a subphrase of a larger loop. These 40 recordings are now regression data.
