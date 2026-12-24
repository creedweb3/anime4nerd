// HDR calibration page (calibrate.html): finds the display's maximum brightness, as a multiple of
// SDR white, and stores it as hdr.hdrMax (color.ts) for hdr.ts to roll highlights off into.
// Method from Headroom HDR's calibrate.js (github.com/96dot/SDR-to-HDR-Video, MIT): a square drawn
// far brighter than any display shows lands on the display's maximum; a cross is drawn at the
// slider's value. Once the slider passes the maximum both clip to the same light and the cross
// vanishes: that value is the display's headroom.

import { HDR_MAX_RANGE, loadColor, saveColor } from './color';

const REFERENCE = 24; // times SDR white; beyond any real display

const WGSL = /* wgsl */ `
struct U { value: f32, reference: f32, p0: f32, p1: f32 };
@group(0) @binding(0) var<uniform> u: U;
struct VOut { @builtin(position) pos: vec4f, @location(0) p: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2f(f32((i & 1u) << 2u) - 1.0, f32((i & 2u) << 1u) - 1.0);
  var o: VOut;
  o.pos = vec4f(p, 0.0, 1.0);
  o.p = p;
  return o;
}
fn toEncoded(c: f32) -> f32 { if (c <= 0.0031308) { return c * 12.92; } return 1.055 * pow(c, 1.0 / 2.4) - 0.055; }
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let a = abs(in.p);
  let inCross = (a.x < 0.14 && a.y < 0.6) || (a.y < 0.14 && a.x < 0.6);
  return vec4f(vec3f(toEncoded(select(u.reference, u.value, inCross))), 1.0);
}`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string, bad = false) => { const m = $('msg'); m.textContent = text; m.className = bad ? 'bad' : ''; };

async function main() {
  const slider = $<HTMLInputElement>('v');
  [slider.min, slider.max] = HDR_MAX_RANGE.map(String);
  if (!('gpu' in navigator)) { say('This browser cannot draw HDR (no WebGPU). Use Chrome, Edge or Brave.', true); return; }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) { say('No GPU found.', true); return; }
  const device = await adapter.requestDevice();
  const ctx = $<HTMLCanvasElement>('c').getContext('webgpu') as GPUCanvasContext | null; // the DOM lib has no 'webgpu' overload
  if (!ctx) { say('This browser cannot draw HDR.', true); return; }
  ctx.configure({ device, format: 'rgba16float', colorSpace: 'srgb', toneMapping: { mode: 'extended' }, alphaMode: 'opaque' });
  if (ctx.getConfiguration?.()?.toneMapping?.mode !== 'extended') { say('This browser cannot draw past SDR white.', true); return; }

  const module = device.createShaderModule({ code: WGSL });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
  });
  const buf = device.createBuffer({ size: 16, usage: 0x40 | 0x08 }); // UNIFORM | COPY_DST
  const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buf } }] });

  const draw = () => {
    const v = Number(slider.value);
    $('val').textContent = `${v.toFixed(1)}× white`;
    device.queue.writeBuffer(buf, 0, new Float32Array([v, REFERENCE, 0, 0]));
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);
  };

  const cur = await loadColor();
  if (cur.hdr.hdrMax > 0) slider.value = String(cur.hdr.hdrMax);
  draw();
  const checkScreen = () => {
    if (!matchMedia('(dynamic-range: high)').matches) say('This screen is not in HDR mode, so the cross never disappears. Turn on HDR in the display settings first.', true);
    else if ($('msg').classList.contains('bad')) say('');
  };
  checkScreen();
  matchMedia('(dynamic-range: high)').addEventListener('change', checkScreen);
  slider.addEventListener('input', draw);
  $('save').addEventListener('click', async () => {
    const v = Number(slider.value);
    await saveColor((c) => ({ hdr: { ...c.hdr, hdrMax: v } }));
    say(`Saved: this screen reaches about ${v.toFixed(1)}× SDR white. You can close this tab.`);
  });
  $('clear').addEventListener('click', async () => {
    await saveColor((c) => ({ hdr: { ...c.hdr, hdrMax: 0 } }));
    say('Cleared: highlights go up to the peak you set.');
  });
}

void main();
