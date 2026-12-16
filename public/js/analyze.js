// Musical key and tempo detection from audio. Runs in the browser (analyze-worker.js) for Drive and
// local files, and on the server for YouTube videos.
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

// FFT tables per size (cached)
const tables = new Map();
function fftTables(n) {
  if (tables.has(n)) return tables.get(n);
  const log2n = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < log2n; b++) r |= ((i >> b) & 1) << (log2n - 1 - b); rev[i] = r; }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  const win = new Float64Array(n);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
  const t = { rev, cos, sin, win };
  tables.set(n, t);
  return t;
}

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

// ---------------------------------------------------------------------------------------------
// Tempo (BPM) and beat positions.
//
// 1. Onset strength: how much the (log-compressed) spectrum *rises* from one 12 ms frame to the
//    next. Drums, strums and new chords make peaks.
// 2. Tempo: autocorrelation of that curve (how well it lines up with itself shifted by one beat),
//    plus its half and double, weighted by a broad preference around 90 BPM (worship songs are
//    mostly 60-150). Half/double-tempo confusion is the classic error, so both alternatives are
//    returned for a one-tap correction in the UI.
// 3. Beats: dynamic-programming beat tracker (Ellis 2007). It picks onset peaks spaced about one
//    beat apart, so it follows a live band that drifts a little instead of a rigid grid.
// ---------------------------------------------------------------------------------------------
const ON_N = 1024, ON_HOP = 128;
const ONSET_LAG = 0.0367; // s, see detectTempo

function onsetEnvelope(x, sr) {
  const { rev, cos, sin, win } = fftTables(ON_N);
  const hi = Math.min(ON_N / 2, Math.round(5000 / (sr / ON_N)));
  const frame = new Float64Array(ON_N), re = new Float64Array(ON_N), im = new Float64Array(ON_N);
  let prev = new Float64Array(hi), cur = new Float64Array(hi);
  const frames = Math.max(0, Math.floor((x.length - ON_N) / ON_HOP));
  const env = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    const s = f * ON_HOP;
    for (let i = 0; i < ON_N; i++) frame[i] = x[s + i] * win[i];
    fftMag(frame, re, im, rev, cos, sin);
    let flux = 0;
    for (let k = 1; k < hi; k++) {
      cur[k] = Math.log1p(1000 * Math.hypot(re[k], im[k]));
      const d = cur[k] - prev[k];
      if (d > 0) flux += d;
    }
    env[f] = f ? flux : 0;
    [prev, cur] = [cur, prev];
  }
  // remove the slowly varying level (local mean over ~1 s), keep only the peaks above it
  const fps = sr / ON_HOP, w = Math.round(fps);
  const out = new Float64Array(frames);
  let acc = 0;
  for (let i = 0; i < frames; i++) {
    acc += env[i];
    if (i >= w) acc -= env[i - w];
    const mean = acc / Math.min(i + 1, w);
    out[i] = Math.max(0, env[i] - mean);
  }
  let sd = 0; for (const v of out) sd += v * v;
  sd = Math.sqrt(sd / (frames || 1)) || 1;
  for (let i = 0; i < frames; i++) out[i] /= sd;
  return { env: out, fps };
}

function autocorr(env, maxLag) {
  const n = env.length, ac = new Float64Array(maxLag + 2);
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += env[i] * env[i - lag];
    ac[lag] = s / (n - lag);
  }
  return ac;
}
const acAt = (ac, lag) => { // linear interpolation between integer lags
  const i = Math.floor(lag), f = lag - i;
  return i + 1 < ac.length ? ac[i] * (1 - f) + ac[i + 1] * f : 0;
};

export function detectTempo(x, sr, { minBpm = 50, maxBpm = 200 } = {}) {
  const { env, fps } = onsetEnvelope(x, sr);
  const maxLag = Math.ceil(60 * fps / minBpm * 2) + 2;
  const ac = autocorr(env, maxLag);

  // score every candidate tempo in 0.1 BPM steps
  let best = null;
  const scores = [];
  for (let b10 = minBpm * 10; b10 <= maxBpm * 10; b10++) {
    const bpm = b10 / 10, lag = 60 * fps / bpm;
    const pulse = acAt(ac, lag) + 0.5 * acAt(ac, 2 * lag) + 0.25 * acAt(ac, lag / 2);
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 90) / 0.8) ** 2);
    const score = pulse * prior;
    scores.push({ bpm, score, pulse });
    if (!best || score > best.score) best = { bpm, score, pulse };
  }
  // refine: parabola through the neighbours
  const i = scores.findIndex(s => s.bpm === best.bpm);
  if (i > 0 && i < scores.length - 1) {
    const a = scores[i - 1].score, b = scores[i].score, c = scores[i + 1].score;
    const p = 0.5 * (a - c) / ((a - 2 * b + c) || 1e-12);
    if (Math.abs(p) < 1) best.bpm += p * 0.1;
  }
  // Half or double tempo can't be decided reliably from the audio: in the worship ballads tested,
  // the off-beat strums were as strong as the beats (ratio 0.96-1.12), the same as a click track
  // at double speed. So the prior decides (60-75 BPM ballads come out right), and the UI offers
  // a one-tap ½× / 2× correction that leaders save. `between` is reported for diagnosis only.
  const lagBest = 60 * fps / best.bpm;
  const between = acAt(ac, lagBest / 2) / (acAt(ac, lagBest) || 1e-12);

  const mean = scores.reduce((s, v) => s + v.score, 0) / scores.length;
  const confidence = Math.max(0, Math.min(1, (best.score / (mean || 1) - 1.5) / 3));

  // Frame f compares the window starting at f·HOP with the previous one; a click registers
  // ~37 ms before the window centre (measured on click tracks at 63/96/128 BPM: −36.0…−37.1 ms).
  const beats = trackBeats(env, fps, 60 * fps / best.bpm).map(f => (f * ON_HOP + ON_N / 2) / sr + ONSET_LAG);
  // Tempo from the tracked beats (median spacing) is steadier than the global estimate.
  const gaps = beats.slice(1).map((t, k) => t - beats[k]).sort((p, q) => p - q);
  const median = gaps.length ? gaps[gaps.length >> 1] : 60 / best.bpm;
  const bpm = gaps.length > 8 ? 60 / median : best.bpm;
  return {
    bpm: Math.round(bpm * 10) / 10,
    half: Math.round(bpm * 5) / 10,
    double: Math.round(bpm * 20) / 10,
    confidence: Number(confidence.toFixed(2)),
    between: Number(between.toFixed(2)),
    beats: beats.map(t => Math.round(t * 1000) / 1000),
  };
}

function trackBeats(env, fps, period, tightness = 100) {
  const n = env.length;
  if (n < period * 4) return [];
  const score = new Float64Array(n), back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2), hi = Math.round(period * 2);
  for (let t = 0; t < n; t++) {
    let bestV = 0, bestI = -1; // allow starting fresh anywhere (bestV 0)
    for (let tau = t - hi; tau <= t - lo; tau++) {
      if (tau < 0) continue;
      const l = Math.log((t - tau) / period);
      const v = score[tau] - tightness * l * l;
      if (v > bestV) { bestV = v; bestI = tau; }
    }
    score[t] = env[t] + bestV;
    back[t] = bestI;
  }
  // end on the best-scoring frame within the last beat, then walk back
  let t = n - 1, bestEnd = -Infinity;
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i] > bestEnd) { bestEnd = score[i]; t = i; }
  const beats = [];
  while (t >= 0) { beats.push(t); t = back[t]; }
  return beats.reverse();
}
