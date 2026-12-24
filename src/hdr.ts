// HDR output: shows the renderer's SDR picture on an HDR display with its highlights expanded
// past SDR white (inverse tone mapping), the effect RTX Video HDR gives a plain <video>.
//
// Why a second API: WebGL has no way to draw brighter than white in any browser (Chrome 156 has
// neither drawingBufferToneMapping nor an HDR color space for WebGL, test/hdr-probe.html), but a
// WebGPU canvas configured as rgba16float with toneMapping 'extended' does: values above 1.0 show
// up to the display's headroom. So the WebGL chain draws into a canvas of its own, unseen, and
// each frame is handed to WebGPU as a VideoFrame (importExternalTexture, ~3 ms at 1080p on Linux;
// copyExternalImageToTexture was ~14 ms) and drawn, expanded, into the canvas on the page.
//
// The expansion is a port of Headroom HDR's hand-written shader (github.com/96dot/SDR-to-HDR-Video,
// shader.js, MIT, Copyright (c) 2026 Jones; see THIRD_PARTY_NOTICES.md). It looks at the whole
// picture, not one pixel at a time, so that it brightens the way real HDR is mastered:
//   - only the top of the range grows: shadows, midtones and skin keep their level;
//   - small, isolated highlights (a glint, a lamp, a sparkle) get the full peak, big bright areas
//     (sky, a white shirt, a page) under half of it, measured on a 4-level pyramid of the frame
//     (480x270 down to 8x5) holding how much of each area is highlight;
//   - bright scenes get less than dark ones, by the frame's average light, eased over ~0.7 s so
//     the picture does not pump, snapping on a scene cut;
//   - big blown-out areas are shaped dimmer at the rim and brighter inside, like a light source;
//   - coloured lights count by their brightest channel (a red glow grows like a white one), skin
//     by plain luminance;
//   - when the display's maximum is known (measured on calibrate.html), highlights ease into it
//     instead of clipping flat;
//   - "hdr colour": vivid colours stretched toward the edge of the wider Display P3 gamut and
//     boosted, skin and greys left alone (Headroom's Wide colour and Colour boost on one slider;
//     its 50% is Headroom's defaults). Off by default: it changes the anime's own colours.
// Left out from Headroom: its sharpening (Anime4K sharpens) and debanding (the WebGL chain has
// mpv's, at least gpu.ts HDR_DEBAND while HDR is on), the trained model (its own README says it
// was not checked on real hardware), split view. Fixed here, open in Headroom's changelog: on a
// frame over 1920x1080 (ours is often upscaled to 4K or 8K) its first analysis pass read a quarter
// of the pixels or fewer, so a small bright thing was counted or missed depending on where it sat;
// a pre-pass now reads every pixel first (up to 8K).
//
// All values are linear light with 1.0 = SDR white, the browser's 1.0 (Windows: "SDR content
// brightness"); the page cannot know the display's real nits. The canvas is Display P3 (as
// Headroom's), so wide colour has somewhere to go; at hdr colour 0 colours land where they were.

import type { HdrValues } from './color';

export interface HdrPresenter {
  /** Draw `src` (the WebGL canvas, just drawn) expanded into the page's canvas. Same size. */
  present(src: HTMLCanvasElement): void;
  set(h: HdrValues): void;
  destroy(): void;
}

/** The analysis pyramid: each level holds, per area, luminance, "is highlight" and "is clipped". */
const LEVELS: readonly [number, number][] = [[480, 270], [120, 68], [30, 17], [8, 5]];
/**
 * A frame bigger than this (4x level 1 each way) first goes through PRE at this size: DOWN1's 16
 * taps cover every pixel of a 4x4 block, no more.
 */
const PRE_SIZE: readonly [number, number] = [LEVELS[0][0] * 4, LEVELS[0][1] * 4];

