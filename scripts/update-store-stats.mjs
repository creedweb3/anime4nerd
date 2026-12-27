// Keeps the rating numbers current: reads the rating, rating count and users from the Chrome Web
// Store listing, and the number of written reviews (all languages) from the store's reviews list,
// and writes them into every data-stat element of docs/readme/cards.html and site/index.html, and
// the README's alt text. When the card changed it renders
// docs/readme/hdr-proof-{dark,light}.png again.
// Run daily by .github/workflows/store-stats.yml; by hand: node scripts/update-store-stats.mjs
//
// The store has no API, so the numbers come from its page. If the page changes and a number can't
// be found, the script stops with an error and changes nothing.
//
// Env: PLAYWRIGHT_CORE (path to a playwright-core install, default: this repo's node_modules),
// A4K_CHROME (a Chromium or headless shell to use instead of Playwright's own).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CARDS = join(ROOT, 'docs/readme/cards.html');
const README = join(ROOT, 'README.md');
const SITE = join(ROOT, 'site/index.html');
const LISTING_ID = 'kblnmcdmlgeidaclnhjmcffefmkehkpm';
const LISTING = `https://chromewebstore.google.com/detail/anime4nerd/${LISTING_ID}?hl=en`;

// The listing page as text, in English so the words match.
async function listing() {
  const res = await fetch(LISTING, { headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64)', 'accept-language': 'en' } });
  if (!res.ok) throw new Error(`store page: HTTP ${res.status}`);
  return res.text();
}

// "21 ratings" (our header's link to the reviews), the last "5.0 out of 5" before it (the page also
// rates other, related extensions further down), and the users badge ("1K" or an exact "640").
function parse(html) {
  const count = />([\d.,]+K?) ratings?</.exec(html);
  const rating = count && [...html.slice(0, count.index).matchAll(/([0-5](?:\.\d)?) out of 5/g)].pop()?.[1];
  const users = />([\d.,]+[KM]?)<\/span><span[^>]*>users</.exec(html)?.[1];
  if (!rating || !count || !users || /^0+$/.test(users)) throw new Error(`store page changed: rating ${rating}, ratings ${count?.[1]}, users ${users}`);
  return {
    rating: Number(rating).toFixed(1),
    ratings: /K$/.test(count[1]) ? count[1] : Number(count[1].replace(/,/g, '')),
    // The store rounds past 1,000 ("1K"): show it as at least that many.
    users: /[KM]$/.test(users) ? `${users}+` : users,
  };
}

// Written reviews in every language. The reviews page lists only those in the page's language and
// switches with script, so this asks the store's own reviews request (the one that page sends for
// "All languages") for one large page and counts the entries that have text.
const REVIEWS_PAGE = 500;
async function writtenReviews() {
  const req = JSON.stringify([[['x1DgCd', JSON.stringify([LISTING_ID, [REVIEWS_PAGE], 2, null, null, ['all']]), null, 'generic']]]);
  const res = await fetch('https://chromewebstore.google.com/_/ChromeWebStoreConsumerFeUi/data/batchexecute?rpcids=x1DgCd&hl=en', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64)' },
    body: new URLSearchParams({ 'f.req': req }),
  });
  if (!res.ok) throw new Error(`reviews list: HTTP ${res.status}`);
  const line = (await res.text()).split('\n').find((l) => l.startsWith('[["wrb.fr"'));
  const items = line && JSON.parse(JSON.parse(line)[0][2] ?? 'null')?.[1];
  if (!Array.isArray(items)) throw new Error('reviews list changed');
  if (items.length >= REVIEWS_PAGE) throw new Error(`more than ${REVIEWS_PAGE} reviews: page through them`);
  return items.filter((r) => typeof r?.[3] === 'string' && r[3].trim()).length;
}

async function render() {
  const pw = process.env.PLAYWRIGHT_CORE ?? join(ROOT, 'node_modules/playwright-core');
  const { chromium } = await import(pathToFileURL(join(pw, 'index.mjs')).href);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.A4K_CHROME || undefined });
  try {
    const page = await (await browser.newContext({ deviceScaleFactor: 3 })).newPage();
    // The site's own font files, not Google's copy: same look on every machine, no network.
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
    await page.goto(pathToFileURL(CARDS).href, { waitUntil: 'networkidle' });
    // As data: URLs, since a file:// page may not load font files.
    const font = (name) => `data:font/woff2;base64,${readFileSync(join(ROOT, 'site/assets/fonts', name)).toString('base64')}`;
    await page.addStyleTag({ content: ['jetbrains-mono-latin', 'jetbrains-mono-latin-ext'].map((f) =>
      `@font-face { font-family: "JetBrains Mono"; font-weight: 100 800; src: url(${font(`${f}.woff2`)}) format("woff2"); }`).join('\n') });
    // site.css also names /assets/fonts/, missing on a file:// page: those faces fail, so wait for
    // every face to settle and then require one of ours to have loaded.
    const loaded = await page.evaluate(async () => {
      await Promise.allSettled([...document.fonts].map((f) => f.load()));
      await document.fonts.ready;
      return [...document.fonts].some((f) => f.family.includes('JetBrains Mono') && f.status === 'loaded');
    });
    if (!loaded) throw new Error('font did not load');
    // See-through: the README's <picture> lays each version on GitHub's own background.
    await page.addStyleTag({ content: 'html, body, .h-set, .h-set.lt { background: transparent !important; }' });
    for (const mode of ['dark', 'light']) {
      const id = `hdr-proof-${mode}`;
      await page.locator(`[data-out="${id}"]`).screenshot({ path: join(ROOT, 'docs/readme', `${id}.png`), omitBackground: true });
    }
  } finally {
    await browser.close();
  }
}

const stats = { ...parse(await listing()), reviews: await writtenReviews() };
const set = (html, key, value) => html.replace(new RegExp(`(data-stat="${key}">)[^<]*`, 'g'), `$1${value}`);
const withStats = (html) => [
  ['rating', stats.rating],
  ['ratings', `${stats.ratings} rating${stats.ratings === 1 ? '' : 's'}`],
  ['users', stats.users],
  ['reviews', `${stats.reviews} written review${stats.reviews === 1 ? '' : 's'}`],
].reduce((h, [key, value]) => set(h, key, value), html);
const cards = readFileSync(CARDS, 'utf8');
const next = withStats(cards);
const site = readFileSync(SITE, 'utf8');
const nextSite = withStats(site);
const readme = readFileSync(README, 'utf8');
const usersAlt = stats.users.replace(/^(\d+)K\+$/, (_, n) => `${n},000+`);
const nextReadme = readme.replace(/alt="Rated [^"]* · MIT, open source"/, `alt="Rated ${stats.rating} out of 5 from ${stats.ratings} ratings · ${usersAlt} users · MIT, open source"`);
console.log(`store: ${stats.rating} from ${stats.ratings} ratings, ${stats.users} users, ${stats.reviews} written reviews`);
if (nextSite !== site) {
  writeFileSync(SITE, nextSite);
  console.log('updated the website');
}
if (next === cards && nextReadme === readme) {
  console.log('README unchanged');
} else {
  writeFileSync(CARDS, next);
  writeFileSync(README, nextReadme);
  try {
    await render();
  } catch (err) {
    // Leave nothing half-updated: numbers without matching images.
    writeFileSync(CARDS, cards);
    writeFileSync(README, readme);
    writeFileSync(SITE, site);
    throw err;
  }
  console.log('updated the README rating line');
}
