// Setlist Transposer: UI, routing, playlists, keys.
import { store } from './store.js';
import { SyncPlayer, loadYouTubeApi } from './player.js';

const $ = s => document.querySelector(s);
const KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MIN_K = -12, MAX_K = 12;
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clampK = k => Math.max(MIN_K, Math.min(MAX_K, Math.round(Number(k) || 0)));

// ---------- key labels ----------
const keyName = (i, minor = false) => KEYS[((i % 12) + 12) % 12] + (minor ? 'm' : '');
const fmtShift = k => k > 0 ? `+${k}` : k < 0 ? `−${-k}` : '±0';
function keyBadge(song) {
  if (!song) return '';
  if (song.o != null) return song.k ? `${keyName(song.o + song.k, song.m)} (${fmtShift(song.k)})` : keyName(song.o, song.m);
  return song.k ? fmtShift(song.k) : '';
}
// Shortest way from one key to another: −6 … +5 semitones (B → A is −2, not +10).
const nearestShift = (from, to) => { const d = (((to - from) % 12) + 12) % 12; return d > 5 ? d - 12 : d; };

// Guitar: open-chord shapes that land on the target key with a capo (capo ≤ 7, lowest first).
function capoHints(tonic, minor) {
  const shapes = minor ? [9, 4, 2] : [0, 9, 7, 4, 2]; // Am Em Dm | C A G E D
  return shapes
    .map(s => ({ capo: (((tonic - s) % 12) + 12) % 12, shape: keyName(s, minor) }))
    .filter(x => x.capo <= 7)
    .sort((a, b) => a.capo - b.capo)
    .slice(0, 3)
    .map(x => x.capo ? `<b>Capo ${x.capo}</b>, ${x.shape} shapes` : `<b>No capo</b>, ${x.shape} shapes`)
    .join(' &nbsp;·&nbsp; ');
}

// ---------- server ----------
const qs = new URLSearchParams(location.search);
const accessKey = qs.get('key') || lsGet('st.accessKey') || '';
if (qs.get('key')) lsSet('st.accessKey', accessKey);
function apiUrl(p, q = {}) {
  const u = new URL(p, location.href);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  if (accessKey) u.searchParams.set('key', accessKey);
  return u;
}
async function apiGet(p, q) {
  const r = await fetch(apiUrl(p, q));
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error('This server needs an access key. Open the full link you were sent.');
  if (!r.ok) throw new Error(j.error || `Server error ${r.status}`);
  return j;
}
// The original audio, streamed through our server and pitch-shifted live in the browser.
const streamUrl = v => apiUrl('/api/stream', { v }).href;
// Ask the server to look up a song's audio link in the background (~3–8 s) so that pressing
// − / + later starts the transposed sound in about a second.
const warmed = new Map(); // v -> time
function warm(v) {
  if (!v || Date.now() - (warmed.get(v) || 0) < 60 * 60 * 1000) return;
  warmed.set(v, Date.now());
  fetch(apiUrl('/api/resolve', { v })).then(r => { if (!r.ok) warmed.delete(v); }).catch(() => warmed.delete(v));
}

// ---------- state ----------
const state = {
  queue: [], qi: -1, source: null,      // source: { type: 'playlist', id } | null
  cur: null, k: 0, o: undefined,         // current song + its key
  loop: ['off', 'all', 'one'].includes(lsGet('st.loop')) ? lsGet('st.loop') : 'off',
  search: { q: '', items: [], loading: false, error: null },
  route: { name: 'home' },
};

const player = new SyncPlayer({
  mount: $('#yt'), audio: $('#audio'), streamUrl,
  workletUrl: new URL('./pitch-worklet.js', import.meta.url).href,
});
player.setVolume(Number(lsGet('st.vol') ?? 1));
$('#volume').value = player.volume;

