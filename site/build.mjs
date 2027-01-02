// Wraps the body-only pages in site/ into full HTML documents in site/public/
// for static hosting such as Cloudflare Pages (privacy.html is served at /privacy). No dependencies.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'public');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(here, 'assets'), join(out, 'assets'), { recursive: true });
// Cache-busting: each page links its stylesheets and scripts with a fingerprint of their content
// (assets/site.css?v=1a2b3c4d), so a changed file is fetched fresh instead of a cached copy
// (assets are cached for hours) meeting a newer page.
const fingerprint = (html) => html.replace(/((?:href|src)="\/?assets\/)([\w.-]+\.(?:css|js))"/g, (m, pre, file) =>
  `${pre}${file}?v=${createHash('sha256').update(readFileSync(join(here, 'assets', file))).digest('hex').slice(0, 8)}"`);

// Turnstile site key (public). Set TURNSTILE_SITEKEY in the Pages build settings. Local builds
// fall back to Cloudflare's always-pass test key; a Cloudflare Pages build (CF_PAGES=1) without
// the real key fails instead of shipping forms that cannot work.
const TEST_SITEKEY = '1x00000000000000000000AA';
const sitekey = process.env.TURNSTILE_SITEKEY || (process.env.CF_PAGES ? '' : TEST_SITEKEY);
if (!sitekey) throw new Error('TURNSTILE_SITEKEY is not set in the Cloudflare Pages build settings');
if (!/^[\w-]+$/.test(sitekey)) throw new Error('TURNSTILE_SITEKEY has unexpected characters');
if (sitekey === TEST_SITEKEY) console.warn('TURNSTILE_SITEKEY not set: using the Turnstile test key');

// Pages and the URL path Cloudflare Pages serves each one at.
const PAGES = { 'index.html': '/', 'privacy.html': '/privacy', 'uninstalled.html': '/uninstalled', 'report.html': '/report', 'tickets.html': '/tickets', 'howitworks.html': '/howitworks', '404.html': '/404' };

// Search engines, AI answer engines and link previews ------------------------------------------
const ORIGIN = 'https://anime4nerd.com';
const CHROME_STORE = 'https://chromewebstore.google.com/detail/anime4nerd/kblnmcdmlgeidaclnhjmcffefmkehkpm';
const FIREFOX_STORE = 'https://addons.mozilla.org/firefox/addon/anime4nerd/';
const GITHUB = 'https://github.com/creedweb3/anime4nerd';
const VERSION_NOW = JSON.parse(readFileSync(join(here, '..', 'manifest.json'), 'utf8')).version;
// Pages worth listing in search; the forms, tickets and 404 carry noindex instead.
const INDEXED = ['/', '/howitworks', '/privacy'];
const attr = (s) => s.replace(/&(?![a-z]+;|#\d+;)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
// JSON inside <script type="application/ld+json">: no "</script>" can close it early.
const ldJson = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>\n`;

/** Canonical address, robots, Open Graph / X card tags, and structured data for one page. */
function seoHead(src, path) {
  const title = text(src.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? 'Anime4Nerd');
  const description = src.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '';
  const url = `${ORIGIN}${path === '/' ? '/' : path}`;
  const indexed = INDEXED.includes(path);
  let head = indexed ? `<link rel="canonical" href="${url}">\n` : '';
  head += `<meta name="robots" content="${indexed ? 'index, follow, max-image-preview:large, max-snippet:-1' : 'noindex, follow'}">
<meta name="theme-color" content="#0b0b0b">
<link rel="apple-touch-icon" href="/assets/icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Anime4Nerd">
<meta property="og:locale" content="en_US">
<meta property="og:title" content="${attr(title)}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${ORIGIN}/assets/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Anime4Nerd: an anime frame before and after Anime4K upscaling">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${attr(title)}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${ORIGIN}/assets/og.png">
`;
  const author = { '@type': 'Person', name: 'creed', url: 'https://github.com/creedweb3' };
  if (path === '/') {
    // Google Search Console ownership of https://anime4nerd.com/ (the Chrome Web Store's verified
    // "official URL" badge depends on it). Keep it: removing it un-verifies the site.
    head += '<meta name="google-site-verification" content="UoJKg5qaFxSRFztXfmVa343el_cOCTDKSxqoRhRdjBI">\n';
    // The FAQ on the page, word for word, so answer engines quote what visitors read.
    const faq = [...src.matchAll(/<details name="faq"[^>]*><summary>([\s\S]*?)<\/summary><p>([\s\S]*?)<\/p><\/details>/g)]
      .map((m) => ({ '@type': 'Question', name: text(m[1]), acceptedAnswer: { '@type': 'Answer', text: text(m[2]) } }));
    if (faq.length < 5) throw new Error('site/index.html: the FAQ changed shape; update seoHead in site/build.mjs');
    // The store rating the hero shows ("4.9 … 18 ratings"), so the rating in the data always matches the page.
    const rating = src.match(/class="proof"[^>]*>[\s\S]*?<b>([\d.]+)<\/b><span>(\d+) ratings/);
    if (!rating) throw new Error('site/index.html: the hero rating line changed shape; update seoHead in site/build.mjs');
    head += ldJson({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebSite', '@id': `${ORIGIN}/#site`, name: 'Anime4Nerd', url: `${ORIGIN}/`, inLanguage: 'en', publisher: author },
        {
          '@type': 'SoftwareApplication',
          '@id': `${ORIGIN}/#app`,
          name: 'Anime4Nerd',
          alternateName: 'Anime4Nerd Anime4K upscaler',
          description: text(description),
          url: `${ORIGIN}/`,
          image: `${ORIGIN}/assets/og.png`,
          screenshot: `${ORIGIN}/assets/frame-after.png`,
          applicationCategory: 'MultimediaApplication',
          applicationSubCategory: 'Browser extension',
          operatingSystem: 'Windows, macOS, Linux, ChromeOS',
          browserRequirements: 'Chrome, Brave or Edge 116 or newer, or Firefox 140 or newer; a GPU with WebGL2',
          softwareVersion: VERSION_NOW,
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
          isAccessibleForFree: true,
          aggregateRating: { '@type': 'AggregateRating', ratingValue: rating[1], ratingCount: rating[2], bestRating: '5', worstRating: '1' },
          license: `${GITHUB}/blob/main/LICENSE`,
          installUrl: CHROME_STORE,
          downloadUrl: [CHROME_STORE, FIREFOX_STORE],
          sameAs: [CHROME_STORE, FIREFOX_STORE, GITHUB],
          author,
          featureList: [
            'AI anime upscaling of any web video, live, up to 4K and beyond, on the GPU (Anime4K in WebGL2)',
            'Six presets: Mode A, B, C and A+A, B+B, C+A',
            'Shaders that follow the GPU: large VL networks, switching to M when the GPU falls behind',
            'HDR output on HDR displays (Chrome)',
            'Colour grading with tone sliders and saved profiles',
            'Manga mode for manga reader pages',
            'Fullscreen menu (presets, upscale, shaders, colour profiles) and screen fit for ultrawide displays',
            'No data collection: the video never leaves the browser',
          ],
        },
        { '@type': 'FAQPage', '@id': `${ORIGIN}/#faq`, mainEntity: faq },
      ],
    });
  } else if (path === '/howitworks') {
    head += ldJson({ '@context': 'https://schema.org', '@type': 'TechArticle', headline: title, description: text(description), url, image: `${ORIGIN}/assets/og.png`, author, about: { '@id': `${ORIGIN}/#app` }, inLanguage: 'en' });
  }
  return head;
}

