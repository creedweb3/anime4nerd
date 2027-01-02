# Changelog

## Unreleased

### Changed
- New store name: "Anime4Nerd: AI Anime Upscaler (Anime4K)", the same on
  Chrome and Firefox, with a plain-words summary ("watch anime in up to 4K").

### Removed
- The one-time thank-you note for 1,000 users. Its flag is deleted from
  storage on update. The code is kept in docs/archive/1k-thanks-note/ for a
  later milestone.

## 1.6.1 (2026-12-25)

### Changed
- The website moved to anime4nerd.com. The popup's bug and what's-new links
  and the uninstall page point there; old anime4nerd.pages.dev links still
  work and forward to the new address.

## 1.6.0 (2026-12-25)

### Changed
- The shaders now follow the GPU. By default ("auto") Anime4K's large VL
  networks run as before, and a video switches to the medium M ones when it
  drops frames, or when VL takes more than half of each frame's time. That
  costs almost nothing to see: on 24 frames from eight shows (old and new:
  Bleach, Dragon Ball, DBZ, Daima, One Piece, Demon Slayer, JJK) the two
  differ on under 1% of pixels, only along lines, while M takes about a
  third of the network time (Mode A at 1080p to 4K on an RTX 2060: 5.2 ms
  instead of 15.2 ms). Weaker GPUs gain the most: an Apple M2 in Firefox went
  from 143 ms to 34 ms per 1080p frame. M is dropped to before the upscale
  (4× stays 4× while M keeps up). Mode C's M size uses Anime4K's M
  denoising upscaler.

### Added
- A one-time thank-you note for reaching 1,000 users. People who already had
  the extension see it once after this update: an ASCII "1K" decodes over the
  popup, then the note slides in. Close, Esc or the review link puts it away
  for good; new installs never see it. Reduced motion skips the animation.
- Shaders box in the popup's top bar, beside the mode: "auto" (the default,
  above), "hq" (VL, switching to M only when frames drop) or "fast" (always
  M). Picking hq or auto again brings VL back after a switch, as picking the
  upscale again does after a cap. The card says "VL capped" while a video runs
  M in their place. The fullscreen menu has the same three choices.
- Tone sliders in the color tab: blacks, shadows, highlights and whites
  change one part of the picture's brightness without moving the rest
  (darker shadows with the highlights left alone, say), the way photo
  editors do. Saved profiles load as before; the new sliders start at 0.
  The color tab's sliders now sit in groups, as in a photo editor: light
  (brightness, contrast, gamma), tone, color (temperature, tint, vibrance,
  saturation, hue) and clean-up (deband, grain).
