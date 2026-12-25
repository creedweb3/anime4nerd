# Security

This document describes what Anime4Nerd can and cannot do, how it is protected,
what was reviewed, and how to use it safely. Last reviewed: 2026-11-25 (v1.3.1).

## Threat model in one paragraph

The extension's only job is to read video frames on sites you enable and draw an
upscaled copy over the player (and over manga reader pages, in manga mode). It has no
server, no accounts and no analytics; its only network code is manga mode's download
of page images the reader shows, guarded as described below. It only opens two pages of the website (after removal,
and from the popup's bug icon); their optional forms post to a Cloudflare Pages
Function (`functions/api/send.js`) only when the visitor presses send. The things
that could go wrong are: a page you enabled tricking the extension into doing
something on another site, a page feeding it strings that
break the popup, a page making it eat CPU/GPU, or the published package being
tampered with. Each is addressed below.

## What the extension never does

- Never sends data about you anywhere. The only `fetch` calls are manga mode's
  downloads of reader page images (`src/background.ts`, `src/manga.ts`): plain GETs
  without cookies, with local, private and cloud-metadata addresses refused on every
  redirect. There is no `XMLHttpRequest`, `WebSocket`, `sendBeacon` or remote script.
  You can verify with `grep -rE "fetch\(|XMLHttpRequest|WebSocket|sendBeacon" src/`.
- Never touches a video you did not switch on. The content script only looks for
  `<video>` elements; upscaling starts from your click in the popup. You can
  restrict the extension to chosen sites under extension settings → Site access.
- Never stores video frames, page text or URLs. Only the preset, two line-effect
  booleans, the upscale factor, a per-site on/off map and two usage
  counters plus the rating card's state are stored, all in local extension storage.
- Never executes code from a page. Shaders are bundled constants; page strings are
  only ever shown as text.

## Protections in the code

| Risk | Protection |
|---|---|
| Popup HTML injection from page titles | All page-derived strings are inserted with `textContent`; the only `innerHTML` uses are constant templates. |
| A page spoofing extension messages | No `externally_connectable`, so web pages cannot message the extension. The background accepts only two message types, the usage report and the rating card answer, only from this extension's own scripts (`sender.id` check); counts are clamped per message and invalid answers are ignored. |
| Broad site access | Required because players are embedded from arbitrary domains. The content script does no work beyond finding `<video>` elements until the user switches a video on. Users can narrow access per site in the browser. |
| Regex denial of service from long page strings | Every page string is capped at 300 characters (URLs at 2048) before any pattern runs; overlapping quantifiers were removed. |
| Deeply nested JSON-LD | Parser depth capped at 8 levels / 200 nodes; the handler is wrapped so a failure returns `null` instead of hanging the popup. |
| Oversized strings over the message channel | Titles, episode names and error messages are truncated before being sent to the popup. |
| DOM scan cost on busy pages | Video discovery is throttled to one scan per 300 ms. |
| GPU memory exhaustion | above 2x the upscale factor halves until the output fits the GPU texture limit (a source too large even at 2x is refused with "too large for this GPU"), and the load cap steps it down while the GPU can't keep up; only one idle renderer is kept warm; context loss is caught and reported. |
| A page restyling the fullscreen menu to steal clicks (clickjacking) | The menu lives in a closed shadow root with its position and visibility pinned by inline `!important` styles, and a click only counts if it is a real user event on a menu that is not scaled, oversized or faded. |
| Code in the page's own JavaScript world | `fullscreen-redirect.js` (page world, ~30 lines) only wraps `requestFullscreen` so a video marked `data-a4k-on` fullscreens its parent instead. It has no extension APIs, reads no page data and sends nothing; a page can only affect its own fullscreen behaviour through it. |
| A page stopping the extension with a forged takeover event | The `a4k-takeover` DOM event (used to retire a copy orphaned by an extension reload) is obeyed only by a copy whose extension context is already gone. |
| Fingerprinting via extension files | `gpu.js` uses `use_dynamic_url`, so its URL changes per session. Firefox ignores that key (the Firefox build drops it); there, extension URLs carry a random id per installation. |
| Supply chain | Zero runtime npm dependencies in the shipped package. Build uses esbuild + TypeScript only. Shaders are copied verbatim from a pinned bloc97 commit (see `THIRD_PARTY_NOTICES.md`). |

## What was reviewed

An independent review pass (2026-10-17) covered: manifest permissions, message
handling trust, popup DOM injection, storage validation, regex complexity on
page-controlled input, resource exhaustion (timers, observers, GPU memory),
web-accessible resources, CSP, prototype pollution in JSON-LD parsing, and the
service-worker injection path. Findings were all low/medium severity, none
allowed data exfiltration, and all were fixed in v1.0.0. The per-site permission
flow was later replaced by install-time site access at the user's request.

A second pass (2026-10-20, v1.0.1) found no critical or high security issues. It
fixed a lifecycle bug where a removed video could restart a GPU renderer, capped
pages at two active renderers so a page full of videos cannot exhaust WebGL
contexts, and limited how often a stream that keeps changing size can force a
rebuild. Remaining low-severity notes: the overlay canvas and the parent's
`position: relative` are visible to the page (so a page can tell the extension is
active there), and frames without a host (`about:blank`, `srcdoc`) share one
on/off setting per media host.

A third pass (2026-10-26, v1.1.0) covered the new upscale factors, the fullscreen
on-video menu and orphaned-script handling, plus page-side attack tests (forged
events, reaching into the menu, synthetic clicks, removing or restyling the menu).
It found no critical or high issues. Fixed: GPU memory was capped only by output
size rather than by every intermediate texture; the menu could be restyled by
the page to capture clicks; a page could forge the takeover event; and a retired
copy kept answering popup messages. The menu host is visible to the page, as the
canvas already was.

A fourth pass (2026-11-08, v1.2.0) covered the Firefox build: its manifest
(Firefox background scripts, gecko id, `data_collection_permissions: none`), the
Firefox render loop, the page-level overlay placement, the frame-rate stats, and
the build and pack scripts. It found no critical, high or medium issues and
confirmed that no code sends data anywhere, that page-derived text reaches the
popup and menu only as text, and that the package holds only the extension
files. Remaining low-severity notes: a page can tell the extension is installed
from its takeover event and the page-world fullscreen flag, and the Firefox
render loop checks for a new frame once per animation frame while a playing
video stalls.

A fifth pass (2026-11-12, v1.2.3) covered the overlay and subtitle changes. The
subtitle copy builds its nodes only with the browser's `VTTCue.getCueAsHTML()`
(WebVTT's own small tag set, no scripts or attributes) or `textContent`; it is
`aria-hidden` and `pointer-events: none`. Page `::cue` rules are read from
same-origin stylesheets only and applied as inline style properties, limited to
the ones `::cue` allows; selectors run through `matches`/`querySelectorAll` in a
try/catch. Hit-testing for covered overlays and the control bar only reads layout
(`elementsFromPoint`) and toggles `pointer-events` on our own canvas. The Firefox
build now has the rating card; its background accepts the same two message types
with the same `sender.id` check and clamping as Chrome. No critical, high or medium
issues; no new permissions; nothing is sent anywhere.

A sixth pass (2026-11-12, v1.2.4) covered the uninstall page link, the popup's bug
icon and the website forms behind them. The extension only calls
`runtime.setUninstallURL` and sets a link `href`; both URLs carry only a validated
`x.y.z` version (and the browser name), built with `URLSearchParams`. No new
permissions, and the extension still sends nothing itself. The forms' Pages Function
(`functions/api/send.js`) was reviewed over four rounds by security, code and
TypeScript reviewers plus an independent review: strict allow-list validation,
Turnstile verified server-side before any storage access, salted daily-rotating IP
hashes for rate limits (raw IPs never stored), per-form and per-visitor daily caps on
the Free plan, screenshots accepted only as canvas-style JPEGs without metadata, and
per-page hash-pinned CSP. No critical or high issues; all medium and low findings
were fixed.

A seventh pass (2026-11-21) covered report tickets: a secret code per report, the
/tickets page, write-backs (`functions/api/reply.js`), reading (`functions/api/tickets.js`)
and the admin conversation. Reviewed by security and code reviewers, with tests for
injection, races and platform limits (`test/tickets-api.mjs`). Codes are 60 random bits,
stored only as SHA-256 hashes; a malformed code makes no storage access; reporter and
admin text is only ever rendered as text; write-backs need Turnstile, the site's origin
and per-visitor and daily caps; each side of a conversation writes only its own key, so
concurrent messages cannot overwrite each other; the admin's private note is never
returned. The extension gained no network code: its content script, on the site's own
origin only, stores whether the site holds any ticket (a yes/no flag), and the popup's bug
icon then opens the tickets page. Known limit: reading tickets is open to anyone with the
site (codes cannot be guessed, but a flood of requests can use up the Free plan's daily
storage reads); a rate-limiting rule needs a custom domain.

An eighth pass (2026-11-25, v1.3.1) covered the player-detection changes. Content scripts
now also run in `blob:`/`data:` frames (`match_origin_as_fallback`); those frames exist only
inside pages that already get the scripts, and the page-world script still has no extension
API or messaging. The popup asks every frame of the active tab for its id with an empty
script (at most every 3 s while open); frame ids come from the browser and cannot be
spoofed, and frame replies are still shown only as text. The scan reads closed shadow
roots (content scripts only; nothing is exposed to the page), limited to elements that can
host one and to 32 levels of nesting. The "allow" button requests only hosts the browser
withholds, names the first of them, and runs only on the user's click; pages cannot open
the prompt. No critical or high issues were found; the fixes from the pass (the host
named in the row, feedback when the browser refuses, no stale state after a grant) are
in this release.

## For people who install it

- Install only from the Chrome Web Store or Firefox Add-ons listing, or from a
  zip whose source you trust. Unpacked and temporary installs run whatever is in
  the folder.
- Want it on fewer sites? `chrome://extensions` → Anime4Nerd → Details →
  Site access → "On specific sites", then add only the sites you watch on
  (and their player domains, which the popup shows on each video card). In
  Firefox, the site permissions are under `about:addons` → Anime4Nerd →
  Permissions.
- It only acts on a video after you switch that video on in the popup.
- It cannot and does not bypass DRM. If a video is protected, you will see
  "This video source does not allow browser upscaling".
- The extension cannot see or change what you type, your passwords, cookies, or
  other tabs. Its only access is reading pixels of videos on enabled pages.

## For the maintainer

- Keep the content script passive: no work beyond `<video>` discovery until the user switches a video on.
- Do not add `externally_connectable`, remote code, or any network call without
  updating `PRIVACY.md` and this file.
- Pin the bloc97 shader commit; re-run the review checklist above before a
  release that touches message handling or the popup renderer.
- Sign releases: the Chrome Web Store signs the CRX and addons.mozilla.org signs
  the Firefox package; for zips, publish a SHA-256 next to the download.

## Reporting a vulnerability

Open an issue marked "security" or contact the maintainer privately. Please
include the browser version, the site, and steps to reproduce.
