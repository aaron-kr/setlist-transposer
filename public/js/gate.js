// What people see before entering the team passcode: a short welcome, or (from a shared link) the
// song titles with a button that plays them on YouTube, until the setlist's Sunday is over.
import { store } from './store.js';
import { esc } from './keys.js';
import { youtubePlaylistUrl } from './setlists.js';

const fmtDate = d => { const x = new Date(`${d}T12:00:00`); return isNaN(x) ? '' : x.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }); };

/** @param {{ setlistId?: string|null, onOpen: () => void, signIn: () => void }} o */
export function setupGate({ setlistId = null, onOpen, signIn }) {
  const el = document.createElement('main');
  el.id = 'gate'; el.className = 'gate';
  document.querySelector('.layout, .admin').before(el);
  let opened = false, drawn = false;

  async function draw() {
    const open = store.access === 'team';
    document.body.classList.toggle('locked', !open);
    el.hidden = open;
    if (open) { drawn = false; if (!opened) { opened = true; onOpen(); } return; }
    opened = false;
    if (store.access === 'checking') { el.innerHTML = '<p class="empty"><span class="spinner"></span> Loading…</p>'; return; }
    if (drawn) return; // keep what someone is typing
    drawn = true;
    const pub = setlistId ? await store.sharedSetlist(setlistId) : null;
    if (store.access === 'team') return;
    const ids = (pub?.items || []).map(i => i.v).filter(Boolean);
    el.innerHTML = `
      ${pub ? `<section class="gate-card">
          <p class="next-lbl">${esc(fmtDate(pub.date))}</p>
          <h1>${esc(pub.t)}</h1>
          <ol class="gate-songs">${pub.items.map(i => `<li>${esc(i.t)}</li>`).join('')}</ol>
          ${ids.length ? `<a class="btn primary big" id="ytList" href="${esc(youtubePlaylistUrl(ids))}">▶ Listen on YouTube</a>
          <p class="muted small">Plays the original recordings in order.</p>` : ''}
        </section>`
      : setlistId ? `<section class="gate-card"><h1>This setlist isn’t public any more</h1>
          <p>Setlists can be seen by everyone only until their Sunday is over. The next one will come with a new link.</p></section>`
      : `<section class="gate-card"><h1>Worship setlists, in your key</h1>
          <p>This is where our worship team practises: every song of the week plays in order, in the key we sing it, with sheet music, tempo and section loops.</p></section>`}
      <form class="gate-card" id="joinForm">
        <h2>On the worship team?</h2>
        <p>Enter the team passcode to open ${pub ? 'this setlist in our keys, with sheet music' : 'all setlists'}. You only need to do this once on this phone.</p>
        <div class="new-pl"><input id="joinCode" type="text" placeholder="Team passcode" aria-label="Team passcode" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="80" required>
        <button class="btn primary" type="submit">Open</button></div>
        <p id="joinErr" class="gate-err" role="alert"></p>
        <p class="muted small">Not on the team? You can <a href="./?own">transpose songs from your own device</a>.</p>
        <p class="muted small">Worship leaders can <button class="linklike" id="gateSignIn" type="button">sign in with Google</button> instead.</p>
      </form>`;
    el.querySelector('#gateSignIn').addEventListener('click', signIn);
    el.querySelector('#joinForm').addEventListener('submit', async e => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type=submit]'), err = el.querySelector('#joinErr');
      btn.disabled = true; err.textContent = '';
      try { await store.join(el.querySelector('#joinCode').value); } catch (x) { err.textContent = x.message; }
      btn.disabled = false;
    });
  }
  store.addEventListener('access', draw);
  draw();
}