// Shaders below follow Headroom's shader.js; changes are noted where made.
const COMMON = /* wgsl */ `
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
// One triangle covering the target; uv 0,0 at the top left.
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2f(f32((i & 1u) << 2u) - 1.0, f32((i & 2u) << 1u) - 1.0);
  var o: VOut;
  o.pos = vec4f(p, 0.0, 1.0);
  o.uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return o;
}
fn toLinear(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn luma709(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn maxc(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
// Brightness that drives expansion: luminance mixed with the max channel, so saturated lights
// (neon, fire) count as bright too.
fn drive(lin: vec3f) -> f32 { return mix(luma709(lin), maxc(lin), 0.5); }
// 1 where a pixel has hit (or nearly hit) the top of the SDR range in any channel.
fn clipped(lin: vec3f) -> f32 { return smoothstep(0.85, 0.95, maxc(lin)); }
// Tent weights for the downsampling taps: a small light's measured size stays the same wherever
// it sits on the grid, so its brightness does not pulse as it moves.
const WEIGHTS = array<f32, 4>(1.0, 3.0, 3.0, 1.0);
`;

// Frame -> level 1 (480x270): r = linear luminance, g = highlight mask, b = clipped mask.
// Change: reads the frame straight from the external texture (Headroom copies it first, because
// its main pass reads 9 pixels each; ours reads one).
const DOWN1 = COMMON + /* wgsl */ `
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var src: texture_external;
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let texel = vec2f(1.0 / ${LEVELS[0][0]}.0, 1.0 / ${LEVELS[0][1]}.0);
  var wts = WEIGHTS;
  var acc = vec3f(0.0);
  for (var j = 0; j < 4; j++) {
    for (var i = 0; i < 4; i++) {
      let o = (vec2f(f32(i), f32(j)) - 1.5) * 0.5;
      let c = clamp(textureSampleBaseClampToEdge(src, samp, in.uv + o * texel).rgb, vec3f(0.0), vec3f(1.0));
      let lin = toLinear(c);
      acc += wts[i] * wts[j] * vec3f(luma709(lin), smoothstep(0.45, 0.85, drive(lin)), clipped(lin));
    }
  }
  return vec4f(acc / 64.0, 1.0);
}`;

// Change (Headroom's open issue: "at 4K the first analysis pass reads only a quarter of the
// frame's pixels"): a frame bigger than PRE_SIZE is first reduced to it here, then DOWN makes
// level 1 from it. Each texel reads a fixed 4x4 grid of pixel centres spread over its footprint,
// so every pixel is read up to 4x PRE_SIZE (7680x4320) and each counts equally (at 4K, every
// pixel twice each way). Same three values as DOWN1. A loop of textureLoad over each footprint
// (the first version) lost the GPU now and then on an NVIDIA card in Chrome; this has fixed
// bounds and samples the frame the way DOWN1 does.
const PRE = COMMON + /* wgsl */ `
@group(0) @binding(0) var nearest: sampler;
@group(0) @binding(1) var src: texture_external;
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(src));
  let r = size / vec2f(${PRE_SIZE[0]}.0, ${PRE_SIZE[1]}.0);
  let p = floor(in.pos.xy);
  var acc = vec3f(0.0);
  for (var j = 0; j < 4; j++) {
    for (var i = 0; i < 4; i++) {
      let at = floor(p * r + (vec2f(f32(i), f32(j)) + 0.5) * r * 0.25) + 0.5;
      let lin = toLinear(clamp(textureSampleBaseClampToEdge(src, nearest, at / size).rgb, vec3f(0.0), vec3f(1.0)));
      acc += vec3f(luma709(lin), smoothstep(0.45, 0.85, drive(lin)), clipped(lin));
    }
  }
  return vec4f(acc / 16.0, 1.0);
}`;

// Level n -> level n+1, 4x smaller: each texel averages an 8x8 block with tent weights.
const DOWN = COMMON + /* wgsl */ `
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var src: texture_2d<f32>;
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  var wts = WEIGHTS;
  var acc = vec4f(0.0);
  for (var j = 0; j < 4; j++) {
    for (var i = 0; i < 4; i++) {
      let o = (vec2f(f32(i), f32(j)) - 1.5) * 2.0;
      acc += wts[i] * wts[j] * textureSampleLevel(src, samp, in.uv + o * t, 0.0);
    }
  }
  return acc / 64.0;
}`;

