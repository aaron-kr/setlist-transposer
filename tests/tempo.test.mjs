// Tempo/beat detection test.
//  1. Synthetic click tracks at known tempos: BPM within 1%, beats within 30 ms of the clicks.
//  2. A real song and the same song sped up 10% with ffmpeg (atempo=1.1, pitch unchanged):
//     the detected BPM must scale by 1.10 (±2%). This needs no "true" BPM.
//  3. Real recordings vs the BPMs commonly published for them (from memory, so a miss may be the
//     expectation's fault; half/double-tempo answers are reported as such).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectTempo } from '../public/js/analyze.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FFMPEG = ['ffmpeg.exe', 'ffmpeg'].map(n => path.join(ROOT, 'bin', n)).find(fs.existsSync) || 'ffmpeg';
const SR = 11025;
const decode = (file, extra = []) => {
  const buf = execFileSync(FFMPEG, ['-v', 'error', '-i', file, ...extra, '-vn', '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (buf.byteLength & ~3)));
};
const srcFile = v => {
  const dir = path.join(ROOT, 'cache', 'src');
  const f = fs.existsSync(dir) && fs.readdirSync(dir).find(n => new RegExp(`^${v}\\.(m4a|webm)$`).test(n));
  return f ? path.join(dir, f) : null;
};

let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`); if (!ok) fails++; };

// 1. synthetic: a soft pad plus short noise clicks on every beat (accent on beat 1)
for (const bpm of [63, 73, 96, 128]) {
  const secs = 40, x = new Float32Array(SR * secs), period = 60 / bpm, start = 0.37;
  let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < x.length; i++) x[i] = 0.05 * Math.sin(2 * Math.PI * 220 * i / SR);
  const clicks = [];
  for (let t = start, n = 0; t < secs - 0.1; t += period, n++) {
    clicks.push(t);
    const s = Math.round(t * SR), amp = n % 4 === 0 ? 0.9 : 0.6;
    for (let j = 0; j < 300; j++) x[s + j] += amp * rnd() * Math.exp(-j / 60);
  }
  const r = detectTempo(x, SR);
  const err = Math.abs(r.bpm - bpm) / bpm;
  const octave = Math.abs(r.double - bpm) / bpm < 0.01 || Math.abs(r.half - bpm) / bpm < 0.01;
  const inner = r.beats.filter(t => t > 2 && t < secs - 2);
  const off = inner.map(t => Math.min(...clicks.map(c => Math.abs(c - t))));
  const worst = Math.max(...off);
  // Half/double tempo is a known, accepted ambiguity (the UI has ½× / 2×): reported, not failed.
  // The beats found must still sit on real clicks.
  const ok = (err < 0.01 || octave) && worst < 0.03;
  check(`click track ${bpm} BPM${err >= 0.01 && octave ? ' [HALF/DOUBLE]' : ''}`, ok, `(got ${r.bpm}, beats off by ≤ ${(worst * 1000).toFixed(0)} ms, ${inner.length} beats)`);
}

// 2. speed-up consistency on a real song
const song = srcFile('XtwIT8JjddM');
if (song) {
  const a = detectTempo(decode(song), SR), b = detectTempo(decode(song, ['-af', 'atempo=1.1']), SR);
  const ratio = b.bpm / a.bpm;
  check('same song 10% faster → BPM × 1.10', Math.abs(ratio - 1.1) < 0.022, `(${a.bpm} → ${b.bpm}, ratio ${ratio.toFixed(3)})`);
}

// 3. real recordings
const cases = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'key-cases.json'), 'utf8')).filter(c => c.bpm);
for (const c of cases) {
  const f = srcFile(c.v); if (!f) continue;
  const t0 = performance.now(); const r = detectTempo(decode(f), SR); const ms = performance.now() - t0;
  const near = (x, y) => Math.abs(x - y) / y < 0.04;
  const verdict = near(r.bpm, c.bpm) ? 'PASS' : near(r.half, c.bpm) || near(r.double, c.bpm) ? 'OCTV' : 'MISS';
  if (verdict === 'MISS') fails++;
  console.log(`${verdict}  ${c.label.padEnd(44)} expected ${String(c.bpm).padEnd(4)} got ${r.bpm} (½ ${r.half}, 2× ${r.double}) conf ${r.confidence} between ${r.between}  [${(ms / 1000).toFixed(1)} s incl. decode]`);
}
console.log(fails ? `${fails} FAILED/MISSED` : 'all passed');
process.exit(fails ? 1 : 0);
