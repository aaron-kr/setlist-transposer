// Firebase settings.
// 1. Firebase console → Add project → Build → Authentication → enable "Google".
// 2. Build → Firestore Database → Create → paste firestore.rules (from this repo) into Rules.
// 3. Project settings → Your apps → Web app → copy the config object here.
// 4. Authentication → Settings → Authorized domains → add the domain you open the app from.
//
// While firebaseConfig is null, everything is a TRIAL: setlists and keys are kept in this browser
// only and deleted after 7 days.

export const firebaseConfig = {
  apiKey: "AIzaSyCXJe7AVvWtJANrFBRDpBWaj7UEREfDEk4",
  authDomain: "setlist-transposer.firebaseapp.com",
  projectId: "setlist-transposer",
  storageBucket: "setlist-transposer.firebasestorage.app",
  messagingSenderId: "365186454390",
  appId: "1:365186454390:web:7a25fd0c0faca459146057"
};

// Google accounts allowed to save keys and edit playlists. This list only changes what the UI
// shows; the real lock is the same list in firestore.rules.
export const LEADER_EMAILS = [
  // 'you@gmail.com',
];
