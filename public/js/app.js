// Setlist Transposer: player page.
//   index.html                 search + setlists + saved keys
//   index.html?setlist=ID      one setlist (like a YouTube playlist page); plays straight through
//   index.html?own             anyone: transpose files from this device, without passcode or server
import { store } from './store.js';
import { SyncPlayer, loadYouTubeApi } from './player.js';
import { Practice } from './practice.js';
import { KEYS, keyName, fmtShift, clampK, nearestShift, capoHints, keyLabel, playKey, fmtTime, safeUrl, esc, videoIdFrom, itemShift, itemKey, originalKey, parseKey } from './keys.js';
import { warm, serverStatus, setlistUrl } from './api.js';
import { isYouTube, trackUrl, analyzeTrack as analyze, addLocalFile } from './tracks.js';
import { searchYouTube, videoInfo } from './youtube.js';
import { groupSetlists } from './setlists.js';
import { setupReporting } from './report.js';
import { setupGate } from './gate.js';

const $ = s => document.querySelector(s);
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

const SETLIST_ID = new URLSearchParams(location.search).get('setlist');
const PAGE = new URLSearchParams(location.search).has('own') ? 'own' : SETLIST_ID ? 'setlist' : 'main';
document.body.dataset.page = PAGE;

// ---------- state ----------
const state = {
  queue: [], qi: -1, source: null,        // source: { type: 'playlist', id } | null; queue items carry .idx
  cur: null, k: 0, o: undefined, m: false, oAuto: false, conf: undefined, detect: 'idle',
  bpm: 0, sheet: null, note: '',
  loop: ['off', 'all', 'one'].includes(lsGet('st.loop')) ? lsGet('st.loop') : 'off',
  search: { q: '', items: [], loading: false, error: null },
  route: { name: 'home' },
};

const player = new SyncPlayer({
  mount: $('#yt'), audio: $('#audio'), trackUrl, isVideo: isYouTube,
  workletUrl: new URL('./pitch-worklet.js', import.meta.url).href,
});
player.setVolume(Number(lsGet('st.vol') ?? 1));
$('#volume').value = player.volume;
const practice = new Practice(player);

const curPlaylist = () => state.source?.type === 'playlist' ? store.playlist(state.source.id) : null;

// ---------- playback ----------
function playQueue(items, index, source = null) {
  // songs without a YouTube video are skipped
  state.queue = items.map((i, idx) => ({ v: i.v, t: i.t, ch: i.ch, k: i.k, p: i.p, sheet: i.sheet, n: i.n, idx })).filter(i => i.v);
  state.source = source;
  playAt(Math.max(0, state.queue.findIndex(i => i.idx >= index)));
}
function playAt(i) {
  const it = state.queue[i]; if (!it) return;
  player.unlock();
  state.qi = i;
  const song = store.song(it.v);
  state.cur = { ...it, t: it.t || song?.t || '' };
  state.k = itemShift(it, song);            // a setlist's key wins over the song's usual key
  state.o = song?.o; state.m = !!song?.m; state.oAuto = !!song?.oa; state.conf = song?.oc;
  state.bpm = song?.bpm || 0;
  state.sheet = safeUrl(it.sheet) || safeUrl(song?.sheet);
  state.note = it.n || '';
  state.detect = 'idle';
  editOrig(false);
  practice.reset();
  analyseSong(it.v);
  if (!state.k && isYouTube(it.v)) warm(it.v);
  player.load(it.v, state.k).catch(e => toast(e.message || 'Could not load the player'));
  $('#videoPh').hidden = true;
  setSaveState('');
  renderNow(); markCurrent();
  const n = state.queue[i + 1] || (state.loop === 'all' ? state.queue[0] : null);
  if (n && (n.k || store.song(n.v)?.k || player.audioOnly) && isYouTube(n.v)) warm(n.v);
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
  if (practice.loop && practice.a != null) { player.seek(practice.a); player.play(); return; }
  if (state.loop === 'one') { player.restart(); return; }
  if (state.qi + 1 < state.queue.length) playAt(state.qi + 1);
  else if (state.loop === 'all') playAt(0);
});

// ---------- analysis: original key, tempo, beats (server, lazy) ----------
async function analyseSong(v) {
  if (state.o == null) state.detect = 'busy';
  renderKey();
  try {
    const a = await analyze(v);
    if (state.cur?.v !== v) return;
    const save = {};
    if (state.o == null && a.key) {
      Object.assign(state, { o: a.key.tonic, m: a.key.mode === 'minor', oAuto: true, conf: a.key.confidence });
      Object.assign(save, { o: state.o, m: state.m, oa: true, oc: state.conf });
      // the setlist says which key to play in, and only now do we know how far that is
      const it = state.queue[state.qi], k = itemShift(it, state);
      if (it.k === undefined && it.p !== undefined && k !== state.k) { state.k = k; player.setKey(k); }
    }
    if (a.tempo) {
      // The detected tempo always wins, which also repairs numbers saved by v0.5's 2× button.
      if (state.bpm !== a.tempo.bpm) { state.bpm = a.tempo.bpm; save.bpm = state.bpm; }
      practice.setRhythm(a.beats || [], state.bpm);
    }
    state.detect = 'idle';
    renderKey(); renderPanelSoon();
    // Leaders: remember detections for the whole team (others just see them; the server caches).
    if (store.canEdit && Object.keys(save).length) store.saveSong(v, { ...save, t: state.cur.t, ...(state.cur.ch ? { ch: state.cur.ch } : {}) }).catch(() => {});
  } catch (e) {
    if (state.cur?.v !== v) return;
    state.detect = 'fail'; state.detectErr = e.message;
    renderKey();
  }
}

