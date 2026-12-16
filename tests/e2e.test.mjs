// End-to-end test in real headless Chrome against real YouTube: npm run test:e2e
// Runs against a local copy of Firebase (firebase emulators:exec). Needs internet and npm run setup. Screenshots go to the folder in argv[2] (default: temp).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launch, sleep, seed, PASSCODE } from './browser.mjs';

const OUT = process.argv[2] || os.tmpdir();
let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`); if (!ok) fails++; };
const pageState = `JSON.stringify({ chip: document.querySelector('#chip')?.textContent, title: document.querySelector('#nowTitle')?.textContent, panel: document.querySelector('#panel')?.textContent.replace(/\\s+/g, ' ').slice(0, 120), audio: [document.querySelector('#audio')?.paused, document.querySelector('#audio')?.currentTime, document.querySelector('#audio')?.readyState], mode: document.querySelector('#audioOnlyBtn')?.getAttribute('aria-pressed'), yt: window.YT?.get?.(document.querySelector('.video-wrap iframe')?.id)?.getPlayerState?.() })`;
const step = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, '— ' + e.message.split('\n')[0] + ' ' + await b.evaluate(pageState).catch(() => '')); } };
// band.test points at this PC but, unlike localhost, counts as an ordinary http address (like a LAN IP)
await seed('settings/team', { code: { stringValue: PASSCODE.replace(/ /g, '') } });
const b = await launch({ chromeArgs: ['--host-resolver-rules=MAP band.test 127.0.0.1', '--disable-features=BackForwardCache'] });
const text = sel => b.evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim() ?? null`);
const ytFrame = `!!document.querySelector('.yt iframe, iframe.yt, iframe#yt')`;

