// Data layer.
//
// Three kinds of visitor:
//   leader  signed in with a Google account listed in the private "leaders" collection: edits for all
//   team    entered the team passcode once on this device (anonymous Firebase sign-in): sees everything;
//           their own setlists and keys are a TRIAL, kept in this browser and deleted after 7 days
//   others  see only shared/{id}: titles and videos of one setlist, until its Sunday is over
// firestore.rules enforces all of this; the code here only follows it.
//
//   songs/{videoId}     { k, o?, m?, oa?, oc?, bpm?, sheet?, sec?, t, ch?, updatedAt }
//     k = default shift (semitones), o = original key 0-11 (C..B), m = minor, oa = auto-detected,
//     oc = detection confidence, bpm = tempo, sheet = sheet-music link, sec = [{n, a, b}] sections
//   playlists/{id}      { t, date?, leader?, notes?, archived?, items: [{ v, t, ch?, k?, sheet?, n? }], updatedAt }
//     item.k overrides the song's key for this setlist (item.p = key to play in, until k is known);
//     item.sheet overrides the song's sheet link; item.star = the "(*B)" key in KakaoTalk messages;
//     an item without a video has v missing and may have link (e.g. a recording on Google Drive)
//   shared/{id}         { t, date, until, items: [{ v, t }] }   what outsiders may see
//   settings/team { code } · settings/server { url?, key? } · members/{uid} { code } · reports/{id}

import { firebaseConfig } from './config.js';
import { archivable, byDateDesc, publicUntil } from './setlists.js';
import { setServer } from './api.js';

const FB = 'https://www.gstatic.com/firebasejs/10.12.2';
const TRIAL_DAYS = 7;
// Tests only: ?emulator=1 on this computer switches to a local copy of Firebase for the browser session.
const EMULATOR = ['localhost', 'band.test'].includes(location.hostname) && (() => {
  try { if (new URLSearchParams(location.search).has('emulator')) sessionStorage.setItem('st.emulator', '1'); return !!sessionStorage.getItem('st.emulator'); } catch { return false; }
})();
export const normalizeCode = c => String(c || '').toLowerCase().replace(/\s+/g, '');
const lsGet = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const DAY = 24 * 3600 * 1000;

const SONG_FIELDS = ['k', 'o', 'm', 'oa', 'oc', 'bpm', 'sheet', 'sec', 't', 'ch'];
const ITEM_FIELDS = ['v', 't', 'ch', 'k', 'p', 'star', 'link', 'sheet', 'n'];

function clean(obj, fields) {
  const out = {};
  for (const f of fields) if (obj[f] !== undefined && obj[f] !== null && obj[f] !== '') out[f] = obj[f];
  return out;
}
function cleanPlaylist(pl) {
  return {
    t: String(pl.t || 'Untitled setlist').slice(0, 120),
    ...(pl.date ? { date: String(pl.date).slice(0, 10) } : {}),
    ...(pl.leader ? { leader: String(pl.leader).slice(0, 80) } : {}),
    ...(pl.notes ? { notes: String(pl.notes).slice(0, 2000) } : {}),
    ...(pl.archived ? { archived: true } : {}),
    items: (pl.items || []).map(i => {
      const it = clean(i, ITEM_FIELDS);
      it.t = String(it.t || '').slice(0, 200);
      if (it.n) it.n = String(it.n).slice(0, 300);
      if (it.sheet) it.sheet = String(it.sheet).slice(0, 1000);
      if (it.k !== undefined) { it.k = Math.round(Number(it.k)) || 0; delete it.p; }
      return it;
    }),
  };
}

class Store extends EventTarget {
  constructor() {
    super();
    this.mode = 'local';          // 'firebase' once configured and reachable
    this.user = null;
    this.songs = new Map();       // official songs
    this.playlists = new Map();   // official setlists
    this.trialSongs = new Map();  // this device only, expire after TRIAL_DAYS
    this.trialLists = new Map();
    this.ready = false;
    this._leader = false;
    this.access = firebaseConfig ? 'checking' : 'team'; // 'checking' | 'none' | 'team'
    this._seq = 0;
    this._fb = null;
  }

  /** A signed-in Google account with a document in "leaders". The rules check the same thing. */
  get isLeader() { return this.mode === 'firebase' && !!this.user && this._leader; }
  async _checkLeader(user) {
    if (!user?.email) return false;
    const { fs, db } = this._fb;
    try { return (await fs.getDoc(fs.doc(db, 'leaders', user.email.toLowerCase()))).exists(); }
    catch (e) { console.warn('Leader check failed', e); return false; }
  }
  get canEdit() { return this.isLeader; }
  canEditPlaylist(pl) { return !!pl && (pl.trial || this.canEdit); }

