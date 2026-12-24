// WebGL2 runner for Anime4K's mpv-format GLSL shader chains.
// Loaded lazily by the content script via import(chrome.runtime.getURL('gpu.js')).

import { buildFragmentSource, fusePasses } from './mpv-hooks';
import { chainKey, type Settings } from './settings';
import {
  Anime4kRenderer, HOOK, RenderSource, RenderStats, SourceSizeChanged,
  orderedPasses, planChain, poolTextures,
} from './chain';
import { decodedSize, uploadSize } from './video-size';
import { REDRAW, createFrameReuse, differenceRadius } from './gpu-reuse';
import { NEUTRAL_HDR, type ColorValues, type HdrValues } from './color';
import { createHdrPresenter, type HdrPresenter } from './hdr';

export type { Anime4kRenderer, RenderSource, RenderStats } from './chain';
export { SourceSizeChanged, chainCost } from './chain';

/** How often render() re-checks the frame size and GL error state (each check stalls the GPU briefly). */
const HEALTH_CHECK_MS = 1000;

/** Without GPU timer queries (Firefox): every this many frames, time one with a fence instead. */
const FENCE_TIME_EVERY = 3;

/** A fence not signalled after this long is given up (its frame is not timed). */
const FENCE_GIVE_UP_MS = 1000;

/** Frame reuse: half-size (source pixels) of the window read back to measure a chain's reach. */
const REACH_WINDOW = 128;
/** GPU timings always kept, at least: the frame-time graphs' bar count (popup.ts, fullscreen-menu.ts BARS). */
const KEEP_SAMPLES = 48;

/** Frame reuse: the measured reach is widened by this factor (plus 2 pixels) before use. */
const REACH_MARGIN = 1.25;

/** Frame reuse: reach already measured for a chain at a size (measuring costs a few full frames). */
const reachCache = new Map<string, number | null>();

/** A per-pixel hash (no texture, no state): the same pixel always gets the same value. */
const HASH_GLSL = `
float hash12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}`;

/*
 * The final draw to the canvas (flipped: textures are stored top row first), with the color
 * controls (color.ts). It runs in full every frame, also when frame reuse redraws nothing else,
 * so changing a color never needs a rebuild. The math is VLC's adjust filter on BT.709 YUV:
 *   Y' = (C*(tone(Y)-0.5) + 0.5 + (B-1)) ^ (1/G)
 *   U' = S*(U cos h + V sin h),  V' = S*(V cos h - U sin h)
 * plus our own: temperature/tint shift R, G, B before it; vibrance scales U/V less on pixels that
 * are already colorful; grain adds noise to Y (and half as much to U, V) as VLC's grain does,
 * new every frame, sized in 8-bit code values (VLC's variance).
 *
 * tone(Y) is the blacks / shadows / highlights / whites curve, on luma only (chroma is kept, as
 * for brightness and contrast). Each adds a bump that is zero at the ends it should not move:
 *   blacks      b*KB*(1-Y)^3                moves black, fades out by white
 *   shadows     s*KS*Y*(1-Y)^2*27/4         peak at Y = 1/3, black and white stay
 *   highlights  h*KS*Y^2*(1-Y)*27/4         peak at Y = 2/3, black and white stay
 *   whites      w*KB*Y^3                    moves white, fades out by black
 * KS = 0.14 and KB = 0.15 keep each control's curve rising everywhere (no tone reversal): the
 * slope of a shadows/highlights bump at its end is KS*27/4 < 1, of a blacks/whites bump 3*KB < 1.
 * Two at opposite extremes (blacks +100 with shadows -100) can flatten the very darkest tones.
 */
/** Downscale filter: the B, C cubic family (B = 0, C = 0.5 is Catmull-Rom; 1/3, 1/3 is Mitchell). */
let DOWN_B = 0;
let DOWN_C = 1;
/** Downscale anti-ringing, 0-1: how far the result is pulled into the range of the pixels under it. */
let DOWN_AR = 1;
/** Tests only: pick the cubic and anti-ringing for renderers built after this. */
export function setDownFilter(b: number, c: number, ar = 0): void { DOWN_B = b; DOWN_C = c; DOWN_AR = ar; }

/*
 * Anti-aliased downscale to the size the video is shown at (setDisplaySize). Left to the browser,
 * an upscale larger than the screen is shrunk with a 4-tap bilinear filter, which skips pixels
 * once it shrinks by 2x or more: thin diagonal lines break into stair steps and shimmer. Here it
 * is a sharp cubic (B = 0, C = 1) widened by the shrink ratio, so every source pixel counts, with
 * anti-ringing as in mpv: each result is clamped to the range of the pixels under the kernel's
 * positive core, which removes the halos a sharp kernel leaves. Two separable passes (downHFrag,
 * then the vertical half inside the present pass). On 11 anime frames shrunk from Anime4K 2x
 * (test/antialias-e2e.mjs, antialias-score.py), edge error against a Lanczos shrink: browser
 * 3.91, Catmull-Rom 1.92, this 1.23, with ringing under 0.01 luma levels; Mitchell was softer
 * than the browser.
 */
const cubicGlsl = () => `
const float B = ${DOWN_B.toFixed(4)}, C = ${DOWN_C.toFixed(4)}, AR = ${DOWN_AR.toFixed(4)};
float cubic(float x) {
  x = abs(x);
  if (x < 1.0) return ((12.0 - 9.0 * B - 6.0 * C) * x * x * x + (-18.0 + 12.0 * B + 6.0 * C) * x * x + (6.0 - 2.0 * B)) / 6.0;
  if (x < 2.0) return ((-B - 6.0 * C) * x * x * x + (6.0 * B + 30.0 * C) * x * x + (-12.0 * B - 48.0 * C) * x + (8.0 * B + 24.0 * C)) / 6.0;
  return 0.0;
}`;