// When a page last changed, for the sitemap: its last commit, or today outside a git checkout.
function lastChanged(page) {
  try {
    const d = execFileSync('git', ['log', '-1', '--format=%cs', '--', join('site', page)], { cwd: join(here, '..'), encoding: 'utf8' }).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  } catch { /* no git */ }
  return new Date().toISOString().slice(0, 10);
}
// What the form pages need beyond the others: Turnstile, and (report, tickets) blob: thumbnails of
// picked screenshots. Every page loads assets/tickets.js ('self') and may call /api/tickets for
// the top-bar count (connect-src 'self').
const TURNSTILE = 'https://challenges.cloudflare.com';
const FORMS = {
  '/uninstalled': { img: ' blob:' },
  '/report': { img: ' blob:' },
  '/tickets': { img: ' blob:' },
};

// The home page shows the real extension popup in frames: the built dist/popup.html, popup.css and
// popup.js, copied here on every build so the pictures never go stale, with site/popup/stub.js
// standing in for chrome.* (served at /popup/).
const dist = join(here, '..', 'dist');
const POPUP_FILES = ['popup.html', 'popup.css', 'popup.js'];
// dist/ is not committed: a Cloudflare Pages build (CF_PAGES=1, build command "node site/build.mjs")
// always builds the extension first, and a local build does when dist/ has no popup yet.
if (process.env.CF_PAGES || POPUP_FILES.some((f) => !existsSync(join(dist, f)))) {
  execFileSync(process.execPath, [join(here, '..', 'build.mjs')], { cwd: join(here, '..'), stdio: 'inherit' });
}
for (const f of POPUP_FILES) {
  if (!existsSync(join(dist, f))) throw new Error(`dist/${f} is missing after building the extension`);
}
cpSync(join(here, 'popup'), join(out, 'popup'), { recursive: true });
for (const f of ['popup.css', 'popup.js']) cpSync(join(dist, f), join(out, 'popup', f));
{
  const POPUP_JS = '<script src="popup.js"></script>';
  const POPUP_CSS = '<link rel="stylesheet" href="popup.css" />';
  const popup = readFileSync(join(dist, 'popup.html'), 'utf8').replace(/\r\n?/g, '\n');
  if (!popup.includes(POPUP_JS) || !popup.includes(POPUP_CSS) || popup.match(/<script/g).length !== 1) {
    throw new Error('dist/popup.html changed shape: update the popup frame in site/build.mjs');
  }
  writeFileSync(
    join(out, 'popup', 'index.html'),
    popup
      .replace('<meta charset="utf-8" />', '<meta charset="utf-8" />\n  <meta name="robots" content="noindex" />')
      .replace(POPUP_CSS, `${POPUP_CSS}\n  <link rel="stylesheet" href="frame.css" />`)
      .replace(POPUP_JS, `<script src="stub.js"></script>\n  ${POPUP_JS}`),
  );
}
// The popup frame: its own scripts only, no inline ones, and only this site may frame it.
const POPUP_POLICY = "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

