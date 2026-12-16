// Setlist Transposer server
// - Serves the web app from ./public
// - Fetches YouTube audio with yt-dlp, transposes it with ffmpeg, caches the result
// - Streams the cached MP3s with HTTP range support (seeking works on phones)
//
// Zero npm dependencies. Needs yt-dlp and ffmpeg (on PATH, in ./bin, or via env vars).

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { detectKey, detectTempo } from './public/js/analyze.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const CACHE = path.join(ROOT, 'cache');
const SRC_DIR = path.join(CACHE, 'src');
const OUT_DIR = path.join(CACHE, 'out');
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const ACCESS_KEY = process.env.ACCESS_KEY || ''; // optional shared passcode
const MAX_JOBS = Number(process.env.MAX_JOBS) || 2;
const MIN_SEMI = -12, MAX_SEMI = 12;

fs.mkdirSync(SRC_DIR, { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
const AN_DIR = path.join(CACHE, 'analysis');
fs.mkdirSync(AN_DIR, { recursive: true });

// ---------- locate binaries ----------
const EXE = process.platform === 'win32' ? '.exe' : '';
function findBin(name, envVar) {
  if (process.env[envVar]) return process.env[envVar];
  const local = path.join(ROOT, 'bin', name + EXE);
  if (fs.existsSync(local)) return local;
  return name; // fall back to PATH
}
const YTDLP = findBin('yt-dlp', 'YTDLP_PATH');
const FFMPEG = findBin('ffmpeg', 'FFMPEG_PATH');

function probe(bin, args) {
  try { return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }); }
  // Slow is not missing: on a cold start (virus scan, x64 emulation) these can take over 15 s.
  catch (e) { return e.code === 'ETIMEDOUT' ? 'slow to start' : null; }
}
const tools = {
  ytdlp: (probe(YTDLP, ['--version']) || '').trim() || null,
  ffmpeg: !!probe(FFMPEG, ['-hide_banner', '-version']),
  rubberband: /\brubberband\b/.test(probe(FFMPEG, ['-hide_banner', '-filters']) || ''),
};

// ---------- helpers ----------
const ID_RE = /^[A-Za-z0-9_-]{11}$/;

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error(lastLines(err) || `${path.basename(bin)} exited with ${code}`)));
  });
}
function runCapture(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(out) : reject(new Error(lastLines(err) || `exited with ${code}`)));
  });
}
const lastLines = s => s.trim().split(/\r?\n/).filter(l => !/^\s*$/.test(l)).slice(-3).join(' | ');

// simple concurrency limiter for heavy work
let active = 0; const waiting = [];
async function limited(fn) {
  if (active >= MAX_JOBS) await new Promise(r => waiting.push(r));
  active++;
  try { return await fn(); }
  finally { active--; waiting.shift()?.(); }
}

// ---------- long-running yt-dlp worker ----------
// Starting yt-dlp costs 3-4 s on an ARM PC running the x64 build. scripts/ytdlp_worker.py imports
// yt-dlp once (from bin/yt-dlp.pyz) and answers JSON requests, cutting a lookup from ~8 s to ~2.3 s.
// Falls back to running the yt-dlp program per request if Python or the .pyz isn't available.
const PYTHON = process.env.PYTHON_PATH || (process.platform === 'win32' ? 'python' : 'python3');
const PYZ = path.join(ROOT, 'bin', 'yt-dlp.pyz');
const worker = {
  proc: null, ready: null, pending: new Map(), seq: 0, version: null, failures: 0,
  start() {
    if (!fs.existsSync(PYZ) || this.failures > 3) return null;
    const proc = spawn(PYTHON, [path.join(ROOT, 'scripts', 'ytdlp_worker.py'), PYZ], { windowsHide: true });
    this.proc = proc;
    let buf = '';
    this.ready = new Promise((resolve, reject) => {
      proc.on('error', e => { this.failures++; this.proc = null; reject(e); });
      proc.stdout.on('data', d => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch { continue; }
          if (m.ready) { this.version = m.version; resolve(); continue; }
          const cb = this.pending.get(m.id); this.pending.delete(m.id);
          cb?.(m);
        }
      });
    });
    this.ready.catch(() => {});
    proc.stderr.on('data', () => {});
    proc.on('exit', () => {
      if (this.proc === proc) this.proc = null;
      for (const cb of this.pending.values()) cb({ ok: false, error: 'yt-dlp worker stopped' });
      this.pending.clear();
    });
    return this.ready;
  },
  async call(req, timeoutMs = 60000) {
    if (!this.proc && !this.start()) throw new Error('no worker');
    await this.ready;
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('yt-dlp worker timed out')); }, timeoutMs);
      this.pending.set(id, m => { clearTimeout(t); m.ok ? resolve(m) : reject(new Error(m.error || 'yt-dlp failed')); });
      this.proc.stdin.write(JSON.stringify({ ...req, id }) + '\n');
    });
  },
};
// Use the worker when it's available; otherwise run the yt-dlp program (slower to start).
async function ytdlp(req, cliArgs, parseCli) {
  try { return await worker.call(req); }
  catch (e) {
    if (e.message !== 'no worker' && !/worker (stopped|timed out)/.test(e.message) && !(e.code === 'ENOENT')) throw e;
    return parseCli(await runCapture(YTDLP, cliArgs));
  }
}
worker.start();

