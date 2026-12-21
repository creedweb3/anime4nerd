// WebGPU native-f16 compute renderer for Anime4K on Apple Silicon (and other f16-capable GPUs).
// Reuses the exact pass planner, pass fusion, and texture pool from chain.ts / mpv-hooks.ts.
// Falls back to the WebGL2 renderer in gpu.ts when WebGPU/f16 is unavailable or a pass uses an
// unsupported shader (Darken_HQ, Thin_HQ, deband, colorOnly).

import { fusePasses, type HookPass } from './mpv-hooks';
import type { Settings } from './settings';
import {
  type Anime4kRenderer, type RenderSource, type RenderStats, SourceSizeChanged,
  isFirefoxAppleSilicon, orderedPasses, planChain, poolTextures,
} from './chain';
import { decodedSize, uploadSize } from './video-size';
import type { ColorValues } from './color';

// Minimal structural types for WebGPU so tsconfig stays strict without adding @webgpu/types.
interface GpuTexture { createView(): any; destroy(): void; }
interface GpuBuffer { destroy(): void; }
interface GpuPipeline { getBindGroupLayout(i: number): any; }
interface GpuDevice {
  queue: {
    submit(cmds: any[]): void;
    writeBuffer(buf: GpuBuffer, off: number, data: ArrayBufferView): void;
    copyExternalImageToTexture(src: any, dst: any, size: number[]): void;
    onSubmittedWorkDone(): Promise<void>;
  };
  limits: { maxTextureDimension2D: number };
  lost: Promise<{ message: string }>;
  createTexture(desc: any): GpuTexture;
  createSampler(desc: any): any;
  createBuffer(desc: any): GpuBuffer;
  createShaderModule(desc: { code: string }): any;
  createComputePipeline(desc: any): GpuPipeline;
  createRenderPipeline(desc: any): GpuPipeline;
  createBindGroup(desc: any): any;
  createCommandEncoder(): any;
  destroy(): void;
  addEventListener?(name: string, fn: (e: any) => void): void;
}
interface GpuCanvasCtx {
  configure(cfg: any): void;
  getCurrentTexture(): GpuTexture;
  unconfigure?(): void;
}

const HEALTH_CHECK_MS = 1000;
const KEEP_SAMPLES = 48;
const USAGE_TEX = 0x04; // GPUTextureUsage.TEXTURE_BINDING
const USAGE_STORAGE = 0x08; // GPUTextureUsage.STORAGE_BINDING
const USAGE_COPY_DST = 0x02; // GPUTextureUsage.COPY_DST
const USAGE_RENDER_ATTACH = 0x10; // GPUTextureUsage.RENDER_ATTACHMENT
const BUF_COPY_DST = 0x08; // GPUBufferUsage.COPY_DST
const BUF_UNIFORM = 0x40; // GPUBufferUsage.UNIFORM

const HASH_WGSL = `
fn hash12(p: vec2<f32>) -> f32 {
  var q = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
  q = q + dot(q, q.yzx + vec3<f32>(33.33));
  return fract((q.x + q.y) * q.z);
}`;

const CUBIC_WGSL = `
fn cubicW(x_in: f32) -> f32 {
  let x = abs(x_in);
  if (x < 1.0) { return ((12.0 - 6.0) * x * x * x + (-18.0 + 6.0) * x * x + 6.0) / 6.0; }
  if (x < 2.0) { return (-6.0 * x * x * x + 30.0 * x * x - 48.0 * x + 24.0) / 6.0; }
  return 0.0;
}`;

// No tile/frame reuse on this path: every step dispatches full-frame (see render()), so a
// dirty-mask diff/grow would be pure overhead. The WebGL2 path keeps its stencil reuse.

// --- Clamp_Highlights WGSL (3 passes) ----------------------------------------
const CLAMP_H_WGSL = `
@group(0) @binding(0) var src0: texture_2d<f32>;
@group(0) @binding(1) var dst0: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let sz = textureDimensions(dst0);
  if (gid.x >= sz.x || gid.y >= sz.y) { return; }
  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let mx = vec2<i32>(i32(sz.x) - 1, i32(sz.y) - 1);
  var gmax = 0.0;
  for (var i: i32 = 0; i < 5; i++) {
    let p = clamp(c + vec2<i32>(i - 2, 0), vec2<i32>(0), mx);
    let g = dot(vec4<f32>(0.299, 0.587, 0.114, 0.0), textureLoad(src0, p, 0));
    gmax = max(g, gmax);
  }
  textureStore(dst0, c, vec4<f32>(gmax, 0.0, 0.0, 0.0));
}`;