  async init() {
    this._loadTrial();
    try { await this._init(); } finally { this.ready = true; this._emit('change'); }
  }

  async _init() {
    if (!firebaseConfig) return;
    try {
      const [app, auth, fs] = await Promise.all([
        import(`${FB}/firebase-app.js`), import(`${FB}/firebase-auth.js`), import(`${FB}/firebase-firestore.js`),
      ]);
      const fbApp = app.initializeApp(EMULATOR ? { apiKey: 'demo', projectId: 'demo-setlist' } : firebaseConfig);
      this._fb = { auth, fs, a: auth.getAuth(fbApp), db: fs.getFirestore(fbApp) };
      this.mode = 'firebase';
      this._useEmulators();
      await new Promise(resolve => auth.onAuthStateChanged(this._fb.a, user => this._onUser(user).finally(resolve)));
    } catch (e) {
      console.error('Firebase failed', e);
      this.mode = 'local'; this._fb = null; this._setAccess('none');
      this._emit('error', { message: 'Could not connect. Please check your internet connection and reload.' });
    }
  }

  // ---------- who is this? ----------
  async _onUser(user) {
    const seq = ++this._seq;
    const leader = await this._checkLeader(user);
    if (seq !== this._seq) return; // signed out or switched meanwhile
    this.user = user?.isAnonymous ? null : user;
    this._leader = leader;
    let ok = !!user && await this._loadTeamData();
    if (!ok && this._savedCode()) ok = await this.join(this._savedCode()).then(() => true, () => false);
    if (seq === this._seq) { this._setAccess(ok ? 'team' : 'none'); this._emit('auth'); }
  }
  _savedCode() { return lsGet('st.teamCode') || ''; }
  _setAccess(a) { this.access = a; this._emit('access'); }
  async _loadTeamData() {
    const { fs, db } = this._fb;
    try {
      const [server] = await Promise.all([fs.getDoc(fs.doc(db, 'settings', 'server')), this.refresh()]);
      setServer(server.data());
      return true;
    } catch (e) { if (e.code !== 'permission-denied') console.warn('Could not load the team data', e); return false; }
  }
  /** Enter the team passcode. It is remembered on this device until the passcode changes. */
  async join(input) {
    const code = normalizeCode(input);
    if (!this._fb) throw new Error('Could not connect. Please reload and try again.');
    const { auth, fs, a, db } = this._fb;
    try {
      const user = a.currentUser || (await auth.signInAnonymously(a)).user;
      await fs.setDoc(fs.doc(db, 'members', user.uid), { code, at: fs.serverTimestamp() });
    } catch (e) {
      if (e.code === 'permission-denied') { lsSet('st.teamCode', ''); throw new Error('That isn’t the current passcode. Please ask a worship leader.'); }
      if (/operation-not-allowed|admin-restricted/.test(e.code || '')) throw new Error('Passcodes aren’t switched on yet (Firebase → Authentication → Anonymous).');
      throw new Error('Could not connect. Please try again.');
    }
    lsSet('st.teamCode', code);
    if (!await this._loadTeamData()) throw new Error('Could not load the setlists. Please try again.');
    this._setAccess('team');
  }
  /** What anyone with the link may see; null once its Sunday is over. */
  async sharedSetlist(id) {
    if (!this._fb) return null;
    const { fs, db } = this._fb;
    try { const d = await fs.getDoc(fs.doc(db, 'shared', id)); return d.exists() ? d.data() : null; } catch { return null; }
  }
  // leaders: passcode and server address
  async getSettings() {
    const { fs, db } = this._fb;
    const [team, server] = await Promise.all(['team', 'server'].map(x => fs.getDoc(fs.doc(db, 'settings', x))));
    return { code: team.data()?.code || '', url: server.data()?.url || '', key: server.data()?.key || '' };
  }
  async saveTeamCode(code) { const { fs, db } = this._fb; await fs.setDoc(fs.doc(db, 'settings', 'team'), { code: normalizeCode(code) }); }
  async saveServer(s) { const { fs, db } = this._fb; await fs.setDoc(fs.doc(db, 'settings', 'server'), clean(s, ['url', 'key'])); setServer(s); }