/** Horizontal half: FRAME (chain output) to (display width x chain height). Rows are not flipped. */
const downHFrag = () => `#version 300 es
precision highp float;
out vec4 fragColor;
uniform sampler2D FRAME_raw;
uniform vec2 FRAME_size;
uniform float u_ratio; // source pixels per output pixel, > 1
${cubicGlsl()}
void main() {
  float cx = gl_FragCoord.x * u_ratio; // centre of this output pixel, in source pixels
  int lo = int(floor(cx - 2.0 * u_ratio));
  int hi = int(ceil(cx + 2.0 * u_ratio));
  int y = int(gl_FragCoord.y);
  int maxX = int(FRAME_size.x) - 1;
  vec4 sum = vec4(0.0);
  float wsum = 0.0;
  vec4 mn = vec4(1e9), mx = vec4(-1e9); // range of the pixels under the kernel's positive core
  for (int i = lo; i <= hi; i++) {
    float t = (float(i) + 0.5 - cx) / u_ratio;
    vec4 p = texelFetch(FRAME_raw, ivec2(clamp(i, 0, maxX), y), 0);
    float w = cubic(t);
    sum += w * p;
    wsum += w;
    if (abs(t) < 1.0) { mn = min(mn, p); mx = max(mx, p); }
  }
  vec4 r = sum / wsum;
  fragColor = mix(r, clamp(r, mn, mx), AR);
}`;

const presentFrag = () => `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;
uniform sampler2D FRAME_raw;
uniform vec2 FRAME_size;
uniform bool u_color;
uniform bool u_down; // FRAME is downHFrag's output: finish the downscale vertically
uniform float u_dstH; // canvas height, for u_down
uniform float u_bri, u_con, u_sat, u_invGamma, u_vib, u_warm, u_mag, u_grainSd, u_seed;
uniform vec2 u_hue; // cos, sin
uniform vec4 u_tone; // blacks, shadows, highlights, whites; -1..1
uniform bool u_dither; // dither even without colors: the HDR presenter (hdr.ts) expands this 8-bit picture
${HASH_GLSL}
float tone(float y) {
  float iy = 1.0 - y;
  return y + 0.15 * (u_tone.x * iy * iy * iy + u_tone.w * y * y * y)
    + 0.945 * (u_tone.y * y * iy * iy + u_tone.z * y * y * iy); // 0.14 * 27 / 4
}
${cubicGlsl()}
vec3 downV() {
  float ratio = FRAME_size.y / u_dstH;
  float cy = (u_dstH - gl_FragCoord.y) * ratio; // textures are stored top row first
  int lo = int(floor(cy - 2.0 * ratio));
  int hi = int(ceil(cy + 2.0 * ratio));
  int x = int(gl_FragCoord.x);
  int maxY = int(FRAME_size.y) - 1;
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  vec3 mn = vec3(1e9), mx = vec3(-1e9);
  for (int i = lo; i <= hi; i++) {
    float t = (float(i) + 0.5 - cy) / ratio;
    vec3 p = texelFetch(FRAME_raw, ivec2(x, clamp(i, 0, maxY)), 0).rgb;
    float w = cubic(t);
    sum += w * p;
    wsum += w;
    if (abs(t) < 1.0) { mn = min(mn, p); mx = max(mx, p); }
  }
  vec3 r = sum / wsum;
  return clamp(mix(r, clamp(r, mn, mx), AR), 0.0, 1.0);
}
void main() {
  vec3 c = u_down ? downV() : texture(FRAME_raw, vec2(v_uv.x, 1.0 - v_uv.y)).rgb;
  if (u_color) {
    c += vec3(u_warm + 0.5 * u_mag, -u_mag, -u_warm + 0.5 * u_mag);
    float y = clamp(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    float u = (c.b - y) / 1.8556;
    float v = (c.r - y) / 1.5748;
    float Y = pow(clamp(u_con * (tone(y) - 0.5) + 0.5 + (u_bri - 1.0), 0.0, 1.0), u_invGamma);
    float s = u_sat * (1.0 + u_vib * max(0.0, 1.0 - length(vec2(u, v)) * 4.0));
    float U = s * (u * u_hue.x + v * u_hue.y);
    float V = s * (v * u_hue.x - u * u_hue.y);
    if (u_grainSd > 0.0) {
      vec2 p = gl_FragCoord.xy + u_seed;
      Y += (hash12(p) + hash12(p + 17.3) + hash12(p + 41.7) - 1.5) * 2.0 * u_grainSd;
      U += (hash12(p + 5.1) - 0.5) * u_grainSd;
      V += (hash12(p + 9.7) - 0.5) * u_grainSd;
    }
    c = vec3(Y + 1.5748 * V, Y - 0.1873 * U - 0.4681 * V, Y + 1.8556 * U);
  }
  // Dither to 8 bits: without it the smooth in-between shades deband makes (and the colors'
  // own gradients) are rounded back into bands on the 8-bit canvas, as mpv also dithers.
  if (u_color || u_dither) c += (hash12(gl_FragCoord.xy + u_seed * 0.37) - 0.5) / 255.0;
  fragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

/** Deband (mpv's algorithm): iterations, and the ring radius per iteration in source pixels. */
const DEBAND_ITERATIONS = 2;
const DEBAND_RANGE = 20;

/*
 * Deband, the first pass on the source frame (before Anime4K, as mpv does it). Each iteration
 * averages four pixels on a ring around this one (radius grows each iteration, direction from a
 * per-pixel hash) and takes that average where it is within the threshold, i.e. in flat areas
 * where bands are; edges stay. u_threshold is mpv's deband-threshold, our "deband" value.
 * u_floor is HDR's (HDR_DEBAND), only on the bright tones HDR expands: shadows and midtones keep
 * their fine detail, as they keep their level.
 * The hash is per pixel, not per frame, so a still frame stays still (frame reuse relies on it).
 */
const DEBAND_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;
uniform sampler2D SRC_raw;
uniform vec2 SRC_size;
uniform float u_threshold;
uniform float u_floor;
${HASH_GLSL}
void main() {
  vec4 c = texture(SRC_raw, v_uv);
  vec2 px = v_uv * SRC_size;
  // Where hdr.ts expansionGain starts to brighten (encoded luma 0.45 is about 17% light).
  float th = max(u_threshold, u_floor * smoothstep(0.45, 0.7, dot(c.rgb, vec3(0.2126, 0.7152, 0.0722))));
  for (int i = 1; i <= ${DEBAND_ITERATIONS}; i++) {
    float fi = float(i);
    float dist = hash12(px + fi * 7.13) * ${DEBAND_RANGE}.0 * fi;
    float dir = hash12(px + fi * 3.71) * 6.2831853;
    vec2 o = dist * vec2(cos(dir), sin(dir)) / SRC_size;
    vec4 avg = 0.25 * (texture(SRC_raw, v_uv + o) + texture(SRC_raw, v_uv - o)
      + texture(SRC_raw, v_uv + vec2(o.x, -o.y)) + texture(SRC_raw, v_uv + vec2(-o.x, o.y)));
    vec4 keep = step(vec4(th / (fi * 16384.0)), abs(c - avg)); // 1: differs too much, keep the pixel
    c = mix(avg, c, keep);
  }
  fragColor = vec4(c.rgb, 1.0);
}`;

