// Downloads yt-dlp and ffmpeg (with the high-quality rubberband pitch shifter) into ./bin
// Usage: npm run setup            (first install)
//        npm run update-ytdlp     (YouTube changes often — run this if downloads start failing)

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin');
const onlyYtdlp = process.argv.includes('--ytdlp-only');
const { platform, arch } = process;

const YTDLP = {
  win32: arch === 'arm64' ? 'yt-dlp_arm64.exe' : 'yt-dlp.exe',
  linux: arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux',
  darwin: 'yt-dlp_macos',
}[platform];

// yt-dlp's own FFmpeg builds (GPL variant includes librubberband)
const FFMPEG = {
  win32: arch === 'arm64' ? 'ffmpeg-master-latest-winarm64-gpl.zip' : 'ffmpeg-master-latest-win64-gpl.zip',
  linux: arch === 'arm64' ? 'ffmpeg-master-latest-linuxarm64-gpl.tar.xz' : 'ffmpeg-master-latest-linux64-gpl.tar.xz',
}[platform];

async function download(url, dest) {
  process.stdout.write(`  downloading ${path.basename(dest)} … `);
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} for ${url}`);
  await fsp.writeFile(dest, Buffer.from(await r.arrayBuffer()));
  console.log(`${((await fsp.stat(dest)).size / 1e6).toFixed(1)} MB`);
}

/** Official yt-dlp release file, checked against the release's SHA-256 list, then swapped in. */
let sums;
async function downloadYtdlp(asset, dest) {
  const base = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
  sums ??= await (await fetch(base + 'SHA2-256SUMS')).text();
  const want = sums.split('\n').map(l => l.trim().split(/\s+/)).find(([, n]) => n === asset)?.[0];
  await download(base + asset, dest + '.new');
  const got = createHash('sha256').update(await fsp.readFile(dest + '.new')).digest('hex');
  if (!want || got !== want) { await fsp.rm(dest + '.new', { force: true }); throw new Error(`Checksum mismatch for ${asset}`); }
  await fsp.rename(dest + '.new', dest);
}

await fsp.mkdir(BIN, { recursive: true });
const exe = platform === 'win32' ? '.exe' : '';

if (platform === 'linux' && arch === 'arm') { console.error('A 64-bit system is needed. On a Raspberry Pi, install "Raspberry Pi OS (64-bit)".'); process.exit(1); }
if (!YTDLP) { console.error(`Unsupported platform ${platform}. Install yt-dlp and ffmpeg yourself.`); process.exit(1); }
const ytdlpPath = path.join(BIN, 'yt-dlp' + exe);
if (process.argv.includes('--if-newer') && fs.existsSync(ytdlpPath)) {
  const latest = (await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest', { redirect: 'manual' })).headers.get('location')?.split('/').pop();
  const have = execFileSync(ytdlpPath, ['--version'], { encoding: 'utf8' }).trim();
  if (!latest || latest === have) { console.log(`  yt-dlp ${have} is up to date`); process.exit(0); }
}
// The Python version first: the program's version number decides whether an update is still needed.
// server.js keeps one copy of it running (scripts/ytdlp_worker.py) so each lookup skips yt-dlp's
// 3-4 s start-up. Needs Python 3.10+ on PATH.
await downloadYtdlp('yt-dlp', path.join(BIN, 'yt-dlp.pyz'));
await downloadYtdlp(YTDLP, ytdlpPath);
if (platform !== 'win32') fs.chmodSync(ytdlpPath, 0o755);
console.log('  yt-dlp version:', execFileSync(ytdlpPath, ['--version'], { encoding: 'utf8' }).trim());

if (!onlyYtdlp) {
  if (!FFMPEG) {
    console.log('\n  On macOS install ffmpeg with Homebrew:  brew install ffmpeg rubberband');
  } else {
    const archive = path.join(BIN, FFMPEG);
    await download(`https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/${FFMPEG}`, archive);
    const tmp = path.join(BIN, '_ffmpeg');
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.mkdir(tmp);
    process.stdout.write('  extracting … ');
    // Windows' own tar reads .zip; the one that comes with Git doesn't, and stumbles over "C:"
    const tar = platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xf', archive, '-C', tmp]);
    const dir = path.join(tmp, fs.readdirSync(tmp)[0], 'bin');
    for (const name of ['ffmpeg', 'ffprobe']) {
      await fsp.rename(path.join(dir, name + exe), path.join(BIN, name + exe));
    }
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.rm(archive, { force: true });
    console.log('done');
    const filters = execFileSync(path.join(BIN, 'ffmpeg' + exe), ['-hide_banner', '-filters'], { encoding: 'utf8' });
    console.log('  rubberband pitch shifter:', /\brubberband\b/.test(filters) ? 'yes' : 'no');
  }
}
console.log('\nSetup complete. Start the app with:  npm start\n');
