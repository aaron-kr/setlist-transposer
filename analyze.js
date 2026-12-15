// Musical key detection from audio (runs on the server, once per song).
//
// 1. Spectrum of overlapping 0.74 s windows (8192-point FFT at 11025 Hz → 1.35 Hz resolution,
//    enough to separate semitones down to ~C2).
// 2. Keep spectral peaks between C2 and C7 and fold them into 12 pitch classes (a "chromagram"),
//    after estimating the recording's tuning (many recordings aren't exactly A=440).
// 3. Correlate the song's average pitch-class profile with major and minor key profiles in all
//    12 rotations; the best match is the key. Confidence = how far ahead of the runner-up it is.

export const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

// Key profiles (Temperley-Kostka-Payne, from a corpus of real music; index 0 = tonic)
const PROFILES = {
  major: [0.748, 0.060, 0.488, 0.082, 0.670, 0.460, 0.096, 0.715, 0.104, 0.366, 0.057, 0.400],
  minor: [0.712, 0.084, 0.474, 0.618, 0.049, 0.460, 0.105, 0.747, 0.404, 0.067, 0.133, 0.330],
};

const N = 8192, HOP = 4096;

function fftMag(frame, re, im, rev, cos, sin) {
  const n = frame.length;
  for (let i = 0; i < n; i++) { re[rev[i]] = frame[i]; im[rev[i]] = 0; }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let s = 0; s < n; s += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = -sin[k * step];
        const a = s + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

const clamp01 = v => Math.max(0, Math.min(1, v));

function pearson(a, b) {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return num / Math.sqrt(da * db || 1);
}

/**
 * @param {Float32Array} x mono samples
 * @param {number} sr sample rate (11025 recommended)
 */
export function detectKey(x, sr) {
  const log2n = Math.log2(N);
  const rev = new Uint32Array(N);
  for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < log2n; b++) r |= ((i >> b) & 1) << (log2n - 1 - b); rev[i] = r; }
  const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
  for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / N); sin[i] = Math.sin(2 * Math.PI * i / N); }
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);

  const lo = Math.ceil(65.4 / (sr / N)), hi = Math.min(N / 2 - 2, Math.floor(2093 / (sr / N)));
  const frame = new Float64Array(N), re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(N / 2);

  // pass 1: collect spectral peaks (frequency, weight) per frame
  const peaks = []; // [frameIdx, midi(float), weight]
  let frames = 0;
  for (let start = 0; start + N <= x.length; start += HOP, frames++) {
    let energy = 0;
    for (let i = 0; i < N; i++) { frame[i] = x[start + i] * win[i]; energy += frame[i] * frame[i]; }
    if (energy < 1e-6) continue; // silence
    fftMag(frame, re, im, rev, cos, sin);
    let mean = 0;
    for (let k = lo; k <= hi; k++) { mag[k] = Math.hypot(re[k], im[k]); mean += mag[k]; }
    mean /= hi - lo + 1;
    for (let k = lo + 1; k < hi; k++) {
      const m = mag[k];
      if (m > mag[k - 1] && m >= mag[k + 1] && m > 2 * mean) {
        // parabolic interpolation for the exact peak frequency
        const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(m + 1e-12), c = Math.log(mag[k + 1] + 1e-12);
        const p = 0.5 * (a - c) / (a - 2 * b + c || 1e-12);
        const f = (k + p) * sr / N;
        peaks.push(frames, 69 + 12 * Math.log2(f / 440), Math.sqrt(m));
      }
    }
  }

  // pass 2: tuning = weighted circular mean of each peak's offset from the nearest semitone
  let sx = 0, sy = 0;
  for (let i = 0; i < peaks.length; i += 3) {
    const d = peaks[i + 1] - Math.round(peaks[i + 1]);
    sx += peaks[i + 2] * Math.cos(2 * Math.PI * d); sy += peaks[i + 2] * Math.sin(2 * Math.PI * d);
  }
  const tuning = Math.atan2(sy, sx) / (2 * Math.PI); // semitones, −0.5..0.5

  // pass 3: per-frame chroma (normalised so loud passages don't dominate), summed
  const total = new Float64Array(12);
  const cur = new Float64Array(12);
  let curFrame = -1;
  const flush = () => {
    const s = cur.reduce((a, b) => a + b, 0);
    if (s > 0) for (let j = 0; j < 12; j++) total[j] += cur[j] / s;
    cur.fill(0);
  };
  for (let i = 0; i < peaks.length; i += 3) {
    if (peaks[i] !== curFrame) { flush(); curFrame = peaks[i]; }
    const midi = peaks[i + 1] - tuning;
    const nearest = Math.round(midi), off = midi - nearest;
    const w = peaks[i + 2] * Math.exp(-(off * off) / (2 * 0.15 * 0.15)); // trust in-tune peaks more
    cur[((nearest % 12) + 12) % 12] += w;
  }
  flush();

  // pass 4: correlate with all 24 keys
  const scores = [];
  for (const mode of ['major', 'minor']) {
    for (let t = 0; t < 12; t++) {
      const rotated = Array.from({ length: 12 }, (_, j) => total[(j + t) % 12]);
      scores.push({ tonic: t, mode, score: pearson(rotated, PROFILES[mode]) });
    }
  }
  scores.sort((a, b) => b.score - a.score);
  const [best, second] = scores;
  const name = k => NOTE_NAMES[k.tonic] + (k.mode === 'minor' ? 'm' : '');
  const chroma = Array.from(total, v => v / Math.max(...total));
  return {
    tonic: best.tonic,
    mode: best.mode,
    name: name(best),
    // Calibrated on 9 worship recordings: the winner led the runner-up (almost always the
    // dominant key) by 0.17-0.33 with scores 0.93-0.98. Gap 0.23+ → 1.0; gap ≤ 0.03 → 0.
    confidence: clamp01((best.score - second.score - 0.03) / 0.2) * clamp01((best.score - 0.6) / 0.3),
    score: best.score,
    alternatives: scores.slice(1, 4).map(s => ({ name: name(s), tonic: s.tonic, mode: s.mode, score: Number(s.score.toFixed(3)) })),
    tuningCents: Math.round(tuning * 100),
    chroma: chroma.map(v => Number(v.toFixed(3))),
    seconds: Math.round(x.length / sr),
  };
}
