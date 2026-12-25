# Anime4Nerd: technical notes

The details behind the [README](../README.md): loading from source, building, how the renderer works, and the tests.

- [Load from source](#load-from-source)
- [Build](#build)
- [Presets](#presets)
- [Upscale factor](#upscale-factor)
- [How it works](#how-it-works)
- [Video naming](#video-naming)
- [GPU meter](#gpu-meter)
- [Limitations](#limitations)
- [Testing](#testing)

## Load from source

### Chrome, Edge, Brave

From the Chrome Web Store:
https://chromewebstore.google.com/detail/anime4nerd/kblnmcdmlgeidaclnhjmcffefmkehkpm

From source:

1. Open `chrome://extensions` (or `brave://extensions`).
2. Turn on **Developer mode**.
3. **Load unpacked** → pick the `dist/` folder. (Or `npm run pack` and share
   `Anime4Nerd chrome.zip`; it unzips to the same folder.)
4. Open a page with a video, click the extension icon, and flip the switch on
   the video card.

To limit it to certain sites, use the extension's "Site access" settings.

### Firefox

From Firefox Add-ons (desktop Firefox 140 or newer; Firefox for Android is not
supported):
https://addons.mozilla.org/firefox/addon/anime4nerd/

From source, as a temporary add-on (removed when Firefox closes):

1. `npm run build:firefox`.
2. Open `about:debugging#/runtime/this-firefox`.
3. **Load Temporary Add-on…** → pick `dist-firefox/manifest.json`.
4. Open a page with a video, click the extension icon, and flip the switch on
   the video card.

Site access is under `about:addons` → Anime4Nerd → Permissions. Firefox has no
GPU timer queries, so the popup shows "GPU timing not available in this
browser" instead of GPU ms per frame (it still says whether upscaling keeps up
with the video); everything else works as in Chrome, and
settings sync through Firefox Sync if you use it.

The switch is remembered per **site + stream host**, so once you turn on the
player on a site it stays on for the next episode. Presets, line effects and
the upscale factor are global.

In fullscreen the toolbar popup can't open, so a small ☰ button appears in the
player's top-right corner. It opens a menu with the on/off switch, presets,
line effects, upscale factor and a GPU frame-time graph, and fades out when the
mouse is idle.

## Build

```bash
npm install
npm run build
```

Output goes to `dist/`.

For Firefox:

```bash
npm run build:firefox   # writes dist-firefox/
npm run pack:firefox    # also writes "Anime4Nerd firefox.zip"
```

The Firefox build uses the same sources with a Firefox manifest
(`firefoxManifest()` in `build.mjs`): `background.scripts` instead of a service
worker, the add-on id `anime4nerd@creedweb3.github.io`, desktop Firefox 140+
(not Firefox for Android), and `data_collection_permissions: none`. `pack` and
`pack:firefox` write the zip with Windows' own `tar.exe` on Windows, and with
`zip` on Linux and macOS (or bsdtar when `zip` isn't installed).

## Presets

The standard Anime4K mpv mappings. The main restore and x2 steps run the VL or the M networks
(`Settings.shaders`, the popup's shaders box beside the mode and the fullscreen menu; the
renderer gets `vl`, `chain.ts` `anime4kFiles`); the extra steps of A+A, B+B, C+A and of upscales
past 2x are M either way.

- **auto** (default): VL, switched to M for the video when it drops frames because of the GPU
  (the load cap's rules, below) or when VL's smoothed GPU time passes half the frame limit
  (`load-cap.ts` `vlWorth`: it adds little to see).
- **hq**: VL, switched to M only on dropped frames.
- **fast**: M.

The switch to M comes before any lower scale: at 4x a lagging VL chain becomes 4x M, and only if
that still drops frames does the scale step down. It is checked like a scale cap (if the drops
do not ease, VL comes back and the next switch needs a longer drop) and holds for the video until
a setting changes or the user picks hq or auto again. The card then shows "VL capped".

| Preset | M chain (fast) | VL steps (hq, auto) |
|---|---|---|
| Mode A | Clamp_Highlights → Restore_CNN_M → Upscale_CNN_x2_M | Restore_CNN_VL → Upscale_CNN_x2_VL |
| Mode B | Clamp_Highlights → Restore_CNN_Soft_M → Upscale_CNN_x2_M | Restore_CNN_Soft_VL → Upscale_CNN_x2_VL |
| Mode C | Clamp_Highlights → Upscale_Denoise_CNN_x2_M | Upscale_Denoise_CNN_x2_VL |
| A+A | Mode A → Restore_CNN_M | |
| B+B | Mode B → Restore_CNN_Soft_M | |
| C+A | Mode C → Restore_CNN_M | |

Line effects append `Anime4K_Darken_HQ` and/or `Anime4K_Thin_HQ`.

### M or VL

Why auto switches to M so readily (measured 2026-12-24 on an RTX 2060 in Brave):

- **Picture**: 24 frames from eight shows (Bleach, Dragon Ball, DBZ, Daima, One Piece ep 50 and
  ep 1100, Demon Slayer, JJK), Mode A at 2x. VL and M differ by more than 8 levels on 0.9% of
  pixels, SSIM 0.992 between them, and only along line edges. Shrunk to half and upscaled back,
  M was closer to the original frame than VL on 16 of the 24 frames (SSIM within ±0.005 per show).
- **Networks alone** (1080p to 4K, every frame drawn in full): Mode A 15.2 ms with VL, 5.2 ms
  with M; Mode C 8.0 / 3.6 ms; A+A 22.9 / 12.3 ms.
- **Live playback** (one minute per episode, the extension's own timings, frame reuse and
  anti-alias on): 4K output 16.0 ms with VL, 12.5 ms with M; SD sources 6-9 ms, 6-7 ms with M.
  The rest of a frame (upload, presenting) costs the same either way, so M saves most on GPUs
  where the networks are most of the frame: a contributor measured 143 ms (VL) against 34 ms (M)
  per 1080p frame on an Apple M2 in Firefox.

Passes that read the same inputs at the same size (the two halves of each 8-channel layer) run
as one draw with several outputs (`fusePasses` in `src/mpv-hooks.ts`); the output is
pixel-identical (`test/fuse-e2e.mjs`).

## Upscale factor

The Anime4K networks are trained for exactly 2x, so larger factors chain extra
`Upscale_CNN_x2_M` passes, one per doubling:

- **auto** (default): 2x, or 4x when the video is shown at more than 2x its
  source size in device pixels (e.g. 480p fullscreen on a 1080p screen). For 480p shown
  at 1080p, 4x shrunk to the screen was measured against 2x stretched to it,
  on 11 anime frames: 4x kept lines as sharp as the original (edge 0.98-1.03),
  2x was softer (0.88-0.93).
- **2x, 4x, 8x**: manual. The renderer uses the largest factor at or
  below the choice whose output fits the GPU's texture limit
  (`MAX_TEXTURE_SIZE`), and steps down while the GPU cannot keep up (the
  load cap also runs in auto, without a note). The popup then shows e.g.
  `(4×) · 8× capped: GPU limit` or `GPU load`. A saved 16x or 32x (removed in
  1.3.0) becomes 8x. In practice 8x is reachable for 480p and smaller sources.

A video shown at about its own size (1080p on a 1080p screen) still runs 2x and
is shrunk back. Running only the restore networks at the source size, as mpv
does there, was tried and dropped: lines came out visibly softer.

When the output is larger than the video's place on screen, the renderer
shrinks it there itself (`setDisplaySize` in `src/gpu.ts`) rather than leaving
it to the browser, whose 4-tap bilinear shrink turns thin diagonal lines into
stair steps from 2x down. It uses a sharp cubic (B = 0, C = 1) with
anti-ringing, in two separable passes; against a Lanczos shrink on 11 frames,
edge error went from 3.91 (browser) to 1.23 (`test/antialias-e2e.mjs`,
`test/antialias-score.py`).

## How it works

- `src/content.ts` runs in every frame (`all_frames: true`), finds `<video>`
  elements (including inside shadow roots) and reports them to the popup. For a
  video whose source switch is on it lays a `<canvas>` over the video and
  drives one render per video frame with `requestVideoFrameCallback`. (Firefox
  fires that callback only ~25 times a second on 60 fps video, so the Firefox
  build renders on the first animation frame after
  `getVideoPlaybackQuality().totalVideoFrames` changes.)
  It suspends in picture-in-picture, native video fullscreen and hidden tabs,
  rebuilds on resize, and falls back to the plain video on any GPU error.
- `src/fullscreen-menu.ts` is the on-video menu shown while a player
  container is fullscreen, in a closed shadow root inside the fullscreen
  element (or inside its open shadow root when the video lives there). It also
  shows when the whole frame fills the screen: an embedded player whose outer
  page fullscreened the iframe, or F11. Its clicks only count when they are real
  user clicks on an unmodified, visible menu.
- `src/fullscreen-redirect.ts` runs in the page's own JavaScript world
  (`"world": "MAIN"`) and uses no extension APIs. When the page fullscreens a
  `<video>` that is being upscaled (marked `data-a4k-on` by the content script),
  it fullscreens the video's parent instead, because nothing can be drawn over a
  bare fullscreen video. `content.css` makes the video fill the screen there.
- After an extension reload the old content script is orphaned; it removes its
  canvases and menu and stops as soon as its extension context is gone.
- `src/gpu.ts` is loaded lazily (`import(chrome.runtime.getURL('gpu.js'))`),
  builds the pass list for the chosen preset, compiles all programs in
  parallel (`KHR_parallel_shader_compile`), and per frame uploads the video
  frame, runs every pass into `RGBA16F` textures and blits the final `MAIN`
  texture to the canvas.
- Presets live in `chrome.storage.sync`; the per-source on/off map lives in
  `chrome.storage.local` (`anime4k-sources`).
- `src/background.ts` injects the content script into tabs that were already
  open when the extension was installed, one frame at a time.

## Video naming

Each row is labelled with what is playing, not just the host:

```
Attack on Titan
E1 - To You, in 2000 Years: The Fall of Shiganshina
```

Sources, in order of trust (`src/media-meta.ts`): schema.org JSON-LD
(`TVEpisode`, `Movie`, `VideoObject`), the player's Media Session metadata
(read inside the player frame, so cross-origin embeds work), Open Graph
`og:title`, then `document.title` / `h1` / URL heuristics (`S2E3`, `1x05`,
`Episode 5`, `?ep=5`, `/episode-5`). Site names and "Watch … Online" boilerplate
are stripped. For single videos (YouTube style) the second line is the channel.
Fixtures live in `test/meta-test.ts`.

## GPU meter

Each active video row shows live GPU cost measured with
`EXT_disjoint_timer_query_webgl2`: GPU load (% of the frame limit at the
video's fps), ms per frame, output fps, average · peak, the frame limit, late
frames, and a 48-sample bar graph. Output size is on the video's own card. Red
bars mean the GPU took longer than one video frame.

Reference numbers, RTX 2060, 1920×1080 source → 3840×2160, Chromium (ANGLE D3D11),
every frame drawn in full (measured for 1.0.0, before frame reuse; the 1.0.0
VRAM figures are left out because textures have been shared since 1.3.0):

| Preset | GPU ms/frame | Passes |
|---|---|---|
| A   | 15.1 | 39 |
| A+A | 23.7 | 47 |
| C   | 13.2 | 22 |
| C+A | 15.8 | 30 |

Pass counts include the final present (colour) pass; deband adds one more.

A 24 fps video gives a 41.7 ms budget, so A uses ~36% of the GPU, A+A ~57%.

Firefox does not offer the timer query, so there the meter shows frame-rate
figures instead of GPU time: the video's fps, the share of its frames drawn,
frames missed per second, passes and VRAM, and whether it keeps up. Speed is about the same as Chrome. Same
RTX 2060, 1080p60 source: Mode A → 4K 57 fps in Firefox, 55 in Chrome; A+A → 4K
38 / 39; Mode A → 8K 34 / 31.

## Limitations

- **CORS.** Uploading a video frame to WebGL requires the video to be
  CORS-clean (`crossorigin` attribute + `Access-Control-Allow-Origin` on the
  media). Many web players already do this. For others you will see
  "This video source does not allow browser upscaling". DRM (Widevine) video
  can never be read.
- First start compiles ~40 large shaders: 5–10 s on first use, then cached by
  the browser.
- WebGL2 only (no WebGPU). Firefox 140+ is supported (separate build, see
  above); Safari is untested.
- The fullscreen button of the browser's own `<video controls>` does not go
  through the page's fullscreen API, so it still fullscreens the bare video:
  plain playback, no menu.

## Testing

### Local shader test

```bash
npx esbuild test/test.ts --bundle --format=esm --loader:.glsl=text --outfile=test/test.js
npx serve test
```

Open the page, pick a preset, press Run. It feeds a synthetic animated
line-art pattern through the renderer. Query parameters: `w`/`h` set the source
size, `scale` the requested upscale factor (e.g. `?w=854&h=480&scale=8`).

`test/fullscreen-menu.html` runs the real content script on a fake player with
mocked `chrome.*` APIs. Copy `dist/content.js`, `dist/gpu.js`,
`dist/fullscreen-redirect.js` and `dist/content.css` next to it first. Open
`/fullscreen-menu?shadow=1` for a player inside a shadow root, and
`fullscreen-frame.html` for an outer page that fullscreens the player's iframe.
Real fullscreen needs a user gesture, e.g. a click or CDP `Runtime.evaluate`
with `userGesture: true`.

### Firefox smoke test

```bash
npm run build:firefox
node test/firefox-smoke.mjs
```

Needs `ffmpeg` on PATH and Playwright with its Firefox (`npm i -g playwright`,
then `npx playwright install firefox`). It runs headless, installs
`dist-firefox/` as a temporary add-on over Firefox's remote debugging protocol,
and checks same-origin VP9 and H.264, a CORS source, a cross-origin iframe, the
no-CORS message, a bare video file page and the fullscreen redirect.

### Rating card

At 3, 12, 48 and 200 upscaled episodes the popup shows one "rate it" card with the
user's own totals (`src/rate-prompt.ts`). An episode is a video upscaled for at
least 10 minutes; time counts only while frames are being drawn. The counts live in
`chrome.storage.local` (`anime4k-rate`), are written only by the background, and
never leave the device. ✕ hides the card until the next milestone, "rate it" opens
the store's reviews page (Chrome Web Store, or Firefox Add-ons in the Firefox build),
and "✓ already rated" (offered after a click) stops it for good.

```bash
npx esbuild test/rate-test.ts --bundle --platform=node --format=esm --outfile=test/rate-test.js && node test/rate-test.js
npm run build && node test/rate-e2e.mjs "C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"
```

The first runs the unit tests in Node; the second loads `dist/` into a real
Chromium browser, counts a short upscaled playback and walks the card through
every state.

## Legal

- Anime4K shaders: bloc97 and contributors, MIT (`src/shaders/LICENSE`).
- Banner and before/after frame: *Bleach*, episode 266 (© Tite Kubo / Shueisha, TV Tokyo, dentsu, Pierrot), one 480p frame cropped and upscaled for comparison.
- Extension code: MIT (`LICENSE`).
- Anime4K shaders: MIT, bloc97 (`src/shaders/LICENSE`, `THIRD_PARTY_NOTICES.md`).
- Privacy: `PRIVACY.md`. The extension sends no data about you; its only network requests are manga mode's downloads of the page images a manga reader shows. The popup's bug icon and the page shown after removal open optional forms on the website, which send only what you write, when you press send.
- Security model and user safety guide: `SECURITY.md`.
- Store listing draft: `docs/STORE_LISTING.md`; Firefox Add-ons listing and
  reviewer notes: `docs/AMO_LISTING.md`.