// ---------- playback ----------
function playQueue(items, index, source = null) {
  state.queue = items.map(i => ({ v: i.v, t: i.t, ch: i.ch }));
  state.source = source;
  playAt(index);
}
function playAt(i) {
  const it = state.queue[i]; if (!it) return;
  player.unlock();
  state.qi = i;
  const saved = store.song(it.v);
  state.cur = { ...it, t: it.t || saved?.t || '' };
  state.k = saved?.k ?? 0;
  state.o = saved?.o;
  state.m = !!saved?.m;
  state.oAuto = !!saved?.oa;
  state.conf = saved?.oc;
  state.detect = 'idle';
  editOrig(false);
  if (state.o == null) detectOriginal(it.v); // lazy: the key appears a few seconds later
  if (!state.k) warm(it.v); // a key change may come; with a saved key the stream starts now anyway
  player.load(it.v, state.k).catch(e => toast(e.message || 'Could not load the player'));
  $('#videoPh').hidden = true;
  setSaveState('');
  renderNow(); markCurrent();
  // look up the next song's audio link too, so it starts transposed without a gap
  const n = state.queue[i + 1] || (state.loop === 'all' ? state.queue[0] : null);
  if (n && (store.song(n.v)?.k || player.audioOnly)) warm(n.v);
}
function next(manual = true) {
  if (!state.queue.length) return;
  if (state.qi + 1 < state.queue.length) playAt(state.qi + 1);
  else if (state.loop === 'all' || (manual && state.queue.length > 1)) playAt(0);
}
function prev() {
  if (!state.cur) return;
  if (player.currentTime > 3 || state.qi === 0) { player.seek(0); player.play(); return; }
  playAt(state.qi - 1);
}
player.addEventListener('ended', () => {
  if (state.loop === 'one') { player.restart(); return; }
  if (state.qi + 1 < state.queue.length) playAt(state.qi + 1);
  else if (state.loop === 'all') playAt(0);
});

// ---------- key ----------
let saveTimer;
function setShift(k) {
  if (!state.cur) return;
  k = clampK(k); if (k === state.k) return;
  state.k = k;
  player.unlock(); // inside the tap: lets the browser start the audio engine
  player.setKey(k);
  renderKey(); persistKey();
}
const changeKey = delta => setShift(state.k + delta);

function persistKey({ quiet = false } = {}) {
  clearTimeout(saveTimer);
  if (!store.canEdit) {
    if (!quiet) setSaveState(store.mode === 'firebase' && !store.user ? 'Not saved. Sign in to save keys' : 'Not saved (view only)', 'warn');
    return;
  }
  if (!quiet) setSaveState('Saving…');
  saveTimer = setTimeout(async () => {
    const { v, t, ch } = state.cur;
    try {
      await store.saveSong(v, {
        k: state.k, o: state.o, m: state.o != null ? state.m : undefined,
        oa: state.o != null ? state.oAuto : undefined, oc: state.oAuto ? state.conf : undefined,
        t, ...(ch ? { ch } : {}),
      });
      if (!quiet) setSaveState('✓ Key saved', 'ok');
    } catch (e) { setSaveState(e.message, 'warn'); }
  }, 600);
}
function setSaveState(text, cls = '') { const el = $('#saveState'); el.textContent = text; el.className = 'save-state ' + cls; }

$('#kDown').addEventListener('click', () => changeKey(-1));
$('#kUp').addEventListener('click', () => changeKey(+1));
$('#targetKey').addEventListener('change', e => {
  if (state.o == null) return;
  setShift(nearestShift(state.o, Number(e.target.value)));
});

// ---------- original key: detected automatically, then locked ----------
async function detectOriginal(v, { force = false } = {}) {
  state.detect = 'busy'; renderKey();
  try {
    const j = await apiGet('/api/analyze', { v });
    if (state.cur?.v !== v) return;
    if (state.o != null && !force) { state.detect = 'idle'; renderKey(); return; } // set by hand meanwhile
    state.o = j.key.tonic;
    state.m = j.key.mode === 'minor';
    state.oAuto = true;
    state.conf = j.key.confidence;
    state.detect = 'idle';
    renderKey(); renderPanelSoon();
    persistKey({ quiet: true }); // leaders: remembered for everyone
  } catch (e) {
    if (state.cur?.v !== v) return;
    state.detect = 'fail'; state.detectErr = e.message;
    renderKey();
  }
}