const CLAMP_V_WGSL = `
@group(0) @binding(0) var src0: texture_2d<f32>;
@group(0) @binding(1) var dst0: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let sz = textureDimensions(dst0);
  if (gid.x >= sz.x || gid.y >= sz.y) { return; }
  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let mx = vec2<i32>(i32(sz.x) - 1, i32(sz.y) - 1);
  var gmax = 0.0;
  for (var i: i32 = 0; i < 5; i++) {
    let p = clamp(c + vec2<i32>(0, i - 2), vec2<i32>(0), mx);
    let g = textureLoad(src0, p, 0).x;
    gmax = max(g, gmax);
  }
  textureStore(dst0, c, vec4<f32>(gmax, 0.0, 0.0, 0.0));
}`;

const CLAMP_APPLY_WGSL = `
@group(0) @binding(0) var srcMain: texture_2d<f32>;
@group(0) @binding(1) var srcMax: texture_2d<f32>;
@group(0) @binding(2) var dst0: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let sz = textureDimensions(dst0);
  if (gid.x >= sz.x || gid.y >= sz.y) { return; }
  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let px = textureLoad(srcMain, c, 0);
  let curL = dot(vec4<f32>(0.299, 0.587, 0.114, 0.0), px);
  let newL = min(curL, textureLoad(srcMax, c, 0).x);
  let d = curL - newL;
  textureStore(dst0, c, vec4<f32>(px.rgb - vec3<f32>(d), px.a));
}`;

const CLAMP_5X5_MAX_WGSL = `
@group(0) @binding(0) var srcMain: texture_2d<f32>;
@group(0) @binding(1) var dst0: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let sz = textureDimensions(dst0);
  if (gid.x >= sz.x || gid.y >= sz.y) { return; }
  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let mx = vec2<i32>(i32(sz.x) - 1, i32(sz.y) - 1);
  let px = textureLoad(srcMain, c, 0);
  let curL = dot(vec4<f32>(0.299, 0.587, 0.114, 0.0), px);
  var gmax = 0.0;
  for (var dy: i32 = -2; dy <= 2; dy++) {
    for (var dx: i32 = -2; dx <= 2; dx++) {
      let p = clamp(c + vec2<i32>(dx, dy), vec2<i32>(0), mx);
      let g = dot(vec4<f32>(0.299, 0.587, 0.114, 0.0), textureLoad(srcMain, p, 0));
      gmax = max(g, gmax);
    }
  }
  let d = curL - min(curL, gmax);
  textureStore(dst0, c, vec4<f32>(px.rgb - vec3<f32>(d), px.a));
}`;

// --- Depth-to-Space (2x sub-pixel gather + bilinear residual MAIN) ----------
const D2S_WGSL = `
@group(0) @binding(0) var srcMain: texture_2d<f32>;
@group(0) @binding(1) var src0: texture_2d<f32>;
@group(0) @binding(2) var src1: texture_2d<f32>;
@group(0) @binding(3) var src2: texture_2d<f32>;
@group(0) @binding(4) var linSamp: sampler;
@group(0) @binding(5) var dst0: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let sz = textureDimensions(dst0);
  if (gid.x >= sz.x || gid.y >= sz.y) { return; }
  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let sc = vec2<i32>(i32(gid.x >> 1u), i32(gid.y >> 1u));
  let idx = i32((gid.y & 1u) * 2u + (gid.x & 1u));
  let c0 = textureLoad(src0, sc, 0)[idx];
  let c1 = textureLoad(src1, sc, 0)[idx];
  let c2 = textureLoad(src2, sc, 0)[idx];
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / vec2<f32>(f32(sz.x), f32(sz.y));
  let base = textureSampleLevel(srcMain, linSamp, uv, 0.0);
  textureStore(dst0, c, vec4<f32>(c0, c1, c2, c2) + base);
}`;

// --- Separable sharp cubic anti-ringing downscale + present -----------------
const DOWN_H_WGSL = `
${CUBIC_WGSL}
struct DownParams { ratio: f32, srcW: f32, dstW: f32, _pad: f32 }
@group(0) @binding(0) var src0: texture_2d<f32>;
@group(0) @binding(1) var dst0: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> u: DownParams;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let sz = textureDimensions(dst0);
  if (gid.x >= sz.x || gid.y >= sz.y) { return; }
  let cx = (f32(gid.x) + 0.5) * u.ratio;
  let lo = i32(floor(cx - 2.0 * u.ratio));
  let hi = i32(ceil(cx + 2.0 * u.ratio));
  let y = i32(gid.y);
  let maxX = i32(u.srcW) - 1;
  var sum = vec4<f32>(0.0);
  var wsum = 0.0;
  var mn = vec4<f32>(1e9);
  var mx = vec4<f32>(-1e9);
  for (var i: i32 = lo; i <= hi; i++) {
    let t = (f32(i) + 0.5 - cx) / u.ratio;
    let p = textureLoad(src0, vec2<i32>(clamp(i, 0, maxX), y), 0);
    let w = cubicW(t);
    sum = sum + w * p;
    wsum = wsum + w;
    if (abs(t) < 1.0) { mn = min(mn, p); mx = max(mx, p); }
  }
  let r = sum / wsum;
  textureStore(dst0, vec2<i32>(i32(gid.x), y), clamp(r, mn, mx));
}`;

