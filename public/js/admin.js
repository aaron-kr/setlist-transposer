// Setlist admin: create / edit / reorder / delete setlists.
// Leaders (signed in, on the leader list) edit the team's setlists in Firestore. Everyone else
// can make trial setlists that live on this device for 7 days.
import { store } from './store.js';
import { KEYS, keyName, fmtShift, nearestShift, safeUrl, esc, videoIdFrom, fmtTime, parseKey, itemShift, itemKey, starFor } from './keys.js';
import { apiGet, setlistUrl } from './api.js';
import { isYouTube, driveTrack, driveTitle, analyzeTrack as analyze } from './tracks.js';
import { searchYouTube as findVideos, videoInfo, playlistItems } from './youtube.js';
import { groupSetlists, nextSunday, archivable, ARCHIVE_AFTER_MONTHS, parseKakao, toKakao } from './setlists.js';
import { setupGate } from './gate.js';
import { setupReporting } from './report.js';
import { ISSUES_URL } from './config.js';

const $ = s => document.querySelector(s);
let current = null;      // working copy of the setlist being edited
let dirty = false, saveTimer = null;
const search = { q: '', items: [], loading: false, error: '', seq: 0 }; // add-songs search

// ---------- list ----------
function listRow(p, { past = false, next = false } = {}) {
  return `<li><a href="#${esc(p.id)}" class="${p.id === current?.id ? 'on' : ''}${past ? ' past' : ''}">
    ${next ? '<span class="mark" title="Next up" aria-label="Next up">▶</span>' : ''}
    <span class="t1">${esc(p.t)}</span>
    <span class="t2">${esc([p.date, p.leader, `${p.items.length} song${p.items.length === 1 ? '' : 's'}`].filter(Boolean).join(' · '))}${p.trial ? ' · <span class="trial-badge">Trial</span>' : ''}${!store.canEditPlaylist(p) ? ' · view only' : ''}</span>
  </a></li>`;
}
function renderList() {
  const g = groupSetlists(store.playlistList());
  const archiveOpen = $('#archive')?.open || g.archived.some(p => p.id === current?.id);
  $('#setlists').innerHTML = [
    ...g.active.map(p => listRow(p, { next: p === g.next })),
    ...g.past.map(p => listRow(p, { past: true })),
  ].join('') || '<li class="muted">No setlists yet.</li>';
  const old = archivable(g.past).length;
  $('#archiveBox').innerHTML = `
    ${store.canEdit ? `<button id="archiveBtn" class="btn small ghost" type="button" ${old ? '' : 'disabled'} title="Moves them out of the way. Nothing is deleted, and you can restore them">Archive older than ${ARCHIVE_AFTER_MONTHS} months (${old})</button>` : ''}
    ${g.archived.length ? `<details id="archive" ${archiveOpen ? 'open' : ''}><summary>Archive (${g.archived.length})</summary><ul class="admin-setlists">${g.archived.map(p => listRow(p, { past: true })).join('')}</ul></details>` : ''}`;
}

