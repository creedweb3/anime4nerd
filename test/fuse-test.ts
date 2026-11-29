// Pass fusion (mpv-hooks.ts fusePasses): fewer passes, the same textures written, and every
// fused member's math carried over unchanged. Run:
//   npx esbuild test/fuse-test.ts --bundle --platform=node --format=esm --loader:.glsl=text --outfile=test/fuse-test.js && node --test test/fuse-test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderedPasses, planChain } from '../src/chain';
import { buildFragmentSource, fusePasses, passSaves } from '../src/mpv-hooks';
import type { Preset, Settings } from '../src/settings';

const PRESETS: Preset[] = ['A', 'B', 'C', 'AA', 'BB', 'CA'];
const settings = (preset: Preset): Settings => ({ preset, darkenLines: true, thinLines: true, upscale: '4x' });

test('fusion writes the same textures in the same order, in fewer passes', () => {
  for (const p of PRESETS) {
    const passes = orderedPasses(settings(p), 4);
    const fused = fusePasses(passes);
    assert.ok(fused.length < passes.length, `${p}: ${fused.length} vs ${passes.length}`);
    assert.deepEqual(fused.flatMap(passSaves), passes.map((q) => q.save), p);
  }
});

test('the fused chain plans the same final size and never reads a texture it writes', () => {
  for (const p of PRESETS) {
    const passes = orderedPasses(settings(p), 4);
    const plain = planChain(passes, 960, 540, 4);
    const fused = planChain(fusePasses(passes), 960, 540, 4);
    assert.deepEqual(fused.sizes[fused.final], plain.sizes[plain.final], p);
    for (const s of fused.steps) {
      for (const inp of s.inputs) assert.ok(!s.outs.includes(inp.ref), `${p}: ${s.pass.desc} reads its own output`);
      for (const o of s.outs) assert.deepEqual(fused.sizes[o], fused.sizes[s.outs[0]], `${p}: ${s.pass.desc} outputs differ in size`);
    }
  }
});

test('a fused shader holds every member body unchanged and writes one output per member', () => {
  const fused = fusePasses(orderedPasses(settings('A'), 2)).filter((q) => q.fused);
  assert.ok(fused.length > 0);
  for (const q of fused) {
    const src = buildFragmentSource(q, 'MAIN');
    q.fused!.forEach((m, i) => {
      assert.ok(src.includes(`layout(location = ${i}) out vec4 fragColor${i};`), q.desc);
      assert.ok(src.includes(`fragColor${i} = hook${i}();`), q.desc);
      for (const line of m.body.split('\n').filter((l) => l.includes('mat4('))) assert.ok(src.includes(line), `${q.desc}: missing a line`);
    });
  }
});

test('fused outputs are never the hooked texture or one the pass reads', () => {
  for (const p of PRESETS) {
    for (const q of fusePasses(orderedPasses(settings(p), 4)).filter((x) => x.fused)) {
      assert.ok(passSaves(q).every((s) => s && s !== 'MAIN' && !q.binds.includes(s)), q.desc);
    }
  }
});

test('pass counts', () => {
  for (const p of PRESETS) {
    const s: Settings = { preset: p, darkenLines: false, thinLines: false, upscale: '2x' };
    console.log(`${p}: ${orderedPasses(s, 2).length} -> ${fusePasses(orderedPasses(s, 2)).length} passes`);
  }
});