const PRESENT_WGSL = `
${HASH_WGSL}
${CUBIC_WGSL}
struct PresentU {
  bri: f32, con: f32, sat: f32, invGamma: f32,
  vib: f32, warm: f32, mag: f32, grainSd: f32,
  seed: f32, hueX: f32, hueY: f32, useColor: f32,
  useDown: f32, srcH: f32, dstH: f32, _pad: f32,
}
@group(0) @binding(0) var src0: texture_2d<f32>;
@group(0) @binding(1) var linSamp: sampler;
@group(0) @binding(2) var<uniform> u: PresentU;

struct VOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> }
@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var p = vec2<f32>(f32((vid & 1u) << 2u) - 1.0, f32((vid & 2u) << 1u) - 1.0);
  var o: VOut;
  o.pos = vec4<f32>(p, 0.0, 1.0);
  // WebGPU texture row 0 is top; flip Y when mapping clip coords to UV.
  o.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return o;
}

@fragment
fn fs(inp: VOut) -> @location(0) vec4<f32> {
  var c: vec3<f32>;
  if (u.useDown > 0.5) {
    let ratio = u.srcH / u.dstH;
    let cy = inp.pos.y * ratio;
    let lo = i32(floor(cy - 2.0 * ratio));
    let hi = i32(ceil(cy + 2.0 * ratio));
    let x = i32(inp.pos.x);
    let maxY = i32(u.srcH) - 1;
    var sum = vec3<f32>(0.0);
    var wsum = 0.0;
    var mn = vec3<f32>(1e9);
    var mx = vec3<f32>(-1e9);
    for (var i: i32 = lo; i <= hi; i++) {
      let t = (f32(i) + 0.5 - cy) / ratio;
      let p = textureLoad(src0, vec2<i32>(x, clamp(i, 0, maxY)), 0).rgb;
      let w = cubicW(t);
      sum = sum + w * p;
      wsum = wsum + w;
      if (abs(t) < 1.0) { mn = min(mn, p); mx = max(mx, p); }
    }
    c = clamp(clamp(sum / wsum, mn, mx), vec3<f32>(0.0), vec3<f32>(1.0));
  } else {
    c = textureSampleLevel(src0, linSamp, inp.uv, 0.0).rgb;
  }
  if (u.useColor > 0.5) {
    c = c + vec3<f32>(u.warm + 0.5 * u.mag, -u.mag, -u.warm + 0.5 * u.mag);
    let y = clamp(dot(c, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    let uu = (c.b - y) / 1.8556;
    let vv = (c.r - y) / 1.5748;
    var Y = pow(clamp(u.con * (y - 0.5) + 0.5 + (u.bri - 1.0), 0.0, 1.0), u.invGamma);
    let s = u.sat * (1.0 + u.vib * max(0.0, 1.0 - length(vec2<f32>(uu, vv)) * 4.0));
    var U = s * (uu * u.hueX + vv * u.hueY);
    var V = s * (vv * u.hueX - uu * u.hueY);
    if (u.grainSd > 0.0) {
      let p = inp.pos.xy + vec2<f32>(u.seed);
      Y = Y + (hash12(p) + hash12(p + vec2<f32>(17.3)) + hash12(p + vec2<f32>(41.7)) - 1.5) * 2.0 * u.grainSd;
      U = U + (hash12(p + vec2<f32>(5.1)) - 0.5) * u.grainSd;
      V = V + (hash12(p + vec2<f32>(9.7)) - 0.5) * u.grainSd;
    }
    c = vec3<f32>(Y + 1.5748 * V, Y - 0.1873 * U - 0.4681 * V, Y + 1.8556 * U);
    c = c + vec3<f32>((hash12(inp.pos.xy + vec2<f32>(u.seed * 0.37)) - 0.5) / 255.0);
  }
  return vec4<f32>(clamp(c, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}`;

// --- GLSL CNN pass -> native WGSL f16 compute shader translator --------------
interface MacroInfo {
  mode: 'pos' | 'off';
  texName: string;
  crelu: 0 | 1 | -1; // 0 = raw, 1 = max(x,0), -1 = max(-x,0)
}

