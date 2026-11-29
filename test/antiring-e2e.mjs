// Anti-ringing in a real Chromium browser: for each mode, upscale 2x-downscaled frames with no
// anti-ringing and with the dark-side clamp at several slacks, and print sharpness (edge),
// halos (overshoot) and fidelity (PSNR) against the originals. Optional zoomed crops are saved.
//
//   node test/antiring-e2e.mjs <browser exe> <frames dir with truth/ and input/> [crop out dir]
//
// The frames are not in the repository: truth/<name>.png is an original, input/<name>.png the
// same frame shrunk 2x and encoded the way a stream would be.

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [exe, frames, cropDir] = process.argv.slice(2);
if (!exe || !frames) { console.error('usage: node test/antiring-e2e.mjs <browser exe> <frames dir> [crop out dir]'); process.exit(2); }

function loadPlaywright() {
  for (const base of [root, path.join(process.env.APPDATA ?? '', 'npm/node_modules/')]) {
    try { return createRequire(path.join(base, 'x.js'))('playwright'); } catch { /* try next */ }
  }
  throw new Error('Playwright not found (npm i -g playwright)');
}
const { chromium } = loadPlaywright();

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'a4k-antiring-'));
execFileSync(process.execPath, [path.join(root, 'node_modules', 'esbuild', 'bin', 'esbuild'), path.join(root, 'test', 'antiring.ts'),
  '--bundle', '--format=esm', '--loader:.glsl=text', `--outfile=${path.join(work, 'antiring.js')}`, '--log-level=error']);
fs.writeFileSync(path.join(work, 'index.html'), '<!doctype html><meta charset="utf-8"><script type="module" src="antiring.js"></script>');

const names = fs.readdirSync(path.join(frames, 'truth')).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4));
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url);
  const m = /^\/(truth|input)\/([\w-]+\.png)$/.exec(url);
  const file = m ? path.join(frames, m[1], m[2]) : path.join(work, url === '/' ? 'index.html' : path.basename(url));
  if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': file.endsWith('.png') ? 'image/png' : file.endsWith('.js') ? 'text/javascript' : 'text/html' });
  fs.createReadStream(file).pipe(res);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));

const SLACKS = (process.env.A4K_SLACKS ?? 'off,0,0.1,0.25').split(',').map((s) => (s === 'off' ? null : Number(s)));
const PRESETS = (process.env.A4K_PRESETS ?? 'A,AA,B,C').split(',');
const browser = await chromium.launch({ headless: true, executablePath: exe, args: ['--window-position=-32000,-32000'] });
try {
  const page = await browser.newPage();
  page.on('console', (msg) => { if (msg.type() === 'error') console.log(`console: ${msg.text()}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => 'a4kAntiring' in window);
  const fmt = (r) => `edge ${r.edge.toFixed(3)}  overshoot ${r.overshoot.toFixed(3)}  PSNR ${r.psnr.toFixed(2)}  SSIM ${r.ssim.toFixed(4)}  detail ${r.detail.toFixed(3)}`;
  const base = await page.evaluate((n) => window.a4kAntiring('A', 'bilinear', n), names);
  console.log(`${names.length} frames\nbilinear            ${fmt(base)}`);
  for (const preset of PRESETS) {
    for (const darken of process.env.A4K_DARKEN ? [false, true] : [false]) {
      for (const slack of SLACKS) {
        const shown = process.env.A4K_FRAME ?? names[0];
        const r = await page.evaluate(([p, s, n, d, c]) => window.a4kAntiring(p, s, n, d, c), [preset, slack, names, darken, cropDir ? shown : undefined]);
        const label = `${preset}${darken ? '+dark' : ''} ${slack === null ? 'off' : `slack ${slack}`}`;
        console.log(`${label.padEnd(20)}${fmt(r)}`);
        if (cropDir && r.crop) fs.writeFileSync(path.join(cropDir, `${shown}_${label.replace(/\s+/g, '_')}.png`), Buffer.from(r.crop.split(',')[1], 'base64'));
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}
