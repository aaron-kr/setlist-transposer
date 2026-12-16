// Key detection test on real audio files in cache/ (skips files that aren't there).
//   node tests/key.test.mjs                    run the built-in cases
//   node tests/key.test.mjs path/to/file.m4a   just print the detected key
//
// The expected keys are the commonly published keys of the original recordings. They were
// written from memory, so a "miss" can also mean the expectation is wrong; check by ear.
// The strongest check doesn't depend on that: a song and our own −2 transposition of it must
// be detected exactly 2 semitones apart.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectKey, NOTE_NAMES } from '../public/js/analyze.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FFMPEG = fs.existsSync(path.join(ROOT, 'bin', 'ffmpeg.exe')) ? path.join(ROOT, 'bin', 'ffmpeg.exe')
  : fs.existsSync(path.join(ROOT, 'bin', 'ffmpeg')) ? path.join(ROOT, 'bin', 'ffmpeg') : 'ffmpeg';
const SR = 11025;

export function decode(file) {
  const buf = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}
function srcFile(v) {
  const dir = path.join(ROOT, 'cache', 'src');
  const f = fs.existsSync(dir) && fs.readdirSync(dir).find(n => new RegExp(`^${v}\\.(m4a|webm|opus|mp3)$`).test(n));
  return f ? path.join(dir, f) : null;
}
function analyse(file) {
  const t0 = performance.now(); const x = decode(file); const t1 = performance.now();
  const k = detectKey(x, SR); const t2 = performance.now();
  return { ...k, decodeMs: t1 - t0, analyseMs: t2 - t1 };
}
const fmt = k => `${k.name.padEnd(4)} conf ${k.confidence.toFixed(2)}  (next: ${k.alternatives.map(a => a.name).join(', ')})  tuning ${k.tuningCents > 0 ? '+' : ''}${k.tuningCents}¢  [decode ${(k.decodeMs / 1000).toFixed(1)} s, analyse ${(k.analyseMs / 1000).toFixed(1)} s]`;

if (process.argv[2]) {
  for (const f of process.argv.slice(2)) console.log(path.basename(f).padEnd(28), fmt(analyse(f)));
  process.exit(0);
}

// [videoId, expected key of the original recording, label]
const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'key-cases.json'), 'utf8'));

let pass = 0, fail = 0, skipped = 0;
for (const c of CASES) {
  const file = srcFile(c.v);
  if (!file) { skipped++; continue; }
  const k = analyse(file);
  const ok = k.name === c.key;
  const relative = !ok && (k.mode !== (c.key.endsWith('m') ? 'minor' : 'major'));
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : relative ? 'MODE' : 'MISS'}  ${c.label.padEnd(44)} expected ${c.key.padEnd(4)} got ${fmt(k)}`);
}

// Transposition consistency: detect(original) − detect(our −2 render) must be exactly 2.
const orig = srcFile('XtwIT8JjddM'), shifted = path.join(ROOT, 'cache', 'out', 'XtwIT8JjddM_m2.mp3');
if (orig && fs.existsSync(shifted)) {
  const a = analyse(orig), b = analyse(shifted);
  const diff = ((a.tonic - b.tonic) % 12 + 12) % 12;
  const ok = diff === 2 && a.mode === b.mode;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  transposed −2 is detected 2 semitones lower: ${a.name} → ${b.name}`);
}
console.log(`\n${pass} passed, ${fail} missed${skipped ? `, ${skipped} skipped (not downloaded)` : ''}`);
console.log('Key names:', NOTE_NAMES.join(' '));
