// Anti-aliased downscale check: renders one frame with Anime4K at 2x, then returns the chain's
// full-size output and the renderer's own downscale to a display size (gpu.ts setDisplaySize).
// test/antialias-e2e.mjs saves both; test/antialias-score.py compares them with a reference.
import { createAnime4kRenderer, setAntialias, setDownFilter, setFrameReuse } from '../src/gpu';
import type { Preset, Settings } from '../src/settings';

async function bitmap(url: string): Promise<ImageBitmap> {
  return createImageBitmap(await (await fetch(url)).blob());
}

function png(c: HTMLCanvasElement): string {
  const k = document.createElement('canvas'); k.width = c.width; k.height = c.height;
  k.getContext('2d')!.drawImage(c, 0, 0);
  return k.toDataURL('image/png');
}

async function run(preset: Preset, url: string, displayW: number, b = 0, c = 0.5, ar = 0) {
  setFrameReuse(false);
  setDownFilter(b, c, ar);
  const input = await bitmap(url);
  const out: Record<string, string> = {};
  for (const antialias of [false, true]) {
    const c = document.createElement('canvas');
    setAntialias(antialias);
    const s: Settings = { mode: 'anime', preset, darkenLines: false, thinLines: false, upscale: '2x' };
    const r = await createAnime4kRenderer(input, c, s, () => {}, 2);
    r.setDisplaySize(displayW, Math.round(displayW * input.height / input.width));
    r.render(input);
    out[antialias ? 'aa' : 'full'] = png(c);
    out[antialias ? 'aaSize' : 'fullSize'] = `${c.width}x${c.height}`;
    r.destroy();
  }
  input.close();
  setAntialias(true);
  setFrameReuse(true);
  return out;
}

(window as unknown as { a4kAntialias: typeof run }).a4kAntialias = run;
