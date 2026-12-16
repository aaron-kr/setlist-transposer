// SyncPlayer: the YouTube video you see + the transposed audio you hear, in real time.
//
// A page can't process the audio inside a YouTube iframe (it's cross-origin), so for a
// transposed key we:
//   1. stream the same video's audio through our server (/api/stream, starts in ~1 s),
//   2. pitch-shift it live in the browser (Web Audio + pitch-worklet.js, like the Transpose
//      extension does inside youtube.com). Changing key is instant: it's one parameter,
//   3. mute the YouTube player (video, lyrics and subtitles keep showing) and keep our audio
//      locked to the video's clock. You use YouTube's own play/pause/seek/speed controls.
// Key 0 is just the normal YouTube player.
// Audio-only mode plays our stream alone, so it keeps going with the phone screen off.

const S = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
const SHIFT_LATENCY_SAMPLES = 2048 - 256; // FRAME - HOP in pitch-worklet.js

let ytApi;
export function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve();
  if (ytApi) return ytApi;
  ytApi = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => reject(new Error('Could not load the YouTube player'));
    document.head.appendChild(s);
  });
  return ytApi;
}

// Phones only allow audio that starts from a tap. Playing a tiny silent clip on the first tap
// unlocks the <audio> element so later automatic starts work.
const SILENT = (() => {
  const n = 800, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 8000, true); dv.setUint32(28, 16000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
})();

export class SyncPlayer extends EventTarget {
  /** @param {{mount: HTMLElement, audio: HTMLAudioElement, trackUrl: (v:string)=>string|Promise<string>, workletUrl: string, isVideo?: (v:string)=>boolean}} o */
  constructor({ mount, audio, trackUrl, workletUrl, isVideo = () => true }) {
    super();
    this.mount = mount;
    this.audio = audio;
    this.trackUrl = trackUrl;
    this.isVideo = isVideo; // false for recordings without a YouTube video: sound only
    this.workletUrl = workletUrl;
    this.yt = null;
    this.ytReady = null;
    this.v = null;
    this.k = 0;
    this.audioOnly = false;
    this.forced = false;      // audio-only because the video can't be embedded
    this.streamV = null;      // video id whose stream is loaded in <audio>
    this.transposed = false;  // video muted + audio following it
    this.token = 0;           // changes on every load; stale async work checks it
    this.unlocked = false;
    this.volume = 1;
    this.ctx = null; this.shifter = null; this.gain = null; this._graph = null;
    this._vt = null;          // our running estimate of the video clock {t, at, rate}
    this._timer = null;

    audio.addEventListener('ended', () => { if (this.audioOnly && this._real()) this._emit('ended'); });
    for (const ev of ['play', 'pause', 'playing', 'waiting']) audio.addEventListener(ev, () => this._emit('state'));
    audio.addEventListener('timeupdate', () => { if (this.audioOnly) this._emit('time'); });
    audio.addEventListener('error', () => {
      if (!this._real()) return;
      this._status('error', 'Could not load the audio stream' + (this.audioOnly ? '' : '; playing the original key'));
      this._setTransposed(false);
    });
  }

  // ---------- public API ----------
  /** Call from a tap/click: lets phones start audio later without another tap. */
  unlock() {
    this._ensureGraph();
    this.ctx?.resume?.().catch(() => {});
    if (this.unlocked) return;
    this.unlocked = true;
    if (!this.audio.getAttribute('src')) { this.audio.src = SILENT; this.audio.play().catch(() => {}); }
  }