// ---------- looking after itself ----------
// YouTube changes often, and an outdated yt-dlp stops working. With AUTO_UPDATE=1 (set by
// scripts/keep-running.mjs) the server checks once a day and installs the official release.
if (process.env.AUTO_UPDATE === '1') {
  const check = async () => {
    try {
      await run(process.execPath, [path.join(ROOT, 'scripts', 'setup.mjs'), '--ytdlp-only', '--if-newer']);
      worker.failures = 0;
      worker.proc?.kill(); // the next request starts the new version
    } catch (e) { console.error('yt-dlp update failed (will try again tomorrow):', e.message); }
  };
  setTimeout(check, 60 * 1000).unref();
  setInterval(check, 24 * 3600 * 1000).unref();
}

// With AUTO_DEPLOY=1 the server follows the Git branch it was cloned from: after a push (and passing
// tests, see .github/workflows/deploy.yml) it fetches the new code and stops, and scripts/keep-running.mjs starts it again.
if (process.env.AUTO_DEPLOY === '1') {
  setInterval(async () => {
    try {
      await run('git', ['-C', ROOT, 'fetch', '-q']);
      if ((await runCapture('git', ['-C', ROOT, 'rev-list', '--count', 'HEAD..@{u}'])).trim() === '0') return;
      await run('git', ['-C', ROOT, 'merge', '--ff-only', '-q', '@{u}']);
      console.log('New version fetched, restarting');
      worker.proc?.kill();
      process.exit(0);
    } catch (e) { console.error('Automatic update failed (will try again):', e.message); }
  }, 5 * 60 * 1000).unref();
}

// Saved recordings: keep the most recently played ones, up to CACHE_MAX_MB (default 2000).
const CACHE_MAX = (Number(process.env.CACHE_MAX_MB) || 2000) * 1e6;
async function pruneCache() {
  const files = [];
  for (const n of await fsp.readdir(SRC_DIR)) {
    if (!/\.(m4a|webm|opus|mp3|ogg|aac|mp4)$/.test(n)) continue;
    const s = await fsp.stat(path.join(SRC_DIR, n)); files.push({ n, size: s.size, at: s.mtimeMs });
  }
  let total = files.reduce((t, f) => t + f.size, 0);
  for (const f of files.sort((a, b) => a.at - b.at)) {
    if (total <= CACHE_MAX) break;
    try { await fsp.unlink(path.join(SRC_DIR, f.n)); srcJobs.delete(f.n.slice(0, 11)); total -= f.size; } catch {} // in use: next time
  }
}

// ---------- direct audio stream (for real-time transposing in the browser) ----------
// yt-dlp resolves the video's direct audio URL (~2 s); we proxy it with range support so the
// browser can start playing at once and seek. The URL only works from this server's IP and
// expires after a few hours, so it is cached and re-resolved on expiry or a 403.
const streamUrls = new Map(); // id -> { promise, expires }

