// Pass fusion on the GPU: renders the same still with fusion off and on, compares every output
// pixel, and times both (frames interleaved so clocks and heat affect both alike). Driven by
// test/fuse-e2e.mjs.
import { createAnime4kRenderer, setFrameReuse, setPassFusion } from '../src/gpu';
import type { Preset, Settings } from '../src/settings';

type Made = { c: HTMLCanvasElement; r: Awaited<ReturnType<typeof createAnime4kRenderer>> };

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN; };
const nextFrame = () => new Promise((r) => { requestAnimationFrame(r); });

function read(c: HTMLCanvasElement): Uint8ClampedArray {
  const copy = document.createElement('canvas'); copy.width = c.width; copy.height = c.height;
  const g = copy.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(c, 0, 0);
  return g.getImageData(0, 0, c.width, c.height).data;
}

async function compare(preset: Preset, srcW: number, scale: number, frames: number) {
  const img = new Image(); img.src = './still-source.png'; await img.decode();
  const srcH = Math.round(srcW * img.height / img.width / 2) * 2;
  const bmp = await createImageBitmap(img, { resizeWidth: srcW, resizeHeight: srcH, resizeQuality: 'high' });
  const settings: Settings = { preset, darkenLines: false, thinLines: false, upscale: '2x' };
  setFrameReuse(false);
  const make = async (fuse: boolean): Promise<Made> => {
    setPassFusion(fuse);
    const c = document.createElement('canvas');
    return { c, r: await createAnime4kRenderer(bmp, c, settings, () => {}, scale) };
  };
  const off = await make(false);
  const on = await make(true);
  setPassFusion(true); setFrameReuse(true);

  off.r.render(bmp); on.r.render(bmp);
  const a = read(off.c); const b = read(on.c);
  let max = 0; let diff = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d) diff += 1; if (d > max) max = d; }

  const tOff: number[] = []; const tOn: number[] = [];
  for (let f = 0; f < frames; f++) {
    // Alternate which goes first so neither always runs on a warmer GPU.
    if (f % 2) { off.r.render(bmp); on.r.render(bmp); } else { on.r.render(bmp); off.r.render(bmp); }
    await nextFrame();
  }
  for (let k = 0; k < 10; k++) await nextFrame(); // let the last timer queries resolve
  tOff.push(...off.r.stats().samples); tOn.push(...on.r.stats().samples);
  const result = {
    preset, size: `${srcW}x${srcH} -> ${off.c.width}x${off.c.height}`,
    passes: [off.r.stats().passes, on.r.stats().passes],
    mb: [off.r.stats().textureBytes, on.r.stats().textureBytes].map((x) => Math.round(x / 1048576)),
    sameSize: off.c.width === on.c.width && off.c.height === on.c.height,
    maxDiff: max, diffValues: diff,
    msOff: +median(tOff).toFixed(2), msOn: +median(tOn).toFixed(2), samples: [tOff.length, tOn.length],
  };
  off.r.destroy(); on.r.destroy(); bmp.close();
  return result;
}

/**
 * The live path: a playing video, frame reuse on (as in the extension), fused and unfused
 * renderers drawing every decoded frame back to back. A third unfused renderer brackets the pair:
 * if it differs from the second, the video advanced between draws and that frame is skipped.
 */
async function compareVideo(preset: Preset, url: string, frames: number) {
  const vid = document.createElement('video');
  vid.muted = true; vid.loop = true; vid.playsInline = true; vid.src = url;
  document.body.append(vid);
  await vid.play();
  await new Promise((r) => { setTimeout(r, 500); });
  const settings: Settings = { preset, darkenLines: false, thinLines: false, upscale: '2x' } as Settings;
  const make = async (fuse: boolean): Promise<Made> => {
    setPassFusion(fuse);
    const c = document.createElement('canvas');
    return { c, r: await createAnime4kRenderer(vid, c, settings, () => {}, 2) };
  };
  const on = await make(true); const off = await make(false); const off2 = await make(false);
  setPassFusion(true);
  let max = 0; let checked = 0; let raced = 0;
  for (let f = 0; f < frames; f++) {
    await new Promise((r) => { vid.requestVideoFrameCallback(r); });
    off.r.render(); on.r.render(); off2.r.render();
    const a = read(off.c); const b = read(on.c); const c = read(off2.c);
    let same = true;
    for (let i = 0; i < a.length; i++) if (a[i] !== c[i]) { same = false; break; }
    if (!same) { raced += 1; continue; }
    checked += 1;
    for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > max) max = d; }
  }
  const reach = [on.r.stats().reach, off.r.stats().reach];
  on.r.destroy(); off.r.destroy(); off2.r.destroy(); vid.remove();
  return { preset, maxDiff: max, checked, raced, reach };
}

Object.assign(window, { a4kFuseCompare: compare, a4kFuseVideo: compareVideo });
