// Anime4K shader chains: which mpv shader files a mode runs, and laying their passes out
// (sizes, reads, shared textures) for a given source. The renderer (gpu.ts) builds from the plan.

import clampHighlights from './shaders/Anime4K_Clamp_Highlights.glsl';
import restoreVL from './shaders/Anime4K_Restore_CNN_VL.glsl';
import restoreSoftVL from './shaders/Anime4K_Restore_CNN_Soft_VL.glsl';
import restoreM from './shaders/Anime4K_Restore_CNN_M.glsl';
import restoreSoftM from './shaders/Anime4K_Restore_CNN_Soft_M.glsl';
import upscaleVL from './shaders/Anime4K_Upscale_CNN_x2_VL.glsl';
import upscaleDenoiseVL from './shaders/Anime4K_Upscale_Denoise_CNN_x2_VL.glsl';
import upscaleM from './shaders/Anime4K_Upscale_CNN_x2_M.glsl';
import darkenHQ from './shaders/Anime4K_Darken_HQ.glsl';
import thinHQ from './shaders/Anime4K_Thin_HQ.glsl';
import antiringStats from './shaders/A4N_Antiring_Stats.glsl';
import antiringClamp from './shaders/A4N_Antiring_Clamp.glsl';
import { HookPass, evalRpn, parseHookPasses, passSaves } from './mpv-hooks';
import type { Preset, Settings } from './settings';
import type { ColorValues } from './color';

export interface RenderStats {
  gpuMs: number | null; // GPU time of the last completed frame; null if timer queries are unsupported
  samples: number[]; // GPU ms of frames completed in the last 2 s, oldest first
  busySamples: number[]; // without timer queries (Firefox): ms from submit until the GPU finished, last 2 s, sampled
  cpuMs: number; // JS time spent issuing the frame
  fps: number; // rendered frames per second (rolling)
  passes: number;
  textureBytes: number; // GPU memory held by this renderer's textures
  outputWidth: number;
  outputHeight: number;
  timerSupported: boolean;
  reach: number | null; // source pixels a change spreads over in the output; null = every frame is drawn in full
}

export interface Anime4kRenderer {
  /** Draws the source's current frame, or `frame` instead: a still of the same size (manga pages reuse one renderer). */
  render(frame?: RenderSource): void;
  /** True while the GPU has not finished the last frame; a live video skips a frame rather than queue one. */
  busy(): boolean;
  destroy(): void;
  stats(): RenderStats;
  /** Color controls for the next frames, or null for none (see color.ts). */
  setColor(v: ColorValues | null): void;
  /** The size the picture is shown at, in device pixels: with anti-aliasing on, the renderer shrinks to it itself. */
  setDisplaySize(w: number, h: number): void;
}

/** Thrown by render() when the decoded frame size no longer matches the textures; rebuild, don't fail. */
export class SourceSizeChanged extends Error {
  constructor() { super('Source frame size changed.'); this.name = 'SourceSizeChanged'; }
}

/** The Anime4K shaders bundled into gpu.js, by file name. */
const ANIME4K_SHADERS: Record<string, string> = {
  'Anime4K_Clamp_Highlights.glsl': clampHighlights,
  'Anime4K_Restore_CNN_VL.glsl': restoreVL,
  'Anime4K_Restore_CNN_Soft_VL.glsl': restoreSoftVL,
  'Anime4K_Restore_CNN_M.glsl': restoreM,
  'Anime4K_Restore_CNN_Soft_M.glsl': restoreSoftM,
  'Anime4K_Upscale_CNN_x2_VL.glsl': upscaleVL,
  'Anime4K_Upscale_Denoise_CNN_x2_VL.glsl': upscaleDenoiseVL,
  'Anime4K_Upscale_CNN_x2_M.glsl': upscaleM,
  'Anime4K_Darken_HQ.glsl': darkenHQ,
  'Anime4K_Thin_HQ.glsl': thinHQ,
  'A4N_Antiring_Stats.glsl': antiringStats,
  'A4N_Antiring_Clamp.glsl': antiringClamp,
};

/**
 * Dark-side anti-ringing (A4N_Antiring_*.glsl): how far below the darkest nearby source pixel the
 * output may go, as a fraction of the local range. 0.1 was measured best on 1080p anime frames
 * (test/antiring-e2e.mjs): halos down to plain-scaling level, PSNR up in every mode, lines still
 * a little sharper than the source (0 makes them slightly softer than it).
 */
const ANTIRING_SLACK = 0.1;

/** Tests only: a slack that replaces the default (null = off); undefined = the default. */
let slackOverride: number | null | undefined;
export function setAntiring(slack: number | null | undefined): void { slackOverride = slack; }

