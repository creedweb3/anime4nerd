// The popup's "screen" tab: how a fullscreen video fills a screen shaped unlike it (an ultrawide
// screen, a 4:3 episode): original / zoom to fill / stretch to fill (settings.ts ScreenFit).
// The tab only shows while the open video and this screen differ in shape; on a matching screen
// there is nothing to choose. The upscale and color tabs stay as they are, so the popup keeps
// under the browser's 600px limit.

import { SCREEN_FITS, ScreenFit, Settings, VideoInfo, saveSettings, shapeLabel, shapesDiffer } from './settings';

const byQ = <T extends Element>(sel: string) => document.querySelector(sel) as T;

let tabBtn: HTMLButtonElement;
let tabsEl: HTMLElement;
let whyEl: HTMLElement;
const tiles: HTMLButtonElement[] = [];

/** Builds the three choices; call once, before the first paint. */
export function initScreenTab(): void {
  tabBtn = byQ<HTMLButtonElement>('.c-tab[data-t="screen"]');
  tabsEl = byQ<HTMLElement>('#c-tabs');
  whyEl = byQ<HTMLElement>('#fit-why');
  const list = byQ<HTMLElement>('#fit-list');
  for (const f of SCREEN_FITS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tile fit-tile';
    b.setAttribute('role', 'radio');
    b.dataset.fit = f.value;
    // A small screen with the picture in it, as this choice draws it (popup.css .shape).
    const shape = document.createElement('span');
    shape.className = `shape ${f.value}`;
    shape.append(document.createElement('i'));
    const text = document.createElement('span');
    text.className = 'ft';
    const name = document.createElement('b');
    name.textContent = f.label;
    const what = document.createElement('small');
    what.textContent = f.description;
    text.append(name, what);
    b.append(shape, text);
    b.addEventListener('click', () => { void saveSettings({ screenFit: f.value as ScreenFit }); });
    list.append(b);
    tiles.push(b);
  }
}

/**
 * Shows the tab while `video` and this screen differ in shape (never beside a manga page, which
 * has no tabs), ticks the current choice, and leaves the tab if it goes away while open.
 */
export function paintScreenTab(video: VideoInfo | null, s: Settings, noTabs: boolean): void {
  if (!tabBtn) return;
  const differ = !noTabs && !!video && shapesDiffer(screen.width, screen.height, video.width, video.height);
  tabBtn.hidden = !differ;
  tabsEl.classList.toggle('three', differ);
  if (!differ && document.body.dataset.tab === 'screen') byQ<HTMLButtonElement>('.c-tab[data-t="upscale"]').click();
  if (differ) whyEl.textContent = `${shapeLabel(screen.width, screen.height)} screen · ${shapeLabel(video!.width, video!.height)} video`;
  for (const b of tiles) b.setAttribute('aria-checked', String(b.dataset.fit === s.screenFit));
}