  async load(v, k, { autoplay = true, start = 0 } = {}) {
    this.v = v; this.k = k;
    this.wantPlay = autoplay;
    const token = ++this.token;
    if (this.forced) { this.forced = false; this.audioOnly = false; this._emit('modechange'); }
    this._setTransposed(false);
    this._stopAudio();
    this._applyPitch();
    if (!this.isVideo(v) && !this.audioOnly) { this.audioOnly = true; this.forced = true; this._emit('modechange'); }
    if (this.audioOnly) {
      this._pauseVideo();
      return this._startStream(token, { at: start, autoplay });
    }
    await this._ensureYT(v, autoplay, start);
    if (token !== this.token) return;
    if (this.yt.getVideoData?.().video_id !== v) {
      autoplay ? this.yt.loadVideoById({ videoId: v, startSeconds: start }) : this.yt.cueVideoById({ videoId: v, startSeconds: start });
    }
    if (k) this._startStream(token);
    else this._status('original');
  }

  /** Instant: just changes the shifter's pitch (and switches between YouTube/our audio at 0). */
  setKey(k) {
    if (k === this.k || !this.v) return;
    this.k = k;
    this._applyPitch();
    if (this.audioOnly) {
      if (k && !this.shifter) { this._startStream(this.token, { at: this.currentTime, autoplay: !this.paused }); return; }
      this._status(k ? 'transposed' : 'original'); return;
    }
    if (!k) { this._setTransposed(false); this._status('original'); return; }
    if (this.transposed) { this._status('transposed'); return; }
    this._startStream(this.token);
  }

  setAudioOnly(on) {
    if (on === this.audioOnly || (this.v && !this.isVideo(this.v))) return;
    // While a video is still loading it looks paused, but it is about to play.
    const s = this.yt?.getPlayerState?.();
    const loading = !this.audioOnly && this.wantPlay && (s === undefined || s === S.UNSTARTED || s === S.CUED);
    const at = loading ? 0 : this.currentTime;
    const wasPlaying = loading || !this.paused;
    this._setTransposed(false);
    this.audioOnly = on;
    this.forced = false;
    if (!this.v) return;
    const token = ++this.token;
    if (on) {
      this._pauseVideo();
      this._startStream(token, { at, autoplay: wasPlaying });
    } else {
      this.audio.pause();
      if (this.yt) { this.yt.seekTo(at, true); wasPlaying ? this.yt.playVideo() : this.yt.pauseVideo(); }
      else this._ensureYT(this.v, wasPlaying, at);
      if (this.k) this._startStream(token); else this._status('original');
    }
  }

  play() {
    this.wantPlay = true;
    this.unlock();
    if (this.audioOnly) { if (this._real()) this.audio.play().catch(e => this._blocked(e)); }
    else this.yt?.playVideo();
  }
  pause() {
    this.wantPlay = false;
    if (this.audioOnly) this.audio.pause();
    else this.yt?.pauseVideo();
  }
  toggle() { this.paused ? this.play() : this.pause(); }
  restart() { this.seek(0); this.play(); }
  seek(t) {
    if (this.audioOnly) { if (this._real()) this.audio.currentTime = t; }
    else { this.yt?.seekTo(t, true); if (this.transposed) this.audio.currentTime = t + this._latency(); }
  }
  setVolume(v) {
    this.volume = v;
    if (this.gain) this.gain.gain.value = v; else this.audio.volume = v;
    if (this.yt?.setVolume && !this.transposed) this.yt.setVolume(Math.round(v * 100));
  }

  get paused() {
    if (this.audioOnly) return !this._real() || this.audio.paused;
    const s = this.yt?.getPlayerState?.();
    return !(s === S.PLAYING || s === S.BUFFERING);
  }
  get currentTime() {
    if (this.audioOnly) return this._real() ? this.audio.currentTime : 0;
    return this.yt?.getCurrentTime?.() || 0;
  }
  get duration() {
    if (this.audioOnly) return this._real() ? this.audio.duration || 0 : 0;
    return this.yt?.getDuration?.() || 0;
  }

