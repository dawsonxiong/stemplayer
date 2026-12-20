# Joint section detection protocol

Locked before scoring fold 4 or the 44 reserve songs. This is an internal experiment.

- Use the same pinned audio, local separation, beat grid and reference versions as the role study. Keep every selected recording. Compare the previous guided labels and span selector against the linked bar model. Refit both systems on identical songs including the v6 timing models. Include v6 alone, guided labels with all span cuts retained, and a new network trained without passing messages between repeats as controls.
- Select on fold 3 only (123 songs, training on folds 0–2). Check on fold 4 (123, same fit). All five folds contain previously studied music. Refit on all 617 tracks for the primary comparison on 44 unused recordings by 25 held-out primary artists. Never choose a model from reserve results.
- Freeze the three linked seeds 0–2 at 18 epochs, half old and half new boundary logits, cut cost 0.1, minimum two bars, duration prior 0.75, onset weight 0.2, content weight 0.32 plus 0.75 divided by length. Apply 0.55 to post-chorus and break and half that to pre-chorus. Use soft transitions and join contiguous choruses.
- Seek gains of five percentage points in mean duration F1 across nine roles and three points in correctly labeled known time over guided. Check complete chorus F1 (both ends within three seconds) and navigation F1 within one and three seconds for losses. Report signed changes and paired percentile intervals over 10,000 draws of primary artists on reserve and whole songs elsewhere. The sample is small, especially for rare roles. Include a sensitivity check excluding break. Use the role study's definitions and historical scoring for navigation.

## Selection

Start with 912 metadata rows. Exclude the 771 IDs already annotated or in listening trials. Order candidates by SHA-256 of 'form-v1:' plus ID. Skip missing artist or title, durations above 480 seconds, and title, MusicBrainz or AcoustID matches to earlier material or accepted candidates. Normalize by lowercasing, dropping accents, stripping collaboration or version suffixes, removing leading 'the' and keeping ASCII letters and digits. These are approximate identity checks.

53 eligible recordings spanned 31 primary credits. Rank artists by cached recordings lost per new recording gained, breaking ties by first appearance. Keep all 44 tracks from the first 25 artists. Exclude those artists' 97 recordings from 714 cached feature sets. Group remaining tracks transitively by shared normalized artist or title. Assign largest components first to the smallest of five folds. The CSVs specify the exact memberships. This favors artists less represented in the existing set and is not a random sample of new uploads.
