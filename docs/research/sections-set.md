# Sections reference set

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

## How it's scored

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
| **Now, 13 tuned on** | 0.65 | 0.59 | 0.62 | 0.60 | 0.53 | 0.56 | 1 |
| **Now, 8 held out** | 0.65 | 0.67 | 0.66 | 0.80 | 0.59 | 0.68 | 1 |
| **Now, all 21** | 0.65 | 0.62 | 0.63 | 0.68 | 0.55 | **0.61** | 2 |

Per song, now:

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

Weakest: Blackened (metal: long instrumental passages, cut too often), Boogie Wonderland and E.T. (a louder repeated part that isn't the chorus), Call Me Maybe and Good Feeling (the chorus split from its repeats). Wonderwall and Titanium need 7–8 s offsets: their uploads probably aren't quite the annotated edits.

## What changed while tuning

The first version cut on what's playing (stem levels, drum bands and onsets, chords, the brightness of the other stem) and called the chorus the loudest part whose bar-by-bar chords repeat at 0.97 or more. In rock, distorted guitars flatten the chords until every pair of sections matches at 0.85–0.97, so it found no repeated part, and no chorus in 7 of 21 songs.

Tuned on the first 13 songs, then checked on the last 8:

- **Repetition as a cutting feature** (Serrà et al. 2012's lag matrix). Boundary R on the 13 went from 0.60 to 0.76, but on the 8 it cut pop choruses apart, and chorus F there fell from 0.59 to 0.43. Dropped.
- **Parts by shared repetition, alone.** Same result: better on the 13 (chorus F 0.66), worse on the 8.
- **Kept: the strict chord match first, shared repetition when it finds nothing.** Two sections are the same part when half or more of their bars repeat each other (each bar's chords over the next 4 bars, less the song's average, matched with its nearest 6% of bars both ways), the share rising to 0.9 until the loudest repeated part is under 60% of the song. The only version better than the first on both the 13 and the 8.

Also tried and dropped: a lower cut cost (5 or 6), scoring parts by the voice's level or how often they repeat as well as loudness, and placing the 4-bar context behind or around the bar. Choosing between these few fixed versions used the 8 as well, so they aren't a fully clean check.
