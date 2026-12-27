import { build, context } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const watch = process.argv.includes('--watch');
// --firefox builds dist-firefox/ from the same sources, with a Firefox manifest (see firefoxManifest).
const firefox = process.argv.includes('--firefox');
const outdir = firefox ? 'dist-firefox' : 'dist';

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

const common = {
  bundle: true,
  target: firefox ? 'firefox128' : 'chrome120',
  // Firefox's chrome.* is a callback-era alias; browser.* is the same API with promises everywhere.
  define: firefox ? { chrome: 'browser', __FIREFOX__: 'true' } : { __FIREFOX__: 'false' },
  loader: { '.glsl': 'text' },
  sourcemap: watch ? 'inline' : false,
  minify: !watch,
  logLevel: 'info',
  outdir,
};

const configs = [
  // Isolated-world content script. Must be a classic script (iife).
  { ...common, entryPoints: ['src/content.ts'], format: 'iife' },
  // Page-world (MAIN) script that redirects bare-video fullscreen to the player container.
  { ...common, entryPoints: ['src/fullscreen-redirect.ts'], format: 'iife' },
  // Lazy GPU bundle, loaded via import(chrome.runtime.getURL('gpu.js')).
  { ...common, entryPoints: ['src/gpu.ts'], format: 'esm' },
  { ...common, entryPoints: ['src/popup.ts'], format: 'iife' },
  { ...common, entryPoints: ['src/background.ts'], format: 'iife' },
  // The HDR calibration page (calibrate.html; hdr.ts uses what it measures).
  { ...common, entryPoints: ['src/calibrate.ts'], format: 'iife' },
];

// Firefox has no background service worker, ignores use_dynamic_url, and needs a fixed add-on id
// plus the data-collection declaration AMO requires (Firefox 140+ understands it). Desktop only:
// no gecko_android key, because the add-on has not been tested on Firefox for Android.
// Firefox's default MV3 extension-page policy adds upgrade-insecure-requests, which would turn the
// background's manga image fetches from http readers into https requests that fail; Chrome's
// default has no such rule, so the Firefox policy is set to Chrome's script rule alone.
function firefoxManifest() {
  const m = JSON.parse(readFileSync('manifest.json', 'utf8'));
  // AMO allows at most 45 characters in the name; the Chrome name is longer.
  m.name = 'Anime4Nerd: AI Anime 4K Upscaler & Enhancer';
  // Firefox has no HDR output (src/hdr-support.ts), so its summary leaves HDR out.
  m.description = 'AI anime upscaler: watch anime in up to 4K on any site. Real-time Anime4K on your GPU. Sharper lines, less blur. Free and private.';
  delete m.minimum_chrome_version;
  m.content_security_policy = { extension_pages: "script-src 'self'" };
  m.background = { scripts: ['background.js'] };
  m.web_accessible_resources = m.web_accessible_resources.map(({ use_dynamic_url, ...r }) => r);
  m.browser_specific_settings = {
    gecko: {
      id: 'anime4nerd@creedweb3.github.io',
      strict_min_version: '140.0',
      data_collection_permissions: { required: ['none'] },
    },
  };
  writeFileSync(`${outdir}/manifest.json`, `${JSON.stringify(m, null, 2)}\n`);
}

function copyStatic() {
  if (firefox) firefoxManifest();
  else cpSync('manifest.json', `${outdir}/manifest.json`);
  for (const f of ['src/content.css', 'src/popup.html', 'src/popup.css', 'src/calibrate.html', 'src/LICENSE.headroom', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'PRIVACY.md', 'SECURITY.md']) {
    cpSync(f, `${outdir}/${f.split('/').pop()}`);
  }
  cpSync('src/shaders/LICENSE', `${outdir}/LICENSE.anime4k`);
  cpSync('icons', `${outdir}/icons`, { recursive: true });
}

if (watch) {
  const ctxs = await Promise.all(configs.map((c) => context(c)));
  await Promise.all(ctxs.map((c) => c.watch()));
  copyStatic();
  console.log('watching...');
} else {
  await Promise.all(configs.map((c) => build(c)));
  copyStatic();
}
