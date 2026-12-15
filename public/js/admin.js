// Setlist admin: create / edit / reorder / delete setlists.
// Leaders (signed in, on the leader list) edit the team's setlists in Firestore. Everyone else
// can make trial setlists that live on this device for 7 days.
import { store } from './store.js';
import { KEYS, keyName, fmtShift, nearestShift, safeUrl, esc, videoIdFrom, fmtTime } from './keys.js';
import { apiGet, analyze, setlistUrl } from './api.js';

const $ = s => document.querySelector(s);
let current = null;      // working copy of the setlist being edited
let dirty = false, saveTimer = null;
let results = [];        // search results

// ---------- list ----------
function renderList() {
  const id = current?.id;
  $('#setlists').innerHTML = store.playlistList().map(p => `
    <li><a href="#${esc(p.id)}" class="${p.id === id ? 'on' : ''}">
      <span class="t1">${esc(p.t)}</span>
      <span class="t2">${esc([p.date, p.leader, `${p.items.length} songs`].filter(Boolean).join(' · '))}${p.trial ? ' · <span class="trial-badge">Trial</span>' : ''}${!store.canEditPlaylist(p) ? ' · view only' : ''}</span>
    </a></li>`).join('') || '<li class="muted">No setlists yet.</li>';
}

function renderWho() {
  const who = $('#who'), btn = $('#authBtn'), note = $('#trialNote');
  btn.hidden = !store.authAvailable;
  if (store.user) {
    who.textContent = `${store.user.email}${store.isLeader ? ' · leader' : ''}`;
    btn.textContent = 'Sign out';
  } else {
    who.textContent = '';
    btn.textContent = 'Sign in with Google';
  }
  if (store.canEdit) { note.hidden = true; return; }
  note.hidden = false;
  note.innerHTML = !store.authAvailable
    ? '🧪 <b>Trial mode.</b> Firebase isn’t set up yet (README → “Firebase”), so setlists you make here are kept on this device only and deleted after 7 days.'
    : store.user
      ? `🧪 <b>Trial mode.</b> ${esc(store.user.email)} isn’t on the leader list (config.js + firestore.rules). Setlists you make are kept on this device only for 7 days.`
      : '🧪 <b>Trial mode.</b> Sign in as a worship leader to edit the team’s setlists. Until then, setlists you make are kept on this device only for 7 days.';
}

// ---------- editor ----------
function open(id) {
  flush();
  if (!id) { current = null; $('#editor').innerHTML = '<p class="empty">Choose a setlist, or make a new one.</p>'; renderList(); return; }
  if (id === 'new') {
    current = { t: '', date: nextSunday(), leader: store.user?.displayName || '', notes: '', items: [] };
    dirty = false;
  } else {
    const p = store.playlist(id);
    if (!p) { current = null; $('#editor').innerHTML = `<p class="empty">${store.ready ? 'Setlist not found.' : 'Loading…'}</p>`; renderList(); return; }
    current = { id: p.id, trial: p.trial, t: p.t || '', date: p.date || '', leader: p.leader || '', notes: p.notes || '', items: p.items.map(i => ({ ...i })) };
    dirty = false;
  }
  renderEditor(); renderList();
}

function nextSunday() {
  const d = new Date(); d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7));
  return d.toISOString().slice(0, 10);
}

function renderEditor() {
  const p = current;
  if (!p) return;
  const editable = !p.id || store.canEditPlaylist(store.playlist(p.id));
  const ro = editable ? '' : 'disabled';
  $('#editor').innerHTML = `
    <div class="ed-head">
      <input id="fTitle" class="ed-title" placeholder="Setlist name (e.g. Sunday Worship)" value="${esc(p.t)}" maxlength="120" ${ro}>
      <div class="ed-meta">
        <label>Date <input id="fDate" type="date" value="${esc(p.date || '')}" ${ro}></label>
        <label>Leader <input id="fLeader" value="${esc(p.leader || '')}" maxlength="80" placeholder="Name" ${ro}></label>
      </div>
      <label class="ed-notes">Notes for the team <textarea id="fNotes" rows="2" maxlength="2000" placeholder="Rehearsal time, order notes, links…" ${ro}>${esc(p.notes || '')}</textarea></label>
      <div class="ed-tools">
        ${p.id ? `<a class="btn" href="${esc(setlistUrl(p.id))}">▶ Open setlist page</a>
        <button class="btn" id="copyLink" type="button">Copy link</button>` : ''}
        ${p.trial && store.canEdit ? '<button class="btn primary" id="promoteBtn" type="button">Save for the team</button>' : ''}
        <span id="saveState" class="save-state">${p.trial ? 'Trial: this device only' : ''}</span>
        <span class="spacer"></span>
        ${p.id && editable ? '<button class="btn ghost danger" id="delBtn" type="button">Delete setlist</button>' : ''}
      </div>
    </div>

    <ol id="items" class="ed-items">${p.items.map((it, i) => itemRow(it, i, editable)).join('')}</ol>
    ${p.items.length ? '' : '<p class="empty">No songs yet. Search below to add some.</p>'}

    ${editable ? `
    <section class="ed-add">
      <h3>Add songs</h3>
      <form id="addForm" class="search wide" role="search">
        <input id="addQ" type="search" placeholder="Search YouTube, or paste YouTube links / a playlist link" autocomplete="off">
        <button type="submit" aria-label="Search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg></button>
      </form>
      <ul id="results" class="list"></ul>
    </section>` : ''}`;
  bindEditor(editable);
  renderResults();
}