const sha256 = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

// CSP allowing exactly the inline scripts of one page (by hash) instead of any inline script.
function cspFor(html, path) {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => sha256(m[1]));
  const form = Object.hasOwn(FORMS, path);
  const img = form ? FORMS[path].img : '';
  const script = [...hashes, "'self'", ...(form ? [TURNSTILE] : [])].join(' ');
  // Frames: Turnstile on the form pages, the popup frame (/popup/) on the home page.
  const frames = [...(form ? [TURNSTILE] : []), ...(path === '/' ? ["'self'"] : [])];
  const extra = `${frames.length ? `frame-src ${frames.join(' ')}; ` : ''}connect-src 'self'; `;
  return `default-src 'none'; img-src 'self'${img}; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src ${script}; ${extra}base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

const policies = {};
for (const [page, path] of Object.entries(PAGES)) {
  // LF only: browsers hash inline scripts after turning CRLF into LF, and a Windows checkout is CRLF.
  const src = readFileSync(join(here, page), 'utf8')
    .replace(/\r\n?/g, '\n')
    .replace(/<meta name="claude:[^>]*>\s*/, '')
    .replaceAll('__TURNSTILE_SITEKEY__', sitekey);
  // Head is everything up to the last <link>; the rest is the body.
  const split = src.indexOf('\n', src.lastIndexOf('<link ')) + 1;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${src.slice(0, split)}${seoHead(src, path)}</head>
<body>
${src.slice(split)}</body>
</html>
`;
  writeFileSync(join(out, page), fingerprint(html));
  policies[path] = cspFor(html, path);
}