// ---------- problem reports (leaders) ----------
let reports = [];
async function loadReports() {
  if (!store.canEdit) { reports = []; return renderReports(); }
  try { reports = await store.listReports(); } catch (e) { console.warn(e); reports = []; }
  renderReports();
}
function renderReports() {
  const box = $('#reportsBox');
  box.hidden = !store.canEdit;
  if (box.hidden) { box.innerHTML = ''; return; }
  const open = box.querySelector('details')?.open;
  box.innerHTML = `<details ${open ? 'open' : ''}><summary>${reports.length ? `<b>Problem reports (${reports.length})</b>` : 'Problem reports (0)'}</summary>
    <div class="reports">${reports.map(r => {
      const when = r.at?.toDate?.().toLocaleString() || '';
      const page = safeUrl(r.page);
      // the reporter's name is left out of the GitHub issue on purpose
      const issue = safeUrl(ISSUES_URL) && `${ISSUES_URL}/new?${new URLSearchParams({ title: r.text.split('\n')[0].slice(0, 80), body: [r.text, '', r.song && `Song: ${r.song}`, `Page: ${r.page || ''}`, `Device: ${r.device || ''}`, `When: ${when}`].filter(x => x != null && x !== false && x !== undefined).join('\n') })}`;
      return `<div class="report" data-id="${esc(r.id)}"><p>${esc(r.text)}</p>
        <div class="meta">${esc([r.name || 'No name', when, r.song].filter(Boolean).join(' · '))}${page ? ` · <a href="${esc(page)}">page</a>` : ''}<br>${esc(r.device || '')}</div>
        <div>${issue ? `<a class="btn small" href="${esc(issue)}" target="_blank" rel="noopener">Make a GitHub issue</a> ` : ''}<button class="btn small ghost" data-act="done" type="button">Done, delete</button></div></div>`;
    }).join('') || '<p class="muted">No reports.</p>'}</div></details>`;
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
      ? `🧪 <b>Trial mode.</b> ${esc(store.user.email)} isn’t on the leader list (README → “Firebase”). Setlists you make are kept on this device only for 7 days.`
      : '🧪 <b>Trial mode.</b> Sign in as a worship leader to edit the team’s setlists. Until then, setlists you make are kept on this device only for 7 days.';
}

// ---------- team access (leaders): passcode and server address ----------
async function renderTeam() {
  const box = $('#teamBox');
  box.hidden = !store.canEdit;
  if (box.hidden) { box.innerHTML = ''; return; }
  let s; try { s = await store.getSettings(); } catch (e) { console.warn(e); return; }
  box.innerHTML = `<details ${s.code ? '' : 'open'}><summary>Team access</summary>
    ${s.code ? '' : '<p class="note"><b>Set a team passcode.</b> Until then only leaders can see the setlists.</p>'}
    <form id="codeForm" class="field-form"><label class="field">Team passcode (8 or more characters)
      <input id="teamCode" value="${esc(s.code)}" minlength="8" maxlength="64" required autocomplete="off" autocapitalize="none"></label>
      <p class="muted small">Members enter it once on each phone. If you change it, everyone has to enter the new one.</p>
      <button class="btn small" type="submit">Save passcode</button></form>
    <form id="serverForm" class="field-form"><label class="field">Server address
      <input id="serverUrl" type="url" value="${esc(s.url)}" placeholder="Empty = same address as this page"></label>
      <label class="field">Server key <input id="serverKey" value="${esc(s.key)}" autocomplete="off" placeholder="The server’s ACCESS_KEY"></label>
      <p class="muted small">The server does the transposing, key detection and search. If it moves, change the address here and nothing else.</p>
      <button class="btn small" type="submit">Save server</button></form></details>`;
}
async function saveTeam(e) {
  e.preventDefault();
  try {
    if (e.target.id === 'codeForm') { await store.saveTeamCode($('#teamCode').value); toast('Passcode saved'); }
    else { await store.saveServer({ url: $('#serverUrl').value.trim(), key: $('#serverKey').value.trim() }); toast('Server saved'); }
    renderTeam();
  } catch (x) { toast(x.code === 'permission-denied' ? 'Not saved: the passcode needs 8 to 64 characters' : x.message); }
}