const origSel = $('#origKey');
origSel.innerHTML = '<option value="auto">Detect automatically</option>'
  + `<optgroup label="Major">${KEYS.map((k, i) => `<option value="${i}">${k}</option>`).join('')}</optgroup>`
  + `<optgroup label="Minor">${KEYS.map((k, i) => `<option value="${i}m">${k}m</option>`).join('')}</optgroup>`;
function editOrig(on) {
  origSel.hidden = !on;
  $('.orig-val').hidden = on;
  if (on) { origSel.value = state.o != null ? `${state.o}${state.m ? 'm' : ''}` : 'auto'; origSel.focus(); }
}
// Locked once known; double-click (or ✎) to correct it.
$('#origBox').addEventListener('dblclick', e => { if (state.cur && e.target !== origSel) editOrig(true); });
$('#origEdit').addEventListener('click', e => { e.stopPropagation(); if (state.cur) editOrig(true); });
origSel.addEventListener('blur', () => editOrig(false));
origSel.addEventListener('keydown', e => { if (e.key === 'Escape') editOrig(false); });
origSel.addEventListener('change', () => {
  const val = origSel.value;
  editOrig(false);
  if (val === 'auto') { state.o = undefined; detectOriginal(state.cur.v, { force: true }); return; }
  // Only the label changes: the shift (what you hear) stays the same.
  state.o = parseInt(val, 10);
  state.m = val.endsWith('m');
  state.oAuto = false;
  renderKey(); persistKey(); renderPanelSoon();
});
let panelTimer;
function renderPanelSoon() { clearTimeout(panelTimer); panelTimer = setTimeout(() => { if (document.activeElement?.id !== 'plTitle') renderPanel(); }, 300); }

// ---------- now playing ----------
function renderNow() {
  const c = state.cur;
  $('#keybar').hidden = $('#transport').hidden = !c;
  if (!c) return;
  $('#nowTitle').textContent = c.t || 'Loading…';
  const from = state.source?.type === 'playlist' ? store.playlists.get(state.source.id) : null;
  $('#nowSub').textContent = [c.ch, from ? `${from.t} · ${state.qi + 1}/${state.queue.length}` : ''].filter(Boolean).join(' · ');
  $('#audioThumb').src = `https://i.ytimg.com/vi/${c.v}/hqdefault.jpg`;
  renderKey(); renderMedia();
}
function renderKey() {
  const { k, o, m } = state;
  const known = o != null;
  $('#origVal').textContent = known ? keyName(o, m) : state.detect === 'busy' ? '' : '?';
  const note = $('#origNote');
  if (state.detect === 'busy') { note.innerHTML = '<span class="spinner"></span> detecting…'; note.className = 'k-note'; }
  else if (known) { note.textContent = state.oAuto ? (state.conf != null && state.conf < 0.4 ? 'detected (unsure)' : '✓ detected') : 'set by hand'; note.className = 'k-note' + (state.oAuto ? ' ok' : ''); }
  else { note.textContent = state.detect === 'fail' ? 'couldn’t detect' : ''; note.className = 'k-note'; note.title = state.detectErr || ''; }
  $('#origBox').title = known ? 'Double-click (or ✎) to correct the original key' : 'Double-click (or ✎) to set the original key';

  const ts = $('#targetKey');
  if (known) {
    ts.disabled = false;
    ts.innerHTML = KEYS.map((_, i) => `<option value="${i}">${keyName(i, m)}</option>`).join('');
    ts.value = String((((o + k) % 12) + 12) % 12);
  } else {
    ts.disabled = true;
    ts.innerHTML = `<option>${k ? fmtShift(k) : '…'}</option>`;
  }
  $('#shiftVal').textContent = fmtShift(k);
  const capo = $('#capo');
  capo.hidden = !known;
  if (known) capo.innerHTML = `🎸 Guitar in ${keyName(o + k, m)}: ${capoHints(o + k, m)}`;
  renderMedia();
}
function renderMedia() {
  if (!('mediaSession' in navigator) || !state.cur) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: state.cur.t || 'Song',
    artist: state.k ? `Key ${state.o != null ? keyName(state.o + state.k, state.m) : fmtShift(state.k)}` : (state.cur.ch || ''),
    album: state.source?.type === 'playlist' ? store.playlists.get(state.source.id)?.t || '' : '',
    artwork: [{ src: `https://i.ytimg.com/vi/${state.cur.v}/hqdefault.jpg`, sizes: '480x360', type: 'image/jpeg' }],
  });
}

