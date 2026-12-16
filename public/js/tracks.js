// Where a song's sound comes from, and its key and tempo.
//
//   "XtwIT8JjddM"      a YouTube video. A web page can't touch its sound, so changing its key needs our
//                      server; in the original key it's the ordinary YouTube player.
//   "drive:<file id>"  a recording on Google Drive, shared with "Anyone with the link".
//   "local:<name>"     a file from this device. It never leaves the device.
//
// Drive and local files are fetched, analysed and transposed entirely in this browser: no server.
import { GOOGLE_API_KEY } from './config.js';
import { streamUrl, analyze, serverUp } from './api.js';

export const isYouTube = v => /^[A-Za-z0-9_-]{11}$/.test(v || '');
const isDrive = v => /^drive:/.test(v || '');

/** "drive:<id>" from a Google Drive link to a file (not a folder), or null. */
export function driveTrack(link) {
  let u; try { u = new URL(String(link || '').trim()); } catch { return null; }
  if (u.hostname !== 'drive.google.com') return null;
  const id = u.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,80})/)?.[1] || (/^\/(open|uc)$/.test(u.pathname) && u.searchParams.get('id')) || '';
  return /^[A-Za-z0-9_-]{10,80}$/.test(id) ? `drive:${id}` : null;
}

const local = new Map(); // track id -> File
export function addLocalFile(file) {
  const v = `local:${file.size}-${file.name}`.slice(0, 200);
  local.set(v, file);
  return { v, t: file.name.replace(/\.[^.]+$/, '') };
}

const driveApi = (id, params) => `https://www.googleapis.com/drive/v3/files/${id}?${new URLSearchParams({ ...params, supportsAllDrives: 'true', key: GOOGLE_API_KEY })}`;
async function driveGet(v, params) {
  let r; try { r = await fetch(driveApi(v.slice(6), params)); } catch { throw new Error('Could not reach Google Drive'); }
  if (r.ok) return r;
  if (r.status === 404) throw new Error('Google Drive says this file isn’t shared with “Anyone with the link”');
  throw new Error(r.status === 403 ? 'Google Drive playback isn’t switched on yet (README → Google APIs)' : `Google Drive error ${r.status}`);
}
/** Name of a Drive file, for the song title. */
export async function driveTitle(v) { return (await (await driveGet(v, { fields: 'name' })).json()).name.replace(/\.[^.]+$/, ''); }

// The last few files stay in memory so going back to a song is instant.
const blobs = new Map(); // track id -> Promise<{ blob, url }>
function file(v) {
  if (!blobs.has(v)) {
    const p = (async () => {
      const blob = isDrive(v) ? await (await driveGet(v, { alt: 'media' })).blob() : local.get(v);
      if (!blob) throw new Error('Please choose this file again');
      return { blob, url: URL.createObjectURL(blob) };
    })();
    blobs.set(v, p);
    p.catch(() => blobs.delete(v));
    if (blobs.size > 6) { const [old, q] = blobs.entries().next().value; blobs.delete(old); q.then(x => URL.revokeObjectURL(x.url), () => {}); }
  }
  return blobs.get(v);
}

/** Address the <audio> element can play. */
export async function trackUrl(v) {
  if (!isYouTube(v)) return (await file(v)).url;
  if (!await serverUp()) throw new Error('Changing the key of a YouTube video needs our server, which isn’t available right now');
  return streamUrl(v);
}

const results = new Map();
/** { key, tempo, beats } of a track: from our server for YouTube, otherwise worked out right here. */
export function analyzeTrack(v) {
  if (isYouTube(v)) return analyze(v);
  if (!results.has(v)) {
    const p = file(v).then(async ({ blob }) => inWorker(await decode(await blob.arrayBuffer())));
    results.set(v, p);
    p.catch(() => results.delete(v));
  }
  return results.get(v);
}

/** Mono samples at 11025 Hz, which is what analyze.js expects. */
async function decode(buf) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  let audio, step = 1;
  try { audio = await new OAC(1, 1, 11025).decodeAudioData(buf.slice(0)); }
  catch {
    try { audio = await new OAC(1, 1, 44100).decodeAudioData(buf); step = 4; } // older browsers: reduce it ourselves
    catch { throw new Error('This file’s sound format isn’t supported by your browser'); }
  }
  const x = new Float32Array(Math.floor(audio.length / step));
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const d = audio.getChannelData(c), g = 1 / (audio.numberOfChannels * step);
    for (let i = 0; i < x.length; i++) for (let j = 0; j < step; j++) x[i] += d[i * step + j] * g;
  }
  return x;
}
/** Off the main thread, so the page stays smooth while it works. */
function inWorker(samples) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./analyze-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = e => { w.terminate(); resolve(e.data); };
    w.onerror = () => { w.terminate(); reject(new Error('Could not analyse this file')); };
    w.postMessage(samples, [samples.buffer]);
  });
}
