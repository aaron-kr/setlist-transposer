// Public settings. Everything in this folder is sent to every visitor's browser, so:
//   - never put email addresses, passwords or private keys here;
//   - environment variables wouldn't help: a build would only copy their values into this file.
//
// firebaseConfig is fine to publish. It says which project to talk to, not who may change it;
// that is decided by firestore.rules. Set-up steps: README → Firebase.
// With firebaseConfig = null everything is a trial, kept in each browser for 7 days.

export const firebaseConfig = {
  apiKey: "AIzaSyCXJe7AVvWtJANrFBRDpBWaj7UEREfDEk4",
  authDomain: "setlist-transposer.firebaseapp.com",
  projectId: "setlist-transposer",
  storageBucket: "setlist-transposer.firebasestorage.app",
  messagingSenderId: "365186454390",
  appId: "1:365186454390:web:7a25fd0c0faca459146057"
};

// Used for YouTube search and Google Drive recordings. Switch both APIs on: README → Google APIs.
// Like the Firebase key it is visible to everyone, so limit it to your own addresses there.
export const GOOGLE_API_KEY = firebaseConfig?.apiKey || '';

// Where our server (npm start) can be reached. '' = the same address as these pages.
// When the pages are hosted elsewhere (DreamHost, GitHub Pages), give its https:// address here.
export const API_BASE = '';

// Shows the Beta badge.
export const BETA = true;

// Problem reports can be turned into an issue here with one click (leaders only). '' = hide the button.
export const ISSUES_URL = 'https://github.com/aaron-kr/setlist-transposer/issues';
