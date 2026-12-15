// Data layer: Firestore when configured, otherwise localStorage ("local mode").
//   songs/{videoId}   { k, o?, m?, oa?, oc?, t, ch?, updatedAt, by }   ← the saved key for each video
//     k = shift in semitones, o = original key 0-11 (C..B), m = minor, oa = auto-detected, oc = confidence
//   playlists/{id}    { t, items: [{ v, t, ch? }], updatedAt, by }

import { firebaseConfig, LEADER_EMAILS } from './config.js';

const FB = 'https://www.gstatic.com/firebasejs/10.12.2';
const lsGet = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

class Store extends EventTarget {
  constructor() {
    super();
    this.mode = 'local';
    this.user = null;
    this.songs = new Map();      // videoId -> song
    this.playlists = new Map();  // id -> playlist
    this._fb = null;
  }

  get isLeader() {
    if (this.mode === 'local') return true;
    const email = this.user?.email?.toLowerCase();
    return !!email && LEADER_EMAILS.map(e => e.toLowerCase()).includes(email);
  }
  get canEdit() { return this.isLeader; }

  async init() {
    try { await this._init(); } finally { this.ready = true; }
  }

  async _init() {
    if (!firebaseConfig) { this._loadLocal(); return; }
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
      console.error('Firebase failed, using local mode', e);
      this.mode = 'local'; this._fb = null; this._loadLocal();
      this._emit('error', { message: 'Could not connect to Firebase. Changes are saved on this device only.' });
    }
  }

  async refresh() {
    if (this.mode === 'local') { this._loadLocal(); this._emit('change'); return; }
    const { fs, db } = this._fb;
    const [songs, pls] = await Promise.all([
      fs.getDocs(fs.query(fs.collection(db, 'songs'), fs.orderBy('updatedAt', 'desc'), fs.limit(1000))),
      fs.getDocs(fs.query(fs.collection(db, 'playlists'), fs.orderBy('updatedAt', 'desc'), fs.limit(300))),
    ]);
    this.songs = new Map(songs.docs.map(d => [d.id, { ...d.data(), v: d.id }]));
    this.playlists = new Map(pls.docs.map(d => [d.id, { ...d.data(), id: d.id }]));
    this._emit('change');
  }

  _loadLocal() {
    this.songs = new Map(Object.entries(lsGet('st.songs') || {}).map(([v, s]) => [v, { ...s, v }]));
    this.playlists = new Map(Object.entries(lsGet('st.playlists') || {}).map(([id, p]) => [id, { ...p, id }]));
  }
  _saveLocal() {
    lsSet('st.songs', Object.fromEntries([...this.songs].map(([v, s]) => [v, s])));
    lsSet('st.playlists', Object.fromEntries([...this.playlists].map(([id, p]) => [id, p])));
  }
  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // ---------- auth ----------
  async signIn() {
    const { auth, a } = this._fb;
    await auth.signInWithPopup(a, new auth.GoogleAuthProvider());
  }
  async signOut() { await this._fb.auth.signOut(this._fb.a); }

  // ---------- songs (saved keys) ----------
  song(v) { return this.songs.get(v) || null; }

  async saveSong(v, data) {
    if (!this.canEdit) throw new Error('Sign in as a worship leader to save keys');
    const prev = this.songs.get(v) || {};
    const song = { ...prev, ...data, v, updatedAt: Date.now(), by: this.user?.email || 'local' };
    for (const k of Object.keys(song)) if (song[k] === undefined) delete song[k];
    this.songs.set(v, song);
    if (this.mode === 'local') { this._saveLocal(); }
    else {
      const { fs, db } = this._fb;
      const { v: _id, ...doc } = song;
      // o = original key (0-11), m = minor, oa = auto-detected, oc = detection confidence
      for (const f of ['o', 'm', 'oa', 'oc']) if (doc[f] === undefined) doc[f] = fs.deleteField();
      await fs.setDoc(fs.doc(db, 'songs', v), { ...doc, updatedAt: fs.serverTimestamp() }, { merge: true });
    }
    this._emit('change');
    return song;
  }

  // ---------- playlists ----------
  playlistList() {
    const ts = p => (typeof p.updatedAt === 'number' ? p.updatedAt : p.updatedAt?.toMillis?.() || 0);
    return [...this.playlists.values()].sort((a, b) => ts(b) - ts(a));
  }

  async getPlaylist(id) {
    if (this.playlists.has(id)) return this.playlists.get(id);
    if (this.mode === 'local') return null;
    const { fs, db } = this._fb;
    const d = await fs.getDoc(fs.doc(db, 'playlists', id));
    if (!d.exists()) return null;
    const p = { ...d.data(), id };
    this.playlists.set(id, p);
    return p;
  }

  async savePlaylist(pl) {
    if (!this.canEdit) throw new Error('Sign in as a worship leader to edit playlists');
    const id = pl.id || this._newId();
    const doc = { t: String(pl.t || 'Untitled playlist').slice(0, 120), items: (pl.items || []).map(i => ({ v: i.v, t: i.t || '', ...(i.ch ? { ch: i.ch } : {}) })) };
    const saved = { ...doc, id, updatedAt: Date.now(), by: this.user?.email || 'local' };
    this.playlists.set(id, saved);
    if (this.mode === 'local') this._saveLocal();
    else {
      const { fs, db } = this._fb;
      await fs.setDoc(fs.doc(db, 'playlists', id), { ...doc, by: saved.by, updatedAt: fs.serverTimestamp() });
    }
    this._emit('change');
    return saved;
  }

  async deletePlaylist(id) {
    if (!this.canEdit) throw new Error('Sign in as a worship leader to delete playlists');
    this.playlists.delete(id);
    if (this.mode === 'local') this._saveLocal();
    else { const { fs, db } = this._fb; await fs.deleteDoc(fs.doc(db, 'playlists', id)); }
    this._emit('change');
  }

  _newId() {
    const a = 'abcdefghijkmnopqrstuvwxyz23456789';
    return Array.from(crypto.getRandomValues(new Uint8Array(10)), b => a[b % a.length]).join('');
  }
}

export const store = new Store();
