// Cut-off check: walks the real popup (test/popup-live.html) and the fullscreen menu through their
// states, opens every list and tab, and fails on anything drawn past its own box or cut by a
// parent: a row wider than its list, text spilling out of a chip, a box past the window's edge.
// Text cut on purpose with an ellipsis (text-overflow: ellipsis or a line clamp) is allowed.
//
// Needs a fresh `npm run build` and Brave/Chrome/Edge (or the Playwright headless shell). Headless.
//
//   node test/clip-sweep-e2e.mjs <path to Brave/Chrome/Edge> [screenshot dir]

import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [exe, shotDir] = process.argv.slice(2);
if (!exe) { console.error('usage: node test/clip-sweep-e2e.mjs <path to Brave/Chrome/Edge> [screenshot dir]'); process.exit(2); }
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

function loadPlaywright() {
  for (const base of [root, path.join(process.env.APPDATA ?? '', 'npm/node_modules/')]) {
    for (const name of ['playwright', 'playwright-core']) {
      try { return createRequire(path.join(base, 'x.js'))(name); } catch { /* try next */ }
    }
  }
  throw new Error('Playwright not found (npm i -g playwright)');
}
const { chromium } = loadPlaywright();

// The fullscreen menu, mounted on <body> as the content script does for a fullscreen frame.
const menuJs = (await build({
  stdin: {
    contents: `
      import { FullscreenMenu } from ${JSON.stringify(path.join(root, 'src/fullscreen-menu.ts'))};
      import { normalize } from ${JSON.stringify(path.join(root, 'src/settings.ts'))};
      import { DEFAULT_COLOR } from ${JSON.stringify(path.join(root, 'src/color.ts'))};
      const settings = normalize({});
      const menu = new FullscreenMenu(() => null, () => settings, () => DEFAULT_COLOR);
      menu.mount(document.body);
      document.addEventListener('mousemove', () => menu.wake(), { passive: true });`,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'iife', write: false, loader: { '.glsl': 'text' }, define: { __FIREFOX__: 'false' }, logLevel: 'warning',
})).outputFiles[0].text;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/menu.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(menuJs); return; }
  if (u.pathname === '/menu.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><body style="margin:0;background:#000;height:100vh"><script src="/menu.js"></script></body>');
    return;
  }
  const f = path.join(root, decodeURIComponent(u.pathname));
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] ?? 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(0, '127.0.0.1');
await new Promise((ok) => server.once('listening', ok));
const origin = `http://127.0.0.1:${server.address().port}`;

