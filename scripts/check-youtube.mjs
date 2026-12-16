// Will YouTube work from this computer? Run it on a server before moving there:  npm run check-youtube
// Looks up five songs and downloads the first part of each, the way the app does.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin');
const exe = ['yt-dlp.exe', 'yt-dlp'].map(n => path.join(BIN, n)).find(fs.existsSync);
if (!exe) { console.error('Run "npm run setup" first.'); process.exit(1); }
const lookup = v => new Promise((ok, no) => execFile(exe, ['-f', 'bestaudio[ext=m4a]/bestaudio', '-g', '--no-playlist', '--no-warnings', '--', v], { timeout: 90000 },
  (e, out, err) => e ? no(new Error(err.trim().split('\n').pop().slice(0, 200) || e.message)) : ok(out.trim().split('\n')[0])));
let good = 0;
const songs = ['XtwIT8JjddM', 'nQWFzMvCfLE', 'n0FBb6hnwTo', 'izrk-erhDdk', 'hKgBtZru4HA'];
for (const v of songs) {
  try {
    const r = await fetch(await lookup(v), { headers: { 'User-Agent': 'Mozilla/5.0', Range: 'bytes=0-1048575' } });
    const size = (await r.arrayBuffer()).byteLength;
    if (!r.ok || size < 100000) throw new Error(`YouTube answered ${r.status}`);
    good++; console.log(`OK      ${v}`);
  } catch (e) { console.log(`FAILED  ${v}  ${e.message}`); }
}
console.log(good === songs.length ? '\nYouTube works from here today. Run this again over a few days before relying on it.'
  : `\n${good} of ${songs.length} worked. YouTube is blocking this computer at least partly, so run the server on a home connection instead.`);
process.exit(good === songs.length ? 0 : 1);
