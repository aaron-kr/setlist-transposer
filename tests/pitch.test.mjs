// Offline test of the real-time pitch shifter (public/js/pitch-worklet.js) in Node.
//   1. A 440 Hz sine shifted by -2, +3, -5 semitones lands on the right frequency.
//   2. ratio 1 is a bit-exact passthrough.
//   3. Speed: how many times faster than real time it runs (must be ≫ 1 for live audio).
// Optional: node tests/pitch.test.mjs in.f32 out.f32 22050 -2   (process a raw mono float32 file)

import fs from 'node:fs';

let Processor;
globalThis.AudioWorkletProcessor = class {};
globalThis.registerProcessor = (_name, cls) => { Processor = cls; };

async function makeProcessor(sr) {
  globalThis.sampleRate = sr;
  await import(new URL('../public/js/pitch-worklet.js', import.meta.url) + '?sr=' + sr);
  return new Processor();
}

function run(proc, signal, ratio) {
  const out = new Float32Array(signal.length);
  for (let i = 0; i + 128 <= signal.length; i += 128) {
    const o = new Float32Array(128);
    proc.process([[signal.subarray(i, i + 128)]], [[o]], { pitch: new Float32Array([ratio]) });
    out.set(o, i);
  }
  return out;
}

// frequency by counting rising zero crossings with linear interpolation
function measureHz(x, sr, from) {
  let first = -1, last = -1, n = 0;
  for (let i = from + 1; i < x.length; i++) {
    if (x[i - 1] < 0 && x[i] >= 0) {
      const t = i - 1 + -x[i - 1] / (x[i] - x[i - 1]);
      if (first < 0) first = t; else n++;
      last = t;
    }
  }
  return n / ((last - first) / sr);
}

let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`); if (!ok) fails++; };

if (process.argv[2]) {
  const [, , inp, outp, sr, semis] = process.argv;
  const proc = await makeProcessor(Number(sr));
  const buf = fs.readFileSync(inp);
  const x = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const t0 = performance.now();
  const y = run(proc, x, 2 ** (Number(semis) / 12));
  const ms = performance.now() - t0;
  fs.writeFileSync(outp, Buffer.from(y.buffer));
  console.log(`processed ${(x.length / sr).toFixed(1)} s of audio in ${ms.toFixed(0)} ms (${(x.length / sr * 1000 / ms).toFixed(0)}× real time, one channel)`);
  process.exit(0);
}

const SR = 48000;
const proc = await makeProcessor(SR);
const sine = new Float32Array(SR * 3);
for (let i = 0; i < sine.length; i++) sine[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / SR);

for (const semis of [-2, 3, -5]) {
  const want = 440 * 2 ** (semis / 12);
  const got = measureHz(run(new Processor(), sine, 2 ** (semis / 12)), SR, SR);
  const cents = 1200 * Math.log2(got / want);
  check(`440 Hz ${semis > 0 ? '+' : ''}${semis} semitones → ${want.toFixed(1)} Hz`, Math.abs(cents) < 5, `(got ${got.toFixed(1)} Hz, ${cents.toFixed(1)} cents off)`);
}

const pass = run(new Processor(), sine, 1);
check('ratio 1 is a bit-exact passthrough', pass.every((v, i) => v === sine[i]));

// Loudness on a music-like signal (a chord of 24 partials). A single pure sine can be off by
// up to ±4 dB depending on the note (nearest-bin remapping); on real music it measured +0.84 dB.
const chord = new Float32Array(SR * 3);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let p = 0; p < 24; p++) {
  const f = 100 * 2 ** (rnd() * 5), a = 0.05 * rnd(), ph = rnd() * 6.28;
  for (let i = 0; i < chord.length; i++) chord[i] += a * Math.sin(2 * Math.PI * f * i / SR + ph);
}
for (const semis of [-5, -2, 3]) {
  const y = run(new Processor(), chord, 2 ** (semis / 12));
  let rIn = 0, rOut = 0;
  for (let i = SR; i < 3 * SR - 128; i++) { rIn += chord[i] ** 2; rOut += y[i] ** 2; }
  const db = 10 * Math.log10(rOut / rIn);
  check(`loudness within 1.5 dB on a chord (${semis > 0 ? '+' : ''}${semis})`, Math.abs(db) < 1.5, `(${db.toFixed(2)} dB)`);
}

const long = new Float32Array(SR * 30);
for (let i = 0; i < long.length; i++) long[i] = Math.sin(i * 0.05) * 0.3 + Math.sin(i * 0.013) * 0.3;
const t0 = performance.now();
run(new Processor(), long, 2 ** (-2 / 12));
const speed = 30000 / (performance.now() - t0);
check('runs ≥ 10× real time per channel', speed >= 10, `(${speed.toFixed(0)}×)`);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