try {
  await step('home', async () => {
    await b.goto('./?emulator=1');
    await b.join();
    check('home says trial mode for a team member', (await text('#panel')).includes('Trial mode'));
    await b.shot(path.join(OUT, 'e2e-1-home.png'));
  });

  await step('admin', async () => {
    await b.goto('admin.html#new');
    await b.waitFor(`!!document.querySelector('#fTitle')`, 'editor');
    await b.evaluate(`(() => { const t = document.querySelector('#fTitle'); t.value = 'E2E Sunday'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    for (const v of ['XtwIT8JjddM', 'nQWFzMvCfLE']) {
      await b.evaluate(`(() => { document.querySelector('#addQ').value = 'https://youtu.be/${v}'; document.querySelector('#addForm').requestSubmit(); })()`);
      await sleep(400);
    }
    await b.waitFor(`[...document.querySelectorAll('.ed-item')].filter(li => /Recording\\s*[A-G]/.test(li.textContent)).length === 2`, 'detected keys in admin', 60000);
    await b.waitFor(`/^#(?!new)/.test(location.hash)`, 'autosave');
    check('admin: songs added, keys detected', true, await b.evaluate(`[...document.querySelectorAll('.ed-item')].map(li => li.querySelector('[data-f=t]').value + ' ' + li.querySelector('.fact').textContent.trim()).join(' | ')`));
    // play song 1 in A (from G: +2); the shift must show at once, with the menu still focused
    check('admin: shift shows immediately', (await b.evaluate(`(() => { const s = document.querySelector('.ed-item select[data-f=key]'); s.focus(); s.value = '5'; s.dispatchEvent(new Event('change', { bubbles: true })); return document.querySelector('.ed-item .f-shift').textContent; })()`)) === '−2');
    await b.evaluate(`(() => { const s = document.querySelector('.ed-item select[data-f=key]'); s.value = '9'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await b.evaluate(`(() => { const s = document.querySelector('.ed-item [data-f=sheet]'); s.value = 'https://drive.google.com/file/d/example/view'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(1500);
    const saved = await b.evaluate(`JSON.stringify(Object.values(JSON.parse(localStorage.getItem('st.trialLists')))[0])`);
    const p = JSON.parse(saved);
    check('admin: key, sheet link saved as a trial that expires in 7 days', p.items[0].k === 2 && /drive/.test(p.items[0].sheet) && Math.abs(p.expires - Date.now() - 7 * 864e5) < 60000, `(k=${p.items[0].k})`);
    await b.click('.ed-item [data-act=down]'); await sleep(1200);
    check('admin: reorder', JSON.parse(await b.evaluate(`JSON.stringify(Object.values(JSON.parse(localStorage.getItem('st.trialLists')))[0].items.map(i => i.v))`))[1] === 'XtwIT8JjddM');
    await b.click('.ed-item:nth-child(2) [data-act=up]'); await sleep(1200);
    // search as you type: known songs at once, YouTube after a pause, typing is never interrupted
    await b.evaluate(`document.querySelector('#addQ').focus()`);
    for (const c of 'beautiful') { await b.send('Input.insertText', { text: c }); await sleep(60); }
    check('search as you type: your own songs show at once', (await text('#results')).startsWith('Songs you’ve used before'));
    await b.waitFor(`document.querySelectorAll('#results .row').length > 5`, 'YouTube results while typing', 30000);
    check('search as you type: YouTube results follow, still typing', await b.evaluate(`document.activeElement.id === 'addQ' && document.activeElement.value === 'beautiful'`));
    await b.shot(path.join(OUT, 'e2e-2-admin.png'));
  });

  await step('setlist page', async () => {
    const id = await b.evaluate('location.hash.slice(1)');
    await b.goto('setlist.html?id=' + id);
    await b.waitFor(`document.querySelectorAll('.sl-row').length === 2`, 'setlist rows');
    await b.waitFor(`/Orig\\s*G/.test(document.querySelector('.sl-row').textContent)`, 'keys shown', 30000);
    check('setlist row', true, (await text('.sl-facts')).replace(/\s+/g, ' '));
    await b.click('[data-act=playall]');
    await b.waitFor(ytFrame, 'YouTube player');
    await b.waitFor(`document.querySelector('#chip').textContent.includes('real time')`, 'transposed audio', 45000);
    await b.waitFor(`(() => { const a = document.querySelector('#audio'); return !a.paused && a.currentTime > 3; })()`, 'audio playing', 30000);
    check('transposed audio plays in the setlist key', (await text('#chip')).includes('Playing in A'), `(${await text('#chip')})`);
    check('button shows pause while playing', await b.evaluate(`getComputedStyle(document.querySelector('#icPlay')).display === 'none' && getComputedStyle(document.querySelector('#icPause')).display !== 'none'`));
    // YouTube's reported time is stale by up to a few 100 ms, so each sample overstates how far
    // ahead our audio is; the smallest of many samples is the closest to the truth.
    await sleep(4000);
    const off = await b.evaluate(`(async () => {
      const yt = YT.get(document.querySelector('.video-wrap iframe').id), a = document.querySelector('#audio'), d = [];
      for (let i = 0; i < 300; i++) { d.push(a.currentTime - yt.getCurrentTime()); await new Promise(r => setTimeout(r, 13)); }
      return { min: Math.min(...d), max: Math.max(...d) };
    })()`);
    const heard = off.min - (2048 - 256) / 48000; // what you hear lags the element by the shifter's latency
    check('sound and picture within 150 ms on real YouTube', Math.abs(heard) < 0.15, `(${(heard * 1000).toFixed(0)} ms; raw samples ${(off.min * 1000).toFixed(0)}…${(off.max * 1000).toFixed(0)} ms)`);
    const size = await b.evaluate(`(() => { const r = document.querySelector('.video-wrap iframe').getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); })()`);
    check('video fills its box', Number(size.split('x')[0]) > 600, `(${size})`);
    await b.shot(path.join(OUT, 'e2e-3-setlist.png'));
  });

  await step('practice', async () => {
    check('guitar capo pills', (await b.evaluate(`[...document.querySelectorAll('.capo-pill')].map(e => e.textContent).join(' | ')`)) === 'No capo: A shapes | Capo 2: G shapes | Capo 5: E shapes');
    check('tempo shown', /^\d+$/.test(await text('#bpmVal')), `(${await text('#bpmVal')} BPM)`);
    await b.click('#setA'); await sleep(4000); await b.click('#setB');
    const ab = await text('#abTimes');
    // watch longer than one round: it must never run past B, and must go back at least once
    const seen = await b.evaluate(`(async () => { const a = document.querySelector('#audio'), t = []; for (let i = 0; i < 120; i++) { t.push(a.currentTime); await new Promise(r => setTimeout(r, 50)); } return { max: Math.max(...t), back: t.some((x, i) => i && x < t[i - 1] - 1) }; })()`);
    const end = ab.match(/– (\d+):(\d+)/), bAt = +end[1] * 60 + +end[2] + 1;
    check('A–B loop jumps back', seen.back && seen.max < bAt + 0.5 && await b.evaluate(`!document.querySelector('#audio').paused`), `(${ab}; latest ${seen.max.toFixed(1)} s)`);
    await b.click('#countIn'); await sleep(900);
    check('count-in pauses the song', await b.evaluate(`document.querySelector('#audio').paused && !document.querySelector('#countBadge').hidden`));
    await b.waitFor(`!document.querySelector('#audio').paused && document.querySelector('#countBadge').hidden`, 'playback after count-in', 10000);
    check('count-in then plays', true);
    await b.click('#abClear');
  });

  await step('next song', async () => {
    await b.click('#nextBtn');
    await b.waitFor(`document.querySelector('.sl-row.current')?.dataset.i === '1'`, 'second row highlighted');
    await b.waitFor(`document.querySelector('#origVal').textContent === 'D'`, 'key of song 2');
    check('next song plays on the same page, at its own key', (await text('#shiftVal')) === '±0' && await b.evaluate(`document.querySelector('#audio').paused`));
  });

  await step('audio only', async () => {
    await b.click('#audioOnlyBtn');
    await b.waitFor(`(() => { const a = document.querySelector('#audio'); return !a.paused && a.currentTime > 1; })()`, 'audio-only playback', 45000);
    check('audio-only plays without the video', await b.evaluate(`!document.querySelector('#audioCover').hidden && !document.querySelector('#seekRow').hidden`));
    await b.shot(path.join(OUT, 'e2e-5-audio-only.png'));
    await b.click('#audioOnlyBtn');
  });

  await step('phone layout', async () => {
    await b.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await sleep(500);
    const w = await b.evaluate('document.documentElement.scrollWidth');
    check('phone: no sideways scrolling', w <= 390, `(${w}px wide)`);
    await b.evaluate('scrollTo(0, 0)');
    await b.shot(path.join(OUT, 'e2e-4-phone.png'));
  });
  await step('search', async () => {
    await b.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false });
    await b.goto('./#/search/' + encodeURIComponent('goodness of god'));
    await b.waitFor(`document.querySelector('#panel h2').textContent.includes('goodness of god') && document.querySelectorAll('.row').length > 5`, 'search results', 45000);
    await b.click('.row');
    await b.waitFor(`document.querySelector('.video-wrap iframe') && document.querySelector('#nowTitle').textContent.length > 3`, 'song from search');
    check('search, then play a result', true, `(${await text('#nowTitle')})`);
    await b.waitFor(`document.querySelector('#origVal').textContent.length > 0`, 'key of a searched song', 60000);
    check('original key detected for it', /^[A-G]/.test(await text('#origVal')), `(${await text('#origVal')}, ${await text('#bpmVal')} BPM)`);
  });
  await step('pages hosted elsewhere (DreamHost / GitHub Pages)', async () => {
    // serve only public/ from another address, with API_BASE pointing at our server
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
    const site = http.createServer((q, r) => {
      const f = new URL(q.url, 'http://x').pathname.replace(/\/$/, '/index.html');
      let body; try { body = fs.readFileSync(new URL('../public' + f, import.meta.url)); } catch { r.writeHead(404); return r.end(); }
      if (f.endsWith('config.js')) body = String(body).replace("API_BASE = ''", `API_BASE = '${b.base}'`);
      r.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); r.end(body);
    });
    await new Promise(r => site.listen(0, '127.0.0.1', r));
    try {
      await b.goto(`http://localhost:${site.address().port}/?emulator=1#/search/goodness%20of%20god`);
      await b.join();
      await b.waitFor(`document.querySelectorAll('.row').length > 5`, 'results', 45000);
      await b.click('.row'); await sleep(3000); await b.click('#kUp');
      await b.waitFor(`document.querySelector('#chip').textContent.includes('real time')`, 'transposed audio', 45000);
      await b.waitFor(`(() => { const a = document.querySelector('#audio'); return !a.paused && a.currentTime > 2; })()`, 'audio playing');
      check('hosted elsewhere: search and transposing use our server', await b.evaluate(`document.querySelector('#audio').src.startsWith('${b.base}')`));
    } finally { site.close(); }
  });

  await step('plain http address (phone on Wi-Fi)', async () => {
    await b.goto(b.base.replace('localhost', 'band.test') + '?emulator=1#/search/' + encodeURIComponent('goodness of god'));
    await b.join();
    await b.waitFor(`document.querySelectorAll('.row').length > 5`, 'results', 45000);
    await b.click('.row');
    await b.waitFor(`YT.get(document.querySelector('.video-wrap iframe').id).getPlayerState() === 1`, 'video playing');
    await b.click('#kUp');
    await b.waitFor(`document.querySelector('#chip').textContent.includes('https://')`, 'explanation');
    check('http: plays the original, explains why it cannot transpose', await b.evaluate(`!YT.get(document.querySelector('.video-wrap iframe').id).isMuted()`));
  });
  check('no uncaught JavaScript errors', b.errors.length === 0, b.errors.slice(0, 3).join(' || '));
} finally {
  await b.close();
  await fetch('http://127.0.0.1:8181/shutdown', { method: 'POST' }).catch(() => {});
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