/** Deband strength used while measuring a chain's reach: the widest a deband pass ever spreads. */
const DEBAND_MEASURE = 100;
/**
 * The least deband while HDR expands the picture (mpv's default deband-threshold), on the bright
 * tones only (DEBAND_FRAG u_floor). Brightening a gradient two to four times makes the 8-bit steps
 * in it that much taller, so skies band; Headroom HDR debands before expanding for the same reason.
 * Shadows are not brightened, so they are left sharp (RTX HDR's deband is said to flatten them).
 * The color tab's deband, when higher, wins.
 */
export const HDR_DEBAND = 48;
/** What the presenter draws with no HDR set: the picture exactly as WebGL drew it (sRGB, no expansion). */
const HDR_NONE: HdrValues = { ...NEUTRAL_HDR, hdrGamma: 0 };

const VERT = `#version 300 es
out vec2 v_uv;
void main() {
  // Fullscreen triangle. uv.y = 0 is texel row 0 for every texture, so a pass that
  // samples at uv and writes at uv keeps all textures aligned (no per-pass flip).
  vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0);
  gl_Position = vec4(p, 0.0, 1.0);
  v_uv = p * 0.5 + 0.5;
}`;

/** Compile+link without checking status; errors are collected later in `finishPrograms`. */
function startProgram(gl: WebGL2RenderingContext, vs: WebGLShader, fsSrc: string): { prog: WebGLProgram; fs: WebGLShader } {
  const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
  gl.shaderSource(fs, fsSrc);
  gl.compileShader(fs);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  return { prog, fs };
}

/** Wait for all programs to finish compiling (KHR_parallel_shader_compile) then verify. */
async function finishPrograms(
  gl: WebGL2RenderingContext,
  items: { prog: WebGLProgram; fs: WebGLShader; label: string }[],
  aborted: () => boolean,
): Promise<void> {
  const ext = gl.getExtension('KHR_parallel_shader_compile');
  if (ext) {
    let pending = items.slice();
    while (pending.length && !aborted()) {
      // A lost context never reports completion, so this would otherwise poll forever.
      if (gl.isContextLost()) throw new Error('The GPU connection was lost while compiling shaders.');
      pending = pending.filter((it) => !gl.getProgramParameter(it.prog, ext.COMPLETION_STATUS_KHR));
      if (pending.length) await new Promise((r) => { setTimeout(r, 16); });
    }
  }
  for (const it of items) {
    if (!gl.getProgramParameter(it.prog, gl.LINK_STATUS)) {
      const log = gl.getShaderParameter(it.fs, gl.COMPILE_STATUS)
        ? gl.getProgramInfoLog(it.prog)
        : gl.getShaderInfoLog(it.fs);
      throw new Error(`Shader failed (${it.label}): ${log}`);
    }
    gl.deleteShader(it.fs);
  }
}

interface Tex { tex: WebGLTexture; w: number; h: number; }

/** A texture a pass samples: `${name}_raw` is its sampler in the shader, `${name}_size` its size. */
interface PassInput { name: string; tex: Tex; }

