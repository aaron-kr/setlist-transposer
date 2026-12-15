// Practice tools: A–B loop and count-in.
//
// A–B loop: set A and B (snapped to the nearest detected beat when beats are known); when
// playback passes B it jumps back to A. Works in video mode (YouTube's clock) and audio-only.
//
// Count-in: N clicks at the song's tempo, then playback starts exactly on the next beat.
// The media is seeked and paused *before* the clicks so it's buffered when it has to start.
// Clicks are scheduled on the Web Audio clock (sample-accurate); starting YouTube/<audio>
// adds a little of its own start-up delay, which can't be scheduled.

export class Practice extends EventTarget {
  /** @param {import('./player.js').SyncPlayer} player */
  constructor(player) {
    super();
    this.player = player;
    this.a = null; this.b = null; this.loop = false;
    this.beats = []; this.bpm = 0;
    this.counting = false;
    this.ctx = null;
    this._timer = setInterval(() => this._tick(), 40);
  }

  /** New song: forget the loop, take its beats/tempo (may arrive later). */
  reset() { this.a = this.b = null; this.loop = false; this.beats = []; this.bpm = 0; this._cancelCount(); this._emit(); }
  setRhythm(beats, bpm) { this.beats = beats || []; this.bpm = bpm || 0; this._emit(); }

  snap(t) {
    if (!this.beats.length) return t;
    let lo = 0, hi = this.beats.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (this.beats[mid] < t) lo = mid; else hi = mid; }
    const b = Math.abs(this.beats[lo] - t) <= Math.abs(this.beats[hi] - t) ? this.beats[lo] : this.beats[hi];
    return Math.abs(b - t) < 0.75 ? b : t; // only snap if a beat is close
  }

  setA(t = this.player.currentTime) {
    this.a = Math.max(0, this.snap(t));
    if (this.b != null && this.b <= this.a + 0.5) this.b = null;
    this._emit();
  }
  setB(t = this.player.currentTime) {
    const b = this.snap(t);
    if (this.a == null) this.a = 0;
    if (b <= this.a + 0.5) return false;
    this.b = b; this.loop = true; this._emit();
    return true;
  }
  setSection(a, b) { this.a = a; this.b = b; this.loop = true; this._emit(); this.player.seek(a); }
  toggleLoop() { if (this.a != null && this.b != null) { this.loop = !this.loop; this._emit(); } }
  clear() { this.a = this.b = null; this.loop = false; this._emit(); }

  _tick() {
    if (!this.loop || this.a == null || this.b == null || this.counting) return;
    const p = this.player;
    if (p.paused) return;
    const t = p.currentTime;
    if (t >= this.b - 0.03 || t < this.a - 2) p.seek(this.a);
  }

  // ---------- count-in ----------
  _ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    this.ctx.resume?.();
    return this.ctx;
  }
  _click(at, accent) {
    const ctx = this.ctx, osc = ctx.createOscillator(), g = ctx.createGain();
    osc.frequency.value = accent ? 1600 : 1000;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(accent ? 0.9 : 0.6, at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.001, at + 0.06);
    osc.connect(g).connect(ctx.destination);
    osc.start(at); osc.stop(at + 0.07);
  }

  /** Call from a tap. Starts from A (if set) or the current position, snapped to a beat. */
  async countIn(n = 4) {
    if (!this.bpm) throw new Error('Tempo not known yet');
    this._cancelCount();
    const ctx = this._ensureCtx();
    const p = this.player;
    p.unlock();
    const start = this.snap(this.a != null ? this.a : p.currentTime);
    const period = 60 / this.bpm;
    this.counting = true; this._emit();
    const token = this._countToken = {};
    p.pause();
    p.seek(start);
    await new Promise(r => setTimeout(r, 250)); // let the seek settle/buffer
    if (token !== this._countToken) return;
    const t0 = ctx.currentTime + 0.1;
    for (let i = 0; i < n; i++) this._click(t0 + i * period, i === 0);
    const startIn = (t0 + n * period - ctx.currentTime) * 1000;
    this._startTimer = setTimeout(() => {
      if (token !== this._countToken) return;
      p.play();
      this.counting = false; this._emit();
    }, Math.max(0, startIn));
  }
  _cancelCount() {
    this._countToken = null; clearTimeout(this._startTimer);
    if (this.counting) { this.counting = false; this._emit(); }
  }

  _emit() { this.dispatchEvent(new CustomEvent('change')); }
}
