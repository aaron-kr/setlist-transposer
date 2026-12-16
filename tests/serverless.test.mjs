// The pages alone, as GitHub Pages serves them, with no server of ours: npm run test:serverless
// Google Drive and YouTube's search API are simulated; Firebase is a local copy. Uses a song in cache/src.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, seed, PASSCODE, DB } from './browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] || os.tmpdir();
const SONG = ['XtwIT8JjddM.webm', 'XtwIT8JjddM.m4a'].map(f => path.join(ROOT, 'cache', 'src', f)).find(fs.existsSync);
if (!SONG) { console.log('Play XtwIT8JjddM in the app once first, so the test has a song.'); process.exit(1); }
let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`); if (!ok) fails++; };
const step = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, '— ' + e.message.split('\n')[0]); } };

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const site = http.createServer((q, r) => {
  const f = new URL(q.url, 'http://x').pathname.replace(/\/$/, '/index.html');
  try { const body = fs.readFileSync(path.join(ROOT, 'public', f)); r.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); r.end(body); }
  catch { r.writeHead(404, { 'Content-Type': 'text/html' }); r.end('Not found'); }
});
await new Promise(r => site.listen(0, '127.0.0.1', r));
const base = `http://localhost:${site.address().port}/`;

await seed('settings/team', { code: { stringValue: PASSCODE.replace(/ /g, '') } });
await seed('leaders/leader.one@example.com', {});
const b = await launch({ chromeArgs: ['--disable-features=BackForwardCache'] });
const text = sel => b.evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim() ?? null`);
const FILE = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';
let searches = 0;
await b.mock('https://www.googleapis.com/*', u => {
  if (u.pathname.startsWith('/drive/v3/files/')) {
    if (!u.pathname.endsWith(FILE)) return { status: 404, json: { error: { code: 404 } } };
    return u.searchParams.get('alt') === 'media' ? { body: fs.readFileSync(SONG), type: 'audio/webm' } : { json: { name: '10,000 Reasons (team recording).webm' } };
  }
  if (u.pathname.endsWith('/search')) { searches++; return { json: { items: [{ id: { videoId: 'nQWFzMvCfLE' } }] } }; }
  if (u.pathname.endsWith('/videos')) return { json: { items: u.searchParams.get('id').split(',').map(id => ({ id, snippet: { title: 'What A Beautiful Name & more', channelTitle: 'Hillsong Worship' }, contentDetails: { duration: 'PT5M43S' }, statistics: { viewCount: '5' } })) } };
  return { status: 404, json: {} };
});
const setKey = (sel, v) => b.evaluate(`(() => { const s = document.querySelector('${sel}'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const playing = `(() => { const a = document.querySelector('#audio'); return !a.paused && a.currentTime > 2; })()`;

try {
  await step('own file', async () => {
    await b.goto(base + '?own&emulator=1');
    await b.waitFor(`!!document.querySelector('#ownFiles')`, 'file chooser, without a passcode');
    const seen = b.requests();
    await b.chooseFile('#ownFiles', SONG);
    const t0 = Date.now();
    await b.waitFor(`document.querySelector('#origVal').textContent === 'G'`, 'key detected in the browser', 60000);
    check('own file: key and tempo detected in the browser', /^7[23]$/.test(await text('#bpmVal')), `(G, ${await text('#bpmVal')} BPM, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    await b.click('#playBtn'); await sleep(300);
    if (await b.evaluate(`document.querySelector('#audio').paused`)) await b.click('#playBtn');
    await setKey('#targetKey', 9);
    await b.waitFor(playing, 'playing');
    check('own file: plays transposed', (await text('#chip')).includes('Playing in A'), `(${await text('#chip')})`);
    await b.click('#setA'); await sleep(2500); await b.click('#setB'); await sleep(1500);
    check('own file: A–B loop works', await b.evaluate(`document.querySelector('#abLoop').getAttribute('aria-pressed') === 'true'`));
    const sent = seen().filter(u => !u.startsWith(base) && !u.startsWith('blob:') && !/youtube\.com|ytimg|gstatic|127\.0\.0\.1|doubleclick|google\.com/.test(u));
    const local = seen().filter(u => u.startsWith(base) && !/\.(js|svg|css|html)/.test(u));
    check('own file: nothing is uploaded', !sent.length && !local.length && !b.uploads().length, [...sent, ...local, ...b.uploads()].slice(0, 2).join(' '));
    await b.shot(path.join(OUT, 'sl-1-own.png'));
  });

  await step('drive recording', async () => {
    await b.goto(base + 'admin.html?emulator=1#new');
    await b.join();
    await b.evaluate(`testSignIn('leader.one@example.com').then(() => 1)`);
    await b.waitFor(`document.querySelector('#who').textContent.includes('leader') && document.querySelector('#addQ')`, 'leader');
    await b.evaluate(`(() => { document.querySelector('#addQ').value = 'https://drive.google.com/file/d/${FILE}/view?usp=sharing'; document.querySelector('#addForm').requestSubmit(); })()`);
    await b.waitFor(`document.querySelector('.ed-item [data-f=t]')?.value.includes('team recording')`, 'title from Drive');
    await b.waitFor(`/Recording\\s*G/.test(document.querySelector('.ed-item .ed-row')?.textContent || '')`, 'key of the recording', 60000);
    await setKey('.ed-item [data-f=key]', 9);
    await b.evaluate(`document.querySelector('#addQ').focus()`);
    await b.send('Input.insertText', { text: 'beautiful name' });
    await b.waitFor(`document.querySelector('#results .row-title')?.textContent === 'What A Beautiful Name & more'`, 'official search');
    check('search works through YouTube’s own API', searches === 1, `(${searches} search used)`);
    await b.click('#results [data-add]');
    await b.waitFor(`document.querySelector('#saveState').textContent.includes('Saved for the team')`, 'saved');
    const id = await b.evaluate('location.hash.slice(1)');
    await b.waitFor(`true`); await sleep(1200);
    const songs = await (await fetch(`${DB}/songs`, { headers: { Authorization: 'Bearer owner' } })).text();
    check('the recording’s key is saved for the team', songs.includes(`songs/drive:${FILE}`));
    const pub = await (await fetch(`${DB}/shared/${id}`)).text();
    check('the public part doesn’t reveal the Drive file', pub.includes('team recording') && !pub.includes(FILE));
    await b.goto(base + '?emulator=1&setlist=' + id);
    await b.waitFor(`document.querySelectorAll('.sl-row').length === 2`, 'setlist');
    await b.click('[data-act=playall]');
    await b.waitFor(playing, 'Drive recording playing', 45000);
    check('Drive recording plays in the setlist’s key, no server', (await text('#chip')).includes('Playing in A'), `(${await text('#chip')})`);
    await b.shot(path.join(OUT, 'sl-2-drive.png'));
    await b.click('#nextBtn');
    await b.waitFor(`YT.get(document.querySelector('.video-wrap iframe')?.id)?.getPlayerState() === 1`, 'YouTube video');
    check('next song: the YouTube video plays in its original key', await b.evaluate(`document.querySelector('#audioCover').hidden`));
    await b.click('#kUp');
    await b.waitFor(`document.querySelector('#chip').textContent.includes('needs our server')`, 'explanation', 20000);
    check('changing a YouTube video’s key explains what is missing', await b.evaluate(`!YT.get(document.querySelector('.video-wrap iframe').id).isMuted()`));
  });
  check('no uncaught JavaScript errors', b.errors.length === 0, b.errors.slice(0, 2).join(' || '));
} finally {
  await b.close(); site.close();
  await fetch('http://127.0.0.1:8181/shutdown', { method: 'POST' }).catch(() => {});
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