- HDR output (Chrome, on a display with HDR turned on): a new "hdr" tab in
  the popup expands the upscaled picture's highlights past SDR
  white, like RTX Video HDR does for a plain video (which cannot reach a
  picture the extension draws). It works on the whole picture, the way HDR
  is mastered: small highlights (glints, lamps) get the most, big bright
  areas (sky, white clothes) less, bright scenes less than dark ones, and
  shadows, midtones and skin keep their level. "hdr peak" sets how bright
  the brightest highlights get, in multiples of SDR white; "hdr reach" how
  far down the tones it goes; "hdr colour" (off by default) makes vivid
  colours more vivid, out into the wider colours HDR screens show, with skin
  and greys left alone. "measure screen" finds how bright the screen goes, so
  highlights ease into its maximum instead of clipping. "hdr gamma" sets how
  dark the shadows are: 2.2 (the default) keeps anime's blacks black, where
  Windows' own sRGB curve for SDR in HDR mode lifts them toward grey; 2.4 is
  darker still, sRGB is as Windows shows it. While HDR is on, its bright
  tones are always debanded first (at least mpv's default strength), since
  brightening a sky makes its 8-bit steps taller; the shadows, which it does
  not brighten, keep their fine detail. The method is ported from
  Headroom HDR (MIT), with one of its open issues fixed: on a 4K or bigger
  picture (an upscaled one often is) small highlights are now counted
  wherever they sit. Kept outside the profiles, so picking a profile keeps
  it; the colors switch turns it off with the rest.

## 1.5.0 (2026-12-19)

### Added
- Screen fit, for screens shaped unlike the video (an ultrawide showing a
  16:9 episode): in fullscreen, keep the whole picture with black bars
  (Original), zoom until the bars are gone (Zoom to fill), or stretch it to
  the screen (Stretch to fill). It only shows up when the shapes differ: as
  a row in the fullscreen menu and a "screen" tab in the popup. Subtitles
  stay on the visible part of the picture.

### Fixed
- Auto upscale no longer tries 4x on a GPU that cannot hold it, only to
  stutter and step back down. Since 1.4.0 a picture bigger than the player
  is shrunk to fit (anti-alias), and the estimate of what 4x would cost left
  that shrink out, so it came out about 20% low.

## 1.4.1 (2026-12-18)

### Fixed
- DRM-protected videos (Netflix, Crunchyroll and other paid services) no
  longer flash or go black with audio still playing. The browser gives
  extensions only black frames of such videos, so the extension now leaves
  them alone. The popup says so in a banner over the controls, which dim,
  and the video's card reads "the video is DRM-protected" whether upscaling
  is switched on or off.

## 1.4.0 (2026-12-08)

### Added
- Anti-alias: when the upscaled picture is bigger than the player on screen
  (a 1080p episode at 2x shown on a 1080p screen), the extension now shrinks
  it to the shown size itself with a sharp cubic filter, instead of leaving it
  to the browser's bilinear shrink, which broke thin diagonal lines into
  stair steps that shimmered. On by default; an "anti-alias" switch in the
  popup and the fullscreen menu turns it off.

### Changed
- Faster upscaling: Anime4K passes that read the same inputs now run as one
  GPU draw (mode A goes from 39 to 22 passes, C from 22 to 13), 4-18% less
  GPU time at 1080p to 4K with pixel-identical output.
- The fullscreen menu's effect buttons stay on one line, the same height as
  the other buttons.

### Fixed
- The fullscreen menu did not show for some users, mostly on Macs: the notch
  makes the fullscreen window shorter than the screen, and a player frame
  that the outer page put in fullscreen did not know it was fullscreen. It
  now shows in both cases, also after the player frame reloads (next
  episode).
- Anime pages no longer show the manga card ("pages drawn on a canvas", or
  banner cards under a "next episode" button counted as stacked pages).
  Cropped cards and canvases on pages with a video player are no longer
  taken for manga pages.
- The picture no longer goes black when the player is resized while the
  video is paused (theater mode, window resize, zoom).
- Toggling anti-alias no longer upscales manga pages again.

## 1.3.1 (2026-11-25)

### Fixed
- 8x upscale no longer zooms into the video. At 8x a 1080p video needs a
  15360x8640 canvas; Chromium silently halves canvases that large, and only
  the corner of the frame showed, stretched over the player. The upscale
  still runs at full 8x and is scaled into the canvas the browser gives.
- Videos in player frames that hide from scripts are found: frames loaded
  from `blob:` or `data:` addresses (`match_origin_as_fallback`; in Chrome,
  Edge and Brave the popup also asks frames the browser's frame list leaves
  out) and videos inside closed shadow roots.
- When no video is found because the browser withholds access to the page or
  a player frame (Firefox, or "on click" site access in Chrome), the popup
  names the host and offers "allow", which opens the browser's own permission
  prompt; the video then shows without a reload. It used to say only
  "No video found yet".

### Added
- Manga mode, on Chrome, Edge, Brave and Firefox: detects manga readers and
  upscales their pages once per chapter on the GPU. Alt+M shows the originals;
  the popup shows a page bar, counts and a page map. A mode setting (auto,
  anime, manga) decides what the extension works on, and the popup suggests a
  switch when a page holds the other kind of content. Page images the page
  does not let the extension read are downloaded by the extension itself from
  the same addresses; local, private and cloud-metadata addresses are refused
  on every redirect (new `webRequest` permission, read-only). Nothing about
  you is sent.
- Color controls: ten controls in VLC's units (brightness, contrast,
  saturation, gamma, hue, grain) plus vibrance, temperature, tint and deband,
  applied in the final pass. Five included looks plus saved profiles, in a
  color tab in the popup and the fullscreen menu. Colors can also reach
  videos that are not upscaled.
- Popup redesign: custom dropdowns, tooltips and scrollbars, one status per
  state, compact cards for extra videos, long titles and lists that fit.
- Report tickets: a report sent from the website gets a ticket code, and the
  developer can reply on the website's tickets page, where you can write
  back. When the website holds a ticket, the popup's bug icon opens your
  tickets. The extension stores only whether there is a ticket (yes or no)
  and makes no request for it.
- A tip for videos a site does not let the extension read: try another
  server or source.

### Changed
- Frames are redrawn only where something changed (3-5x less GPU time on
  still scenes), with bit-identical output.
