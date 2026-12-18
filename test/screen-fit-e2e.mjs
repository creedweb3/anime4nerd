// Screen fit (settings.ts ScreenFit): a 16:9 video filling a 21:9 fullscreen view. The video plays
// in a 21:9 player iframe, and the test page tells the frame it fills the screen with the same
// message a fullscreen parent page's content script sends (content.ts FRAME_FS_KEY), so the frame
// takes its video as the fullscreen one whatever the monitor (the browser ignores a faked screen
// size). The upscaled canvas must show the whole picture with bars (original), cover the view
// cropped top and bottom (zoom to fill), or cover it stretched (stretch to fill); the redrawn
// subtitles must stay on the part of the picture that shows. Out of fullscreen, and for a video
// that is not the fullscreen one, the page's own fit stays.
//
// Needs ffmpeg on PATH, Playwright (global or local), Brave/Chrome/Edge, and a fresh `npm run build`.
//
//   node test/screen-fit-e2e.mjs "C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const exe = process.argv[2];
if (!exe) { console.error('usage: node test/screen-fit-e2e.mjs <path to Brave/Chrome/Edge>'); process.exit(2); }

function loadPlaywright() {
  for (const base of [root, path.join(process.env.APPDATA ?? '', 'npm/node_modules/')]) {
    try { return createRequire(path.join(base, 'x.js'))('playwright'); } catch { /* try next */ }
  }
  throw new Error('Playwright not found (npm i -g playwright)');
}
const { chromium } = loadPlaywright();

// The fullscreen view: a 1680x720 (21:9) player frame. The clip: 1280x720 (16:9).
const FW = 1680;
const FH = 720;
const VW = 1280;
const VH = 720;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'a4k-fit-'));
execFileSync('ffmpeg', [
  '-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${VW}x${VH}:rate=24:duration=6`,
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', path.join(work, 'clip.mp4'),
]);

const VTT = 'WEBVTT\n\n00:00.000 --> 01:00.000\nBottom line\n';
const PAGES = {
  // The test page: the player frame, which it can tell "you fill the fullscreen view".
  full: `<iframe id="f" src="player" style="display:block;border:0;width:${FW}px;height:${FH}px" allow="autoplay"></iframe>`,
  // The player: its video fills the frame, as a player does in fullscreen.
  player: '<video src="clip.mp4" muted loop autoplay playsinline style="position:fixed;left:0;top:0;width:100vw;height:100vh;background:#000"><track kind="subtitles" src="cues.vtt" srclang="en" default></video>',
  // A video in a 21:9 box on an ordinary page: not fullscreen, so the setting leaves it alone.
  small: '<video src="clip.mp4" muted loop autoplay playsinline style="display:block;width:840px;height:360px"></video>',
};

