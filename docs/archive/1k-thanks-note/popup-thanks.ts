// The one-time 1k-users note in the popup (see thanks-note.ts for who gets it).
// An ASCII "1K" plays first on a canvas over the whole popup: characters ripple out from the
// middle, decode into the glowing letters, a light sweeps across them, a two-line caption
// decodes under them, then the columns melt away and the note slides in. With reduced motion
// the note shows at once. The note stays until closed; closing it marks it seen.

import { REVIEW_URL, LEVEL_EPISODES } from './rate-prompt';
import type { Message } from './settings';
import { notePending, noteSeen } from './thanks-note';

const RAMP = ' .:-=+*#%@';
const GLYPHS = 'ｱｲｳｴｵｶｷｸｹｺ0123456789ABCDEF<>/\\|=+*#%@$&?!';
const CH = 13; // cell height, px; cells are as wide as one character of the 11px popup font
const MELT_MS = 4300; // the letters start to fall
const NOTE_MS = 4800; // the note starts to slide in
const END_MS = 5300; // the canvas goes away

const hash = (a: number) => { const s = Math.sin(a * 127.1) * 43758.5453; return s - Math.floor(s); };
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const glyph = () => GLYPHS[(Math.random() * GLYPHS.length) | 0];

/** Plays the intro on `cv`; calls `done` when the note should show. */
function playIntro(cv: HTMLCanvasElement, done: () => void): void {
  const W = cv.clientWidth, H = cv.clientHeight, dpr = Math.max(1, devicePixelRatio || 1);
  const x = W && H ? cv.getContext('2d') : null;
  if (!x) { done(); return; }
  cv.width = W * dpr; cv.height = H * dpr;
  x.scale(dpr, dpr);
  const font = getComputedStyle(document.body).fontFamily;
  x.font = `11px ${font}`;
  x.textBaseline = 'top';
  const CW = x.measureText('M').width;
  const cols = Math.floor(W / CW), rows = Math.floor(H / CH), N = cols * rows;
  const ox = (W - cols * CW) / 2, oy = (H - rows * CH) / 2;
  const G = getComputedStyle(document.documentElement).getPropertyValue('--g').split(',').map(Number);
  const green = (b: number) => `rgb(${G.map((g) => Math.round(g * b)).join(',')})`;
  const shade = (b: number) => (b < 0.7 ? green(0.25 + b) : `rgb(${G.map((g) => Math.round(g + (255 - g) * ((b - 0.7) / 0.3))).join(',')})`);

  // "1K" sampled per cell (stretched across: a cell is about twice as tall as wide), and a soft glow.
  const field = (blur: number) => {
    const m = document.createElement('canvas');
    m.width = cols; m.height = rows;
    const mx = m.getContext('2d')!;
    mx.fillStyle = '#fff'; mx.textAlign = 'center'; mx.textBaseline = 'middle';
    if (blur) mx.filter = `blur(${blur}px)`;
    mx.font = `900 ${Math.round(rows * 0.4)}px ${font}`;
    const sx = CH / CW;
    mx.setTransform(sx, 0, 0, 1, 0, 0);
    mx.fillText('1K', cols / 2 / sx, rows * 0.36);
    const a = mx.getImageData(0, 0, cols, rows).data;
    const out = new Float32Array(N);
    for (let i = 0; i < N; i++) out[i] = a[i * 4 + 3] / 255;
    return out;
  };
  const mask = field(0), glow = field(2.5);

  const put = (c: number, r: number, ch: string, col: string) => {
    if (ch === ' ') return;
    x.fillStyle = col;
    x.fillText(ch, ox + c * CW, oy + r * CH);
  };
  const caption = (row: number, str: string, t0: number, t: number, col: string) => {
    const c0 = Math.floor((cols - str.length) / 2);
    for (let k = 0; k < str.length; k++) {
      const at = t0 + k * 35;
      if (t < at - 250 || str[k] === ' ') continue;
      put(c0 + k, row, t < at ? glyph() : str[k], t < at ? green(0.6) : col);
    }
  };
  const cx = cols / 2, cy = rows * 0.36, reach = Math.hypot(cols, rows) * 0.6, captionRow = Math.round(rows * 0.66);

  let start = 0, noted = false;
  const frame = (now: number) => {
    if (!cv.isConnected) return;
    const t = now - (start ||= now);
    x.clearRect(0, 0, W, H);
    const melt = t - MELT_MS;
    for (let i = 0; i < N; i++) {
      const c = i % cols, r = (i / cols) | 0;
      let y = r;
      if (melt > 0) { // each column falls, a little later or sooner than its neighbours
        const k = melt - hash(c) * 400;
        if (k > 0) y = r + k * k * 0.00006 * (8 + r);
        if (y >= rows) continue;
      }
      if (t < 600) { // ripple out from the middle
        if (Math.hypot((c - cx) * 0.55, r - cy) < (t / 600) * reach && Math.random() < 0.55) put(c, y, glyph(), green(0.25 + Math.random() * 0.4));
        continue;
      }
      if (t < 600 + hash(i + 1) * 700) { // still decoding
        if (Math.random() < 0.6) put(c, y, glyph(), green(0.3 + Math.random() * 0.5));
        continue;
      }
      let b = mask[i] * 0.8 + glow[i] * 0.35 + 0.07 * (Math.sin(c * 0.35 + t * 0.002) + Math.sin(r * 0.27 - t * 0.0016));
      if (t > 1500) b += mask[i] * 0.6 * Math.exp(-(((c * 0.6 + r) - ((t - 1500) * 0.06 - 10)) ** 2) / 6); // light sweep
      b = clamp(b);
      put(c, y, RAMP[Math.min(RAMP.length - 1, Math.floor(b * RAMP.length))], shade(b));
    }
    if (melt < 150) {
      caption(captionRow, 'ACHIEVEMENT UNLOCKED', 1700, t, green(1));
      caption(captionRow + 2, '1,000 USERS', 2200, t, '#e4e4e4');
    }
    if (!noted && t > NOTE_MS) { noted = true; done(); }
    if (t < END_MS) requestAnimationFrame(frame); else cv.remove();
  };
  requestAnimationFrame(frame);
}