// Files for crawlers and browsers: robots.txt, the sitemap, llms.txt (a plain summary for AI
// assistants), the web app manifest and security.txt.
writeFileSync(join(out, 'robots.txt'), `# Anime4Nerd: everything public may be read, by search engines and AI assistants alike.
User-agent: *
Allow: /
Disallow: /admin
Disallow: /api/
Disallow: /popup/
Disallow: /r/

Sitemap: ${ORIGIN}/sitemap.xml
`);
writeFileSync(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${Object.entries(PAGES).filter(([, path]) => INDEXED.includes(path)).map(([page, path]) => `  <url><loc>${ORIGIN}${path}</loc><lastmod>${lastChanged(page)}</lastmod></url>`).join('\n')}
</urlset>
`);
writeFileSync(join(out, 'llms.txt'), `# Anime4Nerd

> Anime4Nerd is a free, open-source browser extension (Chrome, Brave, Edge, Firefox) that upscales
> anime in any web video in real time with the original Anime4K shaders by bloc97, on the user's own
> GPU through WebGL2. Current version: ${VERSION_NOW}. MIT licensed. No account, no data collection:
> video frames never leave the browser.

Key facts:
- Upscales any web video to 4K and beyond: 2x to 8x (auto picks 4x when a small video fills a large screen), capped to what the GPU can hold.
- Six presets: Mode A, B, C and the stronger A+A, B+B, C+A. Optional line darkening and thinning.
- Shaders: auto (default) runs Anime4K's large VL networks and switches to the lighter M networks when the GPU falls behind; hq does the same only when frames drop; fast always runs M.
- HDR output on HDR displays (Chrome), colour grading with tone sliders and saved profiles, manga mode for reader pages, a fullscreen menu and screen fit for ultrawide screens.
- Works on most sites whose video allows cross-origin access. DRM-protected video (Netflix, Crunchyroll and other paid services, Widevine) cannot be read by any extension, so it plays normally.
- Needs Chrome, Brave or Edge 116+, or Firefox 140+, and a GPU with WebGL2. It is not generative AI: it sharpens the existing frames.

## Links
- [Home and FAQ](${ORIGIN}/): features, before/after comparison, install, questions, version history
- [How it works](${ORIGIN}/howitworks): the shader chain, upscale factors, GPU-load cap, colour, manga mode, limits
- [Privacy policy](${ORIGIN}/privacy)
- [Chrome Web Store](${CHROME_STORE})
- [Firefox Add-ons](${FIREFOX_STORE})
- [Source code on GitHub](${GITHUB})
- [Report a problem](${ORIGIN}/report)
`);
writeFileSync(join(out, 'site.webmanifest'), JSON.stringify({
  name: 'Anime4Nerd', short_name: 'Anime4Nerd', start_url: '/', display: 'browser',
  background_color: '#0b0b0b', theme_color: '#0b0b0b', icons: [{ src: '/assets/icon.png', sizes: '128x128', type: 'image/png' }],
}, null, 2));
mkdirSync(join(out, '.well-known'), { recursive: true });
writeFileSync(join(out, '.well-known', 'security.txt'), `Contact: ${GITHUB}/security/advisories/new
Expires: ${new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10)}T00:00:00.000Z
Preferred-Languages: en
Canonical: ${ORIGIN}/.well-known/security.txt
Policy: ${GITHUB}/blob/main/SECURITY.md
`);

// Security headers for Cloudflare Pages. "/*" carries the home page's policy (unknown paths get
// 404.html, which needs no inline script); every other page replaces it with its own.
const rules = Object.entries(policies)
  .filter(([path]) => path !== '/')
  .map(([path, policy]) => `${path}\n  ! Content-Security-Policy\n  Content-Security-Policy: ${policy}\n`);
// A ticket link /r/<code> shows the tickets page (its script reads the code from the address),
// with the tickets page's own policy. /chrome and /firefox are short links to the store listings
// (used on the GitHub profile); 302, so they can point elsewhere later without stale caches.
writeFileSync(join(out, '_redirects'), [
  '/r/*  /tickets  200',
  `/chrome  ${CHROME_STORE}  302`,
  `/firefox  ${FIREFOX_STORE}  302`,
].join('\n') + '\n');
rules.push(`/r/*\n  ! Content-Security-Policy\n  Content-Security-Policy: ${policies['/tickets']}\n`);
for (const path of ['/popup', '/popup/*']) rules.push(`${path}\n  ! Content-Security-Policy\n  Content-Security-Policy: ${POPUP_POLICY}\n`);
writeFileSync(
  join(out, '_headers'),
  `/*
  Content-Security-Policy: ${policies['/']}
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()

${rules.join('\n')}`,
);
console.log('site built:', out);

// Minify the site's stylesheets (the sources stay readable). Fingerprints come from the sources,
// so they still change whenever a stylesheet does. popup/popup.css is left as the extension ships
// it (test:site checks the demo popup uses the real file).
for (const dir of ['assets']) {
  for (const f of readdirSync(join(out, dir)).filter((n) => n.endsWith('.css'))) {
    const file = join(out, dir, f);
    writeFileSync(file, transformSync(readFileSync(file, 'utf8'), { loader: 'css', minify: true }).code);
  }
}