function itemRow(it, i, editable) {
  const song = store.song(it.v) || {};
  const a = analysisCache.get(it.v);
  const o = song.o ?? a?.key?.tonic, m = song.o != null ? !!song.m : a?.key?.mode === 'minor';
  const bpm = song.bpm || a?.tempo?.bpm;
  const k = it.k ?? song.k ?? 0;
  const ro = editable ? '' : 'disabled';
  const keySel = o != null
    ? `<select data-f="key" ${ro} title="Key to play in">${KEYS.map((_, j) => `<option value="${j}" ${(((o + k) % 12) + 12) % 12 === j ? 'selected' : ''}>${keyName(j, m)}</option>`).join('')}</select>`
    : `<select data-f="shift" ${ro} title="Shift in semitones (original key not detected yet)">${Array.from({ length: 13 }, (_, j) => j - 6).map(s => `<option value="${s}" ${s === k ? 'selected' : ''}>${fmtShift(s)}</option>`).join('')}</select>`;
  const sheetPh = safeUrl(song.sheet) ? 'Song’s usual sheet music link' : 'Sheet music link (Google Drive…)';
  return `<li class="ed-item" data-i="${i}" ${editable ? 'draggable="true"' : ''}>
    <span class="ed-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
    <span class="sl-num">${i + 1}</span>
    <img class="ed-thumb" src="https://i.ytimg.com/vi/${esc(it.v)}/mqdefault.jpg" alt="" loading="lazy">
    <div class="ed-main">
      <input data-f="t" value="${esc(it.t || song.t || '')}" placeholder="Title" ${ro}>
      <div class="ed-row">
        <span class="fact"><span class="fact-lbl">Orig</span> ${o != null ? esc(keyName(o, m)) : a?.failed ? '? <span title="Could not detect the key. Set the shift by hand.">(not detected)</span>' : '<span class="spinner"></span>'}</span>
        <label class="fact key"><span class="fact-lbl">Play in</span> ${keySel}</label>
        <span class="fact"><span class="fact-lbl">Shift</span> ${fmtShift(k)}</span>
        <span class="fact"><span class="fact-lbl">BPM</span> ${bpm ? Math.round(bpm) : (o == null ? '…' : '–')}</span>
      </div>
      <div class="ed-row">
        <input data-f="sheet" class="ed-sheet" value="${esc(it.sheet || '')}" placeholder="${esc(sheetPh)}" ${ro} inputmode="url">
        <input data-f="n" class="ed-note" value="${esc(it.n || '')}" placeholder="Note (e.g. skip verse 2)" maxlength="300" ${ro}>
      </div>
    </div>
    ${editable ? `<div class="ed-btns">
      <button class="mini-btn" data-act="up" type="button" aria-label="Move up">↑</button>
      <button class="mini-btn" data-act="down" type="button" aria-label="Move down">↓</button>
      <button class="mini-btn danger" data-act="rm" type="button" aria-label="Remove">✕</button>
    </div>` : ''}
  </li>`;
}

// detected keys/tempos for songs not yet in the library
const analysisCache = new Map();
function analyseItems() {
  for (const it of current?.items || []) {
    const s = store.song(it.v);
    if ((s?.o != null && s?.bpm) || analysisCache.has(it.v)) continue;
    analysisCache.set(it.v, null);
    analyze(it.v).then(a => {
      analysisCache.set(it.v, a);
      if (store.canEdit) {
        const cur = store.song(it.v) || {};
        store.saveSong(it.v, {
          ...(cur.o == null && a.key ? { o: a.key.tonic, m: a.key.mode === 'minor', oa: true, oc: a.key.confidence } : {}),
          ...(!cur.bpm && a.tempo ? { bpm: a.tempo.bpm } : {}),
          t: cur.t || it.t, ...(it.ch ? { ch: it.ch } : {}),
        }).catch(() => {});
      }
      rerenderItems();
    }).catch(() => { analysisCache.set(it.v, { failed: true }); rerenderItems(); });
  }
}
let itemsTimer;
function rerenderItems() {
  clearTimeout(itemsTimer);
  itemsTimer = setTimeout(() => {
    const el = $('#items'); if (!el || !current) return;
    if (el.contains(document.activeElement)) return rerenderItems(); // wait until not typing
    const editable = !current.id || store.canEditPlaylist(store.playlist(current.id));
    el.innerHTML = current.items.map((it, i) => itemRow(it, i, editable)).join('');
  }, 400);
}