// ---------- key ----------
let saveTimer;
function setShift(k) {
  if (!state.cur) return;
  k = clampK(k); if (k === state.k) return;
  state.k = k;
  player.unlock();
  player.setKey(k);
  renderKey(); persistKey();
}
const changeKey = delta => setShift(state.k + delta);

/** Key changes: into this setlist (if playing one you can edit), otherwise the song's own key. */
function persistKey() {
  clearTimeout(saveTimer);
  const pl = curPlaylist(), it = state.queue[state.qi];
  if (pl && !store.canEditPlaylist(pl)) return setSaveState('Not saved. Only leaders can change this setlist’s keys', 'warn');
  setSaveState('Saving…');
  saveTimer = setTimeout(async () => {
    try {
      if (pl && it && store.canEditPlaylist(pl)) {
        const items = pl.items.map((x, i) => i === it.idx ? { ...x, k: state.k, p: undefined } : x);
        await store.savePlaylist({ ...pl, items });
        it.k = state.k;
        setSaveState(pl.trial ? '✓ Saved in this trial setlist' : '✓ Saved in this setlist', 'ok');
      } else {
        const r = await store.saveSong(state.cur.v, { k: state.k, t: state.cur.t, ...(state.cur.ch ? { ch: state.cur.ch } : {}) });
        setSaveState(r.saved === 'official' ? '✓ Key saved for the team' : '✓ Saved on this device (trial, 7 days)', r.saved === 'official' ? 'ok' : 'warn');
      }
    } catch (e) { setSaveState(e.message, 'warn'); }
  }, 600);
}
function persistSong(fields, okMsg = '✓ Saved') {
  return store.saveSong(state.cur.v, { ...fields, t: state.cur.t, ...(state.cur.ch ? { ch: state.cur.ch } : {}) })
    .then(r => setSaveState(r.saved === 'official' ? okMsg : '✓ Saved on this device (trial)', r.saved === 'official' ? 'ok' : 'warn'))
    .catch(e => setSaveState(e.message, 'warn'));
}
function setSaveState(text, cls = '') { const el = $('#saveState'); el.textContent = text; el.className = 'save-state ' + cls; }

$('#kDown').addEventListener('click', () => changeKey(-1));
$('#kUp').addEventListener('click', () => changeKey(+1));
$('#targetKey').addEventListener('change', e => { if (state.o != null) setShift(nearestShift(state.o, Number(e.target.value))); });

// Original key: detected, then locked; double-click or ✎ to correct.
const origSel = $('#origKey');
origSel.innerHTML = '<option value="auto">Detect automatically</option>'
  + `<optgroup label="Major">${KEYS.map((k, i) => `<option value="${i}">${k}</option>`).join('')}</optgroup>`
  + `<optgroup label="Minor">${KEYS.map((k, i) => `<option value="${i}m">${k}m</option>`).join('')}</optgroup>`;
function editOrig(on) {
  origSel.hidden = !on;
  $('.orig-val').hidden = on;
  if (on) { origSel.value = state.o != null ? `${state.o}${state.m ? 'm' : ''}` : 'auto'; origSel.focus(); }
}
$('#origBox').addEventListener('dblclick', e => { if (state.cur && e.target !== origSel) editOrig(true); });
$('#origEdit').addEventListener('click', e => { e.stopPropagation(); if (state.cur) editOrig(true); });
origSel.addEventListener('blur', () => editOrig(false));
origSel.addEventListener('keydown', e => { if (e.key === 'Escape') editOrig(false); });
origSel.addEventListener('change', () => {
  const val = origSel.value;
  editOrig(false);
  if (val === 'auto') {
    state.o = undefined; state.oAuto = false;
    persistSong({ o: undefined, m: undefined, oa: undefined, oc: undefined });
    analyseSong(state.cur.v);
    return;
  }
  // Only the label changes; the shift (what you hear) stays the same.
  Object.assign(state, { o: parseInt(val, 10), m: val.endsWith('m'), oAuto: false, conf: undefined });
  renderKey(); renderPanelSoon();
  persistSong({ o: state.o, m: state.m, oa: false, oc: undefined }, '✓ Original key saved');
});

