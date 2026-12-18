// DRM-protected videos (content.ts VideoUpscaler.drm): the browser hands WebGL only black frames of
// them, so the extension must leave them alone and report why. ClearKey (built into Chromium and
// Firefox, no Widevine needed) attaches real MediaKeys to an ordinary clip, which is what the
// extension detects.
//   1. control: a clear clip is upscaled (canvas shown, status Active)
//   2. keys attached before playback: no canvas, status Unavailable with the DRM message
//   3. keys attached mid-playback: the running canvas is removed
//   4. an 'encrypted' event (before any keys): Unavailable; a new source afterwards upscales again
//
// Chromium browsers (Brave/Chrome/Edge) run through Playwright and load dist/; Firefox runs through
// its built-in WebDriver BiDi (Node's own WebSocket, nothing to install) and loads dist-firefox/.
// Needs ffmpeg on PATH and a fresh `npm run build` (Chromium) or `npm run build:firefox` (Firefox).
//
//   node test/drm-e2e.mjs /usr/bin/brave
//   node test/drm-e2e.mjs ~/.local/opt/firefox/firefox

import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.argv[2];
if (!exe) { console.error('usage: node test/drm-e2e.mjs <path to Brave/Chrome/Edge/Firefox>'); process.exit(2); }
const firefox = /firefox/i.test(path.basename(exe));
const dist = path.join(root, firefox ? 'dist-firefox' : 'dist');
const SHOW = !!process.env.A4K_SHOW;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'a4k-drm-'));
const clip = (name, pattern) => execFileSync('ffmpeg', [
  '-v', 'error', '-y', '-f', 'lavfi', '-i', `${pattern}=size=960x540:rate=24:duration=8`,
  '-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', path.join(work, name),
]);
clip('a.mp4', 'testsrc2');
clip('b.mp4', 'smptebars');

const VIDEO = '<video id="v" muted loop autoplay playsinline style="display:block;width:960px;height:540px;background:#000"></video>';
const KEYS = `async function attachKeys(v) {
  const access = await navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{
    initDataTypes: ['keyids'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }],
  }]);
  await v.setMediaKeys(await access.createMediaKeys());
}`;
const PAGES = {
  clear: `${VIDEO}<script>v.src = 'a.mp4';</script>`,
  keysFirst: `${VIDEO}<script>${KEYS}; attachKeys(v).then(() => { v.src = 'a.mp4'; });</script>`,
  // Keys and the event are added later from the test, once upscaling runs.
  late: `${VIDEO}<script>${KEYS}; v.src = 'a.mp4';</script>`,
};

const server = http.createServer((req, res) => {
  const name = path.basename(new URL(req.url, 'http://x').pathname);
  if (name.endsWith('.mp4')) { res.writeHead(200, { 'content-type': 'video/mp4' }); fs.createReadStream(path.join(work, name)).pipe(res); return; }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(`<!doctype html><body style="margin:0;background:#000">${PAGES[name] ?? ''}</body>`);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const port = server.address().port;
const host = `127.0.0.1:${port}`;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'a4k-drm-profile-'));

// --- drivers -----------------------------------------------------------------------------------
// Both give: newPage() -> { goto, evaluate(fn, arg), wait(ms), close }, ext(fn, arg) run in the
// extension (where chrome.* reaches storage and tabs), and close(). One browser, pages as tabs.