// ---------- KakaoTalk ----------
/** Turn a pasted KakaoTalk setlist into songs. Short links are opened to find the YouTube videos. */
async function importKakao(text) {
  const p = parseKakao(text);
  if (!p) return toast('I couldn’t find numbered songs in that text');
  if (!current) { history.replaceState(null, '', '#new'); open('new'); }
  if (!current.items.length) { if (p.t) current.t = p.t; if (p.date) current.date = p.date; }
  toast(`Adding ${p.songs.length} songs…`);
  const target = current;
  let unopened = 0;
  const items = await Promise.all(p.songs.map(async s => {
    const links = await Promise.all(s.links.filter(l => safeUrl(l)).map(async l => {
      let u = l;
      if (!videoIdFrom(l) && !/(google|youtube)\.com/.test(l)) { try { u = (await apiGet('/api/expand', { u: l })).url; } catch { unopened++; } }
      return { l, v: videoIdFrom(u), rec: driveTrack(u) };
    }));
    const yt = links.find(x => x.v)?.v, others = links.filter(x => !x.v), rest = others.map(x => x.l);
    // YouTube first, sheet music last. Without a YouTube link, the first of two is a recording.
    const link = !yt && rest.length > 1 ? rest[0] : undefined, v = yt || (link && others[0].rec), sheet = rest.length > (link ? 1 : 0) ? rest.at(-1) : undefined;
    const key = parseKey(s.key);
    return { ...(v ? { v } : {}), t: s.t, ...(key != null ? { p: key } : {}), ...(s.star ? { star: s.star } : {}), ...(link ? { link } : {}), ...(sheet ? { sheet } : {}) };
  }));
  if (current !== target) return toast('Another setlist was opened, so nothing was added');
  current.items.push(...items);
  changed(); renderEditorKeepScroll();
  toast(unopened ? `Added ${items.length} songs, but ${unopened} short links couldn’t be opened without our server. Please paste the full links.` : `Added ${items.length} songs`);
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
    current = { id: p.id, trial: p.trial, t: p.t || '', date: p.date || '', leader: p.leader || '', notes: p.notes || '', archived: !!p.archived, items: p.items.map(i => ({ ...i })) };
    dirty = false;
  }
  renderEditor(); renderList();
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
      <div class="ed-tools" id="tools">${toolsHtml(editable)}</div>
    </div>

    <ol id="items" class="ed-items">${p.items.map((it, i) => itemRow(it, i, editable)).join('')}</ol>
    ${p.items.length ? '' : '<p class="empty">No songs yet. Search below to add some.</p>'}

    ${editable ? `
    <section class="ed-add">
      <h3>Add songs <button class="btn small ghost" id="kakaoBtn" type="button">Paste a KakaoTalk setlist</button></h3>
      <form id="addForm" class="search wide" role="search">
        <input id="addQ" type="search" placeholder="Search YouTube, or paste YouTube or Google Drive links" autocomplete="off">
        <button type="submit" aria-label="Search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg></button>
      </form>
      <ul id="results" class="list"></ul>
    </section>` : ''}`;
  bindEditor(editable);
  renderResults();
}

function toolsHtml(editable) {
  const p = current;
  return `${p.id ? `<a class="btn" href="${esc(setlistUrl(p.id))}">▶ Open setlist page</a>
    <button class="btn" data-tool="copy" type="button">Copy link</button>
    <button class="btn" data-tool="kakao" type="button" title="The whole setlist as a message, with keys and links">Copy for KakaoTalk</button>` : ''}
    ${p.trial && store.canEdit ? '<button class="btn primary" data-tool="promote" type="button">Save for the team</button>' : ''}
    <span id="saveState" class="save-state">${p.trial ? 'Trial: this device only' : p.archived ? 'Archived' : ''}</span>
    <span class="spacer"></span>
    ${p.id && editable && !p.trial ? `<button class="btn ghost" data-tool="archive" type="button">${p.archived ? 'Restore from archive' : 'Archive'}</button>` : ''}
    ${p.id && editable ? '<button class="btn ghost danger" data-tool="delete" type="button">Delete setlist</button>' : ''}`;
}

async function useTool(tool) {
  if (tool === 'copy') {
    try { await navigator.clipboard.writeText(setlistUrl(current.id)); toast(current.trial ? 'Copied (trial: works on this device only)' : 'Link copied'); }
    catch { prompt('Copy this link:', setlistUrl(current.id)); }
  } else if (tool === 'kakao') {
    const msg = toKakao({ ...current, items: current.items.map(it => ({ ...it, star: starFor(it, songOf(it)) })) }, it => itemKey(it, songOf(it)), current.trial ? '' : setlistUrl(current.id));
    try { await navigator.clipboard.writeText(msg); toast(`Copied (${msg.length} characters). Paste it into KakaoTalk`); }
    catch { prompt('Copy this message:', msg); }
  } else if (tool === 'promote') {
    await flush();
    try { const s = await store.promoteTrial(current.id); dirty = false; location.hash = s.id; toast('Saved for the team'); }
    catch (e) { toast(e.message); }
  } else if (tool === 'archive') {
    current.archived = !current.archived;
    $('#tools').innerHTML = toolsHtml(true);
    dirty = true; const saving = flush();
    toast(current.archived ? 'Archived. You’ll find it under Archive' : 'Restored');
    await saving;
  } else if (tool === 'delete') {
    if (!confirm(`Delete “${current.t || 'this setlist'}”? This can’t be undone. (Saved keys are kept.)`)) return;
    try { await store.deletePlaylist(current.id); dirty = false; current = null; location.hash = ''; $('#editor').innerHTML = '<p class="empty">Deleted.</p>'; renderList(); }
    catch (e) { toast(e.message); }
  }
}

/** The song's saved details, filled up with what was just detected. */
function songOf(it) {
  const s = (it.v && store.song(it.v)) || {}, a = it.v && analysisCache.get(it.v);
  return { ...s, o: s.o ?? a?.key?.tonic, m: s.o != null ? !!s.m : a?.key?.mode === 'minor', bpm: s.bpm || a?.tempo?.bpm };
}

function itemRow(it, i, editable) {
  const a = it.v && analysisCache.get(it.v), song = songOf(it), { o, m, bpm } = song;
  const k = itemShift(it, song);
  const ro = editable ? '' : 'disabled';
  const keySel = o != null
    ? `<select data-f="key" ${ro} title="Key to play in">${KEYS.map((_, j) => `<option value="${j}" ${(((o + k) % 12) + 12) % 12 === j ? 'selected' : ''}>${keyName(j, m)}</option>`).join('')}</select>`
    : it.k === undefined ? `<select data-f="key" ${ro} title="Key to play in"><option value="">–</option>${KEYS.map((n, j) => `<option value="${j}" ${it.p === j ? 'selected' : ''}>${n}</option>`).join('')}</select>`
    : `<select data-f="shift" ${ro} title="Shift in semitones (original key not detected yet)">${Array.from({ length: 13 }, (_, j) => j - 6).map(s => `<option value="${s}" ${s === k ? 'selected' : ''}>${fmtShift(s)}</option>`).join('')}</select>`;
  const sheetPh = safeUrl(song.sheet) ? 'Song’s usual sheet music link' : 'Sheet music link (Google Drive…)';
  return `<li class="ed-item" data-i="${i}" ${editable ? 'draggable="true"' : ''}>
    <span class="ed-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
    <span class="sl-num">${i + 1}</span>
    ${isYouTube(it.v) ? `<img class="ed-thumb" src="https://i.ytimg.com/vi/${esc(it.v)}/mqdefault.jpg" alt="" loading="lazy">` : `<div class="ed-thumb no-video">${it.v ? '🎧 Recording' : 'No video'}</div>`}
    <div class="ed-main">
      <input data-f="t" value="${esc(it.t || song.t || '')}" placeholder="Title" ${ro}>
      <div class="ed-row">
        <label class="fact" title="The song’s original key. Change it if this recording is already in another key"><span class="fact-lbl">Orig</span> <select data-f="star" ${ro}><option value="">${o != null ? esc(keyName(o, m)) : '–'}</option>${[...KEYS, ...KEYS.map(n => n + 'm')].map(n => `<option ${it.star === n ? 'selected' : ''}>${n}</option>`).join('')}${it.star && parseKey(it.star) != null && !/^(C|Db|D|Eb|E|F|F#|G|Ab|A|Bb|B)m?$/.test(it.star) ? `<option selected>${esc(it.star)}</option>` : ''}</select></label>
        <span class="fact"><span class="fact-lbl">Recording</span> ${o != null ? esc(keyName(o, m)) : !it.v ? '–' : a?.failed ? '? <span title="Could not detect the key. Set the shift by hand.">(not detected)</span>' : '<span class="spinner"></span>'}</span>
        <label class="fact key"><span class="fact-lbl">Play in</span> ${keySel}</label>
        <span class="fact"><span class="fact-lbl">Shift</span> <span class="f-shift">${o == null && it.k === undefined ? '–' : fmtShift(k)}</span></span>
        <span class="fact"><span class="fact-lbl">BPM</span> ${bpm ? Math.round(bpm) : (o == null && it.v && !a?.failed ? '…' : '–')}</span>
      </div>
      ${it.v ? '' : `<div class="ed-row"><input data-f="yt" class="ed-sheet" placeholder="Paste a YouTube or Google Drive link to play this song in the app" ${ro} inputmode="url">${safeUrl(it.link) ? `<a class="btn small" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">🎧 Recording ↗</a>` : ''}</div>`}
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
  for (const it of (current?.items || []).filter(i => i.v)) {
    const s = store.song(it.v);
    if (s?.o != null && s?.bpm) continue;
    if (analysisCache.has(it.v)) { saveDetected(it, analysisCache.get(it.v)); continue; } // found before signing in
    analysisCache.set(it.v, null);
    analyze(it.v).then(a => { analysisCache.set(it.v, a); saveDetected(it, a); rerenderItems(); })
      .catch(() => { analysisCache.set(it.v, { failed: true }); rerenderItems(); });
  }
}
/** Leaders: remember detected keys and tempos for the whole team. */
function saveDetected(it, a) {
  if (!store.canEdit || !a?.key) return;
  const cur = store.song(it.v) || {};
  if (cur.o != null && cur.bpm) return;
  store.saveSong(it.v, {
    ...(cur.o == null ? { o: a.key.tonic, m: a.key.mode === 'minor', oa: true, oc: a.key.confidence } : {}),
    ...(!cur.bpm && a.tempo ? { bpm: a.tempo.bpm } : {}),
    t: cur.t || it.t, ...(it.ch ? { ch: it.ch } : {}),
  }).catch(e => console.warn('Could not save the detected key', e));
}
let itemsTimer;
function rerenderItems() {
  clearTimeout(itemsTimer);
  itemsTimer = setTimeout(() => {
    const el = $('#items'); if (!el || !current) return;
    const editable = !current.id || store.canEditPlaylist(store.playlist(current.id));
    let waiting = false;
    [...el.children].forEach((li, i) => {
      if (li.contains(document.activeElement)) { waiting = true; return; } // don't redraw what someone is editing
      const t = document.createElement('template');
      t.innerHTML = itemRow(current.items[i], i, editable).trim();
      li.replaceWith(t.content);
    });
    if (waiting) rerenderItems();
  }, 400);
}

function bindEditor(editable) {
  analyseItems();
  if (!editable) return;
  const meta = { fTitle: 't', fDate: 'date', fLeader: 'leader', fNotes: 'notes' };
  for (const [id, f] of Object.entries(meta)) $('#' + id).addEventListener('input', e => { current[f] = e.target.value; changed(); });
  $('#tools').addEventListener('click', e => { const b = e.target.closest('[data-tool]'); if (b) useTool(b.dataset.tool); });

  const items = $('#items');
  items.addEventListener('input', e => {
    const li = e.target.closest('.ed-item'); if (!li) return;
    const it = current.items[li.dataset.i], f = e.target.dataset.f;
    if (f === 't' || f === 'n') it[f] = e.target.value;
    if (f === 'yt') {
      const v = videoIdFrom(e.target.value) || driveTrack(e.target.value);
      if (!v) return;
      it.v = v; e.target.blur(); changed(); renderEditorKeepScroll(); return;
    }
    if (f === 'sheet') {
      const v = e.target.value.trim();
      e.target.classList.toggle('bad', !!v && !safeUrl(v));
      if (v && !safeUrl(v)) return;
      it.sheet = v ? safeUrl(v) : undefined;
      const song = store.song(it.v);
      if (it.sheet && it.v && store.canEdit && !safeUrl(song?.sheet)) store.saveSong(it.v, { sheet: it.sheet, t: song?.t || it.t }).catch(() => {}); // becomes the song's usual link
    }
    changed();
  });
  items.addEventListener('change', e => {
    const li = e.target.closest('.ed-item'); if (!li) return;
    const it = current.items[li.dataset.i], f = e.target.dataset.f;
    const { o } = songOf(it);
    if (f === 'star') { if (e.target.value) it.star = e.target.value; else delete it.star; changed(); return; }
    if (f === 'key' && o != null) { it.k = nearestShift(o, Number(e.target.value)); delete it.p; }
    else if (f === 'key') { if (e.target.value === '') delete it.p; else it.p = Number(e.target.value); changed(); return; }
    else if (f === 'shift') it.k = Number(e.target.value);
    else return;
    li.querySelector('.f-shift').textContent = fmtShift(it.k); // at once; saving happens in the background
    changed();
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
    const vids = tokens.map(t => videoIdFrom(t) || driveTrack(t)).filter(Boolean);
    const list = tokens.map(t => { try { const u = new URL(t); return /youtube\.com$/.test(u.hostname.replace(/^www\./, '')) && u.pathname === '/playlist' ? u.searchParams.get('list') : null; } catch { return null; } }).find(Boolean);
    if (vids.length) { for (const v of vids) addSong({ v, t: '' }); $('#addQ').value = ''; fillTitles(); return; }
    if (list) {
      try { const j = await playlistItems(list); for (const it of j.items) addSong(it); if (!current.t) { current.t = j.t; $('#fTitle').value = current.t; } toast(`Added ${j.items.length} songs`); }
      catch (err) { toast(err.message); }
      $('#addQ').value = ''; return;
    }
    searchYouTube(q);
  });
  $('#addQ').addEventListener('input', e => typed(e.target.value));
  // a whole setlist pasted into the search box is recognised too
  $('#addQ').addEventListener('paste', e => { const t = e.clipboardData.getData('text'); if (parseKakao(t)?.songs.length > 1) { e.preventDefault(); importKakao(t); } });
  $('#kakaoBtn').addEventListener('click', () => { $('#kakaoText').value = ''; $('#kakaoDialog').showModal(); });
  $('#results').addEventListener('click', e => {
    const b = e.target.closest('[data-add]'); if (!b) return;
    addSong(shown[b.dataset.add]);
  });
}

// ---------- search as you type ----------
// Songs the team already uses match on every letter (they're on this page already). YouTube is
// asked once you pause, because only 100 searches a day are free.
const TYPING_PAUSE = 900;
let typeTimer, shown = [];
function typed(value) {
  const q = value.trim();
  clearTimeout(typeTimer);
  if (q === search.q) return;
  Object.assign(search, { q, items: [], error: '', loading: false, seq: search.seq + 1 });
  const isLink = /^https?:|youtu\.?be|drive\.google/i.test(q);
  if (q.length >= 2 && !isLink) { search.loading = true; typeTimer = setTimeout(() => searchYouTube(q), TYPING_PAUSE); }
  renderResults();
}
async function searchYouTube(q) {
  clearTimeout(typeTimer);
  const seq = ++search.seq;
  Object.assign(search, { q, items: [], error: '', loading: true });
  renderResults();
  try {
    const items = await findVideos(q);
    if (seq !== search.seq) return; // something newer was typed
    search.items = items;
  } catch (e) { if (seq !== search.seq) return; search.error = e.message; }
  search.loading = false;
  renderResults();
}
function knownSongs(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = new Map([...store.trialSongs, ...store.songs]);
  for (const p of store.playlistList()) for (const i of p.items) if (i.v && !all.get(i.v)?.t) all.set(i.v, i);
  return [...all.values()].filter(s => s.t && !/^local:/.test(s.v) && words.every(w => s.t.toLowerCase().includes(w))).slice(0, 5).map(s => ({ v: s.v, t: s.t, ch: s.ch }));
}
function renderResults() {
  const el = $('#results'); if (!el || !current) return;
  const have = new Set(current.items.map(i => i.v));
  const known = /^https?:/i.test(search.q) ? [] : knownSongs(search.q);
  const ids = new Set(known.map(s => s.v));
  shown = [...known, ...search.items.filter(s => !ids.has(s.v))];
  const row = (r, i) => `<li class="row">
    <div class="thumb${isYouTube(r.v) ? '' : ' no-video'}">${isYouTube(r.v) ? `<img loading="lazy" src="https://i.ytimg.com/vi/${esc(r.v)}/mqdefault.jpg" alt="">` : '🎧 Recording'}${r.d ? `<span class="dur">${fmtTime(r.d)}</span>` : ''}</div>
    <div class="row-text"><div class="row-title">${esc(r.t)}</div><div class="row-sub">${esc(r.ch || '')}</div></div>
    <div class="row-actions"><button class="btn small ${have.has(r.v) ? '' : 'primary'}" data-add="${i}" type="button" ${have.has(r.v) ? 'disabled' : ''}>${have.has(r.v) ? '✓ Added' : '+ Add'}</button></div>
  </li>`;
  el.innerHTML = [
    known.length ? '<li class="res-lbl">Songs you’ve used before</li>' : '',
    ...shown.slice(0, known.length).map(row),
    search.loading ? '<li class="res-lbl"><span class="spinner"></span> Searching YouTube…</li>' : search.error ? `<li class="res-lbl">Search failed: ${esc(search.error)}</li>` : search.items.length ? '<li class="res-lbl">YouTube</li>' : '',
    ...shown.slice(known.length).map((r, i) => row(r, i + known.length)),
  ].join('');
}

function addSong(r) {
  const song = store.song(r.v);
  current.items.push({ v: r.v, t: r.t || song?.t || '', ...(r.ch ? { ch: r.ch } : {}), ...(song?.k ? { k: song.k } : {}) });
  changed(); renderEditorKeepScroll();
}
async function fillTitles() {
  for (const it of current.items.filter(i => !i.t && i.v)) {
    try { if (isYouTube(it.v)) { const j = await videoInfo(it.v); it.t = j.t; it.ch = j.ch; } else it.t = await driveTitle(it.v); changed(); rerenderItems(); } catch {}
  }
}

function renderEditorKeepScroll() {
  const y = window.scrollY;
  const old = $('#addQ'), q = old?.value, focused = !!old && document.activeElement === old;
  renderEditor();
  if (q && $('#addQ')) $('#addQ').value = q;
  if (focused) $('#addQ')?.focus();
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
    // only the buttons change, so whoever is typing keeps their place
    if (isNew) { history.replaceState(null, '', '#' + saved.id); $('#tools').innerHTML = toolsHtml(true); }
    setState(saved.trial ? '✓ Saved on this device (trial)' : '✓ Saved for the team', 'ok');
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
window.addEventListener('hashchange', () => { if (store.access === 'team') open(location.hash.slice(1) || null); });
$('#archiveBox').addEventListener('click', async e => {
  if (!e.target.closest('#archiveBtn')) return;
  const n = archivable([...store.playlists.values()]).length;
  if (!confirm(`Archive ${n} setlist${n === 1 ? '' : 's'} older than ${ARCHIVE_AFTER_MONTHS} months? Nothing is deleted, and you can restore them any time.`)) return;
  try { await flush(); toast(`Archived ${await store.archiveOld()}`); if (current?.id) open(current.id); }
  catch (err) { toast(err.message); }
});
$('#reportsBox').addEventListener('click', async e => {
  if (!e.target.closest('[data-act="done"]')) return;
  const id = e.target.closest('.report').dataset.id;
  try { await store.deleteReport(id); reports = reports.filter(r => r.id !== id); renderReports(); }
  catch (err) { toast(err.message); }
});
setupReporting({ toast });
$('#teamBox').addEventListener('submit', saveTeam);
$('#kakaoDialog form').addEventListener('submit', e => { if (e.submitter?.value === 'add') importKakao($('#kakaoText').value); });
async function signIn() { try { await store.signIn(); } catch (e) { if (e.code !== 'auth/popup-closed-by-user') toast(e.message); } }
setupGate({ signIn, onOpen: () => { renderWho(); renderList(); open(location.hash.slice(1) || null); } });
store.addEventListener('auth', () => { renderWho(); renderList(); loadReports(); renderTeam(); if (current) renderEditorKeepScroll(); });
store.addEventListener('change', () => { renderList(); });
store.addEventListener('error', e => toast(e.detail.message));

renderWho();
store.init().then(renderWho);
