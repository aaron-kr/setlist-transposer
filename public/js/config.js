// Firebase settings.
// 1. Firebase console → Add project → Build → Authentication → enable "Google".
// 2. Build → Firestore Database → Create → paste firestore.rules (from this repo) into Rules.
// 3. Project settings → Your apps → Web app → copy the config object here.
// 4. Authentication → Settings → Authorized domains → add the domain you open the app from.
//
// While firebaseConfig is null, the app runs in "local mode": keys and playlists are kept in
// this browser only.

export const firebaseConfig = null;
// export const firebaseConfig = {
//   apiKey: '…',
//   authDomain: '….firebaseapp.com',
//   projectId: '…',
//   storageBucket: '….appspot.com',
//   messagingSenderId: '…',
//   appId: '…',
// };

// Google accounts allowed to save keys and edit playlists. This list only changes what the UI
// shows; the real lock is the same list in firestore.rules.
export const LEADER_EMAILS = [
  // 'you@gmail.com',
];