  /** Tests only (npm run test:firebase): use a local copy of Firebase, never the real project. */
  _useEmulators() {
    if (!EMULATOR) return;
    const { auth, fs, a, db } = this._fb;
    auth.connectAuthEmulator(a, 'http://127.0.0.1:9199', { disableWarnings: true });
    fs.connectFirestoreEmulator(db, '127.0.0.1', 8181);
    window.testSignIn = email => auth.signInWithCredential(a, auth.GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true })));
  }

  async refresh() {
    if (this.mode !== 'firebase') { this._emit('change'); return; }
    const { fs, db } = this._fb;
    const [songs, pls] = await Promise.all([
      fs.getDocs(fs.query(fs.collection(db, 'songs'), fs.orderBy('updatedAt', 'desc'), fs.limit(1000))),
      fs.getDocs(fs.query(fs.collection(db, 'playlists'), fs.orderBy('updatedAt', 'desc'), fs.limit(300))),
    ]);
    this.songs = new Map(songs.docs.map(d => [d.id, { ...d.data(), v: d.id }]));
    this.playlists = new Map(pls.docs.map(d => [d.id, { ...d.data(), id: d.id }]));
    this._emit('change');
  }

  // ---------- trial (this device, 7 days) ----------
  _loadTrial() {
    const now = Date.now();
    const keep = obj => Object.entries(obj || {}).filter(([, x]) => (x.expires || 0) > now);
    this.trialSongs = new Map(keep(lsGet('st.trialSongs')).map(([v, s]) => [v, { ...s, v }]));
    this.trialLists = new Map(keep(lsGet('st.trialLists')).map(([id, p]) => [id, { ...p, id, trial: true }]));
    this._saveTrial(); // drops expired ones
    // data from v0.2-0.4 local mode becomes a trial too
    for (const [key, target] of [['st.songs', this.trialSongs], ['st.playlists', this.trialLists]]) {
      const old = lsGet(key);
      if (!old) continue;
      for (const [id, x] of Object.entries(old)) if (!target.has(id)) target.set(id, { ...x, id, v: x.v || id, trial: key === 'st.playlists' || undefined, expires: now + TRIAL_DAYS * DAY });
      try { localStorage.removeItem(key); } catch {}
      this._saveTrial();
    }
  }
  _saveTrial() {
    lsSet('st.trialSongs', Object.fromEntries(this.trialSongs));
    lsSet('st.trialLists', Object.fromEntries(this.trialLists));
  }
  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // ---------- auth ----------
  get authAvailable() { return this.mode === 'firebase'; }
  async signIn() {
    if (!this._fb) throw new Error('Firebase isn’t set up yet (see README → Firebase).');
    const { auth, a } = this._fb;
    if (/KAKAOTALK/i.test(navigator.userAgent)) throw new Error('Google sign-in doesn’t work inside KakaoTalk. Please open this page in Chrome or Safari.');
    await auth.signInWithPopup(a, new auth.GoogleAuthProvider());
  }
  async signOut() { await this._fb.auth.signOut(this._fb.a); }

  // ---------- songs ----------
  /** Official song record, with this device's trial changes on top (for non-leaders). */
  song(v) {
    const off = this.songs.get(v), tri = this.canEdit && !/^local:/.test(v) ? null : this.trialSongs.get(v);
    if (!off && !tri) return null;
    const s = { ...(off || {}), ...(tri || {}), v, trial: !!tri };
    if (!(s.bpm >= 40 && s.bpm <= 220)) delete s.bpm; // v0.5's 2× button could save any number
    return s;
  }

  /** Leaders save for everyone; others save a trial copy on this device. */
  async saveSong(v, data) {
    if (!this.canEdit || /^local:/.test(v)) { // files on this device are nobody else's business
      const prev = this.trialSongs.get(v) || {};
      const s = { ...prev, ...data, v, expires: Date.now() + TRIAL_DAYS * DAY };
      for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
      this.trialSongs.set(v, s); this._saveTrial(); this._emit('change');
      return { saved: 'trial' };
    }
    const prev = this.songs.get(v) || {};
    const song = { ...prev, ...data, v, updatedAt: Date.now() };
    for (const k of Object.keys(song)) if (song[k] === undefined) delete song[k];
    this.songs.set(v, song); this._emit('change'); // show it now, save it in the background
    const { fs, db } = this._fb;
    const doc = clean(song, SONG_FIELDS);
    for (const f of SONG_FIELDS) if (!(f in doc) && f in data) doc[f] = fs.deleteField();
    await fs.setDoc(fs.doc(db, 'songs', v), { ...doc, updatedAt: fs.serverTimestamp() }, { merge: true });
    return { saved: 'official' };
  }

  // ---------- setlists ----------
  playlistList() {
    return [...this.playlists.values(), ...this.trialLists.values()].sort(byDateDesc);
  }

  async getPlaylist(id) {
    if (this.trialLists.has(id)) return this.trialLists.get(id);
    if (this.playlists.has(id)) return this.playlists.get(id);
    if (this.mode !== 'firebase') return null;
    const { fs, db } = this._fb;
    const d = await fs.getDoc(fs.doc(db, 'playlists', id));
    if (!d.exists()) return null;
    const p = { ...d.data(), id };
    this.playlists.set(id, p);
    return p;
  }
  playlist(id) { return this.trialLists.get(id) || this.playlists.get(id) || null; }

  /** New setlists are official for leaders, trials for everyone else. */
  async savePlaylist(pl) {
    const doc = cleanPlaylist(pl);
    const trial = pl.id ? this.trialLists.has(pl.id) : !this.canEdit;
    if (!trial && !this.canEdit) throw new Error('Sign in as a worship leader to edit this setlist');
    const id = pl.id || this._newId();
    if (trial) {
      const saved = { ...doc, id, trial: true, updatedAt: Date.now(), expires: Date.now() + TRIAL_DAYS * DAY };
      this.trialLists.set(id, saved); this._saveTrial(); this._emit('change');
      return saved;
    }
    const saved = { ...doc, id, updatedAt: Date.now() };
    this.playlists.set(id, saved); this._emit('change');
    const { fs, db } = this._fb;
    const batch = fs.writeBatch(db), pub = fs.doc(db, 'shared', id);
    batch.set(fs.doc(db, 'playlists', id), { ...doc, updatedAt: fs.serverTimestamp() });
    if (doc.date) batch.set(pub, { t: doc.t, date: doc.date, until: fs.Timestamp.fromDate(publicUntil(doc.date)), items: doc.items.map(i => ({ t: i.t, ...(/^[A-Za-z0-9_-]{11}$/.test(i.v || '') ? { v: i.v } : {}) })) });
    else batch.delete(pub); // without a date there is no end to public viewing, so there is none
    await batch.commit();
    return saved;
  }

  async deletePlaylist(id) {
    if (this.trialLists.has(id)) { this.trialLists.delete(id); this._saveTrial(); this._emit('change'); return; }
    if (!this.canEdit) throw new Error('Sign in as a worship leader to delete setlists');
    this.playlists.delete(id);
    const { fs, db } = this._fb;
    const batch = fs.writeBatch(db);
    batch.delete(fs.doc(db, 'playlists', id)); batch.delete(fs.doc(db, 'shared', id));
    await batch.commit();
    this._emit('change');
  }

  /** Leader: turn a trial setlist (and its songs' trial settings) into an official one. */
  async promoteTrial(id) {
    const p = this.trialLists.get(id);
    if (!p || !this.canEdit) throw new Error('Sign in as a worship leader to save this for the team');
    const { id: _id, trial, expires, ...rest } = p;
    const saved = await this.savePlaylist(rest); // no id → new official setlist
    for (const v of new Set(p.items.map(i => i.v).filter(Boolean))) {
      const t = this.trialSongs.get(v); if (!t) continue;
      await this.saveSong(v, { ...clean(t, SONG_FIELDS), ...clean(this.songs.get(v) || {}, SONG_FIELDS) }); // team's values win
      this.trialSongs.delete(v);
    }
    this.trialLists.delete(id); this._saveTrial(); this._emit('change');
    return saved;
  }

  /** Put every team setlist older than 3 months in the archive. Returns how many. */
  async archiveOld() {
    const old = archivable([...this.playlists.values()]);
    for (const p of old) await this.savePlaylist({ ...p, archived: true });
    return old.length;
  }

  // ---------- problem reports ----------
  async sendReport(r) {
    if (!this._fb) throw new Error('Firebase is not available');
    const { fs, db } = this._fb;
    await fs.addDoc(fs.collection(db, 'reports'), { ...clean(r, ['text', 'name', 'page', 'song', 'device']), at: fs.serverTimestamp() });
  }
  async listReports() {
    const { fs, db } = this._fb;
    const q = await fs.getDocs(fs.query(fs.collection(db, 'reports'), fs.orderBy('at', 'desc'), fs.limit(100)));
    return q.docs.map(d => ({ ...d.data(), id: d.id }));
  }
  async deleteReport(id) { const { fs, db } = this._fb; await fs.deleteDoc(fs.doc(db, 'reports', id)); }

  trialDaysLeft(pl) { return pl?.expires ? Math.max(0, Math.ceil((pl.expires - Date.now()) / DAY)) : 0; }

  _newId() {
    const a = 'abcdefghijkmnopqrstuvwxyz23456789';
    return Array.from(crypto.getRandomValues(new Uint8Array(10)), b => a[b % a.length]).join('');
  }
}

export const store = new Store();