// ---------- now playing ----------
function renderNow() {
  const c = state.cur;
  for (const id of ['keybar', 'transport', 'practiceRow']) $('#' + id).hidden = !c;
  if (!c) return;
  $('#nowTitle').textContent = c.t || 'Loading…';
  const pl = curPlaylist();
  $('#nowSub').textContent = [c.ch, pl ? `${pl.t} · ${state.qi + 1}/${state.queue.length}` : ''].filter(Boolean).join(' · ');
  $('#audioThumb').src = isYouTube(c.v) ? `https://i.ytimg.com/vi/${c.v}/hqdefault.jpg` : 'icon.svg';
  $('#audioCover span').textContent = isYouTube(c.v) ? 'Audio only' : 'Recording (no video)';
  $('#audioOnlyBtn').hidden = !isYouTube(c.v);
  $('#addBtn').hidden = PAGE === 'own';
  renderKey(); renderSheet(); renderPractice(); renderMedia();
}
function renderKey() {
  if (!state.cur) return;
  const { k, o, m } = state;
  const known = o != null;
  $('#origVal').textContent = known ? keyName(o, m) : state.detect === 'busy' ? '' : '?';
  const note = $('#origNote');
  if (state.detect === 'busy' && !known) { note.innerHTML = '<span class="spinner"></span> detecting…'; note.className = 'k-note'; }
  else if (known) { note.textContent = state.oAuto ? (state.conf != null && state.conf < 0.4 ? 'detected (unsure)' : '✓ detected') : 'set by hand'; note.className = 'k-note' + (state.oAuto ? ' ok' : ''); }
  else { note.textContent = state.detect === 'fail' ? 'couldn’t detect' : ''; note.className = 'k-note'; note.title = state.detectErr || ''; }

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
  $('#bpmVal').textContent = state.bpm ? `${Math.round(state.bpm)}` : (state.detect === 'busy' ? '…' : '?');
  const capo = $('#capo');
  capo.hidden = !known;
  if (known) capo.innerHTML = `<span class="capo-lbl">🎸 Guitar capo</span>${capoHints(o + k, m).map(h => `<span class="capo-pill">${esc(h)}</span>`).join('')}`;
  renderMedia();
}
function renderSheet() {
  const row = $('#sheetRow'), canEdit = !!state.cur && PAGE !== 'own';
  if (state.sheet) {
    row.innerHTML = `<a class="sheet-link" href="${esc(state.sheet)}" target="_blank" rel="noopener noreferrer">📄 Sheet music <span class="muted">(opens ${esc(new URL(state.sheet).hostname.replace(/^www\./, ''))})</span> ↗</a>`
      + (canEdit ? ' <button id="sheetEdit" class="pencil" type="button" title="Change sheet music link">✎</button>' : '');
  } else {
    row.innerHTML = canEdit ? '<button id="sheetEdit" class="btn small ghost" type="button">📄 Add sheet music link</button>' : '';
  }
  row.hidden = !row.innerHTML;
  $('#sheetEdit')?.addEventListener('click', editSheet);
  const n = $('#itemNote');
  n.textContent = state.note ? `📝 ${state.note}` : '';
  n.hidden = !state.note;
}
function editSheet() {
  const v = prompt('Sheet music link (e.g. a Google Drive share link). Leave empty to remove.', state.sheet || '');
  if (v === null) return;
  const url = v.trim() ? safeUrl(v) : null;
  if (v.trim() && !url) return toast('That doesn’t look like a web link (https://…)');
  state.sheet = url;
  renderSheet();
  persistSong({ sheet: url || undefined }, '✓ Sheet music link saved');
}
function renderMedia() {
  if (!('mediaSession' in navigator) || !state.cur) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: state.cur.t || 'Song',
    artist: state.k || state.o != null ? `Key ${playKey(state.o, state.m, state.k)}` : (state.cur.ch || ''),
    album: curPlaylist()?.t || '',
    artwork: isYouTube(state.cur.v) ? [{ src: `https://i.ytimg.com/vi/${state.cur.v}/hqdefault.jpg`, sizes: '480x360', type: 'image/jpeg' }] : [],
  });
}