async function chromiumDriver() {
  const req = createRequire(path.join(root, 'x.js'));
  let pw;
  for (const name of ['playwright', 'playwright-core']) { try { pw = req(name); break; } catch { /* next */ } }
  if (!pw) throw new Error('Playwright not found (npm i -g playwright)');
  const ctx = await pw.chromium.launchPersistentContext(profile, {
    headless: false,
    executablePath: exe,
    viewport: { width: 1280, height: 800 },
    args: [...(SHOW ? [] : ['--window-position=-32000,-32000']), `--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--autoplay-policy=no-user-gesture-required'],
  });
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 10000 });
  return {
    async newPage() {
      const p = await ctx.newPage();
      return { goto: (u) => p.goto(u), evaluate: (fn, a) => p.evaluate(fn, a), wait: (ms) => p.waitForTimeout(ms), close: () => p.close() };
    },
    ext: (fn, a) => sw.evaluate(fn, a),
    close: () => ctx.close(),
  };
}

async function firefoxDriver() {
  const ADDON_ID = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8')).browser_specific_settings.gecko.id;
  const UUID = '0a4b0a4b-0000-4000-8000-00000000a4a4'; // fixed, so the extension's pages have a known URL
  const prefs = {
    'extensions.webextensions.uuids': JSON.stringify({ [ADDON_ID]: UUID }),
    'media.autoplay.default': 0,
    'media.eme.enabled': true,
    'browser.shell.checkDefaultBrowser': false,
    'browser.aboutwelcome.enabled': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.reportingpolicy.firstRun': false,
    'app.update.disabledForTesting': true,
  };
  fs.writeFileSync(path.join(profile, 'user.js'), Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
  // System access: BiDi may not navigate to moz-extension:// pages, so the extension page is opened
  // from the browser window's own (privileged) scope instead; see extTab below.
  const proc = spawn(exe, ['--remote-debugging-port', '0', '--profile', profile, '--no-remote', ...(SHOW ? [] : ['--headless']), 'about:blank'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  });
  const wsUrl = await new Promise((ok, bad) => {
    let log = '';
    const timer = setTimeout(() => bad(new Error(`Firefox did not start BiDi:\n${log}`)), 30000);
    const read = (d) => {
      log += d;
      const m = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(log);
      if (m) { clearTimeout(timer); ok(m[1]); }
    };
    proc.stdout.on('data', read);
    proc.stderr.on('data', read);
    proc.once('exit', (c) => bad(new Error(`Firefox exited (${c}):\n${log}`)));
  });
  const ws = new WebSocket(`${wsUrl.replace(/\/$/, '')}/session`);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error('BiDi connection failed')); });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.type === 'error') p.bad(new Error(`${msg.error}: ${msg.message}`)); else p.ok(msg.result);
  };
  const send = (method, params = {}) => new Promise((ok, bad) => {
    const id = nextId++;
    pending.set(id, { ok, bad });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('session.new', { capabilities: {} });
  await send('webExtension.install', { extensionData: { type: 'path', path: dist } });

  /** Run fn(arg) in a context; values go through JSON both ways. */
  const run = async (context, fn, arg) => {
    const r = await send('script.callFunction', {
      functionDeclaration: `async (a) => JSON.stringify((await (${fn})(JSON.parse(a))) ?? null)`,
      arguments: [{ type: 'string', value: JSON.stringify(arg ?? null) }],
      target: { context },
      awaitPromise: true,
    });
    if (r.type === 'exception') throw new Error(r.exceptionDetails?.text ?? 'script error');
    return JSON.parse(r.result.value);
  };
  const openTab = async (url) => {
    const { context } = await send('browsingContext.create', { type: 'tab' });
    if (url) await send('browsingContext.navigate', { context, url, wait: 'complete' });
    return context;
  };
  // An extension page in its own tab: its chrome.* reaches storage and other tabs like the popup does.
  const extUrl = `moz-extension://${UUID}/popup.html`;
  const win = (await send('browsingContext.getTree', { 'moz:scope': 'chrome' })).contexts[0].context;
  await send('script.evaluate', {
    expression: `gBrowser.addTab(${JSON.stringify(extUrl)}, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); true`,
    target: { context: win },
    awaitPromise: false,
  });
  let extTab = null;
  for (const end = Date.now() + 10000; !extTab && Date.now() < end; await new Promise((ok) => setTimeout(ok, 200))) {
    extTab = (await send('browsingContext.getTree', {})).contexts.find((x) => x.url === extUrl)?.context ?? null;
  }
  if (!extTab) throw new Error('the extension page did not open');
  // A store install grants the manifest's host access (Firefox 127+); a temporary install may not,
  // and then no content script runs. Grant it like the install would.
  const hasHosts = () => run(extTab, () => chrome.permissions.contains({ origins: ['<all_urls>'] }));
  if (!(await hasHosts())) {
    await send('script.evaluate', {
      expression: `ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs').ExtensionPermissions
        .add(${JSON.stringify(ADDON_ID)}, { permissions: [], origins: ['<all_urls>'] }).then(() => true)`,
      target: { context: win },
      awaitPromise: true,
    });
    console.log(`host access was not granted by the temporary install; granted now: ${await hasHosts()}`);
  }
  return {
    async newPage() {
      const context = await openTab(null);
      return {
        goto: (u) => send('browsingContext.navigate', { context, url: u, wait: 'complete' }),
        evaluate: (fn, a) => run(context, fn, a),
        wait: (ms) => new Promise((ok) => setTimeout(ok, ms)),
        close: () => send('browsingContext.close', { context }),
      };
    },
    ext: (fn, a) => run(extTab, fn, a),
    async close() {
      try { await send('browser.close'); } catch { /* already gone */ }
      ws.close();
      await new Promise((ok) => { if (proc.exitCode !== null) ok(); else { proc.once('exit', ok); setTimeout(() => { proc.kill(); ok(); }, 5000); } });
    },
  };
}

// --- cases -------------------------------------------------------------------------------------

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
};

let browser = null;
try {
  browser = firefox ? await firefoxDriver() : await chromiumDriver();
  console.log(`${firefox ? 'Firefox' : 'Chromium'} with ${path.relative(root, dist)}/`);
  await browser.ext((key) => chrome.storage.local.set({ 'anime4k-sources': { [key]: true } }), `${host}::${host}`);

  /** What the popup would show: the content script's video list for the tab at this path. */
  const statusOf = async (p) => {
    // No content script in the tab (yet): sendMessage rejects; report that as a state, not a crash.
    const list = await browser.ext(async (url) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
      return tab ? chrome.tabs.sendMessage(tab.id, { type: 'a4k-list' }).catch(() => null) : null;
    }, `http://${host}/${p}`);
    const v = list?.find((x) => x.width === 960) ?? list?.[0];
    return v ? { status: v.status, message: v.message } : { status: list ? 'no video' : 'no content script' };
  };
  const canvasOf = (page) => page.evaluate(() => {
    const c = document.querySelector('canvas.a4k-canvas');
    const v = document.getElementById('v');
    return { exists: !!c, shown: !!c && !c.hidden, redirect: v.hasAttribute('data-a4k-on'), t: Math.round(v.currentTime * 10) / 10 };
  });
  /** Poll until want(state) or the time is up; returns the last state. */
  const until = async (page, p, want, ms) => {
    let s;
    for (const end = Date.now() + ms; Date.now() < end; await page.wait(250)) {
      s = { ...(await canvasOf(page)), ...(await statusOf(p)) };
      if (want(s)) break;
    }
    return s;
  };
  const upscaling = (s) => s.status === 'Active' && s.shown;
  const leftAlone = (s) => s.status === 'Unavailable' && /DRM/.test(s.message) && !s.exists && !s.redirect;
  const show = (s) => JSON.stringify(s);

  // 1. Control: the setup upscales a clear clip (first start compiles shaders).
  const clear = await browser.newPage();
  await clear.goto(`http://${host}/clear`);
  const c = await until(clear, 'clear', upscaling, 45000);
  check('clear clip is upscaled', upscaling(c), show(c));
  await clear.close();

  // 2. Keys attached before playback: never drawn over, and the video still plays.
  const first = await browser.newPage();
  await first.goto(`http://${host}/keysFirst`);
  const k = await until(first, 'keysFirst', (s) => leftAlone(s) && s.t > 1, 15000);
  check('keys before playback: left alone', leftAlone(k), show(k));
  check('keys before playback: video still plays', k.t > 1, `currentTime=${k.t}`);
  await first.close();

  // 3. Keys attached mid-playback: the running upscaler stops and its canvas goes.
  const late = await browser.newPage();
  await late.goto(`http://${host}/late`);
  const before = await until(late, 'late', upscaling, 20000);
  check('late keys: upscaling first', upscaling(before), show(before));
  await late.evaluate(() => attachKeys(document.getElementById('v')).then(() => true));
  const after = await until(late, 'late', leftAlone, 3000);
  check('late keys: canvas removed', leftAlone(after), show(after));
  await late.close();

  // 4. 'encrypted' before any keys (a player's first step), then a new, clear source.
  const ev = await browser.newPage();
  await ev.goto(`http://${host}/clear`);
  const ready = await until(ev, 'clear', upscaling, 20000);
  check('encrypted event: upscaling first', upscaling(ready), show(ready));
  await ev.evaluate(() => {
    const init = new TextEncoder().encode('{"kids":["AAAAAAAAAAAAAAAAAAAAAA"]}').buffer;
    document.getElementById('v').dispatchEvent(new MediaEncryptedEvent('encrypted', { initDataType: 'keyids', initData: init }));
    return true;
  });
  const enc = await until(ev, 'clear', leftAlone, 3000);
  check('encrypted event: left alone', leftAlone(enc), show(enc));
  await ev.evaluate(() => { document.getElementById('v').src = 'b.mp4'; return true; });
  const again = await until(ev, 'clear', upscaling, 20000);
  check('new clear source after it: upscaled again', upscaling(again), show(again));
  await ev.close();
} catch (e) {
  failures += 1;
  console.log(`FAIL run: ${e?.stack ?? e}`);
} finally {
  await browser?.close().catch(() => {});
  server.close();
  fs.rmSync(work, { recursive: true, force: true });
  fs.rmSync(profile, { recursive: true, force: true });
}

console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
