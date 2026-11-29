// Anti-ringing quality check: upscales 2x-downscaled frames with and without the dark-side clamp
// (chain.ts setAntiring) and measures each against its original (test/quality.ts). Driven by
// test/antiring-e2e.mjs, which serves the frames at /truth/<name>.png and /input/<name>.png.
import { setAntiring } from '../src/chain';
import { createAnime4kRenderer, setFrameReuse } from '../src/gpu';
import type { Preset, Settings } from '../src/settings';
import { measure, type Measurement, type Picture } from './quality';

async function bitmap(url: string): Promise<ImageBitmap> {
  return createImageBitmap(await (await fetch(url)).blob());
}

function pixels(src: CanvasImageSource, w: number, h: number): Picture {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(src, 0, 0, w, h);
  return { data: g.getImageData(0, 0, w, h).data, width: w, height: h };
}

/** slack: null = no anti-ringing; 'bilinear' = the browser's own scaling (baseline). */
async function run(preset: Preset, slack: number | null | 'bilinear', names: string[], darkenLines = false, cropOf?: string) {
  setFrameReuse(false);
  if (slack !== 'bilinear') setAntiring(slack);
  const rows: Measurement[] = [];
  let crop: string | null = null;
  let made: { c: HTMLCanvasElement; r: Awaited<ReturnType<typeof createAnime4kRenderer>> } | null = null;
  for (const name of names) {
    const truth = await bitmap(`/truth/${name}.png`);
    const input = await bitmap(`/input/${name}.png`);
    const t = pixels(truth, truth.width, truth.height);
    let out: HTMLCanvasElement | ImageBitmap = input;
    if (slack !== 'bilinear') {
      if (!made) {
        const c = document.createElement('canvas');
        const s: Settings = { mode: 'anime', preset, darkenLines, thinLines: false, upscale: '2x' };
        made = { c, r: await createAnime4kRenderer(input, c, s, () => {}, 2) };
      }
      made.r.render(input);
      out = made.c;
    }
    rows.push(measure(t, pixels(out, t.width, t.height)));
    if (name === cropOf) {
      const k = document.createElement('canvas'); k.width = t.width; k.height = t.height;
      k.getContext('2d')!.drawImage(out, 0, 0, t.width, t.height);
      crop = k.toDataURL('image/png');
    }
    truth.close(); input.close();
  }
  made?.r.destroy();
  setAntiring(undefined); setFrameReuse(true);
  const mean = (k: keyof Measurement) => rows.reduce((a, r) => a + r[k], 0) / rows.length;
  return { psnr: mean('psnr'), ssim: mean('ssim'), edge: mean('edge'), detail: mean('detail'), overshoot: mean('overshoot'), crop };
}

(window as unknown as { a4kAntiring: typeof run }).a4kAntiring = run;