// Runs in the page: every shown element (open shadow roots included) that is drawn past its own
// box, past a clipping parent's box, or past the window. One line per problem.
function findCuts() {
  const out = [];
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}${el.dataset?.net ? `[${el.dataset.net}]` : ''}`;
  const label = (el) => { const t = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40); return `${name(el)}${t ? ` "${t}"` : ''}`; };
  const all = [];
  const walk = (node) => { for (const el of node.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document);
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]');
  const parentOf = (el) => el.parentElement ?? el.getRootNode().host ?? null;
  // Cut on purpose: an ellipsis on the element or on the text's own box, or a line clamp.
  const meant = (el) => { const s = getComputedStyle(el); return s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none' && s.webkitLineClamp !== ''; };
  const skip = 'script, style, svg *, #tip, canvas, video, img, input[type="range"], option';
  for (const el of all) {
    if (el.matches(skip) || !shown(el)) continue;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || s.opacity === '0') continue;
    // 1. A child in the flow drawn past its box's inner edge (a flex row squeezed by its list, a
    //    chip too narrow). Out-of-flow children (an open list under its chip) don't count.
    if (!/auto|scroll/.test(s.overflowX) && !meant(el) && el.clientWidth > 0) {
      const inL = r.left + el.clientLeft; const inR = inL + el.clientWidth;
      for (const c of el.children) {
        if (c.matches(skip) || !shown(c) || /absolute|fixed/.test(getComputedStyle(c).position)) continue;
        const cr = c.getBoundingClientRect();
        if (cr.width >= 1 && (cr.right > inR + 1 || cr.left < inL - 1)) out.push({ kind: 'child past its box', what: label(c), in: name(el), by: Math.round(Math.max(cr.right - inR, inL - cr.left)) });
      }
    }
    // 2. Its own text ink passes its box (no wrapping room, nowrap without ellipsis).
    if (!meant(el)) {
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !n.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        const ink = [...range.getClientRects()];
        const right = Math.max(...ink.map((q) => q.right)); const left = Math.min(...ink.map((q) => q.left));
        if (right > r.right + 1.5 || left < r.left - 1.5) out.push({ kind: 'text past its box', what: label(el), by: Math.round(Math.max(right - r.right, r.left - left)) });
      }
    }
    // 3. Cut by a parent that clips (overflow other than visible), unless that parent scrolls it.
    for (let a = parentOf(el); a && a !== document.documentElement && a !== document.body; a = parentOf(a)) {
      const as = getComputedStyle(a);
      if (as.overflowX === 'visible' && as.overflowY === 'visible') continue;
      if (/auto|scroll/.test(as.overflowX) || /auto|scroll/.test(as.overflowY)) break;
      if (meant(a)) break;
      const ar = a.getBoundingClientRect();
      if (r.right > ar.right + 1 || r.left < ar.left - 1) out.push({ kind: 'cut by a parent', what: label(el), by: name(a) });
      break;
    }
    // 4. Past the window's left or right edge.
    if (s.position !== 'fixed' || r.width < innerWidth) {
      if (r.right > document.documentElement.clientWidth + 1 || r.left < -1) out.push({ kind: 'past the window', what: label(el), left: Math.round(r.left), right: Math.round(r.right), window: document.documentElement.clientWidth });
    }
  }
  return out;
}

const results = [];
const check = (name, problems) => {
  const ok = problems.length === 0;
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  for (const p of problems.slice(0, 12)) console.log(`     ${JSON.stringify(p)}`);
  if (problems.length > 12) console.log(`     … and ${problems.length - 12} more`);
};
let shots = 0;
const shot = async (page, name) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, `${String(++shots).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-')}.png`) }); };

const browser = await chromium.launch({ headless: true, executablePath: exe });
const errors = [];
try {
  // --- the popup ------------------------------------------------------------------------
  // Each start: query of test/popup-live.html, and the popup's width (380, and 387 while it scrolls).
  const starts = [
    ['video', ''],
    ['manga chapter', 'pages=24'],
    ['8 long-named color profiles', 'profiles=8&names=long'],
    ['firefox build', 'build=firefox'],
    ['no site access', 'access=1'],
    ['store page', 'store=1'],
  ];
  for (const [title, query] of starts) {
    for (const width of [380, 387]) {
      const page = await browser.newPage({ viewport: { width, height: 600 } });
      page.on('pageerror', (e) => errors.push(`${title}: ${e.message}`));
      await page.goto(`${origin}/test/popup-live.html?${query}`);
      await page.waitForSelector('#net', { timeout: 10000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(1200); // the popup repaints every 500 ms
      const tag = `popup ${width}px, ${title}`;
      const tabs = await page.$$eval('.c-tab', (els) => els.filter((e) => e.getClientRects().length).map((e) => e.dataset.t));
      for (const t of tabs.length ? tabs : ['(no tabs)']) {
        if (tabs.length) { await page.click(`.c-tab[data-t="${t}"]`); await page.waitForTimeout(300); }
        check(`${tag}, ${t} tab`, await page.evaluate(findCuts));
        if (width === 380) await shot(page, `${tag}-${t}`);
        // Every list this tab shows: open it, check, close it.
        const openers = await page.$$eval('[aria-haspopup="listbox"]', (els) => els.map((e, i) => (e.getClientRects().length ? i : -1)).filter((i) => i >= 0));
        for (const i of openers) {
          const btn = (await page.$$('[aria-haspopup="listbox"]'))[i];
          const what = await btn.evaluate((e) => e.getAttribute('aria-label') || e.textContent.trim().slice(0, 20));
          await btn.click();
          await page.waitForTimeout(250);
          // The color tab draws its picker anew on each change: look the button up again.
          const open = await page.$$eval('[aria-haspopup="listbox"]', (els, k) => els[k]?.getAttribute('aria-expanded') === 'true', i);
          if (!open) { results.push(false); console.log(`FAIL ${tag}, ${t} tab: "${what}" list did not open`); continue; }
          check(`${tag}, ${t} tab, "${what}" list open`, await page.evaluate(findCuts));
          if (width === 380) await shot(page, `${tag}-${t}-${what}`);
          await page.keyboard.press('Escape');
          await page.waitForTimeout(200);
        }
      }
      await page.close();
    }
  }

  // --- the fullscreen menu --------------------------------------------------------------
  for (const [w, h] of [[1920, 1080], [1280, 720], [854, 480], [640, 360]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    page.on('pageerror', (e) => errors.push(`menu ${w}x${h}: ${e.message}`));
    // The menu's shadow root is closed; open it here so the check can see inside.
    await page.addInitScript(() => { const a = Element.prototype.attachShadow; Element.prototype.attachShadow = function (o) { return a.call(this, { ...o, mode: 'open' }); }; });
    await page.goto(`${origin}/menu.html`);
    for (let i = 0; i < 4; i++) { await page.mouse.move(200 + i * 30, 200); await page.waitForTimeout(150); }
    const opened = await page.evaluate(() => {
      const host = [...document.body.children].find((e) => e.shadowRoot);
      const btn = host?.shadowRoot.querySelector('button');
      if (!btn) return false;
      btn.click();
      return true;
    });
    await page.waitForTimeout(400);
    if (!opened) { results.push(false); console.log(`FAIL fullscreen menu ${w}x${h}: menu button not found`); await page.close(); continue; }
    check(`fullscreen menu ${w}x${h}`, await page.evaluate(findCuts));
    await shot(page, `menu-${w}x${h}`);
    // Its tabs, if it has any.
    const tabCount = await page.evaluate(() => [...document.body.children].find((e) => e.shadowRoot).shadowRoot.querySelectorAll('[role="tab"]').length);
    for (let i = 0; i < tabCount; i++) {
      const tname = await page.evaluate((k) => { const t = [...document.body.children].find((e) => e.shadowRoot).shadowRoot.querySelectorAll('[role="tab"]')[k]; t.click(); return t.textContent.trim(); }, i);
      await page.waitForTimeout(300);
      check(`fullscreen menu ${w}x${h}, ${tname} tab`, await page.evaluate(findCuts));
      if (w === 1280) await shot(page, `menu-${w}x${h}-${tname}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
if (errors.length) { results.push(false); console.log(`FAIL page errors:\n  ${errors.join('\n  ')}`); }
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
