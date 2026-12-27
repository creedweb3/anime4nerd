# Chrome Web Store listing (draft)

**Name:** Anime4Nerd: AI Anime Upscaler (Anime4K) (from `manifest.json`; the same name on Firefox Add-ons)

**Summary (132 chars max):**
AI anime upscaler: watch anime in up to 4K on any site. Real-time Anime4K on your GPU. Sharper lines, less blur, HDR. Free, private. (from `manifest.json`)

The name has "AI", "anime upscaler" and "Anime4K"; the summary adds "4K". Those are the words people search for. Anime4K is a small
neural network, so "AI" is honest; "up to 4K" because 1080p at 2× is 4K, while a 480p video is not.
Public copy stays in plain words: no "2x–8x", "shaders" or preset names in headlines.

**Category:** Entertainment. "Just for Fun" may rank better (a similar upscaler sits at #272 there with
fewer users, we sit at #789 in Entertainment); untested, so watch the numbers for two weeks if switched.

**Description:**

Watch anime in up to 4K, right in your browser.

Anime4Nerd is a free AI anime upscaler. Turn it on and the video you are watching gets sharper and cleaner while it plays: crisp lines, less blur, less noise. Old or low-quality episodes look closer to HD, and a 1080p episode becomes 4K. It works on almost any video site, with no account and no setup.

★ UPSCALE: SHARPER ANIME
• One switch: open the popup, turn it on, done
• Up to 4K and beyond, using the original Anime4K AI upscaler
• Six ready-made styles, from soft and clean to extra sharp
• Optional thinner and darker lines for a cleaner, hand-drawn look
• Adjusts itself to your graphics card, so weaker PCs can still use it
• Remembers each site, so the next episode is already sharp

★ COLOR GRADE: MAKE IT LOOK THE WAY YOU LIKE
• Brightness, contrast, saturation, warmth and more
• Ready-made looks, plus your own saved profiles
• Switch profiles without leaving fullscreen

★ HDR (IF YOUR MONITOR SUPPORTS IT)
• Brighter highlights and richer colors on an HDR screen
• Works in Chrome, Edge and Brave with HDR turned on in your display settings

★ MORE
• Fullscreen menu: change everything without leaving fullscreen
• Ultrawide screens: fill the whole screen, no black bars (optional)
• Manga mode: sharpens the pages of manga reader sites too
• Works with players embedded in other pages

★ PRIVATE AND FREE
• No account, no ads, no tracking
• Everything runs on your own computer. The video never leaves your machine
• Free and open source (MIT)

HOW WELL DOES IT RUN?
It uses your graphics card (GPU), so smoothness depends on your GPU. On "auto" it picks the strongest setting your GPU can keep up with and steps down if it falls behind.

GOOD TO KNOW
• Needs Chrome, Edge or Brave 116+ (or Firefox 140+) on desktop
• Videos protected by DRM (like Netflix) can't be read by any extension, so they can't be upscaled
• Not affiliated with any streaming site or with the creator of Anime4K

Problem or idea? Press the bug icon in the popup, or visit https://anime4nerd.com/report
Privacy policy: https://anime4nerd.com/privacy

The description names Netflix once, only to explain the DRM limit. Naming sites to rank for their
names is keyword spam under the store's policy.

**Permission justifications (store form):**
- `storage`: saves the chosen preset, shaders, color, HDR and screen-fit settings and color profiles, which sites and manga readers are switched on, whether the user has a report ticket on our website (yes or no), whether the one-time thank-you note was shown, and local usage counts (upscaled time and episodes) that decide when the popup shows a "rate it" card. Stays on the device; nothing is sent.
- `scripting`: adds the upscaler to tabs that were already open at install, and to a site once you allow access from the popup, so no reload is needed. The popup also runs an empty script in each frame of the current tab to find player frames the browser's frame list leaves out.
- `webNavigation`: lists the frames of the current tab, because video players are usually embedded in iframes.
- `webRequest`: Manga mode only. Read-only listeners (no blocking, no changes) note which IP address answered a page load and the extension's own downloads of manga page images. Manga readers often serve page images from other hosts without CORS, so the extension downloads them itself; the address check makes sure a page cannot use those downloads to reach local or private network addresses. Nothing is sent anywhere.
- Host permission `<all_urls>`: video players and manga readers are embedded from many different domains (the page and the player's host differ), so the extension must be able to find a video or reader pages in any frame. It reads frames only from videos and readers the user switches on and sends nothing about the user anywhere.
- Single purpose: upscale anime video and manga pages on pages the user enables.

**Screenshots (1280×800, in `docs/store/`, uploaded for 1.3.0 in this order; the store allows 5):**
1. `anime4nerd-1-hero.png`: "Your anime, upgraded." + the real 1.6.1 popup (upscale tab).
2. `anime4nerd-2-compare.png`: "Same episode. Way sharper.", before/after wipe (Mode A + thin + darken lines) on a 480p Bleach frame (ep 266, 9:00); source `design/store/shot-2-compare.html`, frames `docs/store/promo-before.png` / `promo-after.png`.
3. `anime4nerd-3-manga.png`: manga mode, the real popup on a 30-page chapter with its page map.
4. `anime4nerd-4-color.png`: color controls, the real popup's color tab.
5. `anime4nerd-5-privacy.png`: privacy summary (nothing about you is sent; manga mode only downloads reader images).

Hero, manga and color show the real popup: `docs/store/shots.html` frames `test/popup-live.html?store=1`
(fictional names, no real shows). Render them over http from the repo root at 1280×800 (see the comment
at the top of `shots.html`); the earlier presets, performance and fullscreen images were retired in 1.3.0.

**Promo tile 440×280:** `docs/store/anime4nerd-promo-440x280.png`, from `shots.html?s=promo-diag`: the same Bleach frame with a diagonal before/after split, a zoom-in box on each side, and "Old episodes, new sharpness."

**Marquee promo tile 1400×560:** `docs/store/anime4nerd-marquee-1400x560.png`, from `shots.html?s=promo-marquee` (render at 1400×560): name, "Sharper anime, right in your browser." and four features on the left, the same Bleach frame split before/after on the right. Chrome shows it when the store features the extension.

## Store fields

- Privacy policy URL: https://anime4nerd.com/privacy
- Homepage URL: https://anime4nerd.com/
- Support URL: https://anime4nerd.com/report

## Privacy practices tab

- Single purpose: Upscales web video and manga reader pages in real time with the Anime4K shaders, on videos and readers the user switches on.
- Remote code: No, I am not using remote code. All JavaScript and shaders ship in the package.
- Data usage: check none of the data types. The extension itself collects and transmits nothing.
  It only opens two website pages: https://anime4nerd.com/uninstalled?v=<version> after removal
  (`chrome.runtime.setUninstallURL`) and https://anime4nerd.com/report?v=<version>&b=chrome from
  the popup's bug icon. Their optional forms send what the user types and any screenshots they attach,
  only when they press send, and that text or those screenshots may contain personal data the user
  chooses to include. If a reviewer asks, say this and link the privacy policy.
- Certify all three: not sold to third parties; not used for unrelated purposes; not used for creditworthiness or lending.
