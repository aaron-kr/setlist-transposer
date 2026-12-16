// Drives the real app in headless Chrome (DevTools protocol, no npm packages).
// Starts its own server on a random port and a throwaway browser profile, and stops both.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(fs.existsSync);
export const DB = 'http://127.0.0.1:8181/v1/projects/demo-setlist/databases/(default)/documents';
export const PASSCODE = 'sing a new song';
/** Local Firebase only: write as the project owner (bypasses the rules). */
export const seed = (p, fields) => fetch(`${DB}/${p}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' }, body: JSON.stringify({ fields }) }).then(r => { if (!r.ok) throw new Error('seed ' + p + ' ' + r.status); });
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function launch({ width = 1360, height = 900, mobile = false, chromeArgs = [] } = {}) {
  if (!CHROME) throw new Error('Chrome not found; set CHROME_PATH');
  const port = 20000 + Math.floor(Math.random() * 20000), dbg = port + 1;
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ACCESS_KEY: '' }, windowsHide: true });
  let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'setlist-chrome-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${dbg}`, `--user-data-dir=${profile}`, '--no-first-run', '--mute-audio', ...chromeArgs, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const base = `http://localhost:${port}/`;

  const until = async (fn, what, ms = 30000) => {
    const end = Date.now() + ms;
    for (;;) {
      try { const v = await fn(); if (v) return v; } catch {}
      if (server.exitCode !== null) throw new Error('server died: ' + log);
      if (Date.now() > end) throw new Error('timed out: ' + what);
      await sleep(200);
    }
  };
  await until(async () => (await fetch(base + 'api/status')).ok, 'server');
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${dbg}/json`)).json()).find(t => t.type === 'page'), 'chrome');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map(); const errors = [];
  const reqs = [], posts = []; let mocked = null;
  let onDialog = () => ({ accept: true });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Network.requestWillBeSent') { reqs.push(m.params.request.url); if (m.params.request.hasPostData) posts.push(m.params.request.url); }
    if (m.method === 'Fetch.requestPaused') {
      const a = mocked(new URL(m.params.request.url));
      const cors = [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Type', value: a.type || 'application/json' }];
      send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: a.status || 200, responseHeaders: cors, body: Buffer.from(a.body || JSON.stringify(a.json)).toString('base64') }).catch(() => {});
    }
    if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', onDialog(m.params));
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });

  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = (expr, what = expr, ms) => until(() => evaluate(expr), what, ms);
  return {
    /** Type the team passcode on the welcome screen. */
    join: async (code = PASSCODE) => {
      await waitFor(`!!document.querySelector('#joinCode')`, 'passcode box');
      await evaluate(`(() => { document.querySelector('#joinCode').value = ${JSON.stringify(code)}; document.querySelector('#joinForm').requestSubmit(); })()`);
      await waitFor(`!document.body.classList.contains('locked')`, 'team access');
    },
    base, errors, evaluate, send,
    /** Answer requests to a website ourselves: fn(url) → { status?, json | body, type? } */
    mock: (pattern, fn) => { mocked = fn; return send('Fetch.enable', { patterns: [{ urlPattern: pattern }] }); },
    /** Returns a function listing every address requested since now. */
    requests: () => { const from = reqs.length; posts.length = 0; return () => reqs.slice(from); },
    /** Requests that sent data somewhere other than Firebase's local copy or YouTube's player. */
    uploads: () => posts.filter(u => !/127\.0\.0\.1|youtube|google\.com|doubleclick/.test(u)),
    chooseFile: async (sel, file) => {
      const { root } = await send('DOM.getDocument'); const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: sel });
      await send('DOM.setFileInputFiles', { nodeId, files: [file] });
    },
    setDialog: fn => { onDialog = fn; },
    goto: async u => { await send('Page.navigate', { url: new URL(u, base).href }); await sleep(1500); },
    waitFor,
    // a real mouse click, so the browser counts it as a user gesture
    click: async sel => {
      const p = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      if (!p) throw new Error('no element ' + sel);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    },
    shot: async file => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); },
    close: async () => {
      try { await Promise.race([send('Browser.close'), sleep(2000)]); } catch {}
      chrome.kill(); server.kill(); await sleep(500);
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch {}
    },
  };
}
