<div align="center">

<a href="https://anime4nerd.com/"><img src="docs/readme/banner.png" alt="Anime4Nerd: sharper anime, right in your browser" width="100%"></a>

<br>

<a href="https://chromewebstore.google.com/detail/anime4nerd/kblnmcdmlgeidaclnhjmcffefmkehkpm"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/hdr-chrome-dark.png"><img src="docs/readme/hdr-chrome-light.png" alt="Get it on the Chrome Web Store" width="236"></picture></a>&nbsp;&nbsp;
<a href="https://addons.mozilla.org/firefox/addon/anime4nerd/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/hdr-firefox-dark.png"><img src="docs/readme/hdr-firefox-light.png" alt="Get it on Firefox Add-ons" width="236"></picture></a><br>
<a href="https://chromewebstore.google.com/detail/anime4nerd/kblnmcdmlgeidaclnhjmcffefmkehkpm/reviews"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/hdr-proof-dark.png"><img src="docs/readme/hdr-proof-light.png" alt="Rated 5.0 out of 5 from 36 ratings · 1,000+ users · MIT, open source" width="485"></picture></a>

**The original Anime4K neural upscaler, live on your own GPU.**<br>
Switch it on for any web video and every frame gets sharper and cleaner while it plays, up to 4K and beyond.

<sub><a href="https://anime4nerd.com/">anime4nerd.com</a> &nbsp;·&nbsp; <a href="https://anime4nerd.com/report">Report a problem</a> &nbsp;·&nbsp; <a href="https://github.com/creedweb3/anime4nerd/releases">Releases</a></sub>

</div>

<br>

## ✦ What you get

<table>
<tr>
<td width="50%" valign="top"><img src="docs/store/anime4nerd-1-hero.png" alt="The popup on a video"><br><b>Any web video, one switch.</b> Six presets, line effects, shaders that adapt to your GPU, output up to 4K and beyond, a live GPU meter, and a per-site switch that remembers the next episode.<br><br><img src="docs/store/anime4nerd-3-manga.png" alt="Manga mode"><br><b>Manga mode.</b> Manga reader pages upscaled once per chapter, with a page map. <kbd>Alt</kbd>+<kbd>M</kbd> shows the originals.</td>
<td width="50%" valign="top"><img src="docs/store/anime4nerd-2-compare.png" alt="Before and after"><br><b>Cleaner lines, less blur.</b> bloc97's original Anime4K shaders, unchanged, run through WebGL2. No third-party port.<br><br><img src="docs/store/anime4nerd-4-color.png" alt="Color controls"><br><b>Color controls.</b> Fourteen controls (VLC's units where VLC has them), five ready-made looks and your own profiles; the fullscreen menu switches profiles.</td>
</tr>
</table>

<table>
<tr>
<td align="center" width="25%"><b>Private</b><br><sub>No account, no analytics. The video never leaves your machine.</sub></td>
<td align="center" width="25%"><b>Fullscreen menu</b><br><sub>Presets, upscale, shaders, screen fit and color profiles without leaving fullscreen, even in embedded players.</sub></td>
<td align="center" width="25%"><b>Every browser</b><br><sub>Chrome, Edge, Brave 116+ and Firefox 140+ (desktop).</sub></td>
<td align="center" width="25%"><b>Open source</b><br><sub>MIT, like the Anime4K shaders it runs.</sub></td>
</tr>
</table>

## ✦ How it runs

<img src="docs/readme/pipeline.png" alt="Pipeline: video frame, clamp highlights, restore CNN, upscale x2, more x2 passes up to 8x, canvas over the player" width="100%">

## ✦ Install

<p align="center">
<a href="https://chromewebstore.google.com/detail/anime4nerd/kblnmcdmlgeidaclnhjmcffefmkehkpm"><img src="docs/readme/btn-chrome.png" alt="Add to Chrome" height="52"></a>&nbsp;&nbsp;
<a href="https://addons.mozilla.org/firefox/addon/anime4nerd/"><img src="docs/readme/btn-firefox.png" alt="Add to Firefox" height="52"></a>
</p>

<img src="docs/readme/steps.png" alt="1 Install, 2 Play any web video, 3 Flip the switch" width="100%">

## ✦ Build

```bash
npm install
npm run build            # Chrome, Edge, Brave  ->  dist/
npm run build:firefox    # Firefox              ->  dist-firefox/
npm run pack:firefox     # also writes "Anime4Nerd firefox.zip"
```

## ✦ Under the hood

<p>
<a href="docs/TECHNICAL.md#presets"><img src="docs/readme/doc-presets.png" alt="Presets" width="49%"></a>
<a href="docs/TECHNICAL.md#upscale-factor"><img src="docs/readme/doc-upscale.png" alt="Upscale factor" width="49%"></a>
<a href="docs/TECHNICAL.md#how-it-works"><img src="docs/readme/doc-how.png" alt="How it works" width="49%"></a>
<a href="docs/TECHNICAL.md#video-naming"><img src="docs/readme/doc-naming.png" alt="Video naming" width="49%"></a>
<a href="docs/TECHNICAL.md#gpu-meter"><img src="docs/readme/doc-gpu.png" alt="GPU meter" width="49%"></a>
<a href="docs/TECHNICAL.md#limitations"><img src="docs/readme/doc-limits.png" alt="Limitations" width="49%"></a>
<a href="docs/TECHNICAL.md#testing"><img src="docs/readme/doc-testing.png" alt="Testing" width="49%"></a>
<a href="docs/TECHNICAL.md#load-from-source"><img src="docs/readme/doc-source.png" alt="Load from source" width="49%"></a>
</p>

## ✦ License and privacy

<p>
<a href="LICENSE"><img src="docs/readme/lic-mit.png" alt="MIT license" width="24%"></a>
<a href="THIRD_PARTY_NOTICES.md"><img src="docs/readme/lic-anime4k.png" alt="Anime4K shaders, MIT" width="24%"></a>
<a href="PRIVACY.md"><img src="docs/readme/lic-privacy.png" alt="Privacy policy" width="24%"></a>
<a href="SECURITY.md"><img src="docs/readme/lic-security.png" alt="Security" width="24%"></a>
</p>

<div align="center">
<br>
<sub>Banner and before/after frame: <i>Bleach</i>, episode 266 (© Tite Kubo / Shueisha, TV Tokyo, dentsu, Pierrot), one 480p frame cropped and upscaled for comparison.<br>Store listings: <a href="docs/STORE_LISTING.md">Chrome Web Store</a> · <a href="docs/AMO_LISTING.md">Firefox Add-ons</a>. Not affiliated with bloc97 or any streaming site.<br>Made by <a href="https://github.com/creedweb3">Creed</a></sub>
</div>
