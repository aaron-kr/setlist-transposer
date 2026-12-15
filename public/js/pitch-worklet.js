// Real-time pitch shifter (AudioWorklet): the same idea browser extensions like Transpose use.
// Phase vocoder: cut the sound into overlapping windows, FFT each one, move every frequency
// by the pitch ratio (keeping each partial's phase continuous), then inverse-FFT and overlap-add.
// Tempo is unchanged. Based on S. M. Bernsee's classic smbPitchShift algorithm.
//
// Parameter `pitch` = frequency ratio (2^(semitones/12)). 1 = bypass (bit-exact passthrough).
// Latency while shifting: FRAME - HOP samples (≈37 ms at 48 kHz); player.js compensates.

const FRAME = 2048;           // FFT size
const OSAMP = 8;              // overlap factor (quality vs CPU)
const HOP = FRAME / OSAMP;
const HALF = FRAME / 2;
const LATENCY = FRAME - HOP;
const TWO_PI = 2 * Math.PI;

// ---------- radix-2 complex FFT (in place, unnormalised; sign -1 forward, +1 inverse) ----------
const LOG2 = Math.log2(FRAME);
const REV = new Uint32Array(FRAME);
for (let i = 0; i < FRAME; i++) {
  let r = 0;
  for (let b = 0; b < LOG2; b++) r |= ((i >> b) & 1) << (LOG2 - 1 - b);
  REV[i] = r;
}
const COS = new Float64Array(HALF), SIN = new Float64Array(HALF);
for (let i = 0; i < HALF; i++) { COS[i] = Math.cos(TWO_PI * i / FRAME); SIN[i] = Math.sin(TWO_PI * i / FRAME); }

function fft(re, im, sign) {
  for (let i = 0; i < FRAME; i++) {
    const j = REV[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= FRAME; size <<= 1) {
    const half = size >> 1, step = FRAME / size;
    for (let start = 0; start < FRAME; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = COS[k * step], wi = sign * SIN[k * step];
        const a = start + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

const WINDOW = new Float64Array(FRAME);
for (let i = 0; i < FRAME; i++) WINDOW[i] = 0.5 - 0.5 * Math.cos(TWO_PI * i / FRAME);

class ChannelShifter {
  constructor(sampleRate) {
    this.freqPerBin = sampleRate / FRAME;
    this.expct = TWO_PI * HOP / FRAME;
    this.inFifo = new Float64Array(FRAME);
    this.outFifo = new Float64Array(FRAME);
    this.accum = new Float64Array(FRAME * 2);
    this.lastPhase = new Float64Array(HALF + 1);
    this.sumPhase = new Float64Array(HALF + 1);
    this.anaMag = new Float64Array(HALF + 1);
    this.anaFreq = new Float64Array(HALF + 1);
    this.synMag = new Float64Array(HALF + 1);
    this.synFreq = new Float64Array(HALF + 1);
    this.re = new Float64Array(FRAME);
    this.im = new Float64Array(FRAME);
    this.rover = LATENCY;
  }

  reset() {
    this.inFifo.fill(0); this.outFifo.fill(0); this.accum.fill(0);
    this.lastPhase.fill(0); this.sumPhase.fill(0); this.rover = LATENCY;
  }

  process(input, output, ratio) {
    for (let i = 0; i < input.length; i++) {
      this.inFifo[this.rover] = input[i];
      output[i] = this.outFifo[this.rover - LATENCY];
      if (++this.rover >= FRAME) { this.rover = LATENCY; this._frame(ratio); }
    }
  }

  _frame(ratio) {
    const { re, im, anaMag, anaFreq, synMag, synFreq, lastPhase, sumPhase, freqPerBin, expct } = this;
    for (let k = 0; k < FRAME; k++) { re[k] = this.inFifo[k] * WINDOW[k]; im[k] = 0; }
    fft(re, im, -1);

    // analysis: magnitude + true frequency of each bin
    for (let k = 0; k <= HALF; k++) {
      const mag = 2 * Math.hypot(re[k], im[k]);
      const phase = Math.atan2(im[k], re[k]);
      let d = phase - lastPhase[k];
      lastPhase[k] = phase;
      d -= k * expct;
      let qpd = Math.trunc(d / Math.PI);
      qpd += qpd >= 0 ? (qpd & 1) : -(qpd & 1);
      d -= Math.PI * qpd;
      anaMag[k] = mag;
      anaFreq[k] = k * freqPerBin + (OSAMP * d / TWO_PI) * freqPerBin;
    }

    // shift: move each bin's energy to bin k*ratio, scaling its frequency
    synMag.fill(0); synFreq.fill(0);
    for (let k = 0; k <= HALF; k++) {
      const j = Math.floor(k * ratio);
      if (j <= HALF) { synMag[j] += anaMag[k]; synFreq[j] = anaFreq[k] * ratio; }
    }

    // synthesis: accumulate phase from each bin's frequency, back to complex
    for (let k = 0; k <= HALF; k++) {
      let d = (synFreq[k] - k * freqPerBin) / freqPerBin;
      d = TWO_PI * d / OSAMP + k * expct;
      let p = sumPhase[k] + d;
      if (p > 1e6 || p < -1e6) p %= TWO_PI;   // keep precision over long songs
      sumPhase[k] = p;
      re[k] = synMag[k] * Math.cos(p);
      im[k] = synMag[k] * Math.sin(p);
    }
    for (let k = HALF + 1; k < FRAME; k++) { re[k] = 0; im[k] = 0; }
    fft(re, im, 1);

    const scale = 2 / (HALF * OSAMP);
    for (let k = 0; k < FRAME; k++) this.accum[k] += scale * WINDOW[k] * re[k];
    for (let k = 0; k < HOP; k++) this.outFifo[k] = this.accum[k];
    this.accum.copyWithin(0, HOP, HOP + FRAME);
    this.inFifo.copyWithin(0, HOP, FRAME);
  }
}

class PitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'pitch', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }];
  }
  constructor() {
    super();
    this.channels = [];
    this.bypassed = true;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0], output = outputs[0];
    const ratio = parameters.pitch[0];
    const bypass = Math.abs(ratio - 1) < 1e-4;
    if (bypass !== this.bypassed) { this.bypassed = bypass; for (const c of this.channels) c?.reset(); }
    for (let c = 0; c < output.length; c++) {
      const inp = input[c] || input[0];
      if (!inp) { output[c].fill(0); continue; }
      if (bypass) { output[c].set(inp); continue; }
      if (!this.channels[c]) this.channels[c] = new ChannelShifter(sampleRate);
      this.channels[c].process(inp, output[c], ratio);
    }
    return true;
  }
}

registerProcessor('pitch-shifter', PitchShifterProcessor);
