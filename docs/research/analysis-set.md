# Analysis reference set

Ten well-known songs, split on production by YouTube link on 2026-12-11 and analysed on the GPU (Rick Astley by the CPU backfill). The published tempo and key are the widely cited values (song databases, sheet music), not measured here.

| Song | YouTube | Published | Analysed | Tempo | Key |
|---|---|---|---|---|---|
| Never Gonna Give You Up | `dQw4w9WgXcQ` | 113, A♭ major | 113.6, A♭ major | ✓ | ✓ |
| Despacito | `kJQP7kiw5Fk` | 89, B minor | 89.0, D major | ✓ | relative (½) |
| Uptown Funk | `OPf0YbXqDm0` | 115, D minor | 115.0, D minor | ✓ | ✓ |
| Shape of You | `JGwWNGJdvx8` | 96, D♭ minor | 96.0, F♯ minor | ✓ | fifth |
| See You Again | `RgKAFK5djSk` | 80, B♭ major | 80.0, B♭ major | ✓ | ✓ |
| Smells Like Teen Spirit | `hTWKbfoikeg` | 117, F minor | 117.4, F major | ✓ | parallel |
| Rolling in the Deep | `rYEDA3JcQqw` | 105, C minor | 105.0, G minor | ✓ | fifth |
| Blinding Lights | `4NRXx6U8ABQ` | 171, F minor | 171.0, F major | ✓ | parallel |
| bad guy | `DyDfgMOUjCI` | 135, G minor | 134.8, D minor | ✓ | fifth |
| Billie Jean | `Zi_XLOBDo_Y` | 117, F♯ minor | 116.7, F♯ minor | ✓ | ✓ |

- **Tempo: 10 of 10** within ±1 BPM.
- **Key: 4.5 of 10** (relative counted as half), short of the plan's 7. The misses are systematic: three a fifth out (the key's IV or V chord taken as its tonic) and two major for minor on the same tonic.
- **Downbeats: 9 of 10 consistent.** No ground truth; checked from each drum stem's energy at each beat of the bar: in 9 the snare is strongest on 2 and 4 and the kick on 1, so no bar starts a beat late. Shape of You's kick and claps fall together on 1 and 3, so the check can't tell (its `downbeatConfidence` is −0.07). A bar starting two beats late wouldn't show.