function bindEditor(editable) {
  analyseItems();
  if (!editable) return;
  const meta = { fTitle: 't', fDate: 'date', fLeader: 'leader', fNotes: 'notes' };
  for (const [id, f] of Object.entries(meta)) $('#' + id).addEventListener('input', e => { current[f] = e.target.value; changed(); });
  $('#copyLink')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(setlistUrl(current.id)); toast(current.trial ? 'Copied (trial: works on this device only)' : 'Link copied'); }
    catch { prompt('Copy this link:', setlistUrl(current.id)); }
  });
  $('#promoteBtn')?.addEventListener('click', async () => {
    await flush();
    try { const s = await store.promoteTrial(current.id); dirty = false; location.hash = s.id; toast('Saved for the team'); }
    catch (e) { toast(e.message); }
  });
  $('#delBtn')?.addEventListener('click', async () => {
    if (!confirm(`Delete “${current.t || 'this setlist'}”? This can’t be undone. (Saved keys are kept.)`)) return;
    try { await store.deletePlaylist(current.id); current = null; location.hash = ''; $('#editor').innerHTML = '<p class="empty">Deleted.</p>'; renderList(); }
    catch (e) { toast(e.message); }
  });

  const items = $('#items');
  items.addEventListener('input', e => {
    const li = e.target.closest('.ed-item'); if (!li) return;
    const it = current.items[li.dataset.i], f = e.target.dataset.f;
    if (f === 't' || f === 'n') it[f] = e.target.value;
    if (f === 'sheet') {
      const v = e.target.value.trim();
      e.target.classList.toggle('bad', !!v && !safeUrl(v));
      if (v && !safeUrl(v)) return;
      it.sheet = v ? safeUrl(v) : undefined;
      const song = store.song(it.v);
      if (it.sheet && store.canEdit && !safeUrl(song?.sheet)) store.saveSong(it.v, { sheet: it.sheet, t: song?.t || it.t }).catch(() => {}); // becomes the song's usual link
    }
    changed();
  });
  items.addEventListener('change', e => {
    const li = e.target.closest('.ed-item'); if (!li) return;
    const it = current.items[li.dataset.i], f = e.target.dataset.f;
    const song = store.song(it.v) || {}, a = analysisCache.get(it.v);
    const o = song.o ?? a?.key?.tonic;
    if (f === 'key' && o != null) it.k = nearestShift(o, Number(e.target.value));
    else if (f === 'shift') it.k = Number(e.target.value);
    else return;
    changed(); rerenderItems();
  });
  items.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act; if (!act) return;
    const i = Number(e.target.closest('.ed-item').dataset.i);
    if (act === 'rm') current.items.splice(i, 1);
    if (act === 'up' && i > 0) [current.items[i - 1], current.items[i]] = [current.items[i], current.items[i - 1]];
    if (act === 'down' && i < current.items.length - 1) [current.items[i + 1], current.items[i]] = [current.items[i], current.items[i + 1]];
    changed(); renderEditorKeepScroll();
  });
  // drag to reorder
  let dragFrom = null;
  items.addEventListener('dragstart', e => { const li = e.target.closest('.ed-item'); if (!li || e.target.matches('input, select')) return; dragFrom = Number(li.dataset.i); li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
  items.addEventListener('dragend', e => e.target.closest('.ed-item')?.classList.remove('dragging'));
  items.addEventListener('dragover', e => { if (dragFrom != null) e.preventDefault(); });
  items.addEventListener('drop', e => {
    e.preventDefault();
    const li = e.target.closest('.ed-item'); if (!li || dragFrom == null) return;
    const to = Number(li.dataset.i);
    const [moved] = current.items.splice(dragFrom, 1);
    current.items.splice(to, 0, moved);
    dragFrom = null;
    changed(); renderEditorKeepScroll();
  });

  $('#addForm').addEventListener('submit', async e => {
    e.preventDefault();
    const q = $('#addQ').value.trim(); if (!q) return;
    const tokens = q.split(/\s+/);
    const vids = tokens.map(t => videoIdFrom(t)).filter(Boolean);
    const list = tokens.map(t => { try { const u = new URL(t); return /youtube\.com$/.test(u.hostname.replace(/^www\./, '')) && u.pathname === '/playlist' ? u.searchParams.get('list') : null; } catch { return null; } }).find(Boolean);
    if (vids.length) { for (const v of vids) addSong({ v, t: '' }); $('#addQ').value = ''; fillTitles(); return; }
    if (list) {
      try { const j = await apiGet('/api/playlist', { list }); for (const it of j.items) addSong({ v: it.id, t: it.title || '' }); if (!current.t) { current.t = j.title || ''; $('#fTitle').value = current.t; } toast(`Added ${j.items.length} songs`); }
      catch (err) { toast(err.message); }
      $('#addQ').value = ''; return;
    }
    results = []; $('#results').innerHTML = '<li class="skeleton"></li>'.repeat(4);
    try { const j = await apiGet('/api/search', { q }); results = j.items.map(i => ({ v: i.id, t: i.title, ch: i.channel, d: i.duration })); }
    catch (err) { toast(err.message); }
    renderResults();
  });
  $('#results').addEventListener('click', e => {
    const b = e.target.closest('[data-add]'); if (!b) return;
    addSong(results[b.dataset.add]);
    b.textContent = '✓ Added'; b.disabled = true;
  });
}

function renderResults() {
  const el = $('#results'); if (!el) return;
  const have = new Set(current?.items.map(i => i.v));
  el.innerHTML = results.map((r, i) => `<li class="row">
    <div class="thumb"><img loading="lazy" src="https://i.ytimg.com/vi/${esc(r.v)}/mqdefault.jpg" alt="">${r.d ? `<span class="dur">${fmtTime(r.d)}</span>` : ''}</div>
    <div class="row-text"><div class="row-title">${esc(r.t)}</div><div class="row-sub">${esc(r.ch || '')}</div></div>
    <div class="row-actions"><button class="btn small ${have.has(r.v) ? '' : 'primary'}" data-add="${i}" type="button" ${have.has(r.v) ? 'disabled' : ''}>${have.has(r.v) ? '✓ Added' : '+ Add'}</button></div>
  </li>`).join('');
}

function addSong(r) {
  const song = store.song(r.v);
  current.items.push({ v: r.v, t: r.t || song?.t || '', ...(r.ch ? { ch: r.ch } : {}), ...(song?.k ? { k: song.k } : {}) });
  changed(); renderEditorKeepScroll();
}
async function fillTitles() {
  for (const it of current.items.filter(i => !i.t)) {
    try { const j = await apiGet('/api/info', { v: it.v }); it.t = j.title || ''; it.ch = j.channel; changed(); rerenderItems(); } catch {}
  }
}

function renderEditorKeepScroll() {
  const y = window.scrollY;
  const q = $('#addQ')?.value;
  renderEditor();
  if (q && $('#addQ')) $('#addQ').value = q;
  window.scrollTo(0, y);
}

// ---------- saving (automatic) ----------
function changed() {
  dirty = true;
  setState('Unsaved changes…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 900);
}
async function flush() {
  clearTimeout(saveTimer);
  if (!dirty || !current) return;
  dirty = false;
  if (!current.t.trim() && !current.items.length) return; // nothing worth saving yet
  try {
    const saved = await store.savePlaylist({ ...current, t: current.t.trim() || 'Untitled setlist' });
    const isNew = !current.id;
    current.id = saved.id; current.trial = saved.trial;
    setState(saved.trial ? '✓ Saved on this device (trial)' : '✓ Saved for the team', 'ok');
    if (isNew) { history.replaceState(null, '', '#' + saved.id); renderEditorKeepScroll(); }
    renderList();
  } catch (e) { dirty = true; setState(e.message, 'warn'); }
}
function setState(t, cls = '') { const el = $('#saveState'); if (el) { el.textContent = t; el.className = 'save-state ' + cls; } }
window.addEventListener('beforeunload', e => { if (dirty) { flush(); e.preventDefault(); } });

// ---------- misc ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}

$('#newBtn').addEventListener('click', () => { location.hash = 'new'; });
$('#authBtn').addEventListener('click', async () => {
  try { if (store.user) await store.signOut(); else await store.signIn(); }
  catch (e) { if (e.code !== 'auth/popup-closed-by-user') toast(e.message); }
});
window.addEventListener('hashchange', () => open(location.hash.slice(1) || null));
store.addEventListener('auth', () => { renderWho(); renderList(); if (current) renderEditorKeepScroll(); });
store.addEventListener('change', () => { renderList(); });
store.addEventListener('error', e => toast(e.detail.message));

renderWho();
store.init().then(() => {
  renderWho(); renderList();
  const id = location.hash.slice(1);
  if (id) open(id);
});
