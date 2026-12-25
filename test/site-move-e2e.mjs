// Moving the site: ticket codes a browser saved on anime4nerd.pages.dev show up on anime4nerd.com.
// Headless Chromium; both hosts are served by Playwright routes: the old one by
// functions/_middleware.js, the new one from site/public (npm run test:site builds it).
//
//   node test/site-move-e2e.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redirectFor } from '../functions/_middleware.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(path.join(root, 'x.js'))('playwright-core');
const pub = path.join(root, 'site/public');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const A = 'A4N-1111-2222-3333', B = 'A4N-4444-5555-6666', C = 'A4N-7777-8888-9999';

let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); };

// Any installed Playwright headless shell will do (A4K_CHROME overrides).
const browser = await chromium.launch({ headless: true, executablePath: process.env.A4K_CHROME || undefined });
const ctx = await browser.newContext();
await ctx.route('https://anime4nerd.pages.dev/**', async (route) => {
  const req = route.request();
  if (new URL(req.url()).pathname === '/seed') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>seed' });
  const res = redirectFor(new Request(req.url(), { method: req.method(), headers: await req.allHeaders() }));
  if (res.status === 301) return route.fulfill({ status: 301, headers: { location: res.headers.get('location') } });
  route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
});
await ctx.route('https://anime4nerd.com/**', (route) => {
  const p = new URL(route.request().url()).pathname;
  if (p.startsWith('/api/')) return route.fulfill({ contentType: 'application/json', body: '{"tickets":[]}' });
  // _redirects serves /r/<code> with the tickets page.
  let f = path.join(pub, p === '/' ? 'index.html' : p.startsWith('/r/') ? 'tickets.html' : p);
  if (!path.extname(f)) f += '.html';
  if (!f.startsWith(pub) || !fs.existsSync(f)) return route.fulfill({ status: 404, body: 'nf' });
  route.fulfill({ contentType: types[path.extname(f)] ?? 'application/octet-stream', body: fs.readFileSync(f) });
});

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const list = () => page.evaluate(() => JSON.parse(localStorage.getItem('a4n-tickets') || '[]'));

// The new address already holds one code (C); the old one holds A and B (and junk).
await page.goto('https://anime4nerd.com/privacy');
await page.evaluate((c) => localStorage.setItem('a4n-tickets', JSON.stringify([c])), C);
await page.goto('https://anime4nerd.pages.dev/seed');
await page.evaluate(([a, b]) => localStorage.setItem('a4n-tickets', JSON.stringify([a, 'junk', b])), [A, B]);

await page.goto('https://anime4nerd.pages.dev/report?v=1.6.0&b=chrome#top');
await page.waitForURL(/^https:\/\/anime4nerd\.com\//);
await page.waitForTimeout(500);
check('lands on the same page of the new address', page.url() === 'https://anime4nerd.com/report?v=1.6.0&b=chrome#top', page.url());
const got = await list();
check('codes from the old address are added, junk dropped, own code first', JSON.stringify(got) === JSON.stringify([C, A, B]), JSON.stringify(got));
check('tickets chip shows', await page.evaluate(() => !!document.querySelector('a[href="/tickets"], a[href="tickets"]')));

// A second visit through the old address adds nothing twice.
await page.goto('https://anime4nerd.pages.dev/#changes');
await page.waitForURL(/^https:\/\/anime4nerd\.com\//);
await page.waitForTimeout(400);
check('second visit: no duplicates, fragment restored', JSON.stringify(await list()) === JSON.stringify([C, A, B]) && page.url() === 'https://anime4nerd.com/#changes', `${page.url()} ${JSON.stringify(await list())}`);

// Saved ticket link from the old address.
await page.goto(`https://anime4nerd.pages.dev/r/${A}`);
await page.waitForURL(/^https:\/\/anime4nerd\.com\//);
await page.waitForTimeout(500);
// The tickets page files /r/<code> into the list and shows it at /tickets.
check('old ticket link opens the tickets page on the new address', /^https:\/\/anime4nerd\.com\/(r\/|tickets)/.test(page.url()) && !page.url().includes('a4n-move') && (await list()).includes(A), page.url());
check('no page errors', errors.length === 0, errors.join(' | '));

await browser.close();
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