function resolveAudio(id, force = false) {
  const hit = streamUrls.get(id);
  if (hit && !force && hit.expires > Date.now()) return hit.promise;
  const promise = ytdlp({ op: 'url', v: id }, [
    '-f', 'bestaudio[ext=m4a]/bestaudio', '-g', '--no-playlist', '--no-warnings',
    `https://www.youtube.com/watch?v=${id}`,
  ], out => ({ url: out.trim().split(/\r?\n/)[0] })).then(r => {
    if (!/^https:\/\//.test(r.url || '')) throw new Error('yt-dlp returned no audio URL');
    const exp = Number(new URL(r.url).searchParams.get('expire')) * 1000;
    entry.expires = Math.min(exp ? exp - 10 * 60 * 1000 : Infinity, Date.now() + 5 * 3600 * 1000);
    return { url: r.url, ext: /^(m4a|webm|mp4)$/.test(r.ext || '') ? r.ext : 'm4a', title: r.title, channel: r.channel, duration: r.duration };
  });
  const entry = { promise, expires: Date.now() + 60 * 1000 };
  streamUrls.set(id, entry);
  promise.catch(() => streamUrls.delete(id));
  return promise;
}

async function proxyAudio(req, res, id, retry = true) {
  const { url } = await resolveAudio(id, !retry);
  const headers = { 'User-Agent': 'Mozilla/5.0' };
  if (req.headers.range) headers.Range = req.headers.range;
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const up = await fetch(url, { headers, signal: ac.signal });
  if ((up.status === 403 || up.status === 410) && retry) { up.body?.cancel(); return proxyAudio(req, res, id, false); }
  if (!up.ok) { up.body?.cancel(); throw new Error(`YouTube returned ${up.status}`); }
  const out = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
  for (const h of ['content-type', 'content-length', 'content-range']) { const v = up.headers.get(h); if (v) out[h] = v; }
  if (!out['content-type'] || out['content-type'] === 'application/octet-stream') out['content-type'] = 'audio/mp4';
  res.writeHead(up.status, out);
  if (req.method === 'HEAD') { up.body?.cancel(); return res.end(); }
  try { await pipeline(Readable.fromWeb(up.body), res); } catch { /* client went away (seek/skip) */ }
}

// ---------- source download ----------
const srcJobs = new Map(); // id -> Promise<{file, info}>

async function findSource(id) {
  const files = await fsp.readdir(SRC_DIR);
  // Only finished audio files: yt-dlp also leaves .part / .ytdl / .info.json next to them.
  const f = files.find(n => n.startsWith(id + '.') && /^[A-Za-z0-9_-]{11}\.(m4a|webm|opus|mp3|ogg|aac|mp4)$/.test(n));
  return f ? path.join(SRC_DIR, f) : null;
}

async function readInfo(id) {
  try {
    const j = JSON.parse(await fsp.readFile(path.join(SRC_DIR, id + '.info.json'), 'utf8'));
    return { title: j.title, channel: j.channel || j.uploader, duration: j.duration };
  } catch { return null; }
}

// Save a song's audio using the stream URL we already looked up, in 1 MB range requests
// (one big request gets throttled to ~1.8× real time; chunks don't).
async function downloadViaUrl(id) {
  const r = await resolveAudio(id);
  const final = path.join(SRC_DIR, `${id}.${r.ext}`);
  const tmp = final + '.part';
  const fh = await fsp.open(tmp, 'w');
  try {
    let pos = 0, total = Infinity;
    const CHUNK = 1 << 20;
    while (pos < total) {
      const res = await fetch(r.url, { headers: { 'User-Agent': 'Mozilla/5.0', Range: `bytes=${pos}-${pos + CHUNK - 1}` } });
      if (res.status !== 206 && res.status !== 200) { res.body?.cancel(); throw new Error(`YouTube returned ${res.status}`); }
      const cr = res.headers.get('content-range');
      if (cr) total = Number(cr.split('/')[1]);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) break;
      await fh.write(buf, 0, buf.length, pos);
      pos += buf.length;
      if (res.status === 200) total = pos; // server ignored the range: that was everything
    }
  } finally { await fh.close(); }
  await fsp.rename(tmp, final);
  await fsp.writeFile(path.join(SRC_DIR, id + '.info.json'), JSON.stringify({ id, title: r.title, channel: r.channel, duration: r.duration }));
}

function getSource(id) {
  if (srcJobs.has(id)) return srcJobs.get(id);
  const job = (async () => {
    let file = await findSource(id);
    if (!file) {
      try { await limited(() => downloadViaUrl(id)); }
      catch {
        // Fallback: let yt-dlp download it. Downloads need a JavaScript runtime to solve
        // YouTube's challenges (403 without one); Node is always here, so use it.
        await limited(() => run(YTDLP, [
          '-f', 'bestaudio[ext=m4a]/bestaudio/best', '--no-playlist', '--no-progress',
          '--write-info-json', '--no-write-comments', '--js-runtimes', 'node',
          '-o', path.join(SRC_DIR, '%(id)s.%(ext)s'),
          `https://www.youtube.com/watch?v=${id}`,
        ]));
      }
      file = await findSource(id);
      if (!file) throw new Error('Download finished but no audio file was found');
    }
    return { file, info: await readInfo(id) };
  })();
  srcJobs.set(id, job);
  job.then(() => pruneCache().catch(() => {}), () => srcJobs.delete(id)); // allow retry after failure
  return job;
}