player.addEventListener('status', e => {
  const { status, message } = e.detail;
  const chip = $('#chip');
  const keyTxt = state.o != null ? keyName(state.o + state.k, state.m) : fmtShift(state.k);
  const map = {
    original: ['', state.k ? '' : 'Original key: YouTube audio'],
    loading: ['busy', `<span class="spinner"></span> Connecting audio…${player.audioOnly || !state.k ? '' : ' (original key for a moment)'}`],
    transposed: ['ok', `✓ Playing in ${esc(keyTxt)} · real time`],
    blocked: ['busy', 'Tap ▶ to start'],
    noembed: ['busy', esc(message)],
    error: ['err', esc(message || 'Something went wrong')],
  }[status] || ['', ''];
  chip.className = 'chip ' + map[0];
  chip.innerHTML = map[1];
  chip.hidden = !map[1];
});
player.addEventListener('modechange', () => renderAudioOnly());
player.addEventListener('state', renderPlayIcon);
player.addEventListener('time', renderSeek);
setInterval(renderPlayIcon, 1000);

function renderPlayIcon() {
  const playing = !player.paused;
  $('#icPlay').hidden = playing; $('#icPause').hidden = !playing;
  $('#playBtn').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}

// transport
$('#playBtn').addEventListener('click', () => player.toggle());
$('#nextBtn').addEventListener('click', () => next(true));
$('#prevBtn').addEventListener('click', prev);
function renderLoop() {
  const b = $('#loopBtn');
  b.classList.toggle('on', state.loop !== 'off');
  $('#loopOne').hidden = state.loop !== 'one';
  const label = { off: 'Loop: off', all: 'Loop: whole playlist', one: 'Loop: this song' }[state.loop];
  b.title = label; b.setAttribute('aria-label', label);
}
$('#loopBtn').addEventListener('click', () => {
  state.loop = { off: 'all', all: 'one', one: 'off' }[state.loop];
  lsSet('st.loop', state.loop); renderLoop();
  toast({ off: 'Loop off', all: 'Looping the whole playlist', one: 'Looping this song' }[state.loop]);
});
function renderAudioOnly() {
  const on = player.audioOnly;
  $('#audioOnlyBtn').setAttribute('aria-pressed', on);
  $('#audioCover').hidden = !on || !state.cur;
  $('#seekRow').hidden = !on || !state.cur;
}
$('#audioOnlyBtn').addEventListener('click', () => {
  player.unlock();
  player.setAudioOnly(!player.audioOnly);
  lsSet('st.audioOnly', player.audioOnly ? '1' : '');
  renderAudioOnly();
  if (player.audioOnly) toast('Audio only: keeps playing with the screen off');
});
$('#volume').addEventListener('input', e => { player.setVolume(Number(e.target.value)); lsSet('st.vol', e.target.value); });

