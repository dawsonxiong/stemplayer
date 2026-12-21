# Stem Player

Kanye's Stem Player, right in the browser. Upload a song, it gets split into stems, and you mix them on a 3D model of the device.

Live at [stemplayer.dawsonxiong.workers.dev](https://stemplayer.dawsonxiong.workers.dev).

![Stem Player web app with a 3D render of the tan device, its four LED grooves lit, above an upload zone](docs/screenshots/device.webp)

## Features

- Split a song into vocals, drums, bass and other with HTDemucs or opt into Cleaner vocals with SubRoformer
- Upload a file or paste a YouTube, SoundCloud, Spotify or Apple Music link
- Use Copy link to share a split. Paste the link back into the same player to open the stems directly.
- Drag along the LED grooves to turn each stem up or down while it plays
- Jump between sections, loop a phrase or a beat count, and adjust pitch and speed
- Apply filter, echo, gate, crush, pump and reverb per stem
- Record a mix or export a mix, loop or individual stems
- Keyboard shortcuts and three colourways

## How it works

The browser uploads files directly to Cloudflare R2. A Worker starts a Modal job for a new split. During separation, the browser can play the four stems through a live relay. Modal uploads the finished MP3s to R2 and reports their keys and gains by webhook. The Web Audio player continues from the files. A shared song opens the existing files and shows the title and artist as soon as they are available.

[Stemsep](https://github.com/dawsonxiong/stemsep) runs HTDemucs on an A10 by default. **Cleaner vocals** uses a separate H100 pool and a filtered four-stem SubRoformer. In [staging tests](https://github.com/dawsonxiong/stemsep/blob/main/results/sixth/README.md), both modes reached first sound in about two seconds on warm Chromium runs with an uploaded four-minute MP3. Median time to all four files was 5.7 s for the default and 8.6 s for Cleaner vocals.

[Section analysis v6](docs/research/sections-set.md) provides the navigation points and labels. Older songs keep their previous grid and sections during a background upgrade.

## Stack

vinext (Next.js App Router on Vite), Cloudflare Workers, Durable Objects, R2, Workers KV, Modal, SubRoformer, Demucs, Three.js, React Three Fiber, Web Audio, Zustand, Tailwind v4.

## Running locally

For local UI work, use Node 22 and pnpm.

```sh
pnpm install
pnpm dev:ui
```

For real splits, `pnpm dev` reads the 1Password references in `.env.op` and opens a webhook tunnel. Use `pnpm dev:staging` for the staging Modal app. See [project setup](AGENTS.md) for bindings, secrets and test commands.

To deploy:

```sh
modal deploy modal/app.py
pnpm run deploy
```

Other scripts: `pnpm typecheck`, `pnpm lint`, `pnpm format`.
