// End-to-end check of the tone sliders and HDR output through the built extension's content
// script: with tone values and HDR asked for, an upscaled video is drawn through the WebGPU HDR
// presenter (hdr.ts) when the display reports HDR, and through the plain WebGL canvas when it does
// not or when HDR is turned back off; HDR alone also draws a video that is not upscaled ("also use
// colors when not upscaled"). --hdr starts the browser with --force-color-profile=hdr10, so the
// HDR path runs on an SDR monitor (nothing here looks at real brightness: test/hdr-render.html
// checks the expansion's numbers).
//
// Needs ffmpeg on PATH, Playwright (playwright or playwright-core), a Chromium browser, and a fresh `npm run build`.
//
//   node test/hdr-e2e.mjs /usr/bin/brave --hdr
//   node test/hdr-e2e.mjs /usr/bin/brave
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const [exe, flag] = process.argv.slice(2);
if (!exe) { console.error('usage: node test/hdr-e2e.mjs <path to a Chromium browser> [--hdr]'); process.exit(2); }

function loadPlaywright() {
  for (const base of [root, path.join(process.env.APPDATA ?? '', 'npm/node_modules/')]) {
    for (const name of ['playwright', 'playwright-core']) {
      try { return createRequire(path.join(base, 'x.js'))(name); } catch { /* try next */ }
    }
  }
  throw new Error('Playwright not found (npm i -g playwright)');
}
const { chromium } = loadPlaywright();

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'a4k-hdr-'));
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=24:duration=60',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', path.join(work, 'v.mp4')]);
fs.writeFileSync(path.join(work, 'index.html'), '<body style="margin:0"><video src="v.mp4" muted autoplay loop playsinline style="width:960px;height:540px;display:block"></video></body>');
const server = http.createServer((req, res) => {
  const file = path.join(work, req.url === '/' ? 'index.html' : path.basename(req.url));
  if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': file.endsWith('.mp4') ? 'video/mp4' : 'text/html' });
  fs.createReadStream(file).pipe(res);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const host = `127.0.0.1:${server.address().port}`;

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };

const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'a4k-hdr-prof-')), {
  headless: true,
  executablePath: exe,
  viewport: { width: 1280, height: 720 },
  args: ['--window-position=-32000,-32000', `--disable-extensions-except=${dist}`, `--load-extension=${dist}`,
    // Headless Linux falls back to software GL (well under 1 fps) without these.
    '--autoplay-policy=no-user-gesture-required', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=gl',
    ...(flag === '--hdr' ? ['--force-color-profile=hdr10'] : [])],
});
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 10000 });
  const setColor = (patch) => sw.evaluate(async (p) => {
    const cur = (await chrome.storage.local.get('anime4k-color'))['anime4k-color'] ?? {};
    await chrome.storage.local.set({ 'anime4k-color': { ...cur, ...p } });
  }, patch);
  await sw.evaluate(async (key) => { await chrome.storage.local.set({ 'anime4k-sources': { [key]: true } }); }, `${host}::${host}`);
  await setColor({ on: true, profile: 'custom', values: { shadows: 20, highlights: -25, whites: 10 }, custom: { shadows: 20, highlights: -25, whites: 10 }, hdr: { hdrPeak: 3, hdrReach: 0.5, hdrMax: 0 } });

  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('404') && !m.text().includes('GPU stall')) errors.push(m.text() + ' @' + (m.location()?.url ?? '')); });
  await page.goto(`http://${host}/`);
  const hdrScreen = await page.evaluate(() => matchMedia('(dynamic-range: high)').matches);
  console.log(`display reports HDR: ${hdrScreen}, WebGPU: ${await page.evaluate(() => 'gpu' in navigator)}`);
  await page.waitForSelector('canvas.a4k-canvas:not([hidden])', { timeout: 30000 });

  const list = () => sw.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return tab ? chrome.tabs.sendMessage(tab.id, { type: 'a4k-list' }, { frameId: 0 }) : null;
  }, `http://${host}/*`);
  const waitActive = async () => {
    let v = null;
    for (let i = 0; i < 60; i++) {
      await page.waitForTimeout(250);
      v = (await list())?.[0];
      if (v?.status === 'Active' && v.stats?.gpuMs != null) break;
      if (v?.status === 'Unavailable') break;
    }
    await page.waitForTimeout(1000);
    return (await list())?.[0] ?? v;
  };
  const canvasKind = () => page.evaluate(() => {
    const c = document.querySelector('canvas.a4k-canvas');
    if (!c) return 'none';
    return c.getContext('webgpu') ? 'webgpu' : c.getContext('webgl2') ? 'webgl2' : 'other';
  });

  let v = await waitActive();
  check('upscales with tone values (and HDR asked for)', v?.status === 'Active', `${v?.status}: ${v?.message ?? ''}, hdr ${v?.stats?.hdr}, ${v?.stats?.outputWidth}x${v?.stats?.outputHeight}, fps ${v?.stats?.fps}`);
  const kind1 = await canvasKind();
  if (hdrScreen) check('HDR display: drawn through the WebGPU presenter', v?.stats?.hdr === true && kind1 === 'webgpu', `stats.hdr ${v?.stats?.hdr}, canvas ${kind1}`);
  else check('SDR display: HDR left off, plain WebGL canvas', v?.stats?.hdr === false && kind1 === 'webgl2', `stats.hdr ${v?.stats?.hdr}, canvas ${kind1}`);

  // What is on screen: a screenshot of the video's area, averaged (a canvas read back with
  // drawImage is not used: a WebGPU canvas only has a copyable image once it has been shown).
  const screenMean = async () => {
    const png = (await page.screenshot({ clip: { x: 0, y: 0, width: 960, height: 540 } })).toString('base64');
    return page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const t = document.createElement('canvas'); t.width = 96; t.height = 54;
      const g = t.getContext('2d'); g.drawImage(img, 0, 0, 96, 54);
      const d = g.getImageData(0, 0, 96, 54).data; let s = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) { s += d[i] + d[i + 1] + d[i + 2]; n += 3; }
      return s / n;
    }, png);
  };
  // The canvas covers the video: hide it for a moment to see the video alone, for comparison.
  const shown = await screenMean();
  await page.evaluate(() => { document.querySelector('canvas.a4k-canvas').style.visibility = 'hidden'; });
  const video = await screenMean();
  await page.evaluate(() => { document.querySelector('canvas.a4k-canvas').style.visibility = ''; });
  const mean1 = shown;
  check('the canvas shows the picture (not black, close to the video)', mean1 > 40 && Math.abs(mean1 - video) < 40, `screen mean ${mean1.toFixed(1)}, video alone ${video.toFixed(1)}, of 255`);
  // HDR off (peak 1): an HDR renderer is rebuilt without the presenter.
  await setColor({ hdr: { hdrPeak: 1, hdrReach: 0.5, hdrMax: 0 } });
  await page.waitForTimeout(500);
  v = await waitActive();
  const kind2 = await canvasKind();
  check('HDR peak back to 1: plain WebGL canvas', v?.status === 'Active' && v?.stats?.hdr === false && kind2 === 'webgl2', `${v?.status}, stats.hdr ${v?.stats?.hdr}, canvas ${kind2}`);

  // HDR alone, not upscaled, "also when not upscaled" on: drawn (colors alone) when the display is HDR.
  await setColor({ values: {}, custom: {}, always: true, hdr: { hdrPeak: 2.5, hdrReach: 0.7, hdrMax: 0 } });
  await sw.evaluate(async (key) => { await chrome.storage.local.set({ 'anime4k-sources': { [key]: false } }); }, `${host}::${host}`);
  await page.waitForTimeout(500);
  v = await waitActive();
  check(`not upscaled, HDR only: ${hdrScreen ? 'drawn with HDR' : 'nothing drawn'}`, hdrScreen ? v?.status === 'Active' && v?.stats?.hdr === true : v?.status !== 'Active',
    `${v?.status}, stats.hdr ${v?.stats?.hdr}, ${v?.stats?.outputWidth}x${v?.stats?.outputHeight}`);

  // The calibration page (opened from the popup's "measure screen"): draws, and saves the value as hdr.hdrMax.
  const cal = await ctx.newPage();
  cal.on('pageerror', (e) => errors.push(`calibrate: ${e.message}`));
  await cal.goto(new URL('calibrate.html', sw.url()).href);
  await cal.waitForFunction(() => document.getElementById('val')?.textContent !== '' || document.getElementById('msg')?.textContent !== '');
  const calMsg = await cal.textContent('#msg');
  await cal.$eval('#v', (el) => { el.value = '3.5'; el.dispatchEvent(new Event('input')); });
  await cal.click('#save');
  await cal.waitForFunction(() => /Saved/.test(document.getElementById('msg')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
  const saved = await sw.evaluate(async () => (await chrome.storage.local.get('anime4k-color'))['anime4k-color']?.hdr?.hdrMax);
  check('calibration page saves the screen maximum', saved === 3.5, `hdrMax ${saved}, shown "${await cal.textContent('#val')}", note "${calMsg}"`);
  await cal.close();

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await ctx.close();
  server.close();
}
console.log(results.every(Boolean) ? 'ALL PASS' : 'SOME FAILED');
process.exit(results.every(Boolean) ? 0 : 1);
