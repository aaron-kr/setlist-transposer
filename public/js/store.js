// Data layer.
//
// Official data lives in Firestore and only worship leaders (signed in with a listed Google
// account) can change it. Everyone else, and everyone while Firebase isn't set up yet, works
// in a TRIAL: setlists and keys are kept in this browser only and deleted after 7 days.
//
//   songs/{videoId}     { k, o?, m?, oa?, oc?, bpm?, sheet?, sec?, t, ch?, updatedAt, by }
//     k = default shift (semitones), o = original key 0-11 (C..B), m = minor, oa = auto-detected,
//     oc = detection confidence, bpm = tempo, sheet = sheet-music link, sec = [{n, a, b}] sections
//   playlists/{id}      { t, date?, leader?, notes?, items: [{ v, t, ch?, k?, sheet?, n? }], updatedAt, by }
//     item.k overrides the song's key for this setlist; item.sheet overrides the song's sheet link.

import { firebaseConfig, LEADER_EMAILS } from './config.js';

const FB = 'https://www.gstatic.com/firebasejs/10.12.2';
const TRIAL_DAYS = 7;
const lsGet = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const DAY = 24 * 3600 * 1000;

const SONG_FIELDS = ['k', 'o', 'm', 'oa', 'oc', 'bpm', 'sheet', 'sec', 't', 'ch'];
const ITEM_FIELDS = ['v', 't', 'ch', 'k', 'sheet', 'n'];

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
    items: (pl.items || []).map(i => {
      const it = clean(i, ITEM_FIELDS);
      it.t = String(it.t || '').slice(0, 200);
      if (it.n) it.n = String(it.n).slice(0, 300);
      if (it.sheet) it.sheet = String(it.sheet).slice(0, 1000);
      if (it.k !== undefined) it.k = Math.round(Number(it.k)) || 0;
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
    this._fb = null;
  }

  /** A signed-in Google account on the leader list. */
  get isLeader() {
    if (this.mode !== 'firebase') return false;
    const email = this.user?.email?.toLowerCase();
    return !!email && LEADER_EMAILS.map(e => e.toLowerCase()).includes(email);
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
      const fbApp = app.initializeApp(firebaseConfig);
      this._fb = { auth, fs, a: auth.getAuth(fbApp), db: fs.getFirestore(fbApp) };
      this.mode = 'firebase';
      auth.onAuthStateChanged(this._fb.a, user => { this.user = user; this._emit('auth'); });
      await this.refresh();
    } catch (e) {
      console.error('Firebase failed', e);
      this.mode = 'local'; this._fb = null;
      this._emit('error', { message: 'Could not connect to Firebase. Only trial setlists (this device) are available.' });
    }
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
    await auth.signInWithPopup(a, new auth.GoogleAuthProvider());
  }
  async signOut() { await this._fb.auth.signOut(this._fb.a); }

  // ---------- songs ----------
  /** Official song record, with this device's trial changes on top (for non-leaders). */
  song(v) {
    const off = this.songs.get(v), tri = this.canEdit ? null : this.trialSongs.get(v);
    if (!off && !tri) return null;
    return { ...(off || {}), ...(tri || {}), v, trial: !!tri };
  }

  /** Leaders save for everyone; others save a trial copy on this device. */
  async saveSong(v, data) {
    if (!this.canEdit) {
      const prev = this.trialSongs.get(v) || {};
      const s = { ...prev, ...data, v, expires: Date.now() + TRIAL_DAYS * DAY };
      for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
      this.trialSongs.set(v, s); this._saveTrial(); this._emit('change');
      return { saved: 'trial' };
    }
    const prev = this.songs.get(v) || {};
    const song = { ...prev, ...data, v, updatedAt: Date.now(), by: this.user.email };
    for (const k of Object.keys(song)) if (song[k] === undefined) delete song[k];
    this.songs.set(v, song);
    const { fs, db } = this._fb;
    const doc = clean(song, SONG_FIELDS);
    for (const f of SONG_FIELDS) if (!(f in doc) && f in data) doc[f] = fs.deleteField();
    await fs.setDoc(fs.doc(db, 'songs', v), { ...doc, by: song.by, updatedAt: fs.serverTimestamp() }, { merge: true });
    this._emit('change');
    return { saved: 'official' };
  }

  // ---------- setlists ----------
  playlistList() {
    const ts = p => (typeof p.updatedAt === 'number' ? p.updatedAt : p.updatedAt?.toMillis?.() || 0);
    const byDate = (a, b) => (b.date || '').localeCompare(a.date || '') || ts(b) - ts(a);
    return [...[...this.playlists.values()].sort(byDate), ...[...this.trialLists.values()].sort(byDate)];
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
    const saved = { ...doc, id, updatedAt: Date.now(), by: this.user.email };
    this.playlists.set(id, saved);
    const { fs, db } = this._fb;
    await fs.setDoc(fs.doc(db, 'playlists', id), { ...doc, by: saved.by, updatedAt: fs.serverTimestamp() });
    this._emit('change');
    return saved;
  }

  async deletePlaylist(id) {
    if (this.trialLists.has(id)) { this.trialLists.delete(id); this._saveTrial(); this._emit('change'); return; }
    if (!this.canEdit) throw new Error('Sign in as a worship leader to delete setlists');
    this.playlists.delete(id);
    const { fs, db } = this._fb;
    await fs.deleteDoc(fs.doc(db, 'playlists', id));
    this._emit('change');
  }

  /** Leader: turn a trial setlist (and its songs' trial settings) into an official one. */
  async promoteTrial(id) {
    const p = this.trialLists.get(id);
    if (!p || !this.canEdit) throw new Error('Sign in as a worship leader to save this for the team');
    const { id: _id, trial, expires, ...rest } = p;
    const saved = await this.savePlaylist(rest); // no id → new official setlist
    for (const v of new Set(p.items.map(i => i.v))) {
      const t = this.trialSongs.get(v); if (!t) continue;
      await this.saveSong(v, { ...clean(t, SONG_FIELDS), ...clean(this.songs.get(v) || {}, SONG_FIELDS) }); // team's values win
      this.trialSongs.delete(v);
    }
    this.trialLists.delete(id); this._saveTrial(); this._emit('change');
    return saved;
  }

  trialDaysLeft(pl) { return pl?.expires ? Math.max(0, Math.ceil((pl.expires - Date.now()) / DAY)) : 0; }

  _newId() {
    const a = 'abcdefghijkmnopqrstuvwxyz23456789';
    return Array.from(crypto.getRandomValues(new Uint8Array(10)), b => a[b % a.length]).join('');
  }
}

export const store = new Store();
