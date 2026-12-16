// Security rules and the leader's workflow against a LOCAL copy of Firebase: npm run test:firebase
// (firebase emulators:exec starts it; project "demo-setlist" can never reach the real one).
import os from 'node:os';
import path from 'node:path';
import { launch, sleep, seed, DB, PASSCODE } from './browser.mjs';

const OUT = process.argv[2] || os.tmpdir();
let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`); if (!ok) fails++; };

// ---------- rules, over REST ----------
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (email, verified = true) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: email, user_id: email, email, email_verified: verified, aud: 'demo-setlist', iss: 'https://securetoken.google.com/demo-setlist', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, firebase: { sign_in_provider: 'google.com', identities: {} } })}.`;
const call = (method, p, { as, fields } = {}) => fetch(`${DB}/${p}`, {
  method, headers: { 'Content-Type': 'application/json', ...(as ? { Authorization: `Bearer ${as}` } : {}) },
  body: fields ? JSON.stringify({ fields }) : undefined,
}).then(r => r.status);
const LEADER = 'Leader.One@example.com', leader = token(LEADER), member = token('member@example.com');
const list = { t: { stringValue: 'X' }, items: { arrayValue: {} } };

await call('PATCH', `leaders/${LEADER.toLowerCase()}`, { as: 'owner', fields: { name: { stringValue: 'Leader One' } } });
const expect = async (name, want, ...a) => { const s = await call(...a); check(`rules: ${name}`, want === 'ok' ? s === 200 : s === 403, `(${s})`); };
await expect('leader can save a setlist', 'ok', 'PATCH', 'playlists/r1', { as: leader, fields: list });
await expect('signed-in non-leader cannot', 'no', 'PATCH', 'playlists/r2', { as: member, fields: list });
await expect('anonymous cannot', 'no', 'PATCH', 'playlists/r3', { fields: list });
await expect('unverified email cannot', 'no', 'PATCH', 'playlists/r4', { as: token(LEADER, false), fields: list });
await expect('leader can save a song with only a detected key', 'ok', 'PATCH', 'songs/XtwIT8JjddM', { as: leader, fields: { o: { integerValue: 7 } } });
await expect('an outsider cannot read a setlist', 'no', 'GET', 'playlists/r1');
await expect('an outsider cannot read songs (sheet music links)', 'no', 'GET', 'songs/XtwIT8JjddM');
// the passcode
const phone = token('phone1'), code = c => ({ fields: { code: { stringValue: c } } });
await expect('a member cannot set the passcode', 'no', 'PATCH', 'settings/team', { as: member, ...code('mine12345') });
await expect('a passcode needs 8 characters', 'no', 'PATCH', 'settings/team', { as: leader, ...code('short') });
await expect('no passcode set: nobody gets in with an empty one', 'no', 'PATCH', 'members/phone1', { as: phone, ...code('') });
await expect('leader sets the passcode', 'ok', 'PATCH', 'settings/team', { as: leader, ...code('firstcode') });
await expect('a wrong passcode is refused', 'no', 'PATCH', 'members/phone1', { as: phone, ...code('guess1234') });
await expect('nobody can read the passcode', 'no', 'GET', 'settings/team', { as: phone });
await expect('the right passcode lets a phone in', 'ok', 'PATCH', 'members/phone1', { as: phone, ...code('firstcode') });
await expect('...only that phone', 'no', 'PATCH', 'members/phone2', { as: phone, ...code('firstcode') });
await expect('a team phone can read setlists', 'ok', 'GET', 'playlists/r1', { as: phone });
await expect('a team phone cannot change them', 'no', 'PATCH', 'playlists/r1', { as: phone, fields: list });
await expect('leader changes the passcode', 'ok', 'PATCH', 'settings/team', { as: leader, ...code('secondcode') });
await expect('the old passcode stops working at once', 'no', 'GET', 'playlists/r1', { as: phone });
// the public part of a setlist
const until = ms => ({ ...list, until: { timestampValue: new Date(Date.now() + ms).toISOString() } });
await call('PATCH', 'shared/now', { as: 'owner', fields: until(3600e3) });
await call('PATCH', 'shared/over', { as: 'owner', fields: until(-1000) });
await expect('anyone can see the public part before the date ends', 'ok', 'GET', 'shared/now');
await expect('nobody outside can see it afterwards', 'no', 'GET', 'shared/over');
await expect('public setlists cannot be listed', 'no', 'GET', 'shared');
await expect('sheet music can never be put in the public part', 'no', 'PATCH', 'shared/now', { as: leader, fields: { ...until(3600e3), notes: { stringValue: 'x' } } });
await expect('nobody can list the leaders, not even a leader', 'no', 'GET', 'leaders', { as: leader });
await expect('a member cannot look up a leader', 'no', 'GET', `leaders/${LEADER.toLowerCase()}`, { as: member });
await expect('a member cannot make themselves a leader', 'no', 'PATCH', 'leaders/member@example.com', { as: member, fields: {} });
await expect('anyone cannot read reports', 'no', 'GET', 'reports');
await expect('a member cannot delete a setlist', 'no', 'DELETE', 'playlists/r1', { as: member });
await expect('leader can delete a setlist', 'ok', 'DELETE', 'playlists/r1', { as: leader });
await call('DELETE', 'songs/XtwIT8JjddM', { as: 'owner' });

