// Saves before/after sheets and numbers for the tone sliders and HDR output (test/hdr-compare.html).
// usage: node test/hdr-compare.mjs <browser exe> <out dir> [image, default site/assets/frame-before.png]
// Writes tone-sliders.png, tone-before-after.png, hdr.png, stats.json, and hdr-side-by-side.avif
// (BT.2020 PQ: left as today, right with HDR output; open it in Chrome on an HDR screen).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [exe, outDir, image = 'site/assets/frame-before.png'] = process.argv.slice(2);
const req = createRequire(path.join(root, 'x.js'));
let chromium;
try { ({ chromium } = req('playwright')); } catch { ({ chromium } = req('playwright-core')); }
fs.mkdirSync(outDir, { recursive: true });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png' };
const server = http.createServer((q, res) => {
  const file = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));

const browser = await chromium.launch({
  headless: true, executablePath: exe,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=gl', '--force-color-profile=hdr10'],
});
try {
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/test/hdr-compare.html`);
  await page.waitForFunction(() => window.ready);
  const r = await page.evaluate((o) => window.compare(o), {
    src: '/' + image,
    toneSet: 60,
    tone: { blacks: -10, shadows: 15, highlights: -30, whites: -10 },
    hdr: { hdrPeak: +(process.env.PEAK ?? 3), hdrReach: 0.5, hdrColor: +(process.env.COLOUR ?? 0), hdrMax: 0 },
    white: 200, // SDR white in nits (Windows "SDR content brightness" is often near this)
    points: [
      { name: 'bright sky', x: 470, y: 40 },
      { name: 'hair shine', x: 318, y: 68 },
      { name: 'white jacket', x: 250, y: 300 },
      { name: 'face', x: 390, y: 185 },
      { name: 'blue hair', x: 560, y: 150 },
      { name: 'dark background', x: 80, y: 380 },
    ],
  });
  for (const [name, url] of Object.entries(r.sheets)) fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
  fs.writeFileSync(path.join(outDir, 'stats.json'), JSON.stringify(r.stats, null, 2));
  const raw = path.join(outDir, 'hdr.rgb48');
  fs.writeFileSync(raw, Buffer.from(r.hdrPq.b64, 'base64'));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb48le', '-s', `${r.hdrPq.w}x${r.hdrPq.h}`,
    '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'rgb', '-color_range', 'pc', '-i', raw,
    '-vf', 'scale=out_color_matrix=bt2020:out_range=pc,format=yuv444p10le',
    '-c:v', 'libaom-av1', '-still-picture', '1', '-crf', '10', '-cpu-used', '6',
    '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-color_range', 'pc',
    path.join(outDir, 'hdr-side-by-side.avif')]);
  fs.rmSync(raw);
  console.log(JSON.stringify(r.stats, null, 2));
} finally {
  await browser.close();
  server.close();
}