// ---------- key detection ----------
const ANALYSIS_VERSION = 2; // 2: + tempo/beats // bump when analyze.js changes, so old results are recomputed
const analyzeJobs = new Map();

function runCaptureBuffer(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    const chunks = []; let err = '';
    p.stdout.on('data', d => chunks.push(d));
    p.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(lastLines(err) || `exited with ${code}`)));
  });
}

function analyzeSong(id) {
  if (analyzeJobs.has(id)) return analyzeJobs.get(id);
  const job = (async () => {
    const out = path.join(AN_DIR, id + '.json');
    try {
      const cached = JSON.parse(await fsp.readFile(out, 'utf8'));
      if (cached.version === ANALYSIS_VERSION) return cached;
    } catch {}
    const { file } = await getSource(id);
    const buf = await limited(() => runCaptureBuffer(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '11025', '-f', 'f32le', '-']));
    // copy: a pooled Buffer's offset may not be 4-byte aligned
    const x = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (buf.byteLength & ~3)));
    const k = detectKey(x, 11025);
    const t = detectTempo(x, 11025);
    const result = {
      version: ANALYSIS_VERSION, id,
      key: { tonic: k.tonic, mode: k.mode, name: k.name, confidence: Number(k.confidence.toFixed(2)), alternatives: k.alternatives },
      tempo: { bpm: t.bpm, half: t.half, double: t.double, confidence: t.confidence },
      beats: t.beats,
      tuningCents: k.tuningCents, seconds: k.seconds, analyzedAt: new Date().toISOString(),
    };
    await fsp.writeFile(out, JSON.stringify(result));
    return result;
  })();
  analyzeJobs.set(id, job);
  job.then(() => analyzeJobs.delete(id), () => analyzeJobs.delete(id));
  return job;
}

// ---------- transposition ----------
const outJobs = new Map(); // key -> {status, error?, promise}
const SHORTENERS = new Set(['tinyurl.com', 'bit.ly', 'is.gd', 'buly.kr', 'me2.do', 'han.gl']);
const searchCache = new Map(); // lowercased query -> {at, body}
const outName = (id, k) => `${id}_${k >= 0 ? 'p' : 'm'}${Math.abs(k)}.mp3`;

function pitchFilter(k) {
  if (k === 0) return null;
  const r = Math.pow(2, k / 12);
  if (tools.rubberband) {
    // High-quality pitch shift, tempo unchanged, formants kept so voices sound natural
    return `rubberband=pitch=${r.toFixed(6)}:pitchq=quality:formant=preserved:channels=together`;
  }
  // Fallback: resample (changes pitch + speed) then time-stretch speed back
  const sr = 48000;
  return `aresample=${sr},asetrate=${(sr * r).toFixed(2)},aresample=${sr},atempo=${(1 / r).toFixed(6)}`;
}

function prepare(id, k) {
  const key = `${id}:${k}`;
  const existing = outJobs.get(key);
  if (existing && existing.status !== 'error') return existing;

  const job = { status: 'working' };
  job.promise = (async () => {
    const out = path.join(OUT_DIR, outName(id, k));
    if (!fs.existsSync(out)) {
      const { file } = await getSource(id);
      const tmp = out + '.tmp.mp3';
      const filter = pitchFilter(k);
      await limited(() => run(FFMPEG, [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-vn',
        ...(filter ? ['-af', filter] : []),
        '-c:a', 'libmp3lame', '-q:a', '3', tmp,
      ]));
      await fsp.rename(tmp, out);
    }
    job.status = 'ready';
  })().catch(e => { job.status = 'error'; job.error = e.message; });
  outJobs.set(key, job);
  return job;
}

// ---------- HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4', '.webm': 'audio/webm', '.opus': 'audio/ogg',
};

function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}