// ---------- the app ----------
// The emulator speaks HTTP/1.1, where Chrome allows 6 connections per address, and pages kept for the
// Back button hold theirs: after a few page loads saves would freeze. (The real service uses HTTP/2.)
const b = await launch({ chromeArgs: ['--disable-features=BackForwardCache', '--host-resolver-rules=MAP band.test 127.0.0.1'] });
const step = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, '— ' + e.message.split('\n')[0]); } };
const admin = h => b.goto(`admin.html?emulator=1${h}`);
try {
  await step('outsider', async () => {
    await seed('settings/team', { code: { stringValue: PASSCODE.replace(/ /g, '') } });
    await b.goto('./?emulator=1');
    await b.waitFor(`document.querySelector('#gate h1')`, 'welcome');
    check('the home page shows only a welcome and the passcode box', await b.evaluate(`getComputedStyle(document.querySelector('.layout')).display === 'none' && getComputedStyle(document.querySelector('.search')).display === 'none'`));
    await b.shot(path.join(OUT, 'fb-3-welcome.png'));
    await b.evaluate(`(() => { document.querySelector('#joinCode').value = 'wrong code'; document.querySelector('#joinForm').requestSubmit(); })()`);
    await b.waitFor(`document.querySelector('#joinErr').textContent.includes('isn’t the current passcode')`, 'wrong passcode message');
    check('a wrong passcode is explained', true);
  });

  await step('report', async () => {
    await b.goto('./?emulator=1&key=secret');
    await b.click('#reportOpen');
    await b.evaluate(`(() => { document.querySelector('#reportText').value = 'Key was wrong <img src=x onerror=alert(1)>'; document.querySelector('#reportName').value = 'Minji'; document.querySelector('#reportDialog form').requestSubmit(); })()`);
    await b.waitFor(`document.querySelector('#toast').textContent.includes('was sent')`, 'report sent');
    check('a member without an account can report a problem', true);
  });

  await step('trial → team', async () => {
    await admin('#new');
    await b.join();
    await b.waitFor(`!!document.querySelector('#fTitle')`, 'editor');
    await b.evaluate(`(() => { const t = document.querySelector('#fTitle'); t.focus(); t.value = 'Sunday'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#addQ').value = 'https://youtu.be/XtwIT8JjddM'; document.querySelector('#addForm').requestSubmit(); })()`);
    await b.waitFor(`/Recording\\s*G/.test(document.querySelector('.ed-item')?.textContent || '')`, 'detected key', 60000);
    await b.evaluate(`(() => { const s = document.querySelector('[data-f=key]'); s.value = '9'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(1200);
    await b.evaluate(`testSignIn('stranger@example.com').then(() => 1)`);
    await b.waitFor(`document.querySelector('#trialNote').textContent.includes('isn’t on the leader list')`, 'stranger signed in');
    check('a stranger who signs in stays on trial', (await b.evaluate(`document.querySelector('#trialNote').textContent`)).includes('isn’t on the leader list'));
    await b.evaluate(`testSignIn('${LEADER}').then(() => 1)`);
    await b.waitFor(`document.querySelector('#who').textContent.includes('leader') && document.querySelector('[data-tool=promote]')`, 'leader recognised');
    check('leader is recognised from the private list', true);
    await b.click('[data-tool=promote]');
    await b.waitFor(`document.querySelector('#toast').textContent.includes('Saved for the team')`, 'promoted');
    const all = async c => (await fetch(`${DB}/${c}`, { headers: { Authorization: 'Bearer owner' } })).text();
    const raw = await all('playlists'), p = JSON.parse(raw).documents[0].fields;
    check('trial setlist is saved for the team with its key', p.t.stringValue === 'Sunday' && p.items.arrayValue.values[0].mapValue.fields.k.integerValue === '2');
    await sleep(1500);
    const songs = await all('songs');
    check('no email address in any saved song or setlist', !/@/.test(raw + songs + await all('shared')), `(${(JSON.parse(songs).documents || []).length} song saved)`);
  });

  await step('KakaoTalk setlist', async () => {
    const msg = `12/20 Advent 4 (Love)

1. Noel [A](*B)
https://tinyurl.com/Noel-YT

https://tinyurl.com/Noel-keys

2. Your Grace is Enough [G](*A)
https://tinyurl.com/YGiE-YT

https://tinyurl.com/YGiE-drive

3. Hymns: Angels(Glory to God) [E](*A)
https://tinyurl.com/mru7pt8j

https://tinyurl.com/4cnwdh6y`;
    await b.evaluate(`(() => { document.querySelector('#newBtn').click(); })()`); await sleep(500);
    await b.evaluate(`(() => { document.querySelector('#kakaoBtn').click(); document.querySelector('#kakaoText').value = ${JSON.stringify(msg)}; document.querySelector('#kakaoDialog button[value=add]').click(); })()`);
    await b.waitFor(`document.querySelectorAll('.ed-item').length === 3`, 'three songs', 30000);
    check('title and date are filled in', (await b.evaluate(`document.querySelector('#fTitle').value + '|' + document.querySelector('#fDate').value.slice(5)`)) === 'Advent 4 (Love)|12-20');
    await b.waitFor(`/Orig\\s*B/.test(document.querySelector('.ed-item').textContent)`, 'key of Noel', 60000);
    const row = await b.evaluate(`(() => { const r = document.querySelector('.ed-item'); return r.querySelector('[data-f=key]').selectedOptions[0].textContent + r.querySelector('.f-shift').textContent; })()`);
    check('Noel: recording in B, played in A, shift −2', row === 'A−2', `(${row})`);
    check('the song without a YouTube video is kept', await b.evaluate(`(() => { const r = document.querySelectorAll('.ed-item')[2]; return !!r.querySelector('.no-video') && r.textContent.includes('Recording') && r.querySelector('[data-f=key]').value === '4'; })()`));
    await sleep(1500);
    await b.evaluate(`(() => { window.copied = ''; navigator.clipboard.writeText = async t => { window.copied = t; }; document.querySelector('[data-tool=kakao]').click(); })()`); await sleep(300);
    const out = await b.evaluate('window.copied');
    check('copied back in the same format, with short YouTube links', out.includes('1. Noel [A](*B)\nhttps://youtu.be/hKgBtZru4HA\n\nhttps://tinyurl.com/Noel-keys') && /▶ http\S+setlist=/.test(out), `(${out.length} characters; original ${msg.length})`);
    await b.shot(path.join(OUT, 'fb-4-kakao.png'));
    const id = await b.evaluate('location.hash.slice(1)');
    const sh = JSON.parse(await (await fetch(`${DB}/shared/${id}`)).text());
    check('public part: titles and videos only, until Monday 0:00 in Korea', !/tinyurl|"p"|star/.test(JSON.stringify(sh)) && sh.fields.until.timestampValue.startsWith(`${new Date().getFullYear()}-12-20T15:00:00`));

    // the same link on someone else's phone (a different address, so nothing is remembered)
    const other = b.base.replace('localhost', 'band.test');
    await b.goto(`${other}?emulator=1&setlist=${id}`);
    await b.waitFor(`document.querySelector('#ytList')`, 'YouTube button');
    const seen = await b.evaluate(`document.querySelector('#gate').innerHTML`);
    check('an outsider sees titles and a YouTube playlist, no keys or sheet music', seen.includes('Noel') && seen.includes('watch_videos?video_ids=hKgBtZru4HA,ToCKRkM-OOQ') && !/tinyurl|\(\*/.test(seen));
    await b.shot(path.join(OUT, 'fb-5-outsider.png'));
    await b.join();
    await b.waitFor(`document.querySelectorAll('.sl-row').length === 3`, 'full setlist');
    check('with the passcode the same link opens the full setlist', (await b.evaluate(`document.querySelector('.sl-row').textContent`)).includes('Sheet'));
    await b.goto(`${other}?setlist=${id}`);
    await b.waitFor(`document.querySelectorAll('.sl-row').length === 3`, 'remembered');
    check('the phone is remembered', true);
    await b.shot(path.join(OUT, 'fb-6-setlist.png'));
    await seed('settings/team', { code: { stringValue: 'changedcode' } });
    await seed('shared/' + id, { ...sh.fields, until: { timestampValue: new Date(Date.now() - 1000).toISOString() } });
    await b.goto(`${other}?setlist=${id}`);
    await b.waitFor(`document.querySelector('#gate h1')?.textContent.includes('isn’t public any more')`, 'closed after the date');
    check('new passcode and past date: the link is closed', await b.evaluate(`document.body.classList.contains('locked')`));
    await seed('settings/team', { code: { stringValue: PASSCODE.replace(/ /g, '') } });
    await fetch(`${DB}/playlists/${id}`, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } });
    await admin('');
    await b.waitFor(`document.querySelector('#reportsBox details')`, 'admin again');
  });

  await step('reports', async () => {
    await b.evaluate(`document.querySelector('#reportsBox details').open = true`);
    const t = await b.evaluate(`document.querySelector('.report').textContent`);
    check('leader sees the report, shown as plain text', t.includes('<img src=x') && t.includes('Minji') && await b.evaluate(`!document.querySelector('.report img')`));
    check('the server passcode is not in the report', !(await b.evaluate(`document.querySelector('.report').innerHTML`)).includes('secret'));
    const href = await b.evaluate(`document.querySelector('.report a.btn').href`);
    check('GitHub issue link leaves out the name', href.includes('/issues/new?title=Key') && !href.includes('Minji'));
  });

  await step('archive', async () => {
    const day = n => { const d = new Date(Date.now() + n * 864e5); return d.toISOString().slice(0, 10); };
    for (const [id, t, n] of [['old1', 'Old one', -200], ['old2', 'Old two', -150], ['wk1', 'Last week', -7], ['far', 'Far ahead', 20]]) {
      await call('PATCH', `playlists/${id}`, { as: 'owner', fields: { ...list, t: { stringValue: t }, date: { stringValue: day(n) }, updatedAt: { timestampValue: new Date().toISOString() } } });
    }
    await admin('');
    await b.waitFor(`document.querySelector('#archiveBtn')?.textContent.includes('(2)')`, 'archive button counts 2');
    check('order: newest first, next one marked, past faded', await b.evaluate(`(() => { const a = [...document.querySelectorAll('#setlists a')]; return a[0].textContent.includes('Far ahead') && !a[0].querySelector('.mark') && a[1].textContent.includes('Sunday') && !!a[1].querySelector('.mark') && a[2].className.includes('past'); })()`));
    await b.shot(path.join(OUT, 'fb-1-admin.png'));
    await b.click('#archiveBtn');
    await b.waitFor(`document.querySelector('#archive summary')?.textContent.includes('(2)')`, 'two archived');
    await b.goto('./?emulator=1#/archive');
    await b.waitFor(`document.querySelectorAll('.pl-past').length === 2`, 'archive page');
    check('archive page lists them', true, await b.evaluate(`document.querySelector('.panel').textContent.replace(/\\s+/g, ' ').trim()`));
    await admin('#old1');
    await b.waitFor(`document.querySelector('[data-tool=archive]')?.textContent.includes('Restore')`, 'restore button');
    await b.click('[data-tool=archive]');
    await b.waitFor(`document.querySelector('#archive summary').textContent.includes('(1)')`, 'restored');
    check('one can be restored', true);
    await b.goto('./?emulator=1'); await sleep(1000);
    await b.shot(path.join(OUT, 'fb-2-home.png'));
  });
  check('no uncaught JavaScript errors', b.errors.length === 0, b.errors.slice(0, 2).join(' || '));
} finally {
  await b.close();
  // on Windows the Firestore emulator outlives emulators:exec and blocks the next run
  await fetch("http://127.0.0.1:8181/shutdown", { method: "POST" }).catch(() => {});
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
