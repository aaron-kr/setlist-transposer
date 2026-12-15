// Simulated test of SyncPlayer's video→audio sync. Fake YouTube player reports time in
// coarse 250 ms steps (like the real IFrame API); fake <audio> advances with playbackRate.
const S = { PLAYING: 1, PAUSED: 2, ENDED: 0 };
const now = () => performance.now();

class FakeYT {
  constructor(el, opts) {
    this.opts = opts; this.state = -1; this.base = 0; this.since = now(); this.rate = 1; this.muted = false; this.vid = opts.videoId;
    setTimeout(() => { opts.events.onReady(); if (opts.playerVars.autoplay) this.playVideo(); }, 20);
  }
  _true() { return this.state === S.PLAYING ? this.base + (now() - this.since) / 1000 * this.rate : this.base; }
  getCurrentTime() { const t = this._true(); return Math.floor(t * 4) / 4; } // coarse updates
  getPlayerState() { return this.state; }
  getPlaybackRate() { return this.rate; }
  playVideo() { this.base = this._true(); this.since = now(); this.state = S.PLAYING; this.opts.events.onStateChange({ data: 1 }); }
  pauseVideo() { this.base = this._true(); this.state = S.PAUSED; this.opts.events.onStateChange({ data: 2 }); }
  seekTo(t) { this.base = t; this.since = now(); }
  setPlaybackRate(r) { this.base = this._true(); this.since = now(); this.rate = r; }
  mute() { this.muted = true; } unMute() { this.muted = false; } isMuted() { return this.muted; }
  setVolume() {} getDuration() { return 300; } getVideoData() { return { video_id: this.vid }; }
  loadVideoById({ videoId }) { this.vid = videoId; this.base = 0; this.playVideo(); }
}

class FakeAudio extends EventTarget {
  constructor() { super(); this._t = 0; this._since = now(); this.paused = true; this._rate = 1; this.volume = 1; this.readyState = 4; this.attrs = {}; this.seeks = 0; }
  get currentTime() { return this.paused ? this._t : this._t + (now() - this._since) / 1000 * this._rate; }
  set currentTime(v) { this._t = v; this._since = now(); this.seeks++; }
  get playbackRate() { return this._rate; }
  set playbackRate(r) { this._t = this.currentTime; this._since = now(); this._rate = r; }
  play() { if (this.paused) { this._since = now(); this.paused = false; } return Promise.resolve(); }
  pause() { if (!this.paused) { this._t = this.currentTime; this.paused = true; } }
  set src(v) { this.attrs.src = v; } get src() { return this.attrs.src; }
  getAttribute(n) { return this.attrs[n] ?? null; } removeAttribute(n) { delete this.attrs[n]; } load() {}
}

globalThis.window = globalThis;
globalThis.YT = { Player: FakeYT };
globalThis.document = { createElement: () => ({}) };
globalThis.location = { origin: 'http://localhost:8787' };

// Fake Web Audio: records the shifter's pitch so the test can check key changes are instant.
const pitchLog = [];
globalThis.AudioWorkletNode = class {
  constructor() { this.parameters = new Map([['pitch', { setValueAtTime: v => pitchLog.push(v) }]]); }
  connect(n) { return n; }
};
globalThis.AudioContext = class {
  constructor() { this.sampleRate = 48000; this.currentTime = 0; this.state = 'running'; this.audioWorklet = { addModule: async () => {} }; }
  resume() { return Promise.resolve(); }
  createMediaElementSource() { return { connect: n => n }; }
  createGain() { return { gain: { value: 1 }, connect: n => n }; }
};
const LAT = (2048 - 256) / 48000; // shifter latency the player aims ahead by

const { SyncPlayer } = await import(new URL("../public/js/player.js", import.meta.url));
const audio = new FakeAudio();
const p = new SyncPlayer({ mount: { replaceChildren() {} }, audio, streamUrl: v => 'http://x/api/stream?v=' + v, workletUrl: 'w.js' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const statuses = []; p.addEventListener('status', e => statuses.push(e.detail.status));
let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`); if (!ok) fails++; };

await p.load('dQw4w9WgXcQ', -2);
await sleep(3000);
let drift = (audio.currentTime - LAT) - p.yt._true();
check('transposed: video muted', p.yt.isMuted());
check('transposed: audio playing', !audio.paused);
check('drift after 3 s < 80 ms', Math.abs(drift) < 0.08, `(${(drift * 1000).toFixed(0)} ms, seeks=${audio.seeks})`);

const seeksBefore = audio.seeks;
await sleep(4000);
drift = (audio.currentTime - LAT) - p.yt._true();
check('steady state: drift < 80 ms', Math.abs(drift) < 0.08, `(${(drift * 1000).toFixed(0)} ms)`);
check('steady state: no hard seeks (no audible skips)', audio.seeks === seeksBefore, `(extra seeks=${audio.seeks - seeksBefore})`);

p.yt.seekTo(120);
await sleep(800);
drift = (audio.currentTime - LAT) - p.yt._true();
check('follows a YouTube seek', Math.abs(drift) < 0.15, `(${(drift * 1000).toFixed(0)} ms)`);

p.yt.pauseVideo(); await sleep(400);
check('pauses with video', audio.paused);
p.yt.playVideo(); await sleep(1500);
drift = (audio.currentTime - LAT) - p.yt._true();
check('resumes with video', !audio.paused && Math.abs(drift) < 0.1, `(${(drift * 1000).toFixed(0)} ms)`);

p.yt.setPlaybackRate(0.75); await sleep(3000);
drift = (audio.currentTime - LAT) - p.yt._true();
check('follows 0.75× practice speed', Math.abs(drift) < 0.1, `(${(drift * 1000).toFixed(0)} ms, rate=${audio.playbackRate.toFixed(3)})`);
p.yt.setPlaybackRate(1);

p.yt.unMute(); await sleep(300);
check('re-mutes if YouTube volume is clicked', p.yt.isMuted());

p.setKey(0); await sleep(300);
check('key 0: video unmuted, audio stopped', !p.yt.isMuted() && audio.paused);

const srcBefore = audio.src, pitchCount = pitchLog.length;
p.setKey(3); await sleep(1500);
check('key change is instant: same stream, only the pitch changes', audio.src === srcBefore && pitchLog.length > pitchCount && Math.abs(pitchLog.at(-1) - 2 ** (3 / 12)) < 1e-9, `(pitch=${pitchLog.at(-1)?.toFixed(4)})`);
drift = (audio.currentTime - LAT) - p.yt._true();
check('key change mid-song re-syncs', p.yt.isMuted() && !audio.paused && Math.abs(drift) < 0.1, `(${(drift * 1000).toFixed(0)} ms)`);

p.setKey(-1);
check('nonzero → nonzero key change stays transposed', p.transposed && p.yt.isMuted() && Math.abs(pitchLog.at(-1) - 2 ** (-1 / 12)) < 1e-9);
console.log('statuses:', statuses.join(' → '));
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