// seek bar (audio-only mode; in video mode YouTube's own bar is used)
const seek = $('#seek'); let dragging = false;
const fmtTime = s => !isFinite(s) || s <= 0 ? '0:00' : `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ':' : ''}${String(Math.floor(s / 60) % 60).padStart(Math.floor(s / 3600) ? 2 : 1, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function renderSeek() {
  const d = player.duration, t = player.currentTime;
  if (!dragging && d) seek.value = Math.round(t / d * 1000);
  $('#tCur').textContent = fmtTime(t); $('#tDur').textContent = fmtTime(d);
}
seek.addEventListener('input', () => { dragging = true; $('#tCur').textContent = fmtTime(seek.value / 1000 * player.duration); });
seek.addEventListener('change', () => { player.seek(seek.value / 1000 * player.duration); dragging = false; });

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => player.play());
  ms.setActionHandler('pause', () => player.pause());
  ms.setActionHandler('previoustrack', prev);
  ms.setActionHandler('nexttrack', () => next(true));
  try { ms.setActionHandler('seekto', d => player.seek(d.seekTime)); } catch {}
}

document.addEventListener('keydown', e => {
  if (e.target.closest('input, textarea, select, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '-' || e.key === '_') changeKey(-1);
  else if (e.key === '=' || e.key === '+') changeKey(+1);
  else if (e.key === 'N' && e.shiftKey) next(true);
  else if (e.key === 'P' && e.shiftKey) prev();
  else if (e.code === 'Space' && state.cur) { e.preventDefault(); player.toggle(); }
});

// ---------- routing ----------
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  const [name, ...rest] = h.split('/');
  const arg = decodeURIComponent(rest.join('/'));
  if (name === 'search' && arg) return { name: 'search', q: arg };
  if (name === 'p' && arg) return { name: 'playlist', id: arg };
  return { name: 'home' };
}
function onRoute() {
  state.route = parseRoute();
  if (state.route.name === 'search') {
    $('#q').value = state.route.q;
    if (state.route.q !== state.search.q) runSearch(state.route.q);
  }
  if (state.route.name === 'playlist' && !store.playlists.has(state.route.id) && store.mode === 'firebase') {
    const id = state.route.id;
    store.getPlaylist(id)
      .then(p => { if (!p) missing.add(id); })
      .catch(() => missing.add(id))
      .finally(() => { if (state.route.id === id) renderPanel(); });
  }
  renderPanel();
  if (matchMedia('(max-width: 999px)').matches && state.route.name !== 'home') $('#panel').scrollIntoView({ block: 'start' });
}
window.addEventListener('hashchange', onRoute);

$('#searchForm').addEventListener('submit', e => {
  e.preventDefault();
  const q = $('#q').value.trim(); if (!q) return;
  $('#q').blur();
  // Pasted a YouTube link? Play it directly.
  const v = videoIdFrom(q);
  if (v) { playQueue([{ v, t: '' }], 0); fillTitle(v); return; }
  const target = '#/search/' + encodeURIComponent(q);
  if (location.hash === target) runSearch(q, true); else location.hash = target;
});

function videoIdFrom(s) {
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return null; // an 11-char word is more likely a search
  let u; try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  if (host === 'youtu.be') return u.pathname.split('/')[1]?.match(/^[A-Za-z0-9_-]{11}$/)?.[0] || null;
  if (host !== 'youtube.com') return null;
  return (u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/)?.[1] || '').match(/^[A-Za-z0-9_-]{11}$/)?.[0] || null;
}
async function fillTitle(v) {
  try {
    const j = await apiGet('/api/info', { v });
    if (state.cur?.v === v && !state.cur.t) { state.cur.t = j.title || ''; state.cur.ch = j.channel; renderNow(); }
  } catch {}
}

async function runSearch(q, force = false) {
  if (!force && q === state.search.q && state.search.items.length) return;
  state.search = { q, items: [], loading: true, error: null };
  renderPanel();
  try {
    const j = await apiGet('/api/search', { q });
    if (state.search.q !== q) return;
    state.search.items = j.items.map(i => ({ v: i.id, t: i.title, ch: i.channel, d: i.duration, views: i.views }));
  } catch (e) { if (state.search.q === q) state.search.error = e.message; }
  if (state.search.q === q) { state.search.loading = false; renderPanel(); }
}

// ---------- panel views ----------
const panel = $('#panel');
const thumb = (v, extra = '') => `<div class="thumb"><img loading="lazy" src="https://i.ytimg.com/vi/${esc(v)}/mqdefault.jpg" alt="">${extra}</div>`;
const fmtViews = n => !n ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M views` : n >= 1e3 ? `${Math.round(n / 1e3)}K views` : `${n} views`;

