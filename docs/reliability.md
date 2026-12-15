# P9 · Storage, GPU usage and downloads

## Picking and splitting

Picking a file checks its duration, computes SHA-256 and requests an
upload ticket. The Worker checks for finished stems for the selected
model and then a verified original. On a miss the browser immediately
uploads directly to R2. Split takes the pending task, shows its progress
and waits for the PUT before requesting separation. A completed upload
stays in R2 even if the person never presses Split.

Changing models checks the new stem cache while sharing the file's
pending upload. A cache-only lookup consumes no additional ticket. If
the first choice was already cached and the second is a miss, the
second choice can request a ticket. Removing or replacing the file
cancels the outstanding transfer. A failed pick can retry at Split.

File tickets warm the GPU only on a stem cache miss. Link warmups check
a stable ID first. Short links and SoundCloud need a lookup, so they wait
for Split. A stale warmup hint cannot select a recording.

- New clients request a 15-minute signed PUT with the exact length and
  `If-None-Match: *`. The browser sets the length automatically. R2 CORS
  must allow PUT, Content-Type and If-None-Match. The Worker checks stored
  length before dispatch and Modal checks the 50 MiB ceiling before download.
- Only the authenticated completion webhook can record a pointer at
  `originals/<sha256>.json`, using the digest Modal computed from the actual
  bytes. This pointer can be shared across models. Finished stems still
  require the exact model and output version. A reused original still
  needs a new separation when the requested stems aren't cached.
- Legacy clients can finish their own uploads. Their overwriteable tickets
  cannot populate the original index. Old originals are not backfilled.
  Concurrent first uploads, retries before the first success and missing
  hashes can still store duplicates. No stored files are removed.
- Worker migration v2 adds SongQuota. Each IP gets 10 new song tickets
  (uploads and links combined), 5 separation admissions and 20 speculative
  warm requests per fixed UTC hour. The extra ticket allowance covers
  interrupted uploads. Cache hits bypass ticket and split limits. Excess
  speculative warmups are ignored. Shared networks share limits. Split
  claims a job with a conditional R2 write so racing submissions dispatch
  once. A simultaneous retry may use a quota slot.
- Botnets using multiple addresses and intentionally abandoned signed
  uploads remain possible. There is no global spending cap in the Worker.

## Read-only usage reports

From the repo root with the appropriate Wrangler and Modal CLI sessions:

```sh
python3 scripts/usage.py storage > /tmp/stemplayer-baseline.json
python3 scripts/usage.py storage --previous /tmp/stemplayer-baseline.json
python3 scripts/usage.py cost --period yesterday
pnpm wrangler tail --format json | python3 scripts/usage.py cache
```

The last command prints a summary on Ctrl+C. The hit rate is the fraction
of observed successful ticket lookups that reuse finished stems. A reused
original saves an upload but counts separately from a hit. The tail is a
live sample and can drop events. Do not save raw request logs. The summary
omits URLs, song names, IPs and task IDs. Storage deltas inherit Wrangler's
rounding. Cost totals include all posted resources for the production
stem-demucs app, including idle charges. Billing can lag. Apify and
Cloudflare charges are separate. No scheduled alerts are installed.

## Link downloads

The yt-dlp and Deno pins follow issue #57. Direct YouTube, Apple and Spotify
IDs check the cache before contacting the provider. A failed primary
YouTube download RPC can fall back to the regional workers. After all
regional and proxy attempts fail, the last resort uses the paid
`johnvc~youtube-download-api` actor reviewed in #29. Only Apify API
record URLs are accepted. Redirects and external URLs are rejected.
The actor receives the video URL and audio settings. Check the actor's
pricing and account spending limit before enabling this change in production.

For staging, check a new file, the same file again, a different model,
a YouTube link and a SoundCloud link. Confirm a cache hit starts no GPU
job. The local tests stub the paid fallback. On 2026-12-15, a Modal
AWS container received an actual YouTube bot refusal for 9bZkp7q19f0.
The replacement actor returned an Apify record URL with a query string.
After discarding the query and checking the host and path, the retry
downloaded 4,080,851 bytes and FFmpeg decoded the full 252.262 s M4A.
This exercised the final fallback directly after refusal, separately
from the regional and proxy routing tests.