function parseCnnMacros(body: string): Map<string, MacroInfo> {
  const map = new Map<string, MacroInfo>();
  for (const m of body.matchAll(/^#define\s+(go?_\d+)(?:\([^)]*\))?\s+(.+)$/gm)) {
    const name = m[1];
    let rhs = m[2].trim();
    let crelu: 0 | 1 | -1 = 0;
    const cm = /^\(?\s*max\(\s*(-?)\s*\((.+)\)\s*,\s*0\.0\)\s*\)?$/.exec(rhs);
    if (cm) { crelu = cm[1] === '-' ? -1 : 1; rhs = cm[2].trim(); }
    while (rhs.startsWith('(') && rhs.endsWith(')')) rhs = rhs.slice(1, -1).trim();
    const offM = /^(\w+)_texOff\s*\(/.exec(rhs);
    if (offM) { map.set(name, { mode: 'off', texName: offM[1], crelu }); continue; }
    const posM = /^(\w+)_tex\s*\(/.exec(rhs);
    if (posM) { map.set(name, { mode: 'pos', texName: posM[1], crelu }); continue; }
    throw new Error(`Unsupported macro in WebGPU CNN pass: ${m[0]}`);
  }
  return map;
}

function fmtNum(s: string): string {
  const v = Number(s.trim());
  if (!Number.isFinite(v)) return s.trim();
  const str = v.toString();
  return /[.eE]/.test(str) ? str : `${str}.0`;
}

function translateCnnPassToWgsl(
  pass: HookPass,
  inputNames: string[],
  outCount: number,
  useF16: boolean,
): { wgsl: string; usedInputIndices: number[] } {
  const ty = useF16 ? 'f16' : 'f32';
  const members = pass.fused ?? [pass];
  const macros = parseCnnMacros(members[0].body);

  // Deduplicate texture loads across both CReLU (+/-) and all fused outputs.
  const texBindingByName = new Map<string, number>();
  inputNames.forEach((n, i) => texBindingByName.set(n, i));
  const usedOrigIndices: number[] = [];
  const origToCompact = new Map<number, number>();
  const getCompact = (orig: number): number => {
    let ci = origToCompact.get(orig);
    if (ci === undefined) {
      ci = usedOrigIndices.length;
      usedOrigIndices.push(orig);
      origToCompact.set(orig, ci);
    }
    return ci;
  };
  const loadVarByKey = new Map<string, string>();
  const loads: string[] = [];

  const getLoad = (texName: string, dx: number, dy: number): string => {
    const resolved = texBindingByName.has(texName) ? texName : (texName === 'HOOKED' ? 'MAIN' : texName);
    const orig = texBindingByName.get(resolved);
    if (orig === undefined) throw new Error(`WebGPU CNN pass "${pass.desc}" unknown input texture "${texName}"`);
    const bi = getCompact(orig);
    const key = `${bi}:${dx}:${dy}`;
    let v = loadVarByKey.get(key);
    if (!v) {
      v = `_t${loadVarByKey.size}`;
      loadVarByKey.set(key, v);
      const coord = dx === 0 && dy === 0 ? 'c' : `clamp(c + vec2<i32>(${dx}, ${dy}), vec2<i32>(0), mx)`;
      loads.push(`  let ${v} = vec4<${ty}>(textureLoad(src${bi}, ${coord}, 0));`);
    }
    return v;
  };

  const memberBlocks: string[] = [];
  for (let mi = 0; mi < members.length; mi++) {
    const body = members[mi].body;
    const acc = `acc${mi}`;
    const lines: string[] = [];
    // Match `result = mat4(...) * go_k(dx, dy);` or `result += mat4(...) * g_k;` or bias `result += vec4(...);`
    const termRe = /\bresult\s*(=|\+=)\s*(?:mat4\(([^)]+)\)\s*\*\s*(go?_\d+)(?:\(\s*([^,)]+)\s*,\s*([^,)]+)\s*\))?|vec4\(([^)]+)\))\s*;/g;
    let first = true;
    let matched = 0;
    for (const tm of body.matchAll(termRe)) {
      matched += 1;
      const op = tm[1];
      let expr: string;
      if (tm[6] !== undefined) {
        const vals = tm[6].split(',').map(fmtNum).join(', ');
        expr = `vec4<${ty}>(${vals})`;
      } else {
        const matVals = tm[2].split(',').map(fmtNum).join(', ');
        const mac = macros.get(tm[3]);
        if (!mac) throw new Error(`Unknown macro ${tm[3]} in "${pass.desc}"`);
        const dx = mac.mode === 'off' ? Math.round(Number(tm[4])) : 0;
        const dy = mac.mode === 'off' ? Math.round(Number(tm[5])) : 0;
        const tv = getLoad(mac.texName, dx, dy);
        const inp = mac.crelu === 1 ? `max(${tv}, z)` : mac.crelu === -1 ? `max(-${tv}, z)` : tv;
        expr = `mat4x4<${ty}>(${matVals}) * ${inp}`;
      }
      if (first && op === '=') lines.push(`  var ${acc} = ${expr};`);
      else if (first) lines.push(`  var ${acc} = vec4<${ty}>(0.0) + ${expr};`);
      else lines.push(`  ${acc} = ${acc} + ${expr};`);
      first = false;
    }
    if (matched === 0) throw new Error(`Could not translate CNN pass "${pass.desc}" to WGSL.`);
    const residual = /\breturn\s+result\s*\+\s*MAIN_tex\(MAIN_pos\)\s*;/.test(body);
    if (residual) {
      const rv = getLoad('MAIN', 0, 0);
      lines.push(`  textureStore(dst${mi}, c, vec4<f32>(${acc} + ${rv}));`);
    } else {
      lines.push(`  textureStore(dst${mi}, c, vec4<f32>(${acc}));`);
    }
    memberBlocks.push(lines.join('\n'));
  }

  let wgsl = useF16 ? 'enable f16;\n' : '';
  usedOrigIndices.forEach((_, i) => { wgsl += `@group(0) @binding(${i}) var src${i}: texture_2d<f32>;\n`; });
  for (let i = 0; i < outCount; i++) {
    wgsl += `@group(0) @binding(${usedOrigIndices.length + i}) var dst${i}: texture_storage_2d<rgba16float, write>;\n`;
  }
  wgsl += `@compute @workgroup_size(16, 16)\nfn main(@builtin(global_invocation_id) gid: vec3<u32>) {\n`;
  wgsl += `  let sz = textureDimensions(dst0);\n  if (gid.x >= sz.x || gid.y >= sz.y) { return; }\n`;
  wgsl += `  let c = vec2<i32>(i32(gid.x), i32(gid.y));\n  let mx = vec2<i32>(i32(sz.x) - 1, i32(sz.y) - 1);\n  let z = vec4<${ty}>(0.0);\n`;
  wgsl += `${loads.join('\n')}\n${memberBlocks.join('\n')}\n}\n`;
  return { wgsl, usedInputIndices: usedOrigIndices };
}