function songRow(item, i, { actions = '', idx = '' } = {}) {
  const saved = store.song(item.v);
  const badge = keyBadge(saved);
  const isCur = state.cur?.v === item.v && (state.source?.type !== 'playlist' || state.route.id === state.source.id);
  return `<li class="row${isCur ? ' current' : ''}" data-i="${i}" data-v="${esc(item.v)}" tabindex="0">
    ${thumb(item.v, (item.d ? `<span class="dur">${fmtTime(item.d)}</span>` : '') + idx)}
    <div class="row-text">
      <div class="row-title">${esc(item.t || saved?.t || item.v)}</div>
      <div class="row-sub">${badge ? `<span class="key-badge" title="Saved key">♪ ${esc(badge)}</span>` : ''}${esc([item.ch || saved?.ch, fmtViews(item.views)].filter(Boolean).join(' · '))}</div>
    </div>
    <div class="row-actions">${actions}</div>
  </li>`;
}

function renderPanel() {
  const r = state.route;
  if (r.name === 'search') return renderSearch();
  if (r.name === 'playlist') return renderPlaylist(r.id);
  renderHome();
}

function renderHome() {
  const pls = store.playlistList();
  const songs = [...store.songs.values()].sort((a, b) => ts(b.updatedAt) - ts(a.updatedAt)).slice(0, 50);
  panel.innerHTML = `
    ${store.mode === 'local' ? `<p class="note">Local mode: keys and playlists are saved in this browser only. Add your Firebase settings in <code>public/js/config.js</code> to share them with the team.</p>` : ''}
    <h2>Playlists ${store.canEdit ? '<button class="btn small primary" data-act="newpl" type="button">+ New</button>' : ''}</h2>
    ${pls.length ? `<div class="pl-cards">${pls.map(p => `
      <a class="pl-card" href="#/p/${esc(p.id)}">
        <span class="pl-icon"><svg class="ic" viewBox="0 0 24 24"><path d="M3 6h13M3 12h13M3 18h8"/><path class="fill" d="M17 14v7l5-3.5z"/></svg></span>
        <span><div class="t1">${esc(p.t)}</div><div class="t2">${p.items.length} song${p.items.length === 1 ? '' : 's'}</div></span>
      </a>`).join('')}</div>` : `<p class="empty">No playlists yet.${store.canEdit ? ' Search for a song, then tap “+ Playlist”.' : ''}</p>`}
    <h2>Saved keys</h2>
    ${songs.length ? `<ul class="list">${songs.map((s, i) => songRow({ v: s.v, t: s.t, ch: s.ch }, i)).join('')}</ul>` : '<p class="empty">Keys you set are remembered here.</p>'}`;
  panel.onclick = e => {
    if (e.target.closest('[data-act="newpl"]')) return newPlaylist();
    const row = e.target.closest('.row'); if (!row) return;
    const s = songs[row.dataset.i];
    playQueue([{ v: s.v, t: s.t, ch: s.ch }], 0);
  };
}
const ts = t => typeof t === 'number' ? t : t?.toMillis?.() || 0;

function renderSearch() {
  const s = state.search;
  let body;
  if (s.loading) body = `<div class="list">${'<div class="skeleton"></div>'.repeat(6)}</div>`;
  else if (s.error) body = `<p class="note">Search failed: ${esc(s.error)}</p>`;
  else if (!s.items.length) body = '<p class="empty">No results.</p>';
  else body = `<ul class="list">${s.items.map((it, i) => songRow(it, i, {
    actions: `<button class="mini-btn" data-act="add" type="button" aria-label="Add to playlist" title="Add to playlist">＋</button>`,
  })).join('')}</ul>`;
  panel.innerHTML = `<h2>Results for “${esc(s.q)}”</h2>${body}`;
  panel.onclick = e => {
    const row = e.target.closest('.row'); if (!row) return;
    const it = s.items[row.dataset.i];
    if (e.target.closest('[data-act="add"]')) return openAddDialog(it);
    playQueue([it], 0);
  };
}