// Whole-frame average light (from level 3), eased over time; a big jump (scene cut) snaps.
const SCENE = COMMON + /* wgsl */ `
struct S { reset: f32, dt: f32, p0: f32, p1: f32 };
@group(0) @binding(0) var l3: texture_2d<f32>;
@group(0) @binding(1) var prev: texture_2d<f32>;
@group(0) @binding(2) var<uniform> s: S;
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let d = vec2i(textureDimensions(l3));
  var sum = vec2f(0.0);
  for (var y = 0; y < d.y; y++) {
    for (var x = 0; x < d.x; x++) { sum += textureLoad(l3, vec2i(x, y), 0).rg; }
  }
  let cur = sum / f32(d.x * d.y);
  let p = textureLoad(prev, vec2i(0, 0), 0).rg;
  let slow = 1.0 - exp(-s.dt / 0.7);
  let cut = 0.6 * smoothstep(0.05, 0.2, abs(cur.r - p.r));
  var a = max(slow, cut);
  if (s.reset > 0.5) { a = 1.0; }
  return vec4f(mix(p, cur, a), 0.0, 1.0);
}`;

// The conversion, per pixel of the output.
const MAIN = COMMON + /* wgsl */ `
struct U {
  peak: f32,      // brightest output, times SDR white
  reach: f32,     // 0..1: how far down the tonal range expansion reaches
  headroom: f32,  // the display's maximum, times SDR white (the peak when not measured)
  soften: f32,    // 0..1: how much big blown-out areas are shaped
  vivid: f32,     // 0..1: how much coloured lights are boosted like white ones
  gamut: f32,     // 0..1: how far vivid colours are stretched toward the P3 edge
  sat: f32,       // colour boost (1 = none)
  gamma: f32,     // how the picture is read as light: 0 = sRGB, else a pure power (color.ts HDR_GAMMAS)
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var src: texture_external;
@group(0) @binding(3) var l1: texture_2d<f32>;
@group(0) @binding(4) var l2: texture_2d<f32>;
@group(0) @binding(5) var l3: texture_2d<f32>;
@group(0) @binding(6) var l4: texture_2d<f32>;
@group(0) @binding(7) var sceneTex: texture_2d<f32>;

// Extended Display P3: the canvas is 'display-p3' rgba16float, with the sRGB transfer curve
// continued above 1.
fn toEncoded(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}
fn lumaP3(c: vec3f) -> f32 { return dot(c, vec3f(0.2290, 0.6917, 0.0793)); }
// Linear Rec.709 -> linear Display P3 (column-major).
const TO_P3 = mat3x3f(
  vec3f(0.8225, 0.0332, 0.0171),
  vec3f(0.1774, 0.9669, 0.0724),
  vec3f(0.0000, 0.0000, 0.9108));

// d: the pixel's brightness for expansion, 0..1; coverage: 0 = isolated highlight, 1 = part of a
// big or dense bright area; scene: the smoothed average luminance of the frame.
fn expansionGain(d: f32, coverage: f32, scene: f32) -> f32 {
  // Leave shadows, midtones and skin alone; only the top of the range expands.
  let x = clamp((d - 0.2) / 0.8, 0.0, 1.0);
  // Dark scenes: let the expansion reach a little further down.
  let reach = clamp(u.reach + 0.15 * (1.0 - smoothstep(0.03, 0.15, scene)), 0.0, 1.0);
  let t = pow(x, mix(4.0, 1.5, reach));
  // Bright scenes get less headroom than dark ones, big bright areas less than small highlights.
  let sceneScale = mix(1.0, 0.6, smoothstep(0.10, 0.45, scene));
  let areaScale = mix(1.0, 0.45 - 0.1 * u.soften, coverage);
  return 1.0 + (u.peak - 1.0) * sceneScale * areaScale * t;
}

// Highlights past the display's maximum ease into it instead of clipping flat. Below the knee
// nothing changes; the curve leaves it at slope 1 and lands on the maximum at the brightest value
// produced: the peak, raised by the colour boost for a saturated colour (the shaping never takes
// a gain past the peak, see fs). Scaling by the max channel keeps the hue.
fn rollOff(c: vec3f) -> vec3f {
  let h = u.headroom;
  let inMax = u.peak * u.sat;
  let knee = 0.75 * h;
  let m = maxc(c);
  if (inMax <= h || m <= knee) { return c; }
  let a = h - knee;
  let b = inMax - knee;
  let t = clamp((m - knee) / b, 0.0, 1.0);
  return c * ((knee + a * (1.0 - pow(1.0 - t, b / a))) / m);
}

// How skin-like a colour is, 0..1 (c gamma-encoded): a narrow band of orange hue, a wide band of
// saturation. Near-pure orange (fire, sunsets) falls outside it.
fn skinMask(c: vec3f) -> f32 {
  let mx = maxc(c);
  let mn = min(c.r, min(c.g, c.b));
  let ch = mx - mn;
  if (ch < 0.001 || c.r < c.g || c.g < c.b) { return 0.0; }
  let hue = 60.0 * (c.g - c.b) / ch;
  let hueW = smoothstep(2.0, 10.0, hue) * (1.0 - smoothstep(38.0, 52.0, hue));
  let s = ch / mx;
  let satW = smoothstep(0.10, 0.22, s) * (1.0 - smoothstep(0.80, 0.95, s));
  return hueW * satW * smoothstep(0.08, 0.20, mx);
}

// How deep inside a blown-out area this pixel is, 0 (rim) to 1 (far inside).
fn clipDepth(uv: vec2f) -> f32 {
  let d1 = smoothstep(0.5, 1.0, textureSampleLevel(l1, samp, uv, 0.0).b);
  let d2 = smoothstep(0.5, 1.0, textureSampleLevel(l2, samp, uv, 0.0).b);
  let d3 = smoothstep(0.5, 1.0, textureSampleLevel(l3, samp, uv, 0.0).b);
  let d4 = smoothstep(0.5, 1.0, textureSampleLevel(l4, samp, uv, 0.0).b);
  return (d1 + d2 + d3 + d4) * 0.25;
}

@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let enc = clamp(textureLoad(src, vec2u(in.pos.xy)).rgb, vec3f(0.0), vec3f(1.0));
  let lin = toLinear(enc);
  // How much of the area around (about a quarter of the frame across) is highlight.
  let coverage = smoothstep(0.03, 0.20, textureSampleLevel(l4, samp, in.uv, 0.0).g);
  let scene = textureLoad(sceneTex, vec2i(0, 0), 0).r;
  // Blown-out areas: dimmer at the rim, brighter inside; isolated sparkles and detail untouched.
  let shape = 1.0 + 0.8 * u.soften * clipped(lin) * coverage * (clipDepth(in.uv) - 0.5);
  let skin = skinMask(enc);
  let lean = mix(0.5, 1.0, u.vivid * (1.0 - skin));
  let bright = mix(luma709(lin), maxc(lin), lean);
  // Change: the shaping scales only the added light (Headroom scales the whole gain), so peak 1
  // leaves the picture exactly as it was, and no highlight goes below SDR. Big areas get at most
  // 0.45 of the added light and the shaping adds at most 0.4 x coverage of it, so the gain
  // stays at or under the peak.
  let gain = 1.0 + max(0.0, expansionGain(bright, coverage, scene) - 1.0) * shape;
  // The light that is expanded: the picture read with the chosen gamma. The analysis above stays
  // on sRGB (its thresholds are Headroom's); the two differ only in the shadows, which do not expand.
  // Change from Headroom (sRGB only): gamma 2.2 or 2.4 keeps anime's blacks black in HDR mode.
  let base = select(lin, pow(enc, vec3f(u.gamma)), u.gamma > 0.0);
  // Wide colour. Converting Rec.709 to P3 exactly leaves every colour where it was. For vivid
  // colours, blend toward reading the same numbers as P3, which slides them out toward the P3
  // edge. Greys are the same either way, muted colours are left alone, and skin is excluded.
  let vividness = (maxc(enc) - min(enc.r, min(enc.g, enc.b))) / max(maxc(enc), 0.0001);
  let stretch = u.gamut * smoothstep(0.3, 0.8, vividness) * (1.0 - skin);
  var hdr = max(mix(TO_P3 * base, base, stretch), vec3f(0.0)) * gain;
  // Colour boost, in P3 so it can go past Rec.709. Skin gets almost none, so faces don't go orange.
  let sat = 1.0 + (u.sat - 1.0) * (1.0 - 0.9 * skin);
  hdr = max(mix(vec3f(lumaP3(hdr)), hdr, sat), vec3f(0.0));
  return vec4f(toEncoded(rollOff(hdr)), 1.0);
}`;

