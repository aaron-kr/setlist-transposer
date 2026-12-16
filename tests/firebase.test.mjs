// Security rules and the leader's workflow against a LOCAL copy of Firebase: npm run test:firebase
// (firebase emulators:exec starts it; project "demo-setlist" can never reach the real one).
import os from 'node:os';
import path from 'node:path';
import { launch, sleep } from './browser.mjs';

const OUT = process.argv[2] || os.tmpdir();
const DB = 'http://127.0.0.1:8181/v1/projects/demo-setlist/databases/(default)/documents';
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
await expect('anyone can read a setlist', 'ok', 'GET', 'playlists/r1');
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
const b = await launch({ chromeArgs: ['--disable-features=BackForwardCache'] });
const step = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, '— ' + e.message.split('\n')[0]); } };
const admin = h => b.goto(`admin.html?emulator=1${h}`);
try {
  await step('report', async () => {
    await b.goto('./?emulator=1&key=secret');
    await b.click('#reportOpen');
    await b.evaluate(`(() => { document.querySelector('#reportText').value = 'Key was wrong <img src=x onerror=alert(1)>'; document.querySelector('#reportName').value = 'Minji'; document.querySelector('#reportDialog form').requestSubmit(); })()`);
    await b.waitFor(`document.querySelector('#toast').textContent.includes('was sent')`, 'report sent');
    check('a member without an account can report a problem', true);
  });

  await step('trial → team', async () => {
    await admin('#new');
    await b.waitFor(`!!document.querySelector('#fTitle')`, 'editor');
    await b.evaluate(`(() => { const t = document.querySelector('#fTitle'); t.focus(); t.value = 'Sunday'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#addQ').value = 'https://youtu.be/XtwIT8JjddM'; document.querySelector('#addForm').requestSubmit(); })()`);
    await b.waitFor(`document.querySelector('[data-f=key]')`, 'detected key', 60000);
    await b.evaluate(`(() => { const s = document.querySelector('[data-f=key]'); s.value = '9'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(1200);
    await b.evaluate(`testSignIn('stranger@example.com').then(() => 1)`); await sleep(800);
    check('a stranger who signs in stays on trial', (await b.evaluate(`document.querySelector('#trialNote').textContent`)).includes('isn’t on the leader list'));
    await b.evaluate(`testSignIn('${LEADER}').then(() => 1)`);
    await b.waitFor(`document.querySelector('#who').textContent.includes('leader') && document.querySelector('[data-tool=promote]')`, 'leader recognised');
    check('leader is recognised from the private list', true);
    await b.click('[data-tool=promote]');
    await b.waitFor(`document.querySelector('#toast').textContent.includes('Saved for the team')`, 'promoted');
    const raw = await (await fetch(`${DB}/playlists`)).text(), p = JSON.parse(raw).documents[0].fields;
    check('trial setlist is saved for the team with its key', p.t.stringValue === 'Sunday' && p.items.arrayValue.values[0].mapValue.fields.k.integerValue === '2');
    await sleep(1500);
    const songs = await (await fetch(`${DB}/songs`)).text();
    check('no email address in anything the public can read', !/@/.test(raw + songs), `(${(JSON.parse(songs).documents || []).length} song saved)`);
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