function renderPlaylist(id) {
  const p = store.playlists.get(id);
  if (!p) {
    const msg = !store.ready ? 'Loading playlist…' : store.mode === 'local' ?'Playlist not found on this device.' : missing.has(id) ? 'This playlist doesn’t exist (it may have been deleted).' : 'Loading playlist…';
    panel.innerHTML = `<a class="back" href="#/">← All playlists</a><p class="empty">${msg}</p>`;
    return;
  }
  const edit = store.canEdit;
  panel.innerHTML = `
    <a class="back" href="#/">← All playlists</a>
    <div class="pl-head">
      ${edit ? `<input class="pl-title" id="plTitle" value="${esc(p.t)}" maxlength="120" aria-label="Playlist name">` : `<h2 class="pl-title">${esc(p.t)}</h2>`}
      <div class="pl-tools">
        <button class="btn primary" data-act="playall" type="button" ${p.items.length ? '' : 'disabled'}>▶ Play all</button>
        <button class="btn" data-act="share" type="button">Share</button>
        ${edit ? '<button class="btn ghost danger" data-act="delpl" type="button">Delete</button>' : ''}
      </div>
    </div>
    ${p.items.length ? `<ul class="list">${p.items.map((it, i) => songRow(it, i, {
      idx: `<span class="idx">${i + 1}</span>`,
      actions: edit ? `
        <button class="mini-btn" data-act="up" type="button" aria-label="Move up">↑</button>
        <button class="mini-btn" data-act="down" type="button" aria-label="Move down">↓</button>
        <button class="mini-btn danger" data-act="rm" type="button" aria-label="Remove">✕</button>` : '',
    })).join('')}</ul>` : `<p class="empty">Empty playlist. Search for songs and tap ＋ to add them.</p>`}`;

  const title = $('#plTitle');
  if (title) title.addEventListener('change', () => save({ ...p, t: title.value.trim() || 'Untitled playlist' }));

  panel.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const row = e.target.closest('.row');
    const i = row ? Number(row.dataset.i) : -1;
    if (act === 'playall') return playQueue(p.items, 0, { type: 'playlist', id });
    if (act === 'share') return share(p);
    if (act === 'delpl') {
      if (!confirm(`Delete “${p.t}”? Saved keys are kept.`)) return;
      try { await store.deletePlaylist(id); location.hash = '#/'; } catch (err) { toast(err.message); }
      return;
    }
    if (act === 'up' || act === 'down') {
      const j = act === 'up' ? i - 1 : i + 1; if (j < 0 || j >= p.items.length) return;
      const items = p.items.slice(); [items[i], items[j]] = [items[j], items[i]];
      return save({ ...p, items });
    }
    if (act === 'rm') return save({ ...p, items: p.items.filter((_, x) => x !== i) });
    if (row) playQueue(p.items, i, { type: 'playlist', id });
  };
  async function save(np) { try { await store.savePlaylist(np); } catch (err) { toast(err.message); } }
}

function markCurrent() { if (state.route.name !== 'home') renderPanel(); }

panel.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.classList.contains('row')) e.target.click();
});

async function newPlaylist() {
  const t = prompt('Playlist name', `Sunday ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`);
  if (!t) return;
  try { const p = await store.savePlaylist({ t, items: [] }); location.hash = '#/p/' + p.id; }
  catch (e) { toast(e.message); }
}

async function share(p) {
  const u = new URL(location.pathname, location.origin);
  if (accessKey) u.searchParams.set('key', accessKey);
  u.hash = '/p/' + p.id;
  const url = u.href;
  if (store.mode === 'local') toast('Local mode: this link only works in this browser');
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: p.t, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast('Link copied. Send it to the team'); }
  catch { prompt('Copy this link:', url); }
}

