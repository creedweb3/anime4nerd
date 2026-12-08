// Parser for mpv "user shader" GLSL files (the format bloc97's Anime4K ships in).
// A file holds several passes. Each pass starts with //! directives followed by
// GLSL that defines `vec4 hook()`. See mpv's DOCS/man/options.rst "glsl-shaders".

export interface HookPass {
  desc: string;
  hook: string; // texture stage this pass hooks (MAIN, PREKERNEL, ...)
  binds: string[]; // textures the body may sample; "HOOKED" means the hooked one
  save: string | null; // texture name to write; null = overwrite the hooked texture
  width: string[] | null; // RPN tokens, null = same as hooked
  height: string[] | null;
  when: string[] | null; // RPN tokens, pass runs only if result != 0
  components: number;
  body: string;
  /** Set by fusePasses: the passes this one runs together, each writing its own output (`save` is unused). */
  fused?: HookPass[];
}

/** The textures a pass writes: one per fused member, or its own `save`. */
export function passSaves(p: HookPass): (string | null)[] {
  return p.fused ? p.fused.map((m) => m.save) : [p.save];
}

/** Draw buffers every WebGL2 GPU has (MAX_DRAW_BUFFERS is at least 4). */
const MAX_FUSED = 4;

const DEFINE_LINE = /^\s*#define\b.*$/gm;
/** A body that is only #defines and one `vec4 hook() { ... }`, as every Anime4K conv pass is. */
const HOOK_ONLY = /^\s*vec4 hook\(\)\s*\{[\s\S]*\}\s*$/;

function defines(body: string): string {
  return (body.match(DEFINE_LINE) ?? []).map((l) => l.trim()).join('\n');
}

/** Whether `q` can run in the same draw as `group` (all reads identical, distinct named outputs). */
function canJoin(group: HookPass[], q: HookPass): boolean {
  const p = group[0];
  const same = (a: string[] | null, b: string[] | null) => !a === !b && (a ?? []).join(' ') === (b ?? []).join(' ');
  if (group.length >= MAX_FUSED) return false;
  if (q.hook !== p.hook || q.components !== p.components) return false;
  if (q.binds.join(' ') !== p.binds.join(' ')) return false;
  if (!same(q.width, p.width) || !same(q.height, p.height) || !same(q.when, p.when)) return false;
  // Each output must be a new named texture that no pass in the group reads.
  const saves = [...group.map((m) => m.save), q.save];
  if (saves.some((s) => !s || s === 'HOOKED' || s === p.hook || p.binds.includes(s))) return false;
  if (new Set(saves).size !== saves.length) return false;
  if (defines(q.body) !== defines(p.body)) return false;
  return HOOK_ONLY.test(q.body.replace(DEFINE_LINE, '')) && HOOK_ONLY.test(p.body.replace(DEFINE_LINE, ''));
}

/**
 * Joins runs of consecutive passes that read the same textures at the same size into one pass
 * with several outputs (multiple render targets). mpv's format allows one output per pass, so
 * Anime4K splits every 8-channel layer into two passes that each read all inputs again. Each
 * member's math is unchanged, so the output is the same; the shared reads are done once.
 */
export function fusePasses(passes: HookPass[]): HookPass[] {
  const out: HookPass[] = [];
  let group: HookPass[] = [];
  const flush = () => {
    if (group.length === 1) out.push(group[0]);
    else if (group.length > 1) {
      out.push({ ...group[0], desc: `${group[0].desc} (x${group.length} fused)`, save: null, fused: group });
    }
    group = [];
  };
  for (const p of passes) {
    if (group.length && !canJoin(group, p)) flush();
    group.push(p);
  }
  flush();
  return out;
}