function antiringSlack(): number | null {
  return slackOverride !== undefined ? slackOverride : ANTIRING_SLACK;
}

/** Standard Anime4K mpv preset chains (file names): one x2 step, plus an extra (M) x2 step per doubling beyond 2x. */
function anime4kFiles(s: Settings, scale: number): string[] {
  const p: Preset = s.preset;
  const slack = antiringSlack();
  const files = ['Anime4K_Clamp_Highlights.glsl'];
  if (slack !== null) files.push('A4N_Antiring_Stats.glsl');
  if (p === 'A' || p === 'AA') files.push('Anime4K_Restore_CNN_VL.glsl');
  if (p === 'B' || p === 'BB') files.push('Anime4K_Restore_CNN_Soft_VL.glsl');
  files.push(p === 'C' || p === 'CA' ? 'Anime4K_Upscale_Denoise_CNN_x2_VL.glsl' : 'Anime4K_Upscale_CNN_x2_VL.glsl');
  if (p === 'AA' || p === 'CA') files.push('Anime4K_Restore_CNN_M.glsl');
  if (p === 'BB') files.push('Anime4K_Restore_CNN_Soft_M.glsl');
  for (let k = scale; k > 2; k /= 2) files.push('Anime4K_Upscale_CNN_x2_M.glsl');
  if (slack !== null) files.push('A4N_Antiring_Clamp.glsl');
  if (s.darkenLines) files.push('Anime4K_Darken_HQ.glsl');
  if (s.thinLines) files.push('Anime4K_Thin_HQ.glsl');
  return files;
}

/** The texture every pass hooks: the RGB frame. */
export const HOOK = 'MAIN';

const parsedCache = new Map<string, HookPass[]>();
function parseCached(name: string, slack: number | null): HookPass[] {
  const src = name === 'A4N_Antiring_Clamp.glsl'
    ? ANIME4K_SHADERS[name].replace('#define SLACK 0.0', `#define SLACK ${(slack ?? 0).toFixed(4)}`)
    : ANIME4K_SHADERS[name];
  let passes = parsedCache.get(src);
  if (!passes) { passes = parseHookPasses(src); parsedCache.set(src, passes); }
  return passes;
}

/** The hook passes of the chain for these settings at `scale`, in run order. */
export function orderedPasses(s: Settings, scale: number): HookPass[] {
  const passes: HookPass[] = [];
  const deferred: HookPass[] = []; // PREKERNEL hooks run after all MAIN hooks (as in mpv)
  for (const name of anime4kFiles(s, scale)) {
    for (const p of parseCached(name, antiringSlack())) {
      if (p.hook === HOOK) passes.push(p);
      else if (p.hook === 'PREKERNEL') deferred.push(p);
      // other hook points (LUMA, CHROMA...) are not used by the Anime4K files we ship
    }
  }
  return [...passes, ...deferred];
}

export type Size = { w: number; h: number };

/** Resolves mpv size references like "MAIN.w", "HOOKED.h" or "OUTPUT.h" for a w x h source at `scale`. */
function sizeResolver(get: (name: string) => Size | undefined, w: number, h: number, scale: number) {
  return (ref: string): number => {
    const [name, dim] = ref.split('.');
    if (name === 'OUTPUT') return dim === 'w' ? w * scale : h * scale;
    const t = get(name === 'HOOKED' ? HOOK : name);
    if (t) return dim === 'w' ? t.w : t.h;
    throw new Error(`Unknown texture in size expression: ${ref}`);
  };
}

/**
 * A chain laid out for one source size, before any GL object exists: which passes run, the
 * size of every texture they write, and what each pass reads. Texture 0 is the video frame.
 */
export interface PlanStep {
  pass: HookPass;
  outs: number[]; // texture ids written: one, or one per fused member (all the same size)
  inputs: { name: string; ref: number }[]; // ref: texture id
}
export interface Plan {
  sizes: Size[]; // by texture id
  steps: PlanStep[];
  final: number; // texture id the present pass reads
}