const server = http.createServer((req, res) => {
  const name = path.basename(new URL(req.url, 'http://x').pathname);
  if (name === 'clip.mp4') { res.writeHead(200, { 'content-type': 'video/mp4' }); fs.createReadStream(path.join(work, name)).pipe(res); return; }
  if (name === 'cues.vtt') { res.writeHead(200, { 'content-type': 'text/vtt' }); res.end(VTT); return; }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(`<!doctype html><body style="margin:0;background:#000">${PAGES[name] ?? ''}</body>`);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const port = server.address().port;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'a4k-fit-profile-'));
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  executablePath: exe,
  viewport: { width: 1800, height: 900 },
  args: [...(process.env.A4K_SHOW ? [] : ['--window-position=-32000,-32000']), `--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--autoplay-policy=no-user-gesture-required'],
});

const near = (a, b) => Math.abs(a - b) <= 1;
let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
};

/** The canvas's box, clip and the redrawn subtitle box, once the canvas shows (a loop's seek hides it briefly). */
const measure = (frame) => frame.evaluate(async () => {
  const c = document.querySelector('canvas.a4k-canvas');
  for (const end = performance.now() + 5000; (!c || c.hidden) && performance.now() < end;) await new Promise((ok) => setTimeout(ok, 10));
  const r = c?.getBoundingClientRect();
  const cues = document.querySelector('.a4k-cues');
  const line = [...document.querySelectorAll('.a4k-cues span')].find((e) => e.textContent.trim() === 'Bottom line')?.getBoundingClientRect();
  return {
    canvas: r && { x: r.x, y: r.y, w: r.width, h: r.height },
    clip: c?.style.clipPath ?? '',
    cues: cues && !cues.hidden ? (({ x, y, width, height }) => ({ x, y, w: width, h: height }))(cues.getBoundingClientRect()) : null,
    cueBottom: line ? line.bottom : null,
  };
});

try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 10000 });
  await sw.evaluate((key) => chrome.storage.local.set({ 'anime4k-sources': { [key]: true } }), `127.0.0.1:${port}::127.0.0.1:${port}`);
  const setFit = (screenFit) => sw.evaluate(async (f) => {
    const cur = (await chrome.storage.sync.get('anime4k')).anime4k ?? {};
    await chrome.storage.sync.set({ anime4k: { ...cur, screenFit: f } });
  }, screenFit);

  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/full`);
  await page.waitForTimeout(12000); // first start compiles shaders
  const player = page.frames().find((f) => f.url().endsWith('/player'));
  const tell = (on) => page.evaluate((v) => document.getElementById('f').contentWindow.postMessage({ a4kFrameFs: v }, '*'), on);
  await tell(true);
  await page.waitForTimeout(1000);

  // 1280x720 in 1680x720: original 1280x720 at x 200; zoom 1680x945 at y -112.5, clipped back to
  // the frame; stretch 1680x720.
  const WANT = {
    original: { x: 200, y: 0, w: 1280, h: 720, clip: '' },
    zoom: { x: 0, y: -112.5, w: 1680, h: 945, clip: 'inset(112.5px 0px)' },
    stretch: { x: 0, y: 0, w: 1680, h: 720, clip: '' },
  };
  for (const fit of ['zoom', 'stretch', 'original']) {
    await setFit(fit);
    await page.waitForTimeout(1500);
    const m = await measure(player);
    const w = WANT[fit];
    const placed = m.canvas && near(m.canvas.x, w.x) && near(m.canvas.y, w.y) && near(m.canvas.w, w.w) && near(m.canvas.h, w.h) && m.clip === w.clip;
    // Subtitles: their box is the part of the picture that shows, and the line sits inside the view.
    const shown = { x: Math.max(0, w.x), y: Math.max(0, w.y), w: Math.min(FW, w.w), h: Math.min(FH, w.h) };
    const cuesOk = m.cues && near(m.cues.x, shown.x) && near(m.cues.y, shown.y) && near(m.cues.w, shown.w) && near(m.cues.h, shown.h)
      && m.cueBottom !== null && m.cueBottom <= FH;
    check(`fullscreen ${fit}`, placed && cuesOk, `canvas=${JSON.stringify(m.canvas)} clip="${m.clip}" cues=${JSON.stringify(m.cues)} cueBottom=${m.cueBottom} want=${JSON.stringify(w)}`);
  }

  // Out of fullscreen: the page's own fit (contain) again, with zoom still chosen.
  await setFit('zoom');
  await page.waitForTimeout(1000);
  await tell(false);
  await page.waitForTimeout(1500);
  {
    const m = await measure(player);
    const ok = m.canvas && near(m.canvas.x, 200) && near(m.canvas.w, 1280) && near(m.canvas.h, 720) && m.clip === '';
    check('out of fullscreen: own fit', ok, `canvas=${JSON.stringify(m.canvas)} clip="${m.clip}"`);
  }
  // And back in: zoom applies again.
  await tell(true);
  await page.waitForTimeout(1500);
  {
    const m = await measure(player);
    const w = WANT.zoom;
    const ok = m.canvas && near(m.canvas.y, w.y) && near(m.canvas.w, w.w) && m.clip === w.clip;
    check('back in fullscreen: zoom again', ok, `canvas=${JSON.stringify(m.canvas)} clip="${m.clip}"`);
  }
  await page.close();

  // A video on an ordinary page, not fullscreen: the setting changes nothing.
  const small = await ctx.newPage();
  await small.goto(`http://127.0.0.1:${port}/small`);
  await small.waitForTimeout(8000);
  {
    const m = await measure(small.mainFrame());
    const ok = m.canvas && near(m.canvas.x, 100) && near(m.canvas.w, 640) && near(m.canvas.h, 360) && m.clip === '';
    check('ordinary page ignores zoom', ok, `canvas=${JSON.stringify(m.canvas)} clip="${m.clip}"`);
  }
  await small.close();
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(work, { recursive: true, force: true });
  fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