export function parseHookPasses(source: string): HookPass[] {
  const passes: HookPass[] = [];
  let cur: HookPass | null = null;
  const lines = source.split(/\r?\n/);
  for (const line of lines) {
    const m = /^\/\/!(\w+)\s*(.*)$/.exec(line);
    if (m) {
      const [, key, rawVal] = m;
      const val = rawVal.trim();
      if (key === 'DESC') {
        cur = {
          desc: val, hook: 'MAIN', binds: [], save: null, width: null, height: null, when: null, components: 4, body: '',
        };
        passes.push(cur);
        continue;
      }
      if (!cur) continue;
      switch (key) {
        case 'HOOK': cur.hook = val; break;
        case 'BIND': cur.binds.push(val); break;
        case 'SAVE': cur.save = val; break;
        case 'WIDTH': cur.width = val.split(/\s+/); break;
        case 'HEIGHT': cur.height = val.split(/\s+/); break;
        case 'WHEN': cur.when = val.split(/\s+/); break;
        case 'COMPONENTS': cur.components = parseInt(val, 10) || 4; break;
        default: break; // other directives are not used by the Anime4K files we ship
      }
      continue;
    }
    if (cur) cur.body += `${line}\n`;
  }
  return passes;
}

/** Evaluate an mpv RPN size/condition expression. `lookup("NAME.w")` supplies texture sizes. */
export function evalRpn(tokens: string[], lookup: (ref: string) => number): number {
  const st: number[] = [];
  const pop = () => {
    const v = st.pop();
    if (v === undefined) throw new Error(`RPN underflow in "${tokens.join(' ')}"`);
    return v;
  };
  for (const t of tokens) {
    if (/^-?\d/.test(t)) { st.push(parseFloat(t)); continue; }
    if (/^\w+\.[wh]$/.test(t)) { st.push(lookup(t)); continue; }
    switch (t) {
      case '+': { const b = pop(); const a = pop(); st.push(a + b); break; }
      case '-': { const b = pop(); const a = pop(); st.push(a - b); break; }
      case '*': { const b = pop(); const a = pop(); st.push(a * b); break; }
      case '/': { const b = pop(); const a = pop(); st.push(a / b); break; }
      case '>': { const b = pop(); const a = pop(); st.push(a > b ? 1 : 0); break; }
      case '<': { const b = pop(); const a = pop(); st.push(a < b ? 1 : 0); break; }
      case '!': { const a = pop(); st.push(a === 0 ? 1 : 0); break; }
      default: throw new Error(`Unknown RPN token "${t}"`);
    }
  }
  return pop();
}

/**
 * Wrap a pass body into a complete GLSL ES 3.00 fragment shader, providing the
 * mpv texture macros for every bound texture:
 *   NAME_raw (sampler), NAME_pos, NAME_size, NAME_pt, NAME_tex(pos), NAME_texOff(off)
 * HOOKED_* aliases the hooked texture.
 */
export function buildFragmentSource(pass: HookPass, hookedName: string): string {
  const names = new Set<string>();
  for (const b of pass.binds) names.add(b === 'HOOKED' ? hookedName : b);
  // Bodies sometimes reference the hooked texture by its real name without binding it.
  names.add(hookedName);

  let src = '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n';
  src += 'in vec2 v_uv;\n';
  src += pass.fused
    ? pass.fused.map((_, i) => `layout(location = ${i}) out vec4 fragColor${i};\n`).join('')
    : 'out vec4 fragColor;\n';
  for (const n of names) {
    src += `uniform sampler2D ${n}_raw;\nuniform vec2 ${n}_size;\n`
      + `#define ${n}_pt (1.0 / ${n}_size)\n`
      + `#define ${n}_pos v_uv\n`
      + `#define ${n}_tex(pos) texture(${n}_raw, (pos))\n`
      + `#define ${n}_texOff(off) ${n}_tex(${n}_pos + ${n}_pt * vec2(off))\n`;
  }
  for (const suf of ['raw', 'size', 'pt', 'pos', 'tex', 'texOff']) {
    src += `#define HOOKED_${suf} ${hookedName}_${suf}\n`;
  }
  if (!pass.fused) return `${src}#line 1\n${pass.body}\nvoid main() { fragColor = hook(); }\n`;
  // Fused: the members share their #defines (canJoin checked they are identical); each hook()
  // gets its own name and output.
  src += `${defines(pass.fused[0].body)}\n`;
  pass.fused.forEach((m, i) => { src += m.body.replace(DEFINE_LINE, '').replace(/\bvec4 hook\(\)/, `vec4 hook${i}()`); });
  src += `void main() {\n${pass.fused.map((_, i) => `  fragColor${i} = hook${i}();\n`).join('')}}\n`;
  return src;
}