  // ---------- audio graph ----------
  _ensureGraph() {
    if (this._graph) return this._graph;
    const AC = window.AudioContext || window.webkitAudioContext;
    // Browsers offer audioWorklet only on https:// or localhost (not http://192.168.x.x).
    if (!AC || !window.AudioWorkletNode || window.isSecureContext === false) {
      this._graph = Promise.reject(new Error(window.isSecureContext === false
        ? 'Transposing needs a secure https:// address (see README: Letting the band reach it)'
        : 'This browser can’t transpose in real time'));
      this._graph.catch(() => {});
      return this._graph;
    }
    this.ctx = new AC({ latencyHint: 'playback' });
    this._graph = this.ctx.audioWorklet.addModule(this.workletUrl).then(() => {
      this.shifter = new AudioWorkletNode(this.ctx, 'pitch-shifter', { outputChannelCount: [2] });
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume;
      this.audio.volume = 1;
      this.ctx.createMediaElementSource(this.audio).connect(this.shifter).connect(this.gain).connect(this.ctx.destination);
      this._applyPitch();
    });
    this._graph.catch(() => {});
    return this._graph;
  }
  _applyPitch() {
    if (!this.shifter) return;
    this.shifter.parameters.get('pitch').setValueAtTime(Math.pow(2, this.k / 12), this.ctx.currentTime);
  }
  _latency() { return this.k && this.ctx ? SHIFT_LATENCY_SAMPLES / this.ctx.sampleRate : 0; }

  // Load our stream for this.v; then either play it (audio-only) or lock it to the video.
  async _startStream(token, { at = 0, autoplay = true } = {}) {
    this._status('loading');
    try { await this._ensureGraph(); }
    catch (e) {
      if (token !== this.token) return;
      if (this.k || !this.audioOnly) { this._status('error', e.message); return; } // original key plays fine without it
    }
    if (token !== this.token) return;
    this.ctx?.resume().catch(() => {});
    this._applyPitch();
    if (this.streamV !== this.v) {
      let url;
      try { url = await this.trackUrl(this.v); }
      catch (e) { if (token === this.token) this._status('error', e.message); return; }
      if (token !== this.token) return;
      this.audio.src = url;
      this.streamV = this.v;
    }
    if (this.audio.readyState < 3) {
      const ok = await new Promise(resolve => {
        const done = r => { this.audio.removeEventListener('canplay', yes); this.audio.removeEventListener('error', no); clearTimeout(t); resolve(r); };
        const yes = () => done(true), no = () => done(false);
        const t = setTimeout(() => done(false), 45000);
        this.audio.addEventListener('canplay', yes);
        this.audio.addEventListener('error', no);
      });
      if (token !== this.token) return;
      if (!ok) { this._status('error', 'Could not load the audio stream' + (this.audioOnly ? '' : '; playing the original key')); return; }
    }
    if (this.audioOnly) {
      if (at > 0) this.audio.currentTime = at;
      if (autoplay) await this.audio.play().catch(e => this._blocked(e));
      this._status(this.k ? 'transposed' : 'original');
    } else if (this.k) {
      this._setTransposed(true);
      this._status('transposed');
    }
  }

  // ---------- internals ----------
  _real() { const s = this.audio.getAttribute('src'); return !!s && s !== SILENT; }
  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  _status(status, message) { this.status = status; this._emit('status', { status, message }); }
  _blocked(e) { if (e?.name === 'NotAllowedError') this._status('blocked', 'Tap ▶ to start'); }

  _stopAudio() {
    this.audio.pause();
    if (this._real()) { this.audio.removeAttribute('src'); this.audio.load(); }
    this.streamV = null;
  }
  _pauseVideo() { try { this.yt?.pauseVideo(); } catch {} }

  async _ensureYT(v, autoplay, start) {
    if (this.yt) return this.ytReady;
    await loadYouTubeApi();
    const el = document.createElement('div');
    this.mount.replaceChildren(el);
    this.ytReady = new Promise(resolve => {
      this.yt = new YT.Player(el, {
        videoId: v,
        playerVars: { autoplay: autoplay ? 1 : 0, start: Math.floor(start), playsinline: 1, rel: 0, enablejsapi: 1, origin: location.origin },
        events: {
          onReady: () => { this.yt.setVolume(Math.round(this.volume * 100)); resolve(); },
          onStateChange: e => this._onYTState(e.data),
          onError: e => this._onYTError(e.data),
        },
      });
    });
    return this.ytReady;
  }

