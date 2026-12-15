// Downloads yt-dlp and ffmpeg (with the high-quality rubberband pitch shifter) into ./bin
// Usage: npm run setup            (first install)
//        npm run update-ytdlp     (YouTube changes often — run this if downloads start failing)

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin');
const onlyYtdlp = process.argv.includes('--ytdlp-only');
const { platform, arch } = process;

const YTDLP = {
  win32: 'yt-dlp.exe',
  linux: arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux',
  darwin: 'yt-dlp_macos',
}[platform];

// yt-dlp's own FFmpeg builds (GPL variant includes librubberband)
const FFMPEG = {
  win32: 'ffmpeg-master-latest-win64-gpl.zip',
  linux: arch === 'arm64' ? 'ffmpeg-master-latest-linuxarm64-gpl.tar.xz' : 'ffmpeg-master-latest-linux64-gpl.tar.xz',
}[platform];

async function download(url, dest) {
  process.stdout.write(`  downloading ${path.basename(dest)} … `);
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} for ${url}`);
  await fsp.writeFile(dest, Buffer.from(await r.arrayBuffer()));
  console.log(`${((await fsp.stat(dest)).size / 1e6).toFixed(1)} MB`);
}

await fsp.mkdir(BIN, { recursive: true });
const exe = platform === 'win32' ? '.exe' : '';

if (!YTDLP) { console.error(`Unsupported platform ${platform}. Install yt-dlp and ffmpeg yourself.`); process.exit(1); }
const ytdlpPath = path.join(BIN, 'yt-dlp' + exe);
await download(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${YTDLP}`, ytdlpPath);
if (platform !== 'win32') fs.chmodSync(ytdlpPath, 0o755);
console.log('  yt-dlp version:', execFileSync(ytdlpPath, ['--version'], { encoding: 'utf8' }).trim());
// The same yt-dlp as a Python zip app: server.js keeps one copy running (scripts/ytdlp_worker.py)
// so each lookup skips yt-dlp's 3-4 s start-up. Needs Python 3.10+ on PATH.
await download('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp', path.join(BIN, 'yt-dlp.pyz'));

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
    execFileSync('tar', ['-xf', archive, '-C', tmp]); // Windows 10+ ships bsdtar, which reads .zip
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
