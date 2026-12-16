// Talking to our server (search, audio stream, key/tempo analysis).

import { API_BASE } from './config.js';

const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

// Optional server passcode: ?key=… in a link, remembered on this device.
const qs = new URLSearchParams(location.search);
let accessKey = qs.get('key') || lsGet('st.accessKey') || '';
if (qs.get('key')) lsSet('st.accessKey', accessKey);

// Our server: next to the pages by default, or at API_BASE when the pages are hosted elsewhere.
let BASE = API_BASE ? new URL(API_BASE.replace(/\/*$/, '/')) : new URL('./', location.href);

/**
 * Leaders can set the server's address and key in Admin → Team access, so moving the server needs no
 * new upload. On localhost the local server is always used.
 */
export function setServer({ url, key } = {}) {
  if (key) accessKey = key;
  if (!url || location.hostname === 'localhost') return;
  try { const u = new URL(url.replace(/\/*$/, '/')); if (/^https?:$/.test(u.protocol)) BASE = u; } catch {}
}

/** Is our server there? Asked once; if it didn't answer, asked again the next time it matters. */
let up = null, askedAt = 0, askedFor = '';
export function serverUp() {
  if (!up || askedFor !== BASE.href || (up.failed && Date.now() - askedAt > 3000)) {
    askedAt = Date.now(); askedFor = BASE.href;
    const p = serverStatus().then(() => true, () => { p.failed = true; return false; });
    up = p;
  }
  return up;
}
export async function serverStatus() {
  const r = await fetch(apiUrl('/api/status'), { signal: AbortSignal.timeout(20000) });
  if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) throw new Error('no server');
  return r.json();
}

export function apiUrl(p, q = {}) {
  const u = new URL(p.replace(/^\//, ''), BASE);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  if (accessKey) u.searchParams.set('key', accessKey);
  return u;
}

export async function apiGet(p, q) {
  const r = await fetch(apiUrl(p, q));
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error('This server needs an access key. Open the full link you were sent.');
  if (!r.ok) throw new Error(j.error || `Server error ${r.status}`);
  return j;
}

/** The original audio, streamed through our server and pitch-shifted live in the browser. */
export const streamUrl = v => apiUrl('/api/stream', { v }).href;

/** Look up a song's audio link in the background so a key change later starts in ~1 s. */
const warmed = new Map();
export function warm(v) {
  if (!v || Date.now() - (warmed.get(v) || 0) < 60 * 60 * 1000) return;
  warmed.set(v, Date.now());
  fetch(apiUrl('/api/resolve', { v })).then(r => { if (!r.ok) warmed.delete(v); }).catch(() => warmed.delete(v));
}

/** Original key + tempo + beat times (server, cached per song; ~7 s the first time, then instant). */
const analyses = new Map();
export function analyze(v) {
  if (!analyses.has(v)) {
    const p = apiGet('/api/analyze', { v });
    analyses.set(v, p);
    p.catch(() => analyses.delete(v));
  }
  return analyses.get(v);
}

/** Share link for a setlist page. */
export function setlistUrl(id) {
  const u = new URL('./', location.href);
  u.search = '';
  u.searchParams.set('setlist', id);
  u.hash = '';
  return u.href;
}