interface CompiledPass {
  desc: string;
  program: WebGLProgram;
  inputs: (PassInput & { loc: WebGLUniformLocation | null; sizeLoc: WebGLUniformLocation | null })[];
  outputs: Tex[]; // empty: the canvas; several: a fused pass (same size)
  final: boolean; // writes the texture the canvas is drawn from
  fbo: WebGLFramebuffer | null;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string, label: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile failed (${label}): ${log}`);
  }
  return sh;
}

let frameReuse = true;

let antialiasOn = true;
/** Tests only: turn the shrink to the shown size (setDisplaySize) off for every renderer, whatever the setting. */
export function setAntialias(on: boolean): void { antialiasOn = on; }
/** Redraw only what changed since the last frame (gpu-reuse.ts); off only to compare (tests). */
export function setFrameReuse(on: boolean): void { frameReuse = on; }

let passFusion = true;
/** Run passes that read the same inputs as one draw with several outputs (fusePasses); off only to compare (tests). */
export function setPassFusion(on: boolean): void { passFusion = on; }

/**
 * colorOnly: no Anime4K; the frame at its own size with only the color controls (a video that is
 *   not upscaled while "also use colors when not upscaled" is on).
 * deband: include the deband pass; its strength comes from setColor (0 changes nothing), and
 *   HDR_DEBAND on the bright tones while setHdr expands the picture.
 * hdr: draw through the HDR presenter (hdr.ts) when this browser and display can show it; else
 *   as usual (stats().hdr says which). The expansion comes from setHdr.
 */
export interface RendererOptions { colorOnly?: boolean; deband?: boolean; hdr?: boolean }

export async function createAnime4kRenderer(
  video: RenderSource,
  canvas: HTMLCanvasElement,
  settings: Settings,
  onError: (msg: string) => void,
  wantScale = 2,
  opts: RendererOptions = {},
): Promise<Anime4kRenderer> {
  const { w, h } = video instanceof ImageBitmap ? { w: video.width, h: video.height } : uploadSize(video);
  if (!w || !h) throw new Error('Waiting for video dimensions.');
  // HDR: WebGPU takes the page's canvas and WebGL draws into one of its own, unseen (hdr.ts).
  let presenter: HdrPresenter | null = null;
  if (opts.hdr) {
    try { presenter = await createHdrPresenter(canvas, onError); } catch { presenter = null; }
  }
  const glCanvas = presenter ? document.createElement('canvas') : canvas;
  try {
    return await buildRenderer(video, glCanvas, settings, onError, opts.colorOnly ? 1 : wantScale, w, h, opts, presenter, canvas);
  } catch (e) {
    // A build that fails after creating its context must give it back: pages get ~16 contexts,
    // and a leaked one evicts the oldest, which may be another video's working renderer.
    glCanvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
    presenter?.destroy();
    throw e;
  }
}

async function buildRenderer(
  video: RenderSource,
  canvas: HTMLCanvasElement,
  settings: Settings,
  onError: (msg: string) => void,
  wantScale: number,
  w: number,
  h: number,
  opts: RendererOptions,
  presenter: HdrPresenter | null,
  out: HTMLCanvasElement, // the canvas on the page: `canvas` itself, or the presenter's (HDR)
): Promise<Anime4kRenderer> {
  // ImageBitmap, not instanceof HTMLVideoElement: a video from another realm (iframe) is still a video.
  const isVideo = !(video instanceof ImageBitmap);

  const gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false,
    premultipliedAlpha: false, preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 is unavailable in this browser.');
  const floatRead = !!gl.getExtension('EXT_color_buffer_float'); // half-float textures can be read back as floats
  if (!floatRead && !gl.getExtension('EXT_color_buffer_half_float')) {
    throw new Error('This GPU cannot render to half-float textures.');
  }
  gl.getExtension('OES_texture_float_linear');

  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const colorOnly = !!opts.colorOnly;
  const minScale = colorOnly ? 1 : 2;
  if (w * minScale > maxTex || h * minScale > maxTex) throw new Error("The upscaled video exceeds this GPU's texture limit.");
  // Beyond 2x is optional: halve the scale until the output fits the GPU's texture limit.
  let scale = wantScale;
  let passes = colorOnly ? [] : orderedPasses(settings, scale);
  const wantReuse = isVideo && frameReuse;
  const tooBig = () => w * scale > maxTex || h * scale > maxTex;
  while (!colorOnly && scale > 2 && tooBig()) { scale /= 2; passes = orderedPasses(settings, scale); }

  canvas.width = w * scale;
  canvas.height = h * scale;

  let destroyed = false;
  const onLost = (e: Event) => {
    e.preventDefault();
    if (!destroyed) onError('The GPU connection was lost. Turn Anime4K off and on to retry.');
  };
  canvas.addEventListener('webglcontextlost', onLost);

  // --- textures -------------------------------------------------------------
  const allTex: Tex[] = [];
  let textureBytes = 0;
  function makeTex(tw: number, th: number, half: boolean): Tex {
    const tex = gl!.createTexture()!;
    gl!.bindTexture(gl!.TEXTURE_2D, tex);
    if (half) gl!.texStorage2D(gl!.TEXTURE_2D, 1, gl!.RGBA16F, tw, th);
    else gl!.texStorage2D(gl!.TEXTURE_2D, 1, gl!.RGBA8, tw, th);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    const t = { tex, w: tw, h: th };
    allTex.push(t);
    textureBytes += tw * th * (half ? 8 : 4);
    return t;
  }

  // Video frame texture (RGBA8; the video itself is 8-bit).
  const videoTex = makeTex(w, h, false);
  // Frame reuse (video only): the previous frame is kept to find what changed.
  const reuse = wantReuse ? createFrameReuse(gl, w, h) : null;
  const prevTex = reuse ? makeTex(w, h, false) : null;

  // --- build pass list ------------------------------------------------------
  // Pass outputs share textures once nothing reads them any more (see poolTextures): a long
  // chain needs a handful of textures per size instead of one per pass.
  const plan = planChain(passFusion ? fusePasses(passes) : passes, w, h, scale);
  const { slotOf, slots } = poolTextures(plan, !!reuse);
  // With deband, the chain reads the debanded frame in place of the video frame (texture 0).
  const debandTex = opts.deband ? makeTex(w, h, true) : null;
  const slotTex = slots.map((s, i) => (i === 0 ? debandTex ?? videoTex : makeTex(s.w, s.h, true)));
  const texOf = (id: number) => slotTex[slotOf[id]];

  const compiled: CompiledPass[] = [];
  const vs = compile(gl, gl.VERTEX_SHADER, VERT, 'vertex');
  const pendingPrograms: { prog: WebGLProgram; fs: WebGLShader; label: string }[] = [];

  function addPass(desc: string, src: string, inputs: PassInput[], outs: Tex[]): CompiledPass {
    const { prog, fs } = startProgram(gl!, vs, src);
    pendingPrograms.push({ prog, fs, label: desc });
    let fbo: WebGLFramebuffer | null = null;
    if (outs.length) {
      const stencil = reuse?.stencilFor(outs[0].w, outs[0].h);
      fbo = gl!.createFramebuffer()!;
      gl!.bindFramebuffer(gl!.FRAMEBUFFER, fbo);
      outs.forEach((o, k) => gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0 + k, gl!.TEXTURE_2D, o.tex, 0));
      // Draw buffers are framebuffer state: set once here, kept for every later bind.
      if (outs.length > 1) gl!.drawBuffers(outs.map((_, k) => gl!.COLOR_ATTACHMENT0 + k));
      if (stencil) gl!.framebufferRenderbuffer(gl!.FRAMEBUFFER, gl!.STENCIL_ATTACHMENT, gl!.RENDERBUFFER, stencil);
      if (gl!.checkFramebufferStatus(gl!.FRAMEBUFFER) !== gl!.FRAMEBUFFER_COMPLETE) {
        throw new Error('This GPU cannot render to half-float textures.');
      }
    }
    // Uniform locations are resolved after linking completes (see below).
    const c: CompiledPass = {
      desc, program: prog, outputs: outs, fbo, final: false,
      inputs: inputs.map((i) => ({ ...i, loc: null, sizeLoc: null })),
    };
    compiled.push(c);
    return c;
  }

  const debandPass = debandTex ? addPass('deband', DEBAND_FRAG, [{ name: 'SRC', tex: videoTex }], [debandTex]) : null;
  for (const s of plan.steps) {
    const inputs = s.inputs.map((inp): PassInput => ({ name: inp.name, tex: texOf(inp.ref) }));
    addPass(s.pass.desc, buildFragmentSource(s.pass, HOOK), inputs, s.outs.map(texOf)).final = s.outs.includes(plan.final);
  }

  const finalSize = plan.sizes[plan.final];
  if (finalSize.w !== w * scale || finalSize.h !== h * scale) {
    // Can happen if an x2 WHEN condition failed; keep canvas in sync anyway.
    canvas.width = finalSize.w;
    canvas.height = finalSize.h;
  }
  // Browsers cap the canvas's drawing buffer by area, below the texture limit, and shrink it
  // without an error (Chromium halves 15360x8640, a 1080p video at 8x). Drawing the full output
  // into the smaller buffer would show only its corner, zoomed in. The chain keeps its full size
  // in textures; the canvas takes the buffer's real size and the present pass scales down into it.
  // Both sizes are read first: setting canvas.width reallocates the buffer and changes the height.
  const { drawingBufferWidth: bufW, drawingBufferHeight: bufH } = gl;
  if (bufW < canvas.width || bufH < canvas.height) {
    canvas.width = bufW;
    canvas.height = bufH;
  }
  syncOut();
  const presentPass = addPass('present', presentFrag(), [{ name: 'FRAME', tex: texOf(plan.final) }], []);
  const downH = startProgram(gl, vs, downHFrag());
  pendingPrograms.push({ ...downH, label: 'downscale' });

  await finishPrograms(gl, pendingPrograms, () => destroyed);
  gl.deleteShader(vs);
  if (destroyed) throw new DOMException('Canceled', 'AbortError');
  for (const c of compiled) {
    for (const inp of c.inputs) {
      inp.loc = gl.getUniformLocation(c.program, `${inp.name}_raw`);
      inp.sizeLoc = gl.getUniformLocation(c.program, `${inp.name}_size`);
    }
  }
  const uni = (c: CompiledPass, name: string) => gl!.getUniformLocation(c.program, name);
  const presentU = {
    color: uni(presentPass, 'u_color'), bri: uni(presentPass, 'u_bri'), con: uni(presentPass, 'u_con'),
    sat: uni(presentPass, 'u_sat'), invGamma: uni(presentPass, 'u_invGamma'), vib: uni(presentPass, 'u_vib'),
    warm: uni(presentPass, 'u_warm'), mag: uni(presentPass, 'u_mag'), grainSd: uni(presentPass, 'u_grainSd'),
    seed: uni(presentPass, 'u_seed'), hue: uni(presentPass, 'u_hue'), tone: uni(presentPass, 'u_tone'),
    dither: uni(presentPass, 'u_dither'),
    down: uni(presentPass, 'u_down'), dstH: uni(presentPass, 'u_dstH'),
  };
  const downU = {
    frame: gl.getUniformLocation(downH.prog, 'FRAME_raw'),
    size: gl.getUniformLocation(downH.prog, 'FRAME_size'),
    ratio: gl.getUniformLocation(downH.prog, 'u_ratio'),
  };
  const debandU = debandPass ? uni(debandPass, 'u_threshold') : null;
  const debandFloorU = debandPass ? uni(debandPass, 'u_floor') : null;
  let color: ColorValues | null = null;
  let debandStrength = 0; // the color tab's deband
  let debandFloor = 0; // HDR_DEBAND while HDR expands (bright tones only), else 0

  /** Sets a pass's own uniforms (the generic loop only binds textures and sizes). */
  function passUniforms(c: CompiledPass) {
    if (c === debandPass) { gl!.uniform1f(debandU, debandStrength); gl!.uniform1f(debandFloorU, debandFloor); }
    if (c !== presentPass) return;
    gl!.uniform1i(presentU.down, down ? 1 : 0);
    gl!.uniform1f(presentU.dstH, canvas.height);
    gl!.uniform1i(presentU.color, color ? 1 : 0);
    gl!.uniform1i(presentU.dither, presenter ? 1 : 0);
    gl!.uniform1f(presentU.seed, Math.random() * 1000);
    if (!color) return;
    const hue = (color.hue * Math.PI) / 180;
    gl!.uniform1f(presentU.bri, color.brightness);
    gl!.uniform1f(presentU.con, color.contrast);
    gl!.uniform1f(presentU.sat, color.saturation);
    gl!.uniform1f(presentU.invGamma, 1 / color.gamma);
    gl!.uniform1f(presentU.vib, color.vibrance - 1);
    gl!.uniform1f(presentU.warm, color.temperature / 1000); // +100: red +0.1, blue -0.1
    gl!.uniform1f(presentU.mag, color.tint / 1250); // +100: green -0.08, red and blue +0.04
    gl!.uniform1f(presentU.grainSd, Math.sqrt(color.grain) / 255); // VLC's variance is in 8-bit code values squared
    gl!.uniform2f(presentU.hue, Math.cos(hue), Math.sin(hue));
    gl!.uniform4f(presentU.tone, color.blacks / 100, color.shadows / 100, color.highlights / 100, color.whites / 100);
  }

  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);

  const texUnitsAvail = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number;
  for (const c of compiled) {
    // Only samplers the shader actually reads take a texture unit (the hooked texture is always
    // declared but often unused).
    c.inputs = c.inputs.filter((inp) => inp.loc || inp.sizeLoc);
    const units = c.inputs.filter((inp) => inp.loc).length;
    if (units > texUnitsAvail) throw new Error(`Pass "${c.desc}" needs ${units} textures; GPU allows ${texUnitsAvail}.`);
  }

  // --- anti-aliased downscale to the shown size (setDisplaySize) ---------------------------
  const antialias = antialiasOn && settings.antialias !== false;
  const finalTex = texOf(plan.final);
  let drawn = false; // finalTex holds a frame: a resize can present it again (setDisplaySize)
  const presentInput = presentPass.inputs.find((inp) => inp.name === 'FRAME')!;
  /** The horizontal half's output (display width x chain height); null = present samples the chain output directly. */
  let down: { tex: Tex; fbo: WebGLFramebuffer } | null = null;

  function freeDown() {
    if (!down) return;
    gl!.deleteFramebuffer(down.fbo);
    gl!.deleteTexture(down.tex.tex);
    textureBytes -= down.tex.w * down.tex.h * 8;
    down = null;
  }

  /**
   * The size the video is shown at, in device pixels. With anti-aliasing on, the canvas takes
   * that size (never more than the chain output) and the chain output is shrunk into it here,
   * instead of by the browser. Shrinking only one way (a capped buffer) keeps the plain path.
   */
  function setDisplaySize(dw: number, dh: number) {
    if (!antialias || destroyed || gl!.isContextLost() || !(dw > 0 && dh > 0)) return;
    const tw = Math.min(finalSize.w, Math.max(1, Math.round(dw))); // a sliver under half a pixel is still 1, never 0
    const th = Math.min(finalSize.h, Math.max(1, Math.round(dh)));
    if (tw === canvas.width && th === canvas.height && (down !== null) === (tw < finalSize.w && th < finalSize.h)) return;
    canvas.width = tw;
    canvas.height = th;
    const { drawingBufferWidth: bw, drawingBufferHeight: bh } = gl!;
    if (bw < canvas.width || bh < canvas.height) { canvas.width = bw; canvas.height = bh; }
    syncOut();
    freeDown();
    if (canvas.width < finalSize.w && canvas.height < finalSize.h) {
      const tex = gl!.createTexture()!;
      gl!.bindTexture(gl!.TEXTURE_2D, tex);
      gl!.texStorage2D(gl!.TEXTURE_2D, 1, gl!.RGBA16F, canvas.width, finalSize.h);
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.NEAREST);
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.NEAREST);
      const fbo = gl!.createFramebuffer()!;
      gl!.bindFramebuffer(gl!.FRAMEBUFFER, fbo);
      gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, tex, 0);
      down = { tex: { tex, w: canvas.width, h: finalSize.h }, fbo };
      textureBytes += canvas.width * finalSize.h * 8;
    }
    presentInput.tex = down ? down.tex : finalTex;
    // Sizing the canvas cleared it (opaque black), and a paused video sends no frame to redraw it:
    // present the last chain output again at the new size. The chain itself is not run.
    if (drawn) presentAgain();
  }

  /** Shrink (if any) and present the last chain output again, from finalTex. */
  function presentAgain() {
    gl!.disable(gl!.STENCIL_TEST);
    if (down) drawDown();
    drawPass(presentPass, false);
    presenter?.present(canvas);
    gl!.flush();
  }

  /** The horizontal half of the downscale, always in full (the present pass is too). */
  function drawDown() {
    const d = down!;
    gl!.disable(gl!.STENCIL_TEST);
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, d.fbo);
    gl!.viewport(0, 0, d.tex.w, d.tex.h);
    gl!.useProgram(downH.prog);
    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, finalTex.tex);
    gl!.uniform1i(downU.frame, 0);
    gl!.uniform2f(downU.size, finalTex.w, finalTex.h);
    gl!.uniform1f(downU.ratio, finalTex.w / d.tex.w);
    gl!.drawArrays(gl!.TRIANGLES, 0, 3);
  }

  /** Runs every pass; `partial`: only where the stencil buffers are marked (see gpu-reuse.ts). */
  function drawPasses(partial: boolean) {
    if (partial) gl!.enable(gl!.STENCIL_TEST); else gl!.disable(gl!.STENCIL_TEST);
    for (const c of compiled) {
      if (c === presentPass && down) drawDown();
      drawPass(c, partial);
    }
  }

  /** One pass into its framebuffer (or the canvas); `partial`: stencil-limited, as in drawPasses. */
  function drawPass(c: CompiledPass, partial: boolean) {
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, c.fbo);
    const out = c.outputs[0];
    gl!.viewport(0, 0, out ? out.w : canvas.width, out ? out.h : canvas.height);
    gl!.useProgram(c.program);
    if (partial) {
      // The canvas is always drawn in full; it has no stencil buffer.
      if (!c.fbo) gl!.disable(gl!.STENCIL_TEST);
      else if (c.final) gl!.stencilFunc(gl!.EQUAL, REDRAW, 0xff);
      else gl!.stencilFunc(gl!.NOTEQUAL, 0, 0xff);
    }
    let unit = 0;
    c.inputs.forEach((inp) => {
      if (inp.loc) {
        gl!.activeTexture(gl!.TEXTURE0 + unit);
        gl!.bindTexture(gl!.TEXTURE_2D, inp.tex.tex);
        gl!.uniform1i(inp.loc, unit);
        unit += 1;
      }
      if (inp.sizeLoc) gl!.uniform2f(inp.sizeLoc, inp.tex.w, inp.tex.h);
    });
    passUniforms(c);
    gl!.drawArrays(gl!.TRIANGLES, 0, 3);
  }

  /**
   * The chain's reach, measured on this very chain and size: draw a noise image, change a 2x2
   * block at its centre, and see how far the final texture differs. It is read as floats, so
   * any influence counts, however small. Null (no frame reuse) when the change spreads past
   * the window read back, e.g. a pass that uses whole-picture statistics.
   */
  function measureReach(): number | null {
    const last = compiled.find((c) => c.final);
    const sx = finalSize.w / w;
    const half = Math.min(REACH_WINDOW, Math.floor(Math.min(w, h) / 2) - 1);
    if (!last || !floatRead || half < 8 || !Number.isInteger(sx) || finalSize.h !== h * sx) return null;
    const side = 2 * half * sx;
    const px = new Uint8Array(w * h * 4);
    const shots = [new Float32Array(side * side * 4), new Float32Array(side * side * 4)];
    const draw = (into: Float32Array) => {
      gl!.activeTexture(gl!.TEXTURE0);
      gl!.bindTexture(gl!.TEXTURE_2D, videoTex.tex);
      gl!.texSubImage2D(gl!.TEXTURE_2D, 0, 0, 0, w, h, gl!.RGBA, gl!.UNSIGNED_BYTE, px);
      drawPasses(false);
      gl!.bindFramebuffer(gl!.FRAMEBUFFER, last.fbo);
      gl!.readPixels(finalSize.w / 2 - half * sx, finalSize.h / 2 - half * sx, side, side, gl!.RGBA, gl!.FLOAT, into);
    };
    let worst = 0;
    // Harsh and mild noise: the first drives data-dependent shaders hard, the second avoids
    // clipping that could hide a difference.
    for (const contrast of [255, 96]) {
      for (let i = 0; i < px.length; i++) px[i] = i % 4 === 3 ? 255 : 128 + (Math.random() - 0.5) * contrast;
      draw(shots[0]);
      const cx = Math.floor(w / 2);
      const cy = Math.floor(h / 2);
      for (const [x, y] of [[cx - 1, cy - 1], [cx, cy - 1], [cx - 1, cy], [cx, cy]]) {
        for (let k = 0; k < 3; k++) px[(y * w + x) * 4 + k] = 255 - px[(y * w + x) * 4 + k];
      }
      draw(shots[1]);
      const r = differenceRadius(shots[0], shots[1], side);
      if (r === null || r === 0) return null;
      worst = Math.max(worst, r / sx);
    }
    return Math.ceil(worst * REACH_MARGIN) + 2;
  }
  let reach: number | null = null; // source pixels; null = draw every frame in full
  let prevValid = false; // prevTex holds the frame the final texture was drawn from
  if (reuse?.usable) {
    const key = `${chainKey(settings)}|${debandPass ? 'deband' : ''}|${w}x${h}|${finalSize.w}`;
    if (!reachCache.has(key)) {
      // Measured with deband at full strength (its reach is also floored below).
      debandStrength = DEBAND_MEASURE;
      try { reachCache.set(key, measureReach()); } catch { reachCache.set(key, null); }
      debandStrength = 0;
    }
    reach = reachCache.get(key) ?? null;
    // The noise image cannot show deband's reach (noise is never "flat", so deband keeps it), but
    // on real gradients a change spreads as far as deband's outer ring: never less than that.
    if (debandPass && reach !== null) reach = Math.max(reach, DEBAND_ITERATIONS * DEBAND_RANGE + 2);
  }

  // --- GPU timing -------------------------------------------------------------
  const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
    TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number;
    beginQueryEXT?: unknown;
  } | null;
  const pendingQueries: WebGLQuery[] = [];
  let lastGpuMs: number | null = null;
  const recent: { t: number; ms: number }[] = []; // completed GPU timings
  let lastCpuMs = 0;
  const frameTimes: number[] = [];
  let lastHealthCheck = -Infinity;
  let lastFence: WebGLSync | null = null; // signalled when the GPU has finished the last frame
  // Without timer queries (Firefox): time from submitting a frame until the GPU finished it,
  // polled on a 0 ms timer (a few ms of resolution), for every FENCE_TIME_EVERY-th frame.
  const busyRecent: { t: number; ms: number }[] = [];
  let framesSubmitted = 0;

  function timeWithFence(start: number) {
    const fence = gl!.fenceSync(gl!.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) return;
    const poll = () => {
      if (destroyed || gl!.isContextLost()) return;
      const now = performance.now();
      if (gl!.getSyncParameter(fence, gl!.SYNC_STATUS) === gl!.SIGNALED) busyRecent.push({ t: now, ms: now - start });
      else if (now - start < FENCE_GIVE_UP_MS) { setTimeout(poll, 0); return; }
      gl!.deleteSync(fence);
    };
    setTimeout(poll, 0);
  }

  function busy(): boolean {
    if (!lastFence || destroyed || gl!.isContextLost()) return false;
    if (gl!.getSyncParameter(lastFence, gl!.SYNC_STATUS) !== gl!.SIGNALED) return true;
    gl!.deleteSync(lastFence);
    lastFence = null;
    return false;
  }

  function pollQueries() {
    if (!timerExt) return;
    while (pendingQueries.length) {
      const q = pendingQueries[0];
      const available = gl!.getQueryParameter(q, gl!.QUERY_RESULT_AVAILABLE) as boolean;
      if (!available) break;
      const disjoint = gl!.getParameter(timerExt.GPU_DISJOINT_EXT) as boolean;
      if (!disjoint) {
        lastGpuMs = (gl!.getQueryParameter(q, gl!.QUERY_RESULT) as number) / 1e6;
        recent.push({ t: performance.now(), ms: lastGpuMs });
      }
      gl!.deleteQuery(q);
      pendingQueries.shift();
    }
  }

  function stats(): RenderStats {
    pollQueries();
    const now = performance.now();
    while (frameTimes.length && now - frameTimes[0] > 2000) frameTimes.shift();
    // The last 2 s, but never fewer than the graphs' bar count: a frame without a timing (the
    // timer drops one when the GPU clock changes, or it is still pending) would leave the graph
    // short on the left. At 24 fps 2 s is exactly that many frames, so one missing frame shows.
    while (recent.length > KEEP_SAMPLES && now - recent[0].t > 2000) recent.shift();
    while (busyRecent.length > KEEP_SAMPLES && now - busyRecent[0].t > 2000) busyRecent.shift();
    return {
      gpuMs: lastGpuMs,
      samples: recent.map((r) => r.ms),
      busySamples: busyRecent.map((r) => r.ms),
      cpuMs: lastCpuMs,
      fps: frameTimes.length / 2,
      passes: compiled.length,
      textureBytes,
      outputWidth: finalSize.w, // the chain's output, also when the canvas shows it scaled down
      outputHeight: finalSize.h,
      timerSupported: !!timerExt,
      reach,
      hdr: !!presenter,
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const q of pendingQueries) gl!.deleteQuery(q);
    pendingQueries.length = 0;
    if (lastFence) gl!.deleteSync(lastFence);
    reuse?.destroy();
    canvas.removeEventListener('webglcontextlost', onLost);
    for (const c of compiled) { gl!.deleteProgram(c.program); if (c.fbo) gl!.deleteFramebuffer(c.fbo); }
    freeDown();
    gl!.deleteProgram(downH.prog);
    for (const t of allTex) gl!.deleteTexture(t.tex);
    gl!.deleteVertexArray(vao);
    const lose = gl!.getExtension('WEBGL_lose_context');
    lose?.loseContext();
    presenter?.destroy();
  }

  function render(frame?: RenderSource) {
    if (destroyed || gl!.isContextLost()) return;
    const t0 = performance.now();
    pollQueries();
    let query: WebGLQuery | null = null;
    if (timerExt && pendingQueries.length < 4) {
      query = gl!.createQuery();
      if (query) gl!.beginQuery(timerExt.TIME_ELAPSED_EXT, query);
    }
    // Upload current frame. Throws SecurityError for CORS-tainted video.
    // WebGL reports a bad upload only through getError, so a size mismatch would otherwise
    // leave a stale or black canvas while the status says Active. Check on the first frame
    // and then periodically; getError stalls the pipeline, so not every frame.
    const check = t0 - lastHealthCheck >= HEALTH_CHECK_MS;
    if (check) {
      lastHealthCheck = t0;
      while (gl!.getError() !== gl!.NO_ERROR) { /* drain older errors so only the upload is judged */ }
    }
    // With frame reuse the last frame's texture becomes "previous" and the other one is refilled.
    const canReuse = !!reuse && reach !== null && prevValid && !frame;
    prevValid = false;
    if (prevTex) [videoTex.tex, prevTex.tex] = [prevTex.tex, videoTex.tex];
    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, videoTex.tex);
    gl!.texSubImage2D(gl!.TEXTURE_2D, 0, 0, 0, w, h, gl!.RGBA, gl!.UNSIGNED_BYTE, frame ?? video);
    if (check) {
      const size = isVideo ? decodedSize(video as HTMLVideoElement) : null; // null = unreadable right now; don't treat as a change
      const err = gl!.getError();
      let problem: Error | null = null;
      if (size && (size.w !== w || size.h !== h)) problem = new SourceSizeChanged();
      else if (err !== gl!.NO_ERROR) problem = new Error(`The GPU rejected this video frame (WebGL error 0x${err.toString(16)}).`);
      if (problem) {
        if (query) { gl!.endQuery(timerExt!.TIME_ELAPSED_EXT); gl!.deleteQuery(query); }
        throw problem;
      }
    }

    drawPasses(canReuse && reuse!.mark(videoTex.tex, prevTex!.tex, reach!));
    presenter?.present(canvas); // same task as the draw: the drawing buffer is still there
    drawn = true;
    prevValid = !frame;

    if (query) { gl!.endQuery(timerExt!.TIME_ELAPSED_EXT); pendingQueries.push(query); }
    if (lastFence) gl!.deleteSync(lastFence);
    lastFence = gl!.fenceSync(gl!.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!timerExt && ++framesSubmitted % FENCE_TIME_EVERY === 0) timeWithFence(t0);
    gl!.flush();
    lastCpuMs = performance.now() - t0;
    frameTimes.push(t0);
  }

  /**
   * The color controls for the next frames (null: none). A new deband strength changes what
   * every chain pass sees, so the next frame is drawn in full rather than in part.
   */
  function setColor(v: ColorValues | null) {
    color = v;
    const strength = v?.deband ?? 0;
    if (strength !== debandStrength) { debandStrength = strength; prevValid = false; }
  }

  /** Mirrors the WebGL canvas's size onto the page's canvas (HDR: they are two canvases). */
  function syncOut() {
    if (out === canvas || (out.width === canvas.width && out.height === canvas.height)) return;
    out.width = canvas.width;
    out.height = canvas.height;
  }

  function setHdr(v: HdrValues | null) {
    presenter?.set(v ?? HDR_NONE);
    const floor = presenter && v && v.hdrPeak > 1 ? HDR_DEBAND : 0;
    if (floor !== debandFloor) { debandFloor = floor; prevValid = false; }
  }

  presenter?.set(HDR_NONE);
  return { render, busy, destroy, stats, setColor, setDisplaySize, setHdr };
}