/** Shows the note if it is still pending. */
export async function showThanks(): Promise<void> {
  if (!(await notePending().catch(() => false))) return;
  const ov = document.getElementById('thanks-ov') as HTMLElement;
  const cv = document.getElementById('thanks-ascii') as HTMLCanvasElement;
  const close = document.getElementById('thanks-close') as HTMLButtonElement;
  const go = document.getElementById('thanks-go') as HTMLAnchorElement;
  const rest = [...document.body.children].filter((el) => el !== ov && el.tagName !== 'SCRIPT') as HTMLElement[];
  go.href = REVIEW_URL;
  document.body.classList.add('thanks-open');
  for (const el of rest) el.inert = true; // keyboard and screen readers stay in the note
  ov.hidden = false;

  const reveal = () => {
    if (ov.classList.contains('thanks-shown')) return;
    ov.classList.add('thanks-shown');
    // The intro covers the whole popup; with the note, the layer slides down to uncover the top bar (inert), so the top does not look empty.
    const bar = document.querySelector('header.bar');
    if (bar) ov.style.top = `${Math.round(bar.getBoundingClientRect().bottom) + 6}px`;
    const parts = [...ov.querySelectorAll<HTMLElement>('.thanks > :not(.thanks-body), .thanks-body p')];
    parts.forEach((p, i) => { p.style.transitionDelay = `${120 + i * 70}ms`; });
    document.getElementById('thanks')!.focus({ preventScroll: true });
  };
  const shut = () => {
    void noteSeen().catch(() => {});
    document.removeEventListener('keydown', onKey, true);
    ov.classList.add('out');
    setTimeout(() => {
      ov.remove();
      document.body.classList.remove('thanks-open');
      for (const el of rest) el.inert = false;
    }, 200);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault(); // Esc would close the popup
    e.stopPropagation();
    if (ov.classList.contains('thanks-shown')) shut(); else { cv.remove(); reveal(); } // first Esc skips the intro
  };
  document.addEventListener('keydown', onKey, true);
  close.addEventListener('click', shut);
  document.getElementById('thanks-x')!.addEventListener('click', shut);
  go.addEventListener('click', () => {
    // The store page counts as answering the rating card too, for every milestone reached so far.
    chrome.runtime.sendMessage({ type: 'a4k-rate', action: 'clicked', level: LEVEL_EPISODES.length } satisfies Message).catch(() => {});
    shut();
  });
  ov.addEventListener('click', (e) => { if (e.target === ov || e.target === cv) { cv.remove(); reveal(); } }); // a click skips the intro

  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { cv.remove(); reveal(); return; }
  playIntro(cv, reveal);
}