- GPU-load cap: when the GPU cannot keep up, the upscale steps down (never
  below 2x) instead of dropping frames, and says so in the popup. 16x and 32x
  are removed; a saved choice of either becomes 8x. The fixed 8K output cap and
  2 GB texture budget are gone too: only the GPU's own texture limit and the
  load cap lower the factor.

### Fixed
- Turning upscaling on in a Vime player (mkissa.to) blacked out the video and
  left no way to turn it off.
- The picture could stay hidden after a seek.

## 1.2.5 (2026-11-12)

### Changed
- Firefox build: desktop Firefox only. The manifest no longer declares Firefox
  for Android support (it was never tested on a phone), and the README and
  website no longer claim it. Firefox for Android visitors to the website are
  pointed to the install section, like other phones.

## 1.2.4 (2026-11-12)

### Added
- A bug icon at the end of the popup's top bar opens a "report a problem" page
  on the website, with the version and browser filled in. The page's optional
  form sends only what you write (plus up to 3 screenshots you choose), and
  only when you press send.
- After the extension is removed, the browser opens a short, optional
  feedback page on the website. The link carries only the version number.
- The extension itself still makes no network requests and collects nothing.
  The privacy policy describes both pages, what their forms store, the abuse
  limits, and how long answers are kept.

## 1.2.3 (2026-11-12)

### Fixed
- The upscaled picture no longer covers the player's own controls, menus and
  subtitles (reported in a Chrome Web Store review). The overlay canvas now
  takes the video's own stacking level instead of one above it, so anything
  the player draws over the video stays on top. If a player's overlays still
  end up under it (controls placed before an unpositioned `<video>`), the
  canvas moves to the start of the player's container. Seen on JW Player
  sites such as anihosts.xyz and anixo.online, and on anilast.xyz.
- Subtitle tracks the browser draws inside the `<video>` itself (`<track>`,
  WebVTT; e.g. anilast.xyz, 9ime.live) were hidden while upscaling. The
  active cues are now redrawn just above the upscaled picture: placed where
  their WebVTT settings ask (falling back to bottom centre for placements off
  the picture or vertical text), styled with the page's own `::cue` rules,
  sized like the browser's captions, and lifted above the player's control
  bar while it is showing.

### Added
- Firefox build: the "rate it" card from 1.2.1, linking to the Firefox
  Add-ons review page.

### Changed
- Fullscreen menu: same size, with a status box (switch, video size,
  performance) tinted green while upscaling and red while off, an even 3×2
  preset grid, and full-width line and upscale rows.
- Firefox build name: "Anime4Nerd: Anime Upscaler & Video Enhancer". Firefox
  Add-ons allows at most 45 characters, so it drops "(Anime4K)" from the
  Chrome name.

## 1.2.2 (2026-11-08)

### Changed
- Extension name is now "Anime4Nerd: Anime Upscaler & Video Enhancer (Anime4K)" and the
  summary starts with "Anime upscaler", so the Web Store search finds it. The
  short name stays "Anime4Nerd". No code changes.

## 1.2.1 (2026-11-08)

### Added
- Chrome build: a "rate it" card in the popup. Upscaled watch time is counted
  locally (`chrome.storage.local`, key `anime4k-rate`); a video upscaled for
  10 minutes counts as an episode. The card appears at 3, 12, 48 and 200
  episodes with the totals and a rotating badge and line. ✕ hides it until the
  next milestone; after "rate it" was clicked, the next card offers "already
  rated", which stops it for good. Nothing is synced or sent. The Firefox
  build is unchanged.

## 1.2.0 (2026-11-08)

### Added
- Firefox support (Firefox 140 or newer; the manifest also allows Firefox for
  Android 142+). `npm run build:firefox` writes `dist-firefox/` and
  `npm run pack:firefox` writes `Anime4Nerd firefox.zip`, from the same sources.
  Presets, line effects, upscale factors, the per-site switch and the
  fullscreen menu work as in Chrome; settings sync through Firefox Sync.
  `test/firefox-smoke.mjs` is a headless Firefox smoke test.

### Fixed
- Firefox: upscaling was capped at about 25 fps on 60 fps video, because
  Firefox calls `requestVideoFrameCallback` only about 25 times a second. The
  Firefox build now renders every decoded frame. 1080p60 → 4K, Mode A, RTX 2060:
  57 fps (Chrome: 55).
- Pages that are just a video file (a `.webm` or `.mp4` opened directly): the
  overlay no longer sets `position: relative` on `<body>` or `<html>`. In Firefox
  that collapsed the video to 0×0 and the page went black.