// GPUTextureUsage / GPUBufferUsage values (the DOM lib lacks the constants).
const TEX = 0x04 | 0x10; // TEXTURE_BINDING | RENDER_ATTACHMENT
const UNIFORM = 0x40 | 0x08; // UNIFORM | COPY_DST

/**
 * A presenter drawing into `out`, or null when this browser cannot show extended range (checked
 * on a throwaway canvas first: a canvas takes only one kind of context, so `out` stays free for
 * WebGL when this says no). `onError`: the GPU device was lost.
 */
export async function createHdrPresenter(out: HTMLCanvasElement, onError: (msg: string) => void): Promise<HdrPresenter | null> {
  if (!('gpu' in navigator) || typeof VideoFrame !== 'function') return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  // The page's canvas can be as large as the WebGL one (anti-aliasing off, 4x of 1080p): ask for the adapter's limit, not the 8192 default.
  const device = await adapter.requestDevice({ requiredLimits: { maxTextureDimension2D: adapter.limits.maxTextureDimension2D } });
  const config: GPUCanvasConfiguration = {
    device, format: 'rgba16float', alphaMode: 'opaque', colorSpace: 'display-p3', toneMapping: { mode: 'extended' },
    usage: 0x10 | 0x01, // RENDER_ATTACHMENT | COPY_SRC: test/hdr-render.html reads the frame back as floats
  };
  // Firefox (and older Chrome) accept the configuration but ignore toneMapping: draw would clip at white.
  const probe = document.createElement('canvas').getContext('webgpu') as GPUCanvasContext | null; // the DOM lib has no 'webgpu' overload
  probe?.configure(config);
  const extended = probe?.getConfiguration?.()?.toneMapping?.mode === 'extended';
  probe?.unconfigure();
  if (!extended) { device.destroy(); return null; }

  let destroyed = false;
  void device.lost.then((info) => { if (!destroyed) onError(`The GPU connection for HDR was lost (${info.message || info.reason}).`); });

  const pipe = (code: string) => {
    const module = device.createShaderModule({ code });
    return device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
    });
  };
  const down1 = pipe(DOWN1), pre = pipe(PRE), down = pipe(DOWN), sceneP = pipe(SCENE), main = pipe(MAIN);
  const samp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  const nearest = device.createSampler(); // PRE reads whole pixels
  const tex = (w: number, h: number) => device.createTexture({ size: [w, h], format: 'rgba16float', usage: TEX });
  const levels = LEVELS.map(([w, h]) => tex(w, h));
  const scenes = [tex(1, 1), tex(1, 1)]; // ping-pong: this frame's average from the last one
  let preTex: GPUTexture | null = null; // made on the first frame bigger than PRE_SIZE
  let preBind: GPUBindGroup | null = null; // DOWN from it to level 1
  const mainU = device.createBuffer({ size: 32, usage: UNIFORM });
  const sceneU = device.createBuffer({ size: 16, usage: UNIFORM });
  const views = levels.map((t) => t.createView());
  const downBinds = [1, 2, 3].map((i) => device.createBindGroup({
    layout: down.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: samp }, { binding: 1, resource: views[i - 1] }],
  }));
  const sceneBinds = [0, 1].map((i) => device.createBindGroup({
    layout: sceneP.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: views[2] }, { binding: 1, resource: scenes[1 - i].createView() }, { binding: 2, resource: { buffer: sceneU } }],
  }));
  // The page's canvas last: a canvas takes one kind of context for good, so anything failing above
  // leaves it free for WebGL (gpu.ts then draws in SDR).
  const ctx = out.getContext('webgpu') as GPUCanvasContext | null;
  if (!ctx) { device.destroy(); return null; }
  ctx.configure(config);
  let frameNo = 0;
  let last = 0; // performance.now() of the last frame, 0 = none yet
  let cur = 0; // which scene texture this frame writes

  const pass = (enc: GPUCommandEncoder, target: GPUTextureView, p: GPURenderPipeline, bind: GPUBindGroup) => {
    const rp = enc.beginRenderPass({ colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    rp.setPipeline(p);
    rp.setBindGroup(0, bind);
    rp.draw(3);
    rp.end();
  };

  return {
    present(src) {
      if (destroyed || !src.width || !src.height) return;
      const now = performance.now();
      const dt = last ? (now - last) / 1000 : 0;
      // First frame, or back after a pause or a seek: take this frame's light as it is.
      device.queue.writeBuffer(sceneU, 0, new Float32Array([!last || dt > 1 ? 1 : 0, dt, 0, 0]));
      last = now;
      cur = 1 - cur;
      // timestamp is required for a canvas source; nothing reads it.
      const frame = new VideoFrame(src, { timestamp: frameNo++ });
      try {
        const ext = device.importExternalTexture({ source: frame });
        const enc = device.createCommandEncoder();
        if (src.width > PRE_SIZE[0] || src.height > PRE_SIZE[1]) {
          if (!preTex) {
            preTex = tex(...PRE_SIZE);
            preBind = device.createBindGroup({
              layout: down.getBindGroupLayout(0),
              entries: [{ binding: 0, resource: samp }, { binding: 1, resource: preTex.createView() }],
            });
          }
          pass(enc, preTex.createView(), pre, device.createBindGroup({
            layout: pre.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: nearest }, { binding: 1, resource: ext }],
          }));
          pass(enc, views[0], down, preBind!);
        } else {
          pass(enc, views[0], down1, device.createBindGroup({
            layout: down1.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: samp }, { binding: 1, resource: ext }],
          }));
        }
        for (let i = 1; i < 4; i++) pass(enc, views[i], down, downBinds[i - 1]);
        const sceneView = scenes[cur].createView();
        pass(enc, sceneView, sceneP, sceneBinds[cur]);
        pass(enc, ctx.getCurrentTexture().createView(), main, device.createBindGroup({
          layout: main.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: mainU } },
            { binding: 1, resource: samp },
            { binding: 2, resource: ext },
            ...views.map((v, i) => ({ binding: 3 + i, resource: v })),
            { binding: 7, resource: sceneView },
          ],
        }));
        device.queue.submit([enc.finish()]);
      } finally {
        frame.close();
      }
    },
    set(h) {
      if (destroyed) return;
      // Not measured (0): the display is taken to reach the peak, so nothing is rolled off.
      const headroom = h.hdrMax > 0 ? h.hdrMax : h.hdrPeak;
      // Shaping and colour lights at Headroom's defaults. hdr colour 0..1 is wide colour 0..1 and
      // colour boost 1..1.3: at 0.5, Headroom's defaults (0.5 and 1.15).
      device.queue.writeBuffer(mainU, 0, new Float32Array([h.hdrPeak, h.hdrReach, headroom, 0.5, 0.5, h.hdrColor, 1 + 0.3 * h.hdrColor, h.hdrGamma]));
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      ctx.unconfigure();
      for (const t of [...levels, ...scenes]) t.destroy();
      preTex?.destroy();
      mainU.destroy();
      sceneU.destroy();
      device.destroy();
    },
  };
}