// ---------- add-to-playlist dialog ----------
const dlg = $('#addDialog');
let adding = null;
function openAddDialog(item) {
  if (!store.canEdit) return toast(store.mode === 'firebase' && !store.user ? 'Sign in to edit playlists' : 'Only worship leaders can edit playlists');
  adding = { v: item.v, t: item.t || store.song(item.v)?.t || '', ch: item.ch };
  $('#addSong').textContent = adding.t;
  const pls = store.playlistList();
  $('#addList').innerHTML = pls.length ? pls.map(p => `<button type="button" data-id="${esc(p.id)}"><span>${esc(p.t)}</span>${p.items.some(i => i.v === adding.v) ? '<span class="has">✓ added</span>' : `<span class="muted">${p.items.length}</span>`}</button>`).join('') : '<p class="muted">No playlists yet. Create one below.</p>';
  $('#newPlName').value = '';
  dlg.showModal();
}
$('#addList').addEventListener('click', async e => {
  const b = e.target.closest('button[data-id]'); if (!b) return;
  const p = store.playlists.get(b.dataset.id);
  if (p.items.some(i => i.v === adding.v) && !confirm('Already in this playlist. Add it again?')) return;
  try { await store.savePlaylist({ ...p, items: [...p.items, adding] }); dlg.close(); toast(`Added to “${p.t}”`); }
  catch (err) { toast(err.message); }
});
$('#newPlBtn').addEventListener('click', async () => {
  const t = $('#newPlName').value.trim(); if (!t) return $('#newPlName').focus();
  try { await store.savePlaylist({ t, items: [adding] }); dlg.close(); toast(`Created “${t}”`); }
  catch (err) { toast(err.message); }
});
$('#addBtn').addEventListener('click', () => state.cur && openAddDialog(state.cur));

// ---------- auth ----------
const authBtn = $('#authBtn');
function renderAuth() {
  if (store.mode !== 'firebase') { authBtn.hidden = true; return; }
  authBtn.hidden = false;
  if (store.user) {
    authBtn.className = 'avatar';
    authBtn.textContent = (store.user.displayName || store.user.email || '?')[0].toUpperCase();
    authBtn.title = `${store.user.email}${store.isLeader ? ' (leader)' : ' (view only)'}. Click to sign out`;
  } else {
    authBtn.className = 'btn ghost auth';
    authBtn.textContent = 'Sign in';
    authBtn.title = 'Worship leaders: sign in to save keys and edit playlists';
  }
}
authBtn.addEventListener('click', async () => {
  try {
    if (store.user) { if (confirm(`Sign out ${store.user.email}?`)) await store.signOut(); }
    else await store.signIn();
  } catch (e) { if (e.code !== 'auth/popup-closed-by-user') toast(e.message); }
});
store.addEventListener('auth', () => {
  renderAuth(); renderPanel();
  if (store.user && !store.isLeader) toast(`${store.user.email} isn’t on the leader list (view only)`);
});
store.addEventListener('change', () => {
  // don't redraw under someone typing a playlist name
  if (document.activeElement?.id !== 'plTitle') renderPanel();
});
store.addEventListener('error', e => toast(e.detail.message));

// ---------- misc ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

async function checkServer() {
  const b = $('#banner');
  try {
    const j = await apiGet('/api/status');
    const msgs = [];
    if (!j.ytdlp) msgs.push('yt-dlp is missing on the server: search and transposing won’t work (run npm run setup).');
    else if (!j.ffmpeg) msgs.push('ffmpeg is missing on the server: transposing won’t work (run npm run setup).');
    if (j.keyRequired && !j.authorized) msgs.push('This server needs an access key. Open the full link you were sent.');
    if (msgs.length) { b.textContent = msgs.join(' '); b.hidden = false; }
  } catch {
    b.textContent = 'Can’t reach the transposing server. Videos still play, but only in their original key.';
    b.hidden = false;
  }
}

// ---------- start ----------
const missing = new Set(); // playlist ids that don't exist
loadYouTubeApi().catch(() => {}); // start early so the first tap plays sooner on phones
renderLoop();
if (lsGet('st.audioOnly')) player.audioOnly = true;
renderAudioOnly();
renderPanel();
checkServer();
store.init().then(() => { renderAuth(); onRoute(); });
onRoute();