export function canUseWebGPU(settings: Settings, opts: { colorOnly?: boolean; deband?: boolean }): boolean {
  if (isFirefoxAppleSilicon()) return false;
  if (typeof navigator === 'undefined' || !(navigator as any).gpu) return false;
  if ((globalThis as any).__a4kForceWebGL2) return false;
  try { if (localStorage.getItem('a4k-backend') === 'webgl2') return false; } catch { /* sandboxed */ }
  if (opts.colorOnly || opts.deband) return false;
  if (settings.darkenLines || settings.thinLines) return false;
  return true;
}

export async function createWebGpuRenderer(
  video: RenderSource,
  canvas: HTMLCanvasElement,
  settings: Settings,
  onError: (msg: string) => void,
  wantScale = 2,
): Promise<Anime4kRenderer> {
  const { w, h } = video instanceof ImageBitmap ? { w: video.width, h: video.height } : uploadSize(video);
  if (!w || !h) throw new Error('Waiting for video dimensions.');
  const isVideo = !(video instanceof ImageBitmap);

  const gpu = (navigator as any).gpu;
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter available.');
  const useF16 = adapter.features.has('shader-f16');
  const device: GpuDevice = await adapter.requestDevice({
    requiredFeatures: useF16 ? ['shader-f16'] : [],
  });
  device.addEventListener?.('uncapturederror', (e: any) => {
    console.warn('[anime4nerd] WebGPU error:', e?.error?.message ?? e);
  });
  const maxTex = device.limits.maxTextureDimension2D;
  if (w * 2 > maxTex || h * 2 > maxTex) { device.destroy(); throw new Error("The upscaled video exceeds this GPU's texture limit."); }
  let scale = wantScale;
  let passes = orderedPasses(settings, scale);
  while (scale > 2 && (w * scale > maxTex || h * scale > maxTex)) { scale /= 2; passes = orderedPasses(settings, scale); }

  const format = gpu.getPreferredCanvasFormat();
  let destroyed = false;
  device.lost.then((info) => {
    if (!destroyed) onError(`WebGPU device lost: ${info.message || 'unknown'}`);
  });

  // --- textures & pool ------------------------------------------------------
  const allTex: GpuTexture[] = [];
  let textureBytes = 0;
  function makeTex(tw: number, th: number, rgba16: boolean, storage: boolean, renderAttach = false): GpuTexture {
    const tex = device.createTexture({
      size: [tw, th],
      format: rgba16 ? 'rgba16float' : 'rgba8unorm',
      usage: USAGE_TEX | (storage ? USAGE_STORAGE : 0) | (renderAttach ? USAGE_RENDER_ATTACH : 0) | USAGE_COPY_DST,
    });
    allTex.push(tex);
    textureBytes += tw * th * (rgba16 ? 8 : 4);
    return tex;
  }

  const videoTex = makeTex(w, h, false, false, true);
  const plan = planChain(fusePasses(passes), w, h, scale);
  const { slotOf, slots } = poolTextures(plan, isVideo);
  const slotTex = slots.map((s, i) => (i === 0 ? videoTex : makeTex(s.w, s.h, true, true)));
  const slotViews = slotTex.map((t) => t.createView());
  const texViewOf = (id: number) => slotViews[slotOf[id]];
  const texSizeOf = (id: number) => slots[slotOf[id]];

  // Fractional 1.33x scaling cap for 1080p -> 1440p (2560x1440) instead of 2160p (3840x2160).
  const fracOn = (() => {
    if ((globalThis as any).__a4kFrac === false) return false;
    try { return localStorage.getItem('a4k-frac') !== '0'; } catch { return true; }
  })();
  const rawFinal = plan.sizes[plan.final];
  const finalSize = (fracOn && w >= 1920 && h >= 1080 && scale === 2)
    ? { w: Math.round((w * 4) / 3), h: Math.round((h * 4) / 3) }
    : rawFinal;
  const linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });

  // --- compile compute passes -----------------------------------------------
  interface ComputeStep { pipe: GpuPipeline; bg: any; w: number; h: number; }
  const steps: ComputeStep[] = [];
  const modCache = new Map<string, GpuPipeline>();
  const getPipe = (code: string) => {
    let p = modCache.get(code);
    if (!p) {
      const module = device.createShaderModule({ code });
      p = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
      modCache.set(code, p);
    }
    return p;
  };

  for (let si = 0; si < plan.steps.length; si++) {
    const s = plan.steps[si];
    const desc = s.pass.desc;
    const outSz = texSizeOf(s.outs[0]);

    // Clamp_Highlights trio (stats-H, stats-V, apply) as one 5x5-max pass.
    const nxt = plan.steps[si + 1];
    const nxt2 = plan.steps[si + 2];
    if (desc === 'Anime4K-v4.0-De-Ring-Compute-Statistics' && s.inputs.length === 1
      && nxt?.pass.desc === 'Anime4K-v4.0-De-Ring-Compute-Statistics' && nxt.inputs.length === 2
      && nxt2?.pass.desc === 'Anime4K-v4.0-De-Ring-Clamp') {
      const pipe = getPipe(CLAMP_5X5_MAX_WGSL);
      const mainInp = nxt2.inputs.find((x) => x.name === 'MAIN') ?? nxt2.inputs[0];
      const entries = [
        { binding: 0, resource: texViewOf(mainInp.ref) },
        { binding: 1, resource: texViewOf(nxt2.outs[0]) },
      ];
      const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
      steps.push({ pipe, bg, w: outSz.w, h: outSz.h });
      si += 2;
      continue;
    }
    let pipe: GpuPipeline;
    let entries: { binding: number; resource: any }[] = [];

    if (desc === 'Anime4K-v4.0-De-Ring-Compute-Statistics' && s.inputs.length === 1) {
      pipe = getPipe(CLAMP_H_WGSL);
      entries = [
        { binding: 0, resource: texViewOf(s.inputs[0].ref) },
        { binding: 1, resource: texViewOf(s.outs[0]) },
      ];
    } else if (desc === 'Anime4K-v4.0-De-Ring-Compute-Statistics' && s.inputs.length === 2) {
      // Second stats pass reads STATSMAX (s.inputs[1])
      pipe = getPipe(CLAMP_V_WGSL);
      entries = [
        { binding: 0, resource: texViewOf(s.inputs[1].ref) },
        { binding: 1, resource: texViewOf(s.outs[0]) },
      ];
    } else if (desc === 'Anime4K-v4.0-De-Ring-Clamp') {
      pipe = getPipe(CLAMP_APPLY_WGSL);
      const mainInp = s.inputs.find((x) => x.name === 'MAIN') ?? s.inputs[0];
      const maxInp = s.inputs.find((x) => x.name === 'STATSMAX') ?? s.inputs[1];
      entries = [
        { binding: 0, resource: texViewOf(mainInp.ref) },
        { binding: 1, resource: texViewOf(maxInp.ref) },
        { binding: 2, resource: texViewOf(s.outs[0]) },
      ];
    } else if (desc.includes('Depth-to-Space')) {
      pipe = getPipe(D2S_WGSL);
      const m = s.inputs.find((x) => x.name === 'MAIN')!;
      const rest = s.inputs.filter((x) => x.name !== 'MAIN');
      const c0 = rest[0];
      const c1 = rest[1] ?? rest[0];
      const c2 = rest[2] ?? rest[0];
      entries = [
        { binding: 0, resource: texViewOf(m.ref) },
        { binding: 1, resource: texViewOf(c0.ref) },
        { binding: 2, resource: texViewOf(c1.ref) },
        { binding: 3, resource: texViewOf(c2.ref) },
        { binding: 4, resource: linSamp },
        { binding: 5, resource: texViewOf(s.outs[0]) },
      ];
    } else {
      const inputNames = s.inputs.map((x) => x.name);
      const { wgsl, usedInputIndices } = translateCnnPassToWgsl(s.pass, inputNames, s.outs.length, useF16);
      pipe = getPipe(wgsl);
      usedInputIndices.forEach((origIdx, i) => entries.push({ binding: i, resource: texViewOf(s.inputs[origIdx].ref) }));
      s.outs.forEach((outId, i) => entries.push({ binding: usedInputIndices.length + i, resource: texViewOf(outId) }));
    }

    const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
    steps.push({ pipe, bg, w: outSz.w, h: outSz.h });
  }

  // --- downscale & present pipelines ----------------------------------------
  const downHPipe = getPipe(DOWN_H_WGSL);
  const downBuf = device.createBuffer({ size: 16, usage: BUF_UNIFORM | BUF_COPY_DST });
  const presentMod = device.createShaderModule({ code: PRESENT_WGSL });
  const presentPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: presentMod, entryPoint: 'vs' },
    fragment: { module: presentMod, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });
  const presentBuf = device.createBuffer({ size: 64, usage: BUF_UNIFORM | BUF_COPY_DST });

  // Acquire the WebGPU canvas context only after every pass translated & compiled cleanly,
  // so any fallback to WebGL2 still gets a fresh, unlocked canvas.
  const ctx = canvas.getContext('webgpu') as GpuCanvasCtx | null;
  if (!ctx) { device.destroy(); throw new Error('WebGPU canvas context unavailable.'); }
  canvas.width = finalSize.w;
  canvas.height = finalSize.h;
  ctx.configure({ device, format, alphaMode: 'opaque' });

  const finalView = texViewOf(plan.final);
  let downTex: GpuTexture | null = null;
  let downBg: any = null;
  let presentBg = device.createBindGroup({
    layout: presentPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: finalView },
      { binding: 1, resource: linSamp },
      { binding: 2, resource: { buffer: presentBuf } },
    ],
  });
  let downBytes = 0;
  let color: ColorValues | null = null;
  let drawn = false;
  const antialias = settings.antialias !== false;

  function freeDown() {
    if (!downTex) return;
    downTex.destroy();
    textureBytes -= downBytes;
    downBytes = 0;
    downTex = null;
    downBg = null;
  }

  function updatePresentUniforms() {
    const arr = new Float32Array(16);
    if (color) {
      const hue = (color.hue * Math.PI) / 180;
      arr[0] = color.brightness;
      arr[1] = color.contrast;
      arr[2] = color.saturation;
      arr[3] = 1 / color.gamma;
      arr[4] = color.vibrance - 1;
      arr[5] = color.temperature / 1000;
      arr[6] = color.tint / 1250;
      arr[7] = Math.sqrt(color.grain) / 255;
      arr[8] = Math.random() * 1000;
      arr[9] = Math.cos(hue);
      arr[10] = Math.sin(hue);
      arr[11] = 1;
    }
    arr[12] = downTex ? 1 : 0;
    arr[13] = rawFinal.h;
    arr[14] = canvas.height;
    device.queue.writeBuffer(presentBuf, 0, arr);
  }

  function presentOnly() {
    if (destroyed) return;
    updatePresentUniforms();
    const enc = device.createCommandEncoder();
    if (downTex && downBg) {
      const cp = enc.beginComputePass();
      cp.setPipeline(downHPipe);
      cp.setBindGroup(0, downBg);
      cp.dispatchWorkgroups(Math.ceil(canvas.width / 16), Math.ceil(rawFinal.h / 16));
      cp.end();
    }
    const rp = enc.beginRenderPass({
      colorAttachments: [{ view: ctx!.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    rp.setPipeline(presentPipe);
    rp.setBindGroup(0, presentBg);
    rp.draw(3);
    rp.end();
    device.queue.submit([enc.finish()]);
  }

  function setDisplaySize(dw: number, dh: number) {
    if (!antialias || destroyed || !(dw > 0 && dh > 0)) return;
    const tw = Math.min(finalSize.w, Math.max(1, Math.round(dw)));
    const th = Math.min(finalSize.h, Math.max(1, Math.round(dh)));
    if (tw === canvas.width && th === canvas.height && (downTex !== null) === (tw < finalSize.w && th < finalSize.h)) return;
    canvas.width = tw;
    canvas.height = th;
    freeDown();
    if (tw < rawFinal.w && th < rawFinal.h) {
      downTex = device.createTexture({ size: [tw, rawFinal.h], format: 'rgba16float', usage: USAGE_TEX | USAGE_STORAGE });
      downBytes = tw * rawFinal.h * 8;
      textureBytes += downBytes;
      const dView = downTex.createView();
      device.queue.writeBuffer(downBuf, 0, new Float32Array([rawFinal.w / tw, rawFinal.w, tw, 0]));
      downBg = device.createBindGroup({
        layout: downHPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: finalView },
          { binding: 1, resource: dView },
          { binding: 2, resource: { buffer: downBuf } },
        ],
      });
      presentBg = device.createBindGroup({
        layout: presentPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: dView },
          { binding: 1, resource: linSamp },
          { binding: 2, resource: { buffer: presentBuf } },
        ],
      });
    } else {
      presentBg = device.createBindGroup({
        layout: presentPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: finalView },
          { binding: 1, resource: linSamp },
          { binding: 2, resource: { buffer: presentBuf } },
        ],
      });
    }
    if (drawn) presentOnly();
  }

  // --- timing & busy state --------------------------------------------------
  let inFlight = false;
  let lastGpuMs: number | null = null;
  let lastCpuMs = 0;
  let lastHealthCheck = -Infinity;
  const recent: { t: number; ms: number }[] = [];
  const frameTimes: number[] = [];

  function busy(): boolean {
    return inFlight;
  }

  function render(frame?: RenderSource) {
    if (destroyed) return;
    const t0 = performance.now();
    if (t0 - lastHealthCheck >= HEALTH_CHECK_MS) {
      lastHealthCheck = t0;
      const size = isVideo ? decodedSize(video as HTMLVideoElement) : null;
      if (size && (size.w !== w || size.h !== h)) throw new SourceSizeChanged();
    }

    const src = frame ?? video;
    if (isVideo && (src as HTMLVideoElement).readyState < 2) return;

    // Ingest via copyExternalImageToTexture. GPUExternalTexture zero-copy import is not usable
    // here: Dawn binds external textures as filterable/fragment textures, while every compute
    // step reads its inputs with textureLoad (UnfilterableFloat) — validation rejects the bind
    // group and the whole command buffer. The copy is one 1080p blit; the CNN passes dominate.
    try {
      device.queue.copyExternalImageToTexture(
        { source: src },
        { texture: videoTex },
        [w, h],
      );
    } catch (e) {
      // Transiently missing decoded backing frame during seek/startup; retry on next frame.
      if (e instanceof DOMException && e.name === 'OperationError') return;
      throw e;
    }
    updatePresentUniforms();

    const enc = device.createCommandEncoder();
    const cp = enc.beginComputePass();
    for (const s of steps) {
      cp.setPipeline(s.pipe);
      cp.setBindGroup(0, s.bg);
      cp.dispatchWorkgroups(Math.ceil(s.w / 16), Math.ceil(s.h / 16));
    }
    if (downTex && downBg) {
      cp.setPipeline(downHPipe);
      cp.setBindGroup(0, downBg);
      cp.dispatchWorkgroups(Math.ceil(canvas.width / 16), Math.ceil(rawFinal.h / 16));
    }
    cp.end();
    const rp = enc.beginRenderPass({
      colorAttachments: [{ view: ctx!.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    rp.setPipeline(presentPipe);
    rp.setBindGroup(0, presentBg);
    rp.draw(3);
    rp.end();

    device.queue.submit([enc.finish()]);
    drawn = true;
    inFlight = true;
    lastCpuMs = performance.now() - t0;
    frameTimes.push(t0);

    device.queue.onSubmittedWorkDone().then(() => {
      if (destroyed) return;
      inFlight = false;
      const ms = performance.now() - t0;
      lastGpuMs = ms;
      recent.push({ t: performance.now(), ms });
    });
  }

  function stats(): RenderStats {
    const now = performance.now();
    while (frameTimes.length && now - frameTimes[0] > 2000) frameTimes.shift();
    while (recent.length > KEEP_SAMPLES && now - recent[0].t > 2000) recent.shift();
    return {
      gpuMs: lastGpuMs,
      samples: recent.map((r) => r.ms),
      busySamples: recent.map((r) => r.ms),
      cpuMs: lastCpuMs,
      fps: frameTimes.length / 2,
      passes: steps.length + 1,
      textureBytes,
      outputWidth: finalSize.w,
      outputHeight: finalSize.h,
      timerSupported: true,
      reach: null,
    };
  }

  function setColor(v: ColorValues | null) {
    color = v;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    freeDown();
    for (const t of allTex) t.destroy();
    downBuf.destroy();
    presentBuf.destroy();
    ctx!.unconfigure?.();
    device.destroy();
  }

  return { render, busy, destroy, stats, setColor, setDisplaySize };
}
