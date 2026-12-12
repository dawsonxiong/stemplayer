# Stem Player

Kanye's Stem Player, right in the browser. Upload a song, it gets split into stems, and you mix them on a 3D model of the device.

Live at [stemplayer.dawsonxiong.workers.dev](https://stemplayer.dawsonxiong.workers.dev).

![Stem Player web app with a 3D render of the tan device, its four LED grooves lit, above an upload zone](docs/screenshots/device.webp)

## Features

- Splits any song into vocals, drums, bass and everything else using Demucs, or with a Mel-Band RoFormer for cleaner vocals
- Upload a file or paste a YouTube link
- Drag along the LED grooves to turn each stem up or down while it plays
- Echo, reverb and filter effects, plus a speed control
- Record your mix
- Keyboard shortcuts and three colourways

## How it works

The browser uploads the song straight to Cloudflare R2 with a presigned URL. A Worker then starts a Modal job, which separates the song on a GPU and sends the four stems back to a webhook. Job status is kept in R2 next to the stems, and the page polls it until they're ready. After that, playback and mixing happen client-side with the Web Audio API.

Separation runs through [stemsep](https://github.com/dawsonxiong/stemsep), a faster runner for Demucs's `htdemucs` model. It uses the same model and weights at about a third of the GPU time: a 4-minute song takes 7.9 s on an A10, down from 18.4 s. With **Cleaner vocals** ticked, the vocals come from Kimberley Jensen's Mel-Band RoFormer instead, and Demucs separates the rest from the song without them. Those vocals score 3.6 dB SDR higher, for about 4 s more a song.

## Stack

vinext (Next.js App Router on Vite), Cloudflare Workers, R2, Workers KV, Modal, Mel-Band RoFormer, Demucs, Three.js, React Three Fiber, Web Audio, Zustand, Tailwind v4.

## Running locally

You'll need Node 22, pnpm, a Cloudflare account with the R2 bucket and KV namespace from `wrangler.jsonc`, and a Modal account.

```sh
pnpm install
cp .dev.vars.example .dev.vars
pnpm dev
```

Put your R2 keys and a webhook secret in `.dev.vars`. In production those are Worker secrets (`wrangler secret put`). The Modal job reads its R2 credentials from a Modal secret called `r2-creds`.

Modal can't reach localhost when it's done, so to actually split a song locally you need a tunnel, or you can test against the deployed Worker.

To deploy:

```sh
modal deploy modal/app.py
pnpm run deploy
```

Other scripts: `pnpm typecheck`, `pnpm lint`, `pnpm format`.
