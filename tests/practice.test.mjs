// A–B loop and count-in (public/js/practice.js) with a fake player and a fake Web Audio clock.
let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// fake media: time advances in real time while playing
class FakePlayer {
  constructor() { this.t = 0; this.since = performance.now(); this.playing = false; this.seeks = []; this.playCalls = []; }
  get currentTime() { return this.playing ? this.t + (performance.now() - this.since) / 1000 : this.t; }
  get paused() { return !this.playing; }
  seek(t) { this.t = t; this.since = performance.now(); this.seeks.push(t); }
  play() { this.t = this.currentTime; this.since = performance.now(); this.playing = true; this.playCalls.push(performance.now()); }
  pause() { this.t = this.currentTime; this.playing = false; }
  unlock() {}
}
const clicks = [];
const t0 = performance.now();
globalThis.window = globalThis;
globalThis.AudioContext = class {
  get currentTime() { return (performance.now() - t0) / 1000; }
  resume() { return Promise.resolve(); }
  createOscillator() { return { frequency: {}, connect: n => n, start: at => clicks.push(at), stop() {} }; }
  createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: n => n }; }
  get destination() { return {}; }
};

const { Practice } = await import(new URL('../public/js/practice.js', import.meta.url));
const player = new FakePlayer();
const p = new Practice(player);
const beats = Array.from({ length: 200 }, (_, i) => 0.5 + i * 0.75); // 80 BPM grid starting at 0.5 s
p.setRhythm(beats, 80);

p.setA(10.1);
check('A snaps to the nearest beat', Math.abs(p.a - 10.25) < 1e-9, `(10.1 → ${p.a})`);
check('B before A is refused', p.setB(9) === false);
p.setB(12.6);
check('B snaps and turns the loop on', Math.abs(p.b - 12.5) < 1e-9 && p.loop, `(12.6 → ${p.b})`);

player.seek(12.2); player.play();
await sleep(600); // passes B at 12.5
check('playback past B jumps back to A', player.seeks.includes(10.25) && player.currentTime < 11.5, `(now ${player.currentTime.toFixed(2)} s)`);
p.toggleLoop(); player.seek(12.4); await sleep(300);
check('loop off: plays past B', player.currentTime > 12.5);
player.pause();

// count-in: 4 clicks at 80 BPM, playback starts one beat after the last click
p.toggleLoop(); clicks.length = 0; player.playCalls.length = 0;
await p.countIn(4);
await sleep(0.25 * 1000 + 4 * 750 + 300);
const gaps = clicks.slice(1).map((c, i) => c - clicks[i]);
check('4 clicks', clicks.length === 4, `(${clicks.length})`);
check('clicks are one beat apart (0.75 s at 80 BPM)', gaps.every(g => Math.abs(g - 0.75) < 1e-9), `(${gaps.map(g => g.toFixed(3)).join(', ')})`);
const expectedStart = (t0 + (clicks[3] + 0.75) * 1000);
const lateBy = player.playCalls[0] - expectedStart;
check('playback starts on the 5th beat', Math.abs(lateBy) < 30, `(${lateBy.toFixed(1)} ms off; timer-based)`);
check('count-in starts from A', player.seeks.at(-1) === 10.25 || Math.abs(player.t - 10.25) < 0.2);

clearInterval(p._timer);
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