  _onYTState(state) {
    if (this.audioOnly) return;
    if (state === S.ENDED) { if (this.transposed) this.audio.pause(); this._emit('ended'); }
    this._emit('state');
  }

  _onYTError(code) {
    // 101/150: uploader blocked embedding. 100: removed/private. Fall back to audio only.
    if (this.audioOnly) return;
    if (code === 101 || code === 150 || code === 153) {
      this._setTransposed(false);
      this.audioOnly = true; this.forced = true;
      this._emit('modechange');
      this._status('noembed', 'This video can’t be shown here; playing audio only');
      this._startStream(++this.token);
    } else {
      this._status('error', code === 100 ? 'Video not found or private' : `YouTube error ${code}`);
    }
  }

  _setTransposed(on) {
    this.transposed = on;
    clearInterval(this._timer); this._timer = null;
    if (!on && !this.audioOnly) this.audio.pause();
    if (!this.yt?.mute) return;
    if (on) {
      this.yt.mute();
      this._vt = null;
      this._timer = setInterval(() => this._tick(), 150);
      this._tick();
    } else if (!this.audioOnly) {
      this.yt.unMute(); this.yt.setVolume(Math.round(this.volume * 100));
    }
  }

  // Keep the audio locked to the video's clock.
  _tick() {
    const yt = this.yt;
    if (!this.transposed || this.audioOnly || !yt?.getPlayerState) return;
    if (!yt.isMuted()) yt.mute(); // someone clicked YouTube's volume button; our audio is the sound
    if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {});
    const state = yt.getPlayerState();
    const rate = yt.getPlaybackRate() || 1;
    const now = performance.now();

    // getCurrentTime() is a stale reading that updates every few hundred ms, so it is a lower
    // bound on the true time. Run our own clock and only ever push it forward to a reading
    // (resetting on seeks, pauses and speed changes). It settles just behind the true time.
    const raw = yt.getCurrentTime();
    let vt = raw;
    if (state === S.PLAYING) {
      const e = this._vt;
      let est = e ? e.t + (now - e.at) / 1000 * e.rate : raw;
      if (!e || e.rate !== rate) { this._vt = { t: est, at: now, rate }; }
      if (raw > est || raw < est - 0.6) { est = raw; this._vt = { t: raw, at: now, rate }; }
      vt = est;
    } else {
      this._vt = null;
    }

    // What you hear lags the element's clock by the shifter's latency, so aim that far ahead.
    const a = this.audio, lat = this._latency(), target = vt + lat;
    if (state !== S.PLAYING) {
      if (!a.paused) a.pause();
      if (Math.abs(a.currentTime - target) > 0.25 && a.readyState > 0) a.currentTime = target; // follow seeks while paused
      return;
    }
    if (a.paused) {
      a.currentTime = target; a.playbackRate = rate;
      a.play().catch(e => this._blocked(e));
      this._startedAt = now;
      return;
    }
    const drift = a.currentTime - target;
    // Right after starting, our clock is still settling, so a jump is acceptable (and quicker
    // than nudging). In steady play only a real seek/stall justifies one.
    const jumpAt = now - (this._startedAt || 0) < 2000 ? 0.08 : 0.4;
    if (Math.abs(drift) > jumpAt) { a.currentTime = target; a.playbackRate = rate; }      // seek / stall
    else if (Math.abs(drift) > 0.03) a.playbackRate = rate * (1 - Math.max(-0.05, Math.min(0.05, drift * 0.5))); // gentle nudge
    else a.playbackRate = rate;
  }
}
