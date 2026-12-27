# New store listing (draft, not live)

Plain-words rewrite of the Chrome Web Store listing. Goal: show up for the words people
search for ("AI", "4K", "anime upscaler", "HD"), and make sense to people who have never heard of shaders.
Nothing here is live until it is pasted into the store dashboard (or, for part 4, added to the site).

---

## 1. Name (store dashboard, comes from `manifest.json`): 59 of 75 characters

```
Anime4Nerd: AI Anime 4K Upscaler & Video Enhancer (Anime4K)
```

Now: `Anime4Nerd: Anime Upscaler & Video Enhancer (Anime4K)`

## 2. Summary (store dashboard, `manifest.json` "description"): 132 of 132 characters

```
AI anime upscaler: watch anime in up to 4K on any site. Real-time Anime4K on your GPU. Sharper lines, less blur, HDR. Free, private.
```

Now: `Anime upscaler for any web video: real-time Anime4K 2x–8x upscaling on your GPU. Sharper lines, less blur. Runs locally.`

## 3. Description (store dashboard, "Description" box)

```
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
```

Check before pasting:
- "Netflix" is named once, only to explain the DRM limit. That's allowed. Naming other sites to rank for their names counts as keyword spam and is not allowed.
- "AI": Anime4K is a small neural network, so the word is honest.
- "Up to 4K and beyond": 1080p at 2× is 4K. Higher settings go further, if the GPU can hold it.

## 4. Site structured data (goes on the site, in `site/index.html` `<head>`; visitors don't see it)

```html
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  "name": "Anime4Nerd",
  "description": "Free browser extension that upscales anime in real time, up to 4K, using the Anime4K AI upscaler on your own GPU.",
  "applicationCategory": "MultimediaApplication",
  "applicationSubCategory": "Browser extension",
  "operatingSystem": "Chrome, Edge, Brave, Firefox (desktop)",
  "url": "https://anime4nerd.com/",
  "downloadUrl": [
    "https://chromewebstore.google.com/detail/anime4nerd/kblnmcdmlgeidaclnhjmcffefmkehkpm",
    "https://addons.mozilla.org/firefox/addon/anime4nerd/"
  ],
  "offers": { "@type": "Offer", "price": "0", "priceCurrency": "USD" },
  "aggregateRating": { "@type": "AggregateRating", "ratingValue": "4.9", "ratingCount": "18" },
  "license": "https://opensource.org/licenses/MIT"
}
</script>
```

The rating is typed in by hand, like the site's hero line. Update both together.

## 5. Store images (store dashboard, "Graphic assets" and "Screenshots")

Each image has its own headline, so the page reads like a short story as people scroll:

- **Marquee 1400×560:** `anime4nerd-marquee-1400x560.png`: "Sharper anime, right in your browser." (the main brand line, same as the site). Not uploaded yet, and needed to get featured.
- **Small promo tile 440×280:** `anime4nerd-promo-440x280.png`: "Old episodes, new sharpness."
- **Screenshot 1:** `anime4nerd-1-hero.png` (Firefox: `anime4nerd-firefox-1-hero.png`): "Your anime, upgraded." with a "One switch…" line. Also shows the current 1.6.1 popup.
- **Screenshot 2:** `anime4nerd-2-compare.png`: "Same episode. Way sharper."
- **Screenshots 3 to 5** (manga, color, privacy): unchanged.

## 6. Other store settings (dashboard)

- **Category:** think about switching from Entertainment to "Just for Fun". AniLens ranks #272 there with fewer users, against our #789 in Entertainment. It's a guess, so watch the numbers for two weeks after switching.
- **Video (optional):** a 30-second before/after YouTube clip. Neither we nor AniLens have one.