export function planChain(passes: HookPass[], w: number, h: number, scale: number): Plan {
  const sizes: Size[] = [{ w, h }];
  const steps: PlanStep[] = [];
  const named = new Map<string, number>([[HOOK, 0]]);
  const sizeOf = sizeResolver((n) => { const id = named.get(n); return id === undefined ? undefined : sizes[id]; }, w, h, scale);
  for (const p of passes) {
    if (p.when && evalRpn(p.when, sizeOf) === 0) continue;
    const hooked = sizes[named.get(HOOK)!];
    const outW = p.width ? Math.round(evalRpn(p.width, sizeOf)) : hooked.w;
    const outH = p.height ? Math.round(evalRpn(p.height, sizeOf)) : hooked.h;
    const bindNames = Array.from(new Set([...p.binds.map((b) => (b === 'HOOKED' ? HOOK : b)), HOOK]));
    const inputs = bindNames.map((n) => {
      const id = named.get(n);
      if (id === undefined) throw new Error(`Pass "${p.desc}" binds unknown texture ${n}`);
      return { name: n, ref: id };
    });
    const outs = passSaves(p).map(() => {
      sizes.push({ w: outW, h: outH });
      return sizes.length - 1;
    });
    steps.push({ pass: p, outs, inputs });
    passSaves(p).forEach((save, k) => named.set(save ?? HOOK, outs[k]));
  }
  return { sizes, steps, final: named.get(HOOK)! };
}

/**
 * Assigns pass outputs to shared textures: a texture is reused, at the same size, once every
 * pass that reads the previous owner has run. Returns the physical slot of every texture id
 * (0 = the video frame, which is never shared) and the slots' sizes. With `ownFinal` the
 * final texture shares with nothing, so it still holds the last frame when the next begins.
 */
export function poolTextures(plan: Plan, ownFinal = false): { slotOf: number[]; slots: Size[] } {
  const lastRead = plan.sizes.map(() => -1);
  plan.steps.forEach((s, i) => { for (const inp of s.inputs) lastRead[inp.ref] = i; });
  lastRead[plan.final] = plan.steps.length; // read by the present pass
  const slotOf = plan.sizes.map(() => -1);
  const slots: Size[] = [{ ...plan.sizes[0] }];
  slotOf[0] = 0;
  const free: number[] = [];
  const live: number[] = []; // texture ids holding a slot
  plan.steps.forEach((s, i) => {
    // Free outputs no later step reads. Inputs of this step have lastRead >= i, so a pass
    // never writes into a texture it samples.
    for (let k = live.length - 1; k >= 0; k--) {
      if (lastRead[live[k]] < i) { free.push(slotOf[live[k]]); live.splice(k, 1); }
    }
    for (const out of s.outs) {
      const size = plan.sizes[out];
      const reuse = ownFinal && out === plan.final ? -1 : free.findIndex((sl) => slots[sl].w === size.w && slots[sl].h === size.h);
      if (reuse >= 0) { slotOf[out] = free[reuse]; free.splice(reuse, 1); } else { slots.push({ ...size }); slotOf[out] = slots.length - 1; }
      live.push(out);
    }
  });
  return { slotOf, slots };
}

/**
 * Relative GPU work of one pass per output pixel, from its shader: each `mat4(...)` is a 4x4
 * multiply-add (16), each texture read 4, plus a fixed cost per pixel. #define lines are not code
 * that runs. Only ratios between chains are used, so the units do not matter.
 */
export function passWeight(body: string): number {
  const code = body.replace(/^\s*#define.*$/gm, '');
  const macs = (code.match(/\bmat4\s*\(/g)?.length ?? 0) * 16;
  const reads = code.match(/\bgo_\d+\s*\(|_tex(?:Off)?\s*\(|\btexture\s*\(/g)?.length ?? 0;
  return macs + reads * 4 + 8;
}

const weightCache = new WeakMap<HookPass, number>();

/**
 * Per-frame work that does not grow with the chain (uploading the frame, frame-reuse marking),
 * in passWeight units per source pixel. Fitted to measured 2x and 4x GPU times of three presets
 * (A, C, B+B) on full-change video: without it the model over-predicted 4x by 17-25%, with it
 * within 10% (test/render-e2e.mjs checks this).
 */
const FIXED_PER_SOURCE_PX = 12000;

/**
 * Relative GPU cost of the chain for these settings on a w x h source at `scale`: every pass's
 * output pixels times its weight, plus the fixed per-frame work. The load cap (load-cap.ts)
 * predicts a scale's GPU time from the time measured at another with the ratio of these costs.
 */
export function chainCost(s: Settings, w: number, h: number, scale: number): number {
  const plan = planChain(orderedPasses(s, scale), w, h, scale);
  let total = w * h * FIXED_PER_SOURCE_PX;
  for (const step of plan.steps) {
    let wt = weightCache.get(step.pass);
    if (wt === undefined) { wt = passWeight(step.pass.body); weightCache.set(step.pass, wt); }
    total += plan.sizes[step.outs[0]].w * plan.sizes[step.outs[0]].h * wt;
  }
  return total;
}

/** A playing video, or a still image (manga pages) that render() uploads the same way. */
export type RenderSource = HTMLVideoElement | ImageBitmap;
