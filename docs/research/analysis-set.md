# Analysis reference set

Ten well-known songs, split on production by YouTube link on 2026-12-11 and analysed on the GPU (Rick Astley by the CPU backfill). The published tempo and key are the widely cited values (song databases, sheet music), not measured here. Tempos are as analysed on production; keys are from the detector as changed on 2026-12-11 (below), run on the same stems by `scripts/key-eval.py`.

| Song | YouTube | Published | Analysed | Tempo | Key |
|---|---|---|---|---|---|
| Never Gonna Give You Up | `dQw4w9WgXcQ` | 113, A♭ major | 113.6, A♭ major | ✓ | ✓ |
| Despacito | `kJQP7kiw5Fk` | 89, B minor | 89.0, D major | ✓ | relative (½) |
| Uptown Funk | `OPf0YbXqDm0` | 115, D minor | 115.0, D minor | ✓ | ✓ |
| Shape of You | `JGwWNGJdvx8` | 96, D♭ minor | 96.0, F♯ minor | ✓ | fifth |
| See You Again | `RgKAFK5djSk` | 80, B♭ major | 80.0, B♭ major | ✓ | ✓ |
| Smells Like Teen Spirit | `hTWKbfoikeg` | 117, F minor | 117.4, F minor | ✓ | ✓ |
| Rolling in the Deep | `rYEDA3JcQqw` | 105, C minor | 105.0, C minor | ✓ | ✓ |
| Blinding Lights | `4NRXx6U8ABQ` | 171, F minor | 171.0, B♭ major | ✓ | fifth |
| bad guy | `DyDfgMOUjCI` | 135, G minor | 134.8, G minor | ✓ | ✓ |
| Billie Jean | `Zi_XLOBDo_Y` | 117, F♯ minor | 116.7, F♯ minor | ✓ | ✓ |

- **Tempo: 10 of 10** within ±1 BPM.
- **Key: 7.5 of 10** (relative counted as half), up from 4.5 with stemkit's Krumhansl–Kessler profiles, which took three songs' IV or V chord for the tonic (Shape of You, Rolling in the Deep, bad guy) and read two F minor songs as F major (Smells Like Teen Spirit, Blinding Lights). Still wrong: Shape of You is a fifth out, as F♯ minor, by a wide margin (0.29); Blinding Lights is now B♭ major, by 0.007 over F minor; Despacito is still its relative major.
- **Downbeats: 9 of 10 consistent.** No ground truth; checked from each drum stem's energy at each beat of the bar: in 9 the snare is strongest on 2 and 4 and the kick on 1, so no bar starts a beat late. Shape of You's kick and claps fall together on 1 and 3, so the check can't tell (its `downbeatConfidence` is −0.07). A bar starting two beats late wouldn't show.

## Key detection, measured

Every variant scored on the stems of the ten songs above (vocals + bass + other, as `analyze` passes them), one change at a time. Rerun with `uv run --python 3.11 --with numpy python scripts/key-eval.py`.

| Profiles | 8192-sample frames (before) | 32768-sample frames |
|---|---|---|
| Krumhansl–Kessler (before) | 4.5 | 5.5 |
| Temperley (2001) | 5 | 5.5 |
| Temperley (2007, Kostka–Payne corpus) | 5 | 6 |
| EDMA (Faraldo) | 6 | 7.5 |
| **Albrecht–Shanahan (2013), shipped** | 6.5 | **7.5** |

- **Profiles** made the most difference. Albrecht–Shanahan's put the tonic and fifth well above the other scale notes and almost nothing on notes outside the scale; Krumhansl–Kessler's are flat enough that a song's IV or V chord can outscore its tonic. With 16384-sample frames, Albrecht–Shanahan scored 6.5–7.5 under every chroma variant tried (per-frame max, sum or no normalisation, log or square-root compression), Krumhansl–Kessler 4–5.5. EDMA ties at 7.5 with 32768-sample frames, right on the same songs, but by thinner margins (bad guy 0.01, Smells Like Teen Spirit 0.05, against 0.19 each).
- **Frame length.** At 8192 samples a bin is 5.4 Hz, about a semitone at A2, so a low A♭ counted as much toward A as toward A♭, and Smells Like Teen Spirit came out F major (by 0.014). 16384 and 32768 samples (2.7 and 1.35 Hz bins) both score 7.5; 32768 widens the margin on the songs it gets right (Smells Like Teen Spirit 0.01 → 0.19, bad guy 0.09 → 0.19, Uptown Funk 0.03 → 0.06).
- **Bass weighting** didn't help: adding the bass stem's own chroma (E1–E3, 16384-sample frames) at ¼ to 2× the harmonic chroma's weight scored 7–7.5 with Albrecht–Shanahan, never more than without it. It moved Krumhansl–Kessler and EDMA by a song either way (EDMA's best, 8 at ¼, is one song). The bass stem's chroma alone scored 2.5–4.5: its third partial lands on the fifth, and each frame's chroma is nearly flat across the chord tones.
- **Longer window:** the whole song scored the same as the first 240 s (`KEY_MAX_SECONDS`); 60–180 s scored 6–7.
- **Note range:** A2–E6 scored 8.5, but the range alone flips Blinding Lights and Billie Jean either way, so that is fitting the ten songs; A2–G♯6 is kept.
- **Minor mode from the flat third and sixth** is what Albrecht–Shanahan's minor profile already weighs (♭3 at 0.123 and ♭6 at 0.062 against the major profile's 0.006 and 0.009).
- **Known weakness:** a bare synthetic power-chord riff (five pitch classes, nothing else) reads wrong with Albrecht–Shanahan, which leans on the notes that are absent. Real songs built on power chords (Smells Like Teen Spirit) have enough else in them.

Songs analysed before this change keep their old key until their analysis is run again (`analyze_job`).
