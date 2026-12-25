// Zip dist/ into "Anime4Nerd chrome.zip" with forward-slash entry names (required by the Chrome Web Store),
// then print its SHA-256 so a downloader can verify it.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';

const version = JSON.parse(readFileSync('manifest.json', 'utf8')).version;
// --firefox zips dist-firefox/ for addons.mozilla.org instead.
const firefox = process.argv.includes('--firefox');
const dir = firefox ? 'dist-firefox' : 'dist';
const out = firefox ? 'Anime4Nerd firefox.zip' : 'Anime4Nerd chrome.zip';
if (existsSync(out)) rmSync(out);
if (process.platform === 'win32') {
  // System32's bsdtar (Windows 10+); -a picks zip from the extension. Git-for-Windows puts GNU tar
  // first on PATH, which cannot write zip.
  const tar = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\tar.exe`;
  execFileSync(tar, ['-a', '-c', '-f', `../${out}`, '*'], { cwd: dir, stdio: 'inherit', shell: false });
} else {
  // Linux/macOS (e.g. an AMO reviewer rebuilding from source): Info-ZIP when installed, otherwise
  // bsdtar (macOS's own tar, or libarchive's bsdtar on Linux), which writes zip with -a.
  const has = (cmd) => { try { execFileSync(cmd, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } };
  if (has('zip')) {
    execFileSync('zip', ['-q', '-r', '-X', `../${out}`, '.'], { cwd: dir, stdio: 'inherit', shell: false });
  } else {
    const tar = ['bsdtar', ...(process.platform === 'darwin' ? ['tar'] : [])].find(has);
    if (!tar) throw new Error('pack needs zip or bsdtar (libarchive): install either one');
    execFileSync(tar, ['-a', '-c', '-f', `../${out}`, ...readdirSync(dir)], { cwd: dir, stdio: 'inherit', shell: false });
  }
}
const sha = createHash('sha256').update(readFileSync(out)).digest('hex');
writeFileSync(`${out}.sha256`, `${sha}  ${out}\n`);
console.log(`wrote ${out} (v${version})\nsha256 ${sha}`);
