// Pass fusion in a real Chromium browser: for every mode, the fused chain must draw exactly the
// same pixels as the unfused one, and the GPU times of both are printed.
//
//   node test/fuse-e2e.mjs "C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"
//
// A4K_SRC_W sets the source width (default 1920, a 1080p frame to 4K at 2x).

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [exe] = process.argv.slice(2);
if (!exe) { console.error('usage: node test/fuse-e2e.mjs <path to Brave/Edge/Chrome>'); process.exit(2); }

function loadPlaywright() {
  for (const base of [root, path.join(process.env.APPDATA ?? '', 'npm/node_modules/')]) {
    try { return createRequire(path.join(base, 'x.js'))('playwright'); } catch { /* try next */ }
  }
  throw new Error('Playwright not found (npm i -g playwright)');
}
const { chromium } = loadPlaywright();

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'a4k-fuse-'));
// esbuild's own API: its bin/esbuild is a script on Windows but a native binary elsewhere.
buildSync({ entryPoints: [path.join(root, 'test', 'fuse.ts')], bundle: true, format: 'esm', loader: { '.glsl': 'text' }, outfile: path.join(work, 'fuse.js'), logLevel: 'error' });
fs.copyFileSync(path.join(root, 'test', 'still-source.png'), path.join(work, 'still-source.png'));
// A clip with motion and fine lines, so frame reuse redraws parts of most frames.
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=24:duration=20',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', path.join(work, 'v.mp4')]);
fs.writeFileSync(path.join(work, 'index.html'), '<!doctype html><meta charset="utf-8"><script type="module" src="fuse.js"></script>');

const types = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.mp4': 'video/mp4' };
const server = http.createServer((req, res) => {
  const file = path.join(work, req.url === '/' ? 'index.html' : path.basename(req.url));
  if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));

const SRC_W = Number(process.env.A4K_SRC_W) || 1920;
const results = [];
// Linux's headless Chromium draws WebGL in software (SwiftShader), far too slow for these shaders:
// an off-screen window there gets the real GPU. A4K_HEADLESS=1/0 forces either; A4K_SHOW=1 shows it.
const headless = process.env.A4K_SHOW ? false : process.env.A4K_HEADLESS ? process.env.A4K_HEADLESS === '1' : process.platform !== 'linux';
const browser = await chromium.launch({ headless, executablePath: exe, args: ['--window-position=-32000,-32000'] });
try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.log(`console: ${m.text()}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => 'a4kFuseCompare' in window);
  for (const preset of ['A', 'B', 'C', 'AA', 'BB', 'CA']) {
    const r = await page.evaluate(([p, w]) => window.a4kFuseCompare(p, w, 2, 120), [preset, SRC_W]);
    const ok = r.sameSize && r.maxDiff === 0;
    results.push(ok);
    const gain = ((1 - r.msOn / r.msOff) * 100).toFixed(0);
    console.log(`${ok ? 'PASS' : 'FAIL'} ${preset} ${r.size}: passes ${r.passes[0]} -> ${r.passes[1]}, VRAM ${r.mb[0]} -> ${r.mb[1]} MB, `
      + `max pixel diff ${r.maxDiff} (${r.diffValues} values), GPU ${r.msOff} -> ${r.msOn} ms (${gain}% less, ${r.samples.join('/')} samples)`);
    const v = await page.evaluate((p) => window.a4kFuseVideo(p, 'v.mp4', 60), preset);
    const vok = v.checked > 10 && v.maxDiff === 0;
    results.push(vok);
    console.log(`${vok ? 'PASS' : 'FAIL'} ${preset} video with frame reuse: max pixel diff ${v.maxDiff} over ${v.checked} frames (${v.raced} skipped), reach ${v.reach.join('/')}`);
  }
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((r) => !r).length;
console.log(`${results.length - failed}/${results.length} identical`);
process.exit(failed ? 1 : 0);
