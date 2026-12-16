// Shared music helpers: key names, shifts, capo hints, BPM, safe links.

export const KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const MIN_K = -12, MAX_K = 12;

export const keyName = (i, minor = false) => KEYS[((i % 12) + 12) % 12] + (minor ? 'm' : '');
export const fmtShift = k => k > 0 ? `+${k}` : k < 0 ? `−${-k}` : '±0';
export const clampK = k => Math.max(MIN_K, Math.min(MAX_K, Math.round(Number(k) || 0)));

// Shortest way from one key to another: −6 … +5 semitones (B → A is −2, not +10).
export const nearestShift = (from, to) => { const d = (((to - from) % 12) + 12) % 12; return d > 5 ? d - 12 : d; };

/** "G → A (+2)", "G", "+2", or '' */
export function keyLabel(o, m, k) {
  if (o != null) return k ? `${keyName(o, m)} → ${keyName(o + k, m)}` : keyName(o, m);
  return k ? fmtShift(k) : '';
}
/** The key you'll hear: "A" (or the shift if the original isn't known) */
export function playKey(o, m, k) { return o != null ? keyName(o + k, m) : k ? fmtShift(k) : ''; }

// Guitar: open-chord shapes that sound in the target key with a capo (capo ≤ 7, lowest first).
export function capoHints(tonic, minor) {
  const shapes = minor ? [9, 4, 2] : [0, 9, 7, 4, 2]; // Am Em Dm | C A G E D
  return shapes
    .map(s => ({ capo: (((tonic - s) % 12) + 12) % 12, shape: keyName(s, minor) }))
    .filter(x => x.capo <= 7)
    .sort((a, b) => a.capo - b.capo)
    .slice(0, 3)
    .map(x => `${x.capo ? `Capo ${x.capo}` : 'No capo'}: ${x.shape} shapes`);
}

export const fmtBpm = b => b ? `${Math.round(b)} BPM` : '';
export const fmtTime = s => !isFinite(s) || s < 0 ? '0:00' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Only http(s) links are shown as links (a stored "javascript:" URL must never become clickable). */
export function safeUrl(u) {
  try { const x = new URL(String(u || '').trim()); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; }
  catch { return null; }
}
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** YouTube video id from a link or bare id ('' words of 11 chars are treated as search text by callers). */
export function videoIdFrom(s, { allowBareId = false } = {}) {
  s = String(s || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return allowBareId ? s : null;
  let u; try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  if (host === 'youtu.be') return u.pathname.split('/')[1]?.match(/^[A-Za-z0-9_-]{11}$/)?.[0] || null;
  if (host !== 'youtube.com') return null;
  return (u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/)?.[1] || '').match(/^[A-Za-z0-9_-]{11}$/)?.[0] || null;
}

/** "Bb" → 10, "F#m" → 6, "C♯" → 1; null if it isn't a key. */
export function parseKey(s) {
  const m = /^([A-G])([b#♭♯]?)m?$/.exec(String(s || '').trim());
  if (!m) return null;
  return ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (/[#♯]/.test(m[2]) ? 1 : m[2] ? 11 : 0)) % 12;
}

/**
 * Semitones to shift a setlist item. A setlist stores the shift (k) or, when it was made before the
 * recording's key was known, the key to play in (p). Otherwise the song's usual shift applies.
 */
export function itemShift(item, song) {
  if (item?.k !== undefined) return item.k;
  if (item?.p !== undefined) return song?.o != null ? nearestShift(song.o, item.p) : 0;
  return song?.k ?? 0;
}
/**
 * The song's original key. The starred key in a setlist says it outright, because the chosen video may
 * already be in another key. Otherwise the recording is taken to be the original.
 */
export const originalKey = (item, song) => item?.star || (song?.o != null ? keyName(song.o, song.m) : '');
/** What to write as (*B) in a message: only worth saying when the team plays in another key. */
export function starFor(item, song) {
  const orig = originalKey(item, song);
  return orig && orig !== itemKey(item, song) ? orig : '';
}
/** Name of the key a setlist item is played in, or '' if unknown. */
export function itemKey(item, song) {
  if (song?.o != null) return keyName(song.o + itemShift(item, song), song.m);
  return item?.p !== undefined ? keyName(item.p) : '';
}
