// Anti-aliased downscale in a real Chromium browser: for each frame, renders Anime4K at 2x and
// saves the full-size output plus the renderer's own downscale (gpu.ts setDisplaySize) to a
// display width. test/antialias-score.py then compares them with the browser's bilinear shrink.
//
//   node test/antialias-e2e.mjs <browser exe> <frames dir with truth/*.png> <out dir> [display width]

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [exe, frames, outDir, dispArg] = process.argv.slice(2);
if (!exe || !frames || !outDir) { console.error('usage: node test/antialias-e2e.mjs <browser exe> <frames dir> <out dir> [display width]'); process.exit(2); }
const displayW = Number(dispArg) || 840;

function loadPlaywright() {
  for (const base of [root, path.join(process.env.APPDATA ?? '', 'npm/node_modules/')]) {
    try { return createRequire(path.join(base, 'x.js'))('playwright'); } catch { /* try next */ }
  }
  throw new Error('Playwright not found (npm i -g playwright)');
}
const { chromium } = loadPlaywright();

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'a4k-aa-'));
// esbuild's own API: its bin/esbuild is a script on Windows but a native binary elsewhere.
buildSync({ entryPoints: [path.join(root, 'test', 'antialias.ts')], bundle: true, format: 'esm', loader: { '.glsl': 'text' }, outfile: path.join(work, 'aa.js'), logLevel: 'error' });
fs.writeFileSync(path.join(work, 'index.html'), '<!doctype html><meta charset="utf-8"><script type="module" src="aa.js"></script>');
const names = fs.readdirSync(path.join(frames, 'truth')).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4));
const server = http.createServer((req, res) => {
  const m = /^\/truth\/([\w-]+\.png)$/.exec(req.url);
  const file = m ? path.join(frames, 'truth', m[1]) : path.join(work, req.url === '/' ? 'index.html' : path.basename(req.url));
  if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': file.endsWith('.png') ? 'image/png' : file.endsWith('.js') ? 'text/javascript' : 'text/html' });
  fs.createReadStream(file).pipe(res);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));

fs.mkdirSync(outDir, { recursive: true });
// Linux's headless Chromium draws WebGL in software (SwiftShader), far too slow for these shaders:
// an off-screen window there gets the real GPU. A4K_HEADLESS=1/0 forces either; A4K_SHOW=1 shows it.
const headless = process.env.A4K_SHOW ? false : process.env.A4K_HEADLESS ? process.env.A4K_HEADLESS === '1' : process.platform !== 'linux';
const browser = await chromium.launch({ headless, executablePath: exe, args: ['--window-position=-32000,-32000'] });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => 'a4kAntialias' in window);
  // A4K_FILTERS: cubic B,C[,anti-ringing] to try, ';'-separated (default Catmull-Rom and Mitchell).
  const filters = (process.env.A4K_FILTERS ?? '0,0.5;0.3333,0.3333').split(';').map((f) => f.split(',').map(Number));
  for (const name of names) {
    for (const [b, c, ar = 0] of filters) {
      const r = await page.evaluate(([u, w, fb, fc, fa]) => window.a4kAntialias('A', u, w, fb, fc, fa), [`/truth/${name}.png`, displayW, b, c, ar]);
      fs.writeFileSync(path.join(outDir, `${name}_full.png`), Buffer.from(r.full.split(',')[1], 'base64'));
      fs.writeFileSync(path.join(outDir, `${name}_aa-B${b}-C${c}${ar ? `-AR${ar}` : ''}.png`), Buffer.from(r.aa.split(',')[1], 'base64'));
    }
    console.log(`${name}: done`);
  }
} finally {
  await browser.close();
  server.close();
}