async function sendFile(req, res, file, extraHeaders = {}) {
  let stat;
  try { stat = await fsp.stat(file); if (!stat.isFile()) throw 0; }
  catch { res.writeHead(404); return res.end('Not found'); }
  const type = MIME[path.extname(file)] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', ...extraHeaders };
  const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  if (range) {
    let start = range[1] === '' ? stat.size - Number(range[2]) : Number(range[1]);
    let end = range[1] !== '' && range[2] !== '' ? Number(range[2]) : stat.size - 1;
    if (range[1] === '') end = stat.size - 1;
    if (start < 0) start = 0;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end();
    }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function authorized(req, url) {
  if (!ACCESS_KEY) return true;
  return url.searchParams.get('key') === ACCESS_KEY || req.headers['x-access-key'] === ACCESS_KEY;
}

function parseParams(url) {
  const id = url.searchParams.get('v') || '';
  const k = Number(url.searchParams.get('k') || 0);
  if (!ID_RE.test(id)) return { error: 'Invalid YouTube video id' };
  if (!Number.isInteger(k) || k < MIN_SEMI || k > MAX_SEMI) return { error: `Key shift must be a whole number from ${MIN_SEMI} to ${MAX_SEMI}` };
  return { id, k };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'x-access-key' });
      return res.end();
    }

    if (p === '/api/status') {
      return sendJSON(res, 200, { ...tools, worker: worker.version, keyRequired: !!ACCESS_KEY, authorized: authorized(req, url) });
    }

    if (p.startsWith('/api/') || p.startsWith('/media/')) {
      if (!authorized(req, url)) return sendJSON(res, 401, { error: 'Access key required' });
    }

    // Title / channel / duration (downloads the source audio as a side effect, which warms the cache)
    if (p === '/api/info') {
      const q = parseParams(url); if (q.error) return sendJSON(res, 400, q);
      try {
        const { info } = await getSource(q.id);
        return sendJSON(res, 200, { id: q.id, ...(info || {}) });
      } catch (e) { return sendJSON(res, 502, { error: e.message }); }
    }

    // Search YouTube (yt-dlp, no API key). Results cached for 10 minutes.
    if (p === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim().slice(0, 150);
      if (!q) return sendJSON(res, 400, { error: 'Empty search' });
      if (!tools.ytdlp) return sendJSON(res, 503, { error: 'Server is missing yt-dlp' });
      const hit = searchCache.get(q.toLowerCase());
      if (hit && Date.now() - hit.at < 10 * 60 * 1000) return sendJSON(res, 200, hit.body);
      try {
        const { items } = await ytdlp({ op: 'search', q, n: 24 }, ['--flat-playlist', '-J', '--no-warnings', `ytsearch24:${q}`], out => ({
          items: (JSON.parse(out).entries || [])
            .filter(e => e && ID_RE.test(e.id || '') && (!e.ie_key || e.ie_key === 'Youtube'))
            .map(e => ({ id: e.id, title: e.title, channel: e.channel || e.uploader, duration: e.duration, views: e.view_count })),
        }));
        const body = { q, items };
        searchCache.set(q.toLowerCase(), { at: Date.now(), body });
        if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value);
        return sendJSON(res, 200, body);
      } catch (e) { return sendJSON(res, 502, { error: e.message }); }
    }

    // List the videos in a YouTube playlist (fast: no downloads)
    if (p === '/api/playlist') {
      const list = url.searchParams.get('list') || '';
      if (!/^[A-Za-z0-9_-]{10,64}$/.test(list)) return sendJSON(res, 400, { error: 'Invalid playlist id' });
      try {
        const r = await ytdlp({ op: 'playlist', list }, ['--flat-playlist', '-J', `https://www.youtube.com/playlist?list=${list}`], out => {
          const json = JSON.parse(out);
          return { title: json.title, items: (json.entries || []).filter(e => e && ID_RE.test(e.id || '')).map(e => ({ id: e.id, title: e.title, duration: e.duration })) };
        });
        return sendJSON(res, 200, { title: r.title, items: r.items });
      } catch (e) { return sendJSON(res, 502, { error: e.message }); }
    }

    // Where a short link leads (for pasted KakaoTalk setlists). Only these link shorteners are ever
    // contacted, and only for their redirect, so this can't be used to reach other addresses.
    if (p === '/api/expand') {
      let u = url.searchParams.get('u') || '';
      try {
        for (let hop = 0; hop < 3 && SHORTENERS.has(new URL(u).hostname.replace(/^www\./, '')); hop++) {
          const r = await fetch(u.replace(/^http:/, 'https:'), { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8000) });
          const to = r.headers.get('location');
          if (!to) break;
          u = new URL(to, u).href;
        }
        return sendJSON(res, 200, { url: new URL(u).href });
      } catch { return sendJSON(res, 400, { error: 'Could not open that link' }); }
    }

    // Detect the song's original key (downloads the audio once, ~1 s of analysis). Cached on disk.
    if (p === '/api/analyze') {
      const q = parseParams(url); if (q.error) return sendJSON(res, 400, q);
      if (!tools.ytdlp || !tools.ffmpeg) return sendJSON(res, 503, { error: 'Server is missing yt-dlp or ffmpeg' });
      try { return sendJSON(res, 200, await analyzeSong(q.id)); }
      catch (e) { return sendJSON(res, 502, { error: e.message }); }
    }

    // Warm up: resolve the direct audio URL now so a later key change starts instantly.
    if (p === '/api/resolve') {
      const q = parseParams(url); if (q.error) return sendJSON(res, 400, q);
      if (!tools.ytdlp) return sendJSON(res, 503, { error: 'Server is missing yt-dlp' });
      if (await findSource(q.id)) return sendJSON(res, 200, { ok: true, cached: true });
      try { await resolveAudio(q.id); return sendJSON(res, 200, { ok: true }); }
      catch (e) { return sendJSON(res, 502, { error: e.message }); }
    }

    // The original audio, for the browser's real-time pitch shifter. Served from the disk cache
    // when we have it, otherwise proxied straight from YouTube (no waiting for a download).
    if (p === '/api/stream') {
      const q = parseParams(url); if (q.error) return sendJSON(res, 400, q);
      const local = await findSource(q.id);
      if (local) { const now = new Date(); fsp.utimes(local, now, now).catch(() => {}); } // recently played: keep
      if (local) return sendFile(req, res, local, { 'Cache-Control': 'private, max-age=86400' });
      if (!tools.ytdlp) return sendJSON(res, 503, { error: 'Server is missing yt-dlp' });
      // Meanwhile save a copy, so next time this song is served from disk instantly.
      if (!srcJobs.has(q.id)) getSource(q.id).catch(() => {});
      try { return await proxyAudio(req, res, q.id); }
      catch (e) { if (!res.headersSent) return sendJSON(res, 502, { error: e.message }); return res.end(); }
    }

    // Offline render: download + ffmpeg rubberband → cached MP3. Not used by the UI since
    // real-time transposing (v0.3); kept for higher-quality renders. Client polls until 'ready'.
    if (p === '/api/prepare') {
      const q = parseParams(url); if (q.error) return sendJSON(res, 400, q);
      if (!tools.ytdlp || !tools.ffmpeg) return sendJSON(res, 503, { status: 'error', error: 'Server is missing yt-dlp or ffmpeg' });
      const job = prepare(q.id, q.k);
      const body = { status: job.status, error: job.error };
      if (job.status === 'ready') body.url = `/media/${outName(q.id, q.k)}`;
      return sendJSON(res, 200, body);
    }

    if (p.startsWith('/media/')) {
      const name = path.basename(p);
      if (!/^[A-Za-z0-9_-]{11}_[pm]\d{1,2}\.mp3$/.test(name)) { res.writeHead(404); return res.end(); }
      return sendFile(req, res, path.join(OUT_DIR, name), { 'Cache-Control': 'private, max-age=604800' });
    }

    // static files
    let file = path.normalize(path.join(PUBLIC, decodeURIComponent(p)));
    if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
    if (p.endsWith('/')) file = path.join(file, 'index.html');
    return sendFile(req, res, file, { 'Cache-Control': 'no-cache' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJSON(res, 500, { error: 'Server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Setlist Transposer running at http://localhost:${PORT}`);
  console.log(`  yt-dlp:     ${tools.ytdlp ? 'v' + tools.ytdlp : 'NOT FOUND'}  (${YTDLP})`);
  console.log(`  ffmpeg:     ${tools.ffmpeg ? 'ok' : 'NOT FOUND'}  (${FFMPEG})`);
  console.log(`  rubberband: ${tools.rubberband ? 'yes (high quality)' : 'no (fallback pitch shifter)'}`);
  if (ACCESS_KEY) console.log('  access key: required');
  worker.ready?.then(
    () => console.log(`  fast lookups: yt-dlp worker ready (Python, yt-dlp ${worker.version})\n`),
    () => console.log('  fast lookups: off (needs Python + bin/yt-dlp.pyz; run npm run update-ytdlp)\n'),
  ) ?? console.log('  fast lookups: off (bin/yt-dlp.pyz missing; run npm run update-ytdlp)\n');
});