player.addEventListener('status', e => {
  const { status, message } = e.detail;
  const chip = $('#chip');
  const keyTxt = playKey(state.o, state.m, state.k);
  const map = {
    original: ['', ''],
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
setInterval(() => { renderPlayIcon(); if (practice.a != null) renderPractice(); }, 1000);

function renderPlayIcon() {
  const playing = !player.paused;
  // SVG elements have no .hidden property, only the attribute
  $('#icPlay').toggleAttribute('hidden', playing); $('#icPause').toggleAttribute('hidden', !playing);
  $('#playBtn').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}

// ---------- practice: A–B loop, count-in, saved sections ----------
function renderPractice() {
  const p = practice;
  $('#abTimes').textContent = p.a != null ? `${fmtTime(p.a)} – ${p.b != null ? fmtTime(p.b) : '…'}` : '';
  $('#abLoop').setAttribute('aria-pressed', String(p.loop));
  $('#abLoop').disabled = p.a == null || p.b == null;
  $('#abClear').hidden = p.a == null;
  $('#countIn').disabled = !state.bpm || p.counting;
  $('#countIn').title = state.bpm ? `4 clicks at ${Math.round(state.bpm)} BPM, then play from ${p.a != null ? 'A' : 'here'} ( C )` : 'Waiting for the tempo…';
  $('#countBadge').hidden = !p.counting;
  $('#saveSection').hidden = !(p.a != null && p.b != null);
  const secs = store.song(state.cur?.v)?.sec || [];
  $('#sections').innerHTML = secs.map((s, i) => `<button class="sec-chip${p.loop && Math.abs(p.a - s.a) < 0.05 && Math.abs(p.b - s.b) < 0.05 ? ' on' : ''}" type="button" data-i="${i}" title="Loop ${esc(s.n)} (${fmtTime(s.a)}–${fmtTime(s.b)})">${esc(s.n)}</button>`).join('');
}
practice.addEventListener('change', renderPractice);
$('#setA').addEventListener('click', () => practice.setA());
$('#setB').addEventListener('click', () => { if (!practice.setB()) toast('B must be after A'); else toast('Looping A–B'); });
$('#abLoop').addEventListener('click', () => practice.toggleLoop());
$('#abClear').addEventListener('click', () => practice.clear());
$('#countIn').addEventListener('click', () => practice.countIn(4).catch(e => toast(e.message)));
$('#sections').addEventListener('click', e => {
  const b = e.target.closest('.sec-chip'); if (!b) return;
  const s = store.song(state.cur.v)?.sec?.[b.dataset.i];
  if (s) { practice.setSection(s.a, s.b); player.play(); }
});
$('#sections').addEventListener('contextmenu', e => {
  const b = e.target.closest('.sec-chip'); if (!b) return;
  e.preventDefault();
  const secs = [...(store.song(state.cur.v)?.sec || [])];
  if (!confirm(`Delete the section “${secs[b.dataset.i].n}”?`)) return;
  secs.splice(Number(b.dataset.i), 1);
  persistSong({ sec: secs.length ? secs : undefined }, '✓ Section deleted').then(renderPractice);
});
$('#saveSection').addEventListener('click', () => {
  const n = prompt('Name this section (e.g. Bridge, Chorus 2)', 'Bridge');
  if (!n) return;
  const secs = [...(store.song(state.cur.v)?.sec || []), { n: n.slice(0, 30), a: Math.round(practice.a * 100) / 100, b: Math.round(practice.b * 100) / 100 }]
    .sort((x, y) => x.a - y.a).slice(0, 12);
  persistSong({ sec: secs }, '✓ Section saved for the team').then(renderPractice);
});

// ---------- transport ----------
$('#playBtn').addEventListener('click', () => player.toggle());
$('#nextBtn').addEventListener('click', () => next(true));
$('#prevBtn').addEventListener('click', prev);
function renderLoop() {
  const b = $('#loopBtn');
  b.classList.toggle('on', state.loop !== 'off');
  $('#loopOne').hidden = state.loop !== 'one';
  const label = { off: 'Loop: off', all: 'Loop: whole setlist', one: 'Loop: this song' }[state.loop];
  b.title = label; b.setAttribute('aria-label', label);
}
$('#loopBtn').addEventListener('click', () => {
  state.loop = { off: 'all', all: 'one', one: 'off' }[state.loop];
  lsSet('st.loop', state.loop); renderLoop();
  toast({ off: 'Loop off', all: 'Looping the whole setlist', one: 'Looping this song' }[state.loop]);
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

const seek = $('#seek'); let dragging = false;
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
  if (e.target.closest('input, textarea, select, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey || !state.cur) return;
  const k = e.key;
  if (k === '-' || k === '_') changeKey(-1);
  else if (k === '=' || k === '+') changeKey(+1);
  else if (k === '[') practice.setA();
  else if (k === ']') practice.setB();
  else if (k === 'l' || k === 'L') practice.toggleLoop();
  else if (k === 'c' || k === 'C') practice.countIn(4).catch(err => toast(err.message));
  else if (k === 'N' && e.shiftKey) next(true);
  else if (k === 'P' && e.shiftKey) prev();
  else if (e.code === 'Space') { e.preventDefault(); player.toggle(); }
});

// ---------- routing (main page) ----------
function parseRoute() {
  if (PAGE === 'own') return { name: 'own' };
  if (PAGE === 'setlist') return { name: 'setlist', id: SETLIST_ID };
  const h = location.hash.replace(/^#\/?/, '');
  const [name, ...rest] = h.split('/');
  const arg = decodeURIComponent(rest.join('/'));
  if (name === 'search' && arg) return { name: 'search', q: arg };
  if (name === 'archive') return { name: 'archive' };
  if (name === 'p' && arg) { location.replace(setlistUrl(arg)); return { name: 'home' }; } // old links
  return { name: 'home' };
}
const missing = new Set();
function onRoute() {
  state.route = parseRoute();
  if (state.route.name === 'search') {
    $('#q').value = state.route.q;
    if (state.route.q !== state.search.q) runSearch(state.route.q);
  }
  if (state.route.name === 'setlist' && !store.playlist(state.route.id) && store.mode === 'firebase') {
    const id = state.route.id;
    store.getPlaylist(id).then(p => { if (!p) missing.add(id); }).catch(() => missing.add(id)).finally(() => renderPanel());
  }
  renderPanel();
}
window.addEventListener('hashchange', () => { if (PAGE === 'own' || store.access === 'team') onRoute(); });

$('#searchForm').addEventListener('submit', e => {
  e.preventDefault();
  const q = $('#q').value.trim(); if (!q) return;
  $('#q').blur();
  const v = videoIdFrom(q);
  if (v) { playQueue([{ v, t: '' }], 0); fillTitle(v); return; }
  const target = '#/search/' + encodeURIComponent(q);
  if (location.hash === target) runSearch(q, true); else location.hash = target;
});
async function fillTitle(v) {
  try {
    const j = await videoInfo(v);
    if (state.cur?.v === v && !state.cur.t) { state.cur.t = j.t; state.cur.ch = j.ch; renderNow(); }
  } catch {}
}
async function runSearch(q, force = false) {
  if (!force && q === state.search.q && state.search.items.length) return;
  state.search = { q, items: [], loading: true, error: null };
  renderPanel();
  try {
    const items = await searchYouTube(q);
    if (state.search.q !== q) return;
    state.search.items = items;
  } catch (e) { if (state.search.q === q) state.search.error = e.message; }
  if (state.search.q === q) { state.search.loading = false; renderPanel(); }
}

// ---------- panel ----------
const panel = $('#panel');
const thumb = (v, extra = '') => !isYouTube(v) ? `<div class="thumb no-video">${v ? '🎧 Recording' : 'No video'}${extra}</div>` : `<div class="thumb"><img loading="lazy" src="https://i.ytimg.com/vi/${esc(v)}/mqdefault.jpg" alt="">${extra}</div>`;
const fmtViews = n => !n ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M views` : n >= 1e3 ? `${Math.round(n / 1e3)}K views` : `${n} views`;
const fmtDate = d => { if (!d) return ''; const x = new Date(d + 'T12:00:00'); return isNaN(x) ? d : x.toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }); };
const ts = t => typeof t === 'number' ? t : t?.toMillis?.() || 0;
const trialBadge = pl => pl?.trial ? `<span class="trial-badge" title="Saved on this device only">Trial · deleted in ${store.trialDaysLeft(pl)} day${store.trialDaysLeft(pl) === 1 ? '' : 's'}</span>` : '';

function songRow(item, i, { actions = '', idx = '', keyText = '' } = {}) {
  const song = store.song(item.v);
  const k = itemShift(item, song);
  const badge = keyText || (song?.o != null || k ? keyLabel(song?.o, song?.m, k) : '');
  const isCur = state.cur?.v === item.v;
  return `<li class="row${isCur ? ' current' : ''}" data-i="${i}" tabindex="0">
    ${thumb(item.v, (item.d ? `<span class="dur">${fmtTime(item.d)}</span>` : '') + idx)}
    <div class="row-text">
      <div class="row-title">${esc(item.t || song?.t || item.v)}</div>
      <div class="row-sub">${badge ? `<span class="key-badge" title="Key">♪ ${esc(badge)}</span>` : ''}${song?.bpm ? `<span>${Math.round(song.bpm)} BPM</span>` : ''}${esc([item.ch || song?.ch, fmtViews(item.views)].filter(Boolean).join(' · '))}</div>
    </div>
    <div class="row-actions">${actions}</div>
  </li>`;
}

function renderPanel() {
  const r = state.route;
  if (r.name === 'search') return renderSearch();
  if (r.name === 'setlist') return renderSetlist(r.id);
  if (r.name === 'archive') return renderArchive();
  if (r.name === 'own') return renderOwn();
  renderHome();
}

function trialNote() {
  if (store.canEdit) return '';
  const why = store.authAvailable
    ? (store.user ? 'Your account isn’t on the leader list, so' : 'Only worship leaders save for the team, so')
    : 'Firebase isn’t set up yet, so';
  return `<p class="note">🧪 <b>Trial mode.</b> ${why} setlists and keys you make are kept on this device only and deleted after 7 days.${store.authAvailable && !store.user ? ' Worship leaders: <button class="linklike" data-act="signin" type="button">sign in</button> to save for the team.' : ''}</p>`;
}

const songCount = p => `${p.items.length} song${p.items.length === 1 ? '' : 's'}`;
const facts = p => [fmtDate(p.date), p.leader, songCount(p)].filter(Boolean).map(esc).join(' · ');
const setlistCard = (p, isNext) => `
  <a class="pl-card${isNext ? ' next' : ''}" href="${esc(setlistUrl(p.id))}">
    <span class="pl-icon">${isNext
      ? '<svg class="ic" viewBox="0 0 24 24"><path class="fill" d="M7 4l13 8-13 8z"/></svg>'
      : '<svg class="ic" viewBox="0 0 24 24"><path d="M3 6h13M3 12h13M3 18h8"/><path class="fill" d="M17 14v7l5-3.5z"/></svg>'}</span>
    <span>${isNext ? '<div class="next-lbl">Next up</div>' : ''}<div class="t1">${esc(p.t)} ${trialBadge(p)}</div><div class="t2">${facts(p)}</div></span>
  </a>`;
const pastRow = p => `<a class="pl-past" href="${esc(setlistUrl(p.id))}"><span class="t1">${esc(p.t)} ${trialBadge(p)}</span><span class="t2">${facts(p)}</span></a>`;

/** Past setlists that were put away, newest first, by year. */
function renderArchive() {
  const years = new Map();
  for (const p of groupSetlists(store.playlistList()).archived) {
    const y = p.date?.slice(0, 4) || 'No date';
    years.set(y, [...(years.get(y) || []), p]);
  }
  panel.innerHTML = `<a class="back" href="#/">← Home</a><h2>Archive</h2>
    ${[...years].map(([y, list]) => `<h3 class="year">${esc(y)}</h3>${list.map(pastRow).join('')}`).join('') || '<p class="empty">Nothing archived yet. Leaders can archive older setlists in Admin.</p>'}`;
  panel.onclick = null;
}

function renderHome() {
  const pls = groupSetlists(store.playlistList());
  const recent = pls.past.slice(0, 4), earlier = pls.past.slice(4);
  const songs = [...store.songs.values(), ...[...store.trialSongs.values()].filter(s => !store.songs.has(s.v))]
    .sort((a, b) => ts(b.updatedAt || b.expires) - ts(a.updatedAt || a.expires)).slice(0, 50);
  panel.innerHTML = `
    ${trialNote()}
    <h2>Setlists <a class="btn small primary" href="admin.html#new">+ New</a></h2>
    ${pls.active.length ? `<div class="pl-cards">${pls.active.map(p => setlistCard(p, p === pls.next)).join('')}</div>`
      : `<p class="empty">${pls.past.length ? 'Nothing coming up yet.' : 'No setlists yet.'} Make one in Admin, or search for a song and tap “+ Setlist”.</p>`}
    ${recent.length ? `<h3 class="year">Past weeks</h3>${recent.map(pastRow).join('')}` : ''}
    ${earlier.length ? `<details class="earlier"><summary>Earlier (${earlier.length})</summary>${earlier.map(pastRow).join('')}</details>` : ''}
    ${pls.archived.length ? `<a class="back" href="#/archive">Archive (${pls.archived.length}) →</a>` : ''}
    <h2>Saved keys <a class="btn small ghost" href="?own">🎧 Use my own files</a></h2>
    ${songs.length ? `<ul class="list">${songs.map((s, i) => songRow({ v: s.v, t: s.t, ch: s.ch }, i)).join('')}</ul>` : '<p class="empty">Keys you set are remembered here.</p>'}`;
  panel.onclick = e => {
    if (e.target.closest('[data-act="signin"]')) return signIn();
    const row = e.target.closest('.row'); if (!row) return;
    const s = songs[row.dataset.i];
    playQueue([{ v: s.v, t: s.t, ch: s.ch }], 0);
  };
}

function renderSearch() {
  const s = state.search;
  let body;
  if (s.loading) body = `<div class="list">${'<div class="skeleton"></div>'.repeat(6)}</div>`;
  else if (s.error) body = `<p class="note">Search failed: ${esc(s.error)}</p>`;
  else if (!s.items.length) body = '<p class="empty">No results.</p>';
  else body = `<ul class="list">${s.items.map((it, i) => songRow(it, i, {
    actions: '<button class="mini-btn" data-act="add" type="button" aria-label="Add to setlist" title="Add to setlist">＋</button>',
  })).join('')}</ul>`;
  panel.innerHTML = `<h2>Results for “${esc(s.q)}”</h2>${body}`;
  panel.onclick = e => {
    const row = e.target.closest('.row'); if (!row) return;
    const it = s.items[row.dataset.i];
    if (e.target.closest('[data-act="add"]')) return openAddDialog(it);
    playQueue([it], 0);
  };
}

// ---------- your own files (?own): nothing is uploaded ----------
const own = [];
function addOwn(files) {
  const add = [...files].filter(f => /^(audio|video)\//.test(f.type) || /\.(mp3|m4a|wav|flac|ogg|opus|aac|mp4|webm)$/i.test(f.name)).map(addLocalFile).filter(x => !own.some(o => o.v === x.v));
  if (!add.length) return toast('Please choose sound files, such as MP3, M4A or WAV');
  const first = !own.length;
  own.push(...add);
  if (first) playQueue(own, 0, { type: 'own' });
  else state.queue.push(...add.map((x, i) => ({ ...x, idx: own.length - add.length + i })));
  renderPanel();
}
function renderOwn() {
  panel.innerHTML = `<a class="back" href="./">← Home</a>
    <h2>Your own songs</h2>
    <label class="drop" id="drop"><b>Choose songs from this device</b><span class="muted small">or drop them here. MP3, M4A, WAV…</span>
      <input id="ownFiles" type="file" accept="audio/*,video/mp4" multiple></label>
    <p class="note">🔒 Your songs stay on this device. They are never uploaded: your browser detects the key and changes it by itself.</p>
    ${own.length ? `<ul class="list">${own.map((s, i) => songRow(s, i)).join('')}</ul>` : ''}`;
  $('#ownFiles').addEventListener('change', e => addOwn(e.target.files));
  panel.onclick = e => { const row = e.target.closest('.row'); if (row) playQueue(own, Number(row.dataset.i), { type: 'own' }); };
}
if (PAGE === 'own') {
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => { e.preventDefault(); addOwn(e.dataTransfer.files); });
}

function renderSetlist(id) {
  const p = store.playlist(id);
  if (!p) {
    const msg = !store.ready ? 'Loading setlist…' : missing.has(id) || store.mode !== 'firebase' ? 'This setlist doesn’t exist (it may have been deleted, or it was a trial on another device).' : 'Loading setlist…';
    panel.innerHTML = `<a class="back" href="./">← Home</a><p class="empty">${msg}</p>`;
    return;
  }
  document.title = `${p.t} · Setlist`;
  const editable = store.canEditPlaylist(p);
  panel.innerHTML = `
    <a class="back" href="./">← Home</a>
    <div class="pl-head">
      <h2 class="pl-title">${esc(p.t)} ${trialBadge(p)}</h2>
      <div class="pl-meta">${[fmtDate(p.date), p.leader && `Leader: ${p.leader}`].filter(Boolean).map(esc).join(' · ')}</div>
      ${p.notes ? `<p class="pl-notes">${esc(p.notes).replace(/\n/g, '<br>')}</p>` : ''}
      <div class="pl-tools">
        <button class="btn primary" data-act="playall" type="button" ${p.items.some(i => i.v) ? '' : 'disabled'}>▶ Play all</button>
        <button class="btn" data-act="share" type="button">Share</button>
        ${editable ? `<a class="btn ghost" href="admin.html#${esc(p.id)}">✎ Edit setlist</a>` : ''}
      </div>
    </div>
    ${p.items.length ? `<ol class="setlist">${p.items.map((it, i) => {
      const song = store.song(it.v) || {};
      const k = itemShift(it, song), key = itemKey(it, song), link = !it.v && safeUrl(it.link);
      const sheet = safeUrl(it.sheet) || safeUrl(song.sheet);
      const isCur = state.source?.id === id && state.queue[state.qi]?.idx === i;
      return `<li class="sl-row${isCur ? ' current' : ''}" data-i="${i}" tabindex="0">
        <span class="sl-num">${i + 1}</span>
        ${thumb(it.v)}
        <div class="sl-main">
          <div class="row-title">${esc(it.t || song.t || it.v)}</div>
          <div class="sl-facts">
            <span class="fact"><span class="fact-lbl">Orig</span> ${esc(originalKey(it, song) || '–')}</span>
            ${it.star && song.o != null && parseKey(it.star) !== song.o ? `<span class="fact" title="The key of the linked recording"><span class="fact-lbl">Recording</span> ${esc(keyName(song.o, song.m))}</span>` : ''}
            <span class="fact key"><span class="fact-lbl">Play</span> ${esc(key || (k ? fmtShift(k) : '–'))}</span>
            ${k ? `<span class="fact"><span class="fact-lbl">Shift</span> ${fmtShift(k)}</span>` : ''}
            <span class="fact"><span class="fact-lbl">BPM</span> ${song.bpm ? Math.round(song.bpm) : '–'}</span>
            ${link ? `<a class="fact sheet" href="${esc(link)}" target="_blank" rel="noopener noreferrer" data-act="sheet">🎧 Recording ↗</a>` : ''}
            ${sheet ? `<a class="fact sheet" href="${esc(sheet)}" target="_blank" rel="noopener noreferrer" data-act="sheet">📄 Sheet ↗</a>` : ''}
          </div>
          ${it.n ? `<div class="sl-note">📝 ${esc(it.n)}</div>` : ''}
        </div>
      </li>`;
    }).join('')}</ol>` : `<p class="empty">This setlist is empty.${editable ? ' <a href="admin.html#' + esc(p.id) + '">Add songs</a>.' : ''}</p>`}`;
  panel.onclick = e => {
    if (e.target.closest('[data-act="sheet"]')) return; // let the link open
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'playall') return playQueue(p.items, 0, { type: 'playlist', id });
    if (act === 'share') return share(p);
    const row = e.target.closest('.sl-row');
    if (row && !p.items[row.dataset.i].v) return toast('This song has nothing to play yet');
    if (row) playQueue(p.items, Number(row.dataset.i), { type: 'playlist', id });
  };
  // fill in keys/tempos we don't know yet (server caches; leaders' results are saved)
  for (const it of p.items.filter(i => i.v)) {
    const song = store.song(it.v);
    if ((song?.o == null || !song?.bpm) && !localAnalysis.has(it.v)) analyze(it.v).then(a => {
      if (store.canEdit && (store.song(it.v)?.o == null || !store.song(it.v)?.bpm)) {
        const s = store.song(it.v) || {};
        store.saveSong(it.v, {
          ...(s.o == null && a.key ? { o: a.key.tonic, m: a.key.mode === 'minor', oa: true, oc: a.key.confidence } : {}),
          ...(!s.bpm && a.tempo ? { bpm: a.tempo.bpm } : {}),
          t: s.t || it.t, ...(it.ch ? { ch: it.ch } : {}),
        }).catch(() => {});
      } else if (!localAnalysis.has(it.v)) {
        localAnalysis.set(it.v, a); renderPanelSoon();
      }
    }).catch(() => {});
  }
}
// Non-leaders: show detected keys/tempos without saving them anywhere.
const localAnalysis = new Map();
const songWithAnalysis = store.song.bind(store);
store.song = v => {
  const s = songWithAnalysis(v), a = localAnalysis.get(v);
  if (!a) return s;
  return { ...(a.key ? { o: a.key.tonic, m: a.key.mode === 'minor', oa: true } : {}), ...(a.tempo ? { bpm: a.tempo.bpm } : {}), ...(s || {}), v };
};

function markCurrent() { if (state.route.name !== 'home') renderPanel(); }
panel.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('.row, .sl-row')) e.target.click(); });

let panelTimer;
function renderPanelSoon() { clearTimeout(panelTimer); panelTimer = setTimeout(renderPanel, 300); }

async function share(p) {
  const url = setlistUrl(p.id);
  if (p.trial) toast('Trial setlist: the link only works on this device. Sign in as a leader to share.');
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: p.t, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); if (!p.trial) toast('Link copied. Send it to the team'); }
  catch { prompt('Copy this link:', url); }
}

// ---------- add-to-setlist dialog ----------
const dlg = $('#addDialog');
let adding = null;
function openAddDialog(item) {
  adding = { v: item.v, t: item.t || store.song(item.v)?.t || '', ch: item.ch };
  $('#addSong').textContent = adding.t;
  const pls = store.playlistList().filter(p => store.canEditPlaylist(p));
  $('#addList').innerHTML = pls.length ? pls.map(p => `<button type="button" data-id="${esc(p.id)}"><span>${esc(p.t)} ${p.trial ? '<span class="trial-badge">Trial</span>' : ''}</span>${p.items.some(i => i.v === adding.v) ? '<span class="has">✓ added</span>' : `<span class="muted">${p.items.length}</span>`}</button>`).join('') : '<p class="muted">No setlists you can edit yet. Create one below.</p>';
  $('#newPlName').value = '';
  const tn = $('#addTrialNote');
  tn.hidden = store.canEdit;
  tn.textContent = 'New setlists are trials (this device only, deleted after 7 days) until a worship leader signs in.';
  dlg.showModal();
}
$('#addList').addEventListener('click', async e => {
  const b = e.target.closest('button[data-id]'); if (!b) return;
  const p = store.playlist(b.dataset.id);
  if (p.items.some(i => i.v === adding.v) && !confirm('Already in this setlist. Add it again?')) return;
  try { await store.savePlaylist({ ...p, items: [...p.items, adding] }); dlg.close(); toast(`Added to “${p.t}”`); }
  catch (err) { toast(err.message); }
});
$('#newPlBtn').addEventListener('click', async () => {
  const t = $('#newPlName').value.trim(); if (!t) return $('#newPlName').focus();
  try { const p = await store.savePlaylist({ t, items: [adding] }); dlg.close(); toast(`Created “${t}”${p.trial ? ' (trial)' : ''}`); }
  catch (err) { toast(err.message); }
});
$('#addBtn').addEventListener('click', () => state.cur && openAddDialog(state.cur));

// ---------- auth ----------
const authBtn = $('#authBtn');
function renderAuth() {
  if (!store.authAvailable) { authBtn.hidden = true; return; }
  authBtn.hidden = false;
  if (store.user) {
    authBtn.className = 'avatar';
    authBtn.textContent = (store.user.displayName || store.user.email || '?')[0].toUpperCase();
    authBtn.title = `${store.user.email}${store.isLeader ? ' (leader)' : ' (not a leader: trial only)'}. Click to sign out`;
  } else {
    authBtn.className = 'btn ghost auth';
    authBtn.textContent = 'Sign in';
    authBtn.title = 'Worship leaders: sign in to save keys and setlists for the team';
  }
}
async function signIn() { try { await store.signIn(); } catch (e) { if (e.code !== 'auth/popup-closed-by-user') toast(e.message); } }
authBtn.addEventListener('click', async () => {
  if (store.user) { if (confirm(`Sign out ${store.user.email}?`)) await store.signOut(); }
  else signIn();
});
store.addEventListener('auth', () => {
  renderAuth(); renderPanel();
  if (store.user && !store.isLeader) toast('This account isn’t on the leader list (trial only)');
});
store.addEventListener('change', () => { renderPanelSoon(); if (state.cur) renderPractice(); });
store.addEventListener('error', e => toast(e.detail.message));

// ---------- misc ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}

async function checkServer() {
  const b = $('#banner');
  try {
    const j = await serverStatus(), msgs = [];
    if (!j.ytdlp) msgs.push('yt-dlp is missing on the server: YouTube videos can’t be transposed (run npm run setup).');
    else if (!j.ffmpeg) msgs.push('ffmpeg is missing on the server: key and tempo detection won’t work for YouTube videos (run npm run setup).');
    if (j.keyRequired && !j.authorized) msgs.push('The server key is missing or wrong (Admin → Team access).');
    if (msgs.length) { b.textContent = msgs.join(' '); b.hidden = false; }
  } catch {} // no server is fine: the player says so when a song actually needs it
}

// ---------- start ----------
setupReporting({ toast, song: () => state.cur ? `${state.cur.t} (${state.cur.v}), key ${playKey(state.o, state.m, state.k) || 'original'}` : '' });
loadYouTubeApi().catch(() => {});
renderLoop();
if (lsGet('st.audioOnly')) player.audioOnly = true;
renderAudioOnly();
if (PAGE === 'setlist') $('#videoPhText').innerHTML = 'Tap ▶ Play all, or any song in the setlist.';
if (PAGE === 'own') { $('#videoPhText').textContent = 'Choose a song from this device to hear it in any key.'; document.title = 'Transpose your own songs'; onRoute(); }
else setupGate({ setlistId: SETLIST_ID, signIn, onOpen: () => { onRoute(); checkServer(); } });
store.init().then(() => { if (PAGE === 'own') return; renderAuth(); if (store.access === 'team') onRoute(); });