- Browsers without GPU timer queries (Firefox): the popup now says "GPU timing
  not available in this browser" instead of "no measurements yet" forever, and
  the GPU fields and graph make way for frame-rate figures: the video's fps,
  the share of its frames drawn, frames missed per second, and passes and VRAM.
  The top chip shows the frame rate drawn. The popup and the fullscreen menu
  say "keeping up" (97% or more of the video's frames drawn), "near limit"
  (90% or more) or "dropping frames".
- `npm run pack` / `pack:firefox` on Linux and macOS now write a real zip
  (Info-ZIP); GNU tar wrote a tar archive named `.zip`.

### Docs
- `PRIVACY.md` and `SECURITY.md` cover Firefox (site permissions, Firefox Sync,
  AMO signing). The privacy policy now also says that the per-site switches are
  not synced and names the stored "what's new" version flag.

## 1.1.1 (2026-10-26)

### Fixed
- The fullscreen menu now appears on more players:
  - Sites that fullscreen the bare `<video>`: for a video being upscaled, the
    player container goes fullscreen instead, so upscaling and the menu keep
    working. (The browser's own `<video controls>` button still fullscreens the
    bare video.)
  - Embedded players whose outer page fullscreens the whole iframe, and F11.
  - Players whose fullscreen element keeps the video in a shadow root.
- No more "Extension context invalidated" errors from a copy of the content
  script left behind by an extension reload, including from menu clicks.

## 1.1.0 (2026-10-26)

### Added
- Upscale factor: **auto** (default), 2×, 4×, 8×, 16×, 32×. Factors above 2×
  chain extra `Anime4K_Upscale_CNN_x2_M` passes, one per doubling. Auto uses 4×
  only when the video is shown at more than 2× its source size, such as 720p in
  fullscreen on a 4K screen. A manual choice runs at the largest factor
  that fits the GPU texture limit, 8K output and a 2 GB texture budget; the
  popup then says e.g. `(8×) · 32× capped: GPU limit`.
- The video card shows the exact output size, e.g. `720p → 5120×2880 (4×)`.
- Fullscreen menu: a ☰ button in the top-right corner of a fullscreen player
  opens on/off, presets, line effects, upscale factor, output size and a GPU
  frame-time graph. It fades out when the mouse is idle and does not pass clicks
  through to the player.

### Fixed
- After the extension was reloaded or updated, the old content script kept
  running beside the new one: "Extension context invalidated" errors, two
  overlays on one video, and settings changes that seemed to have no effect. The
  old copy now removes its overlay and menu and stops.

### Security
- Review and page-side attack tests of the new features; see `SECURITY.md`.
  Hardened against pages restyling the fullscreen menu to capture clicks and
  against pages forging the takeover event.

## 1.0.1 (2026-10-20)

### Fixed
- Video with non-square pixels (anamorphic DVD sources, e.g. 704x480 shown as
  704x528) failed every frame with a WebGL error and showed a stale or blank
  canvas. Textures are now sized from the decoded frame.
- Rotated video and odd frame sizes upload and display correctly.
- WebGL upload errors are detected (checked once a second) and switch back to
  the normal video with a message, instead of leaving the status at Active.
- A removed video could restart a GPU renderer through leftover document
  listeners.
- Overlay placement: borders and scroll offsets of the player container,
  `object-position`, `object-fit: none | scale-down`, clipping for
  `object-fit: cover`, and players that move the video to another container.
- Picture-in-picture and fullscreen suspend now works for videos inside shadow
  roots.
- Quick settings toggles could overwrite each other; popup switches could stop
  updating after a press that was dragged off the card.

### Changed
- At most two videos per page are upscaled at once (playing, then larger
  videos first); the others report "Waiting".
- A stream that keeps changing frame size stops after three rebuilds in 30
  seconds instead of rebuilding forever.

### Added
- "What's new" notice: after an update the toolbar icon shows a NEW badge,
  and the next popup open shows a one-line banner linking to the release
  notes. Opening the popup clears both. No network requests; the site opens
  only if the link is clicked.
- `test/geometry.mjs`: loads the built extension into Edge or Chrome and checks
  anamorphic, rotated, odd-sized and square sources, overlay placement and the
  renderer cap.

## 1.0.0 (2026-10-18)

First release: real-time 2x Anime4K upscaling of web video in WebGL2 using
bloc97's original shaders, six presets, optional line darkening and thinning,
per-source on/off.
