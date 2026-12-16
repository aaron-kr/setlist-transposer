// Beta badge and "Report a problem". Nobody needs an account to send one. Reports go to
// Firestore, where only worship leaders can read them (Admin → Problem reports).
import { store } from './store.js';
import { BETA } from './config.js';

/** @param {{ toast: (m: string) => void, song?: () => string }} o */
export function setupReporting({ toast, song = () => '' }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.id = 'reportDialog';
  dlg.innerHTML = `
    <form class="dialog-body">
      <h2>Report a problem</h2>
      <p class="muted small">This is a beta, so some things may not work yet. Only the worship leaders can read your report.</p>
      <label class="field">What went wrong?
        <textarea id="reportText" rows="4" maxlength="2000" required placeholder="What were you doing, and what happened?"></textarea></label>
      <label class="field">Your name (optional) <input id="reportName" maxlength="80" autocomplete="name"></label>
      <p class="muted small">We add the page, the song and your browser type to help find the problem.</p>
      <div class="dialog-actions">
        <button class="btn ghost" type="button" id="reportCancel">Cancel</button>
        <button class="btn primary" type="submit" id="reportSend">Send</button>
      </div>
    </form>`;
  document.body.append(dlg);
  const $ = s => dlg.querySelector(s);
  const open = () => dlg.showModal();

  if (BETA) {
    const badge = document.createElement('button');
    badge.type = 'button'; badge.className = 'beta-badge'; badge.textContent = 'Beta';
    badge.title = 'Still being tested. Tap to report a problem';
    badge.addEventListener('click', open);
    document.querySelector('.brand')?.after(badge);
  }
  const foot = document.createElement('footer');
  foot.className = 'foot';
  foot.innerHTML = `${BETA ? 'Beta version. ' : ''}Something not working? <button class="linklike" type="button" id="reportOpen">Report a problem</button>`;
  foot.querySelector('button').addEventListener('click', open);
  document.body.append(foot);

  $('#reportCancel').addEventListener('click', () => dlg.close());
  $('form').addEventListener('submit', async e => {
    e.preventDefault();
    const text = $('#reportText').value.trim(); if (!text) return;
    const page = new URL(location.href); page.searchParams.delete('key'); // never send the server passcode
    const report = {
      text, name: $('#reportName').value.trim().slice(0, 80), page: page.href.slice(0, 500),
      song: song().slice(0, 300), device: navigator.userAgent.slice(0, 400),
    };
    $('#reportSend').disabled = true;
    try {
      await store.sendReport(report);
      $('#reportText').value = ''; dlg.close(); toast('Thank you! Your report was sent.');
    } catch {
      try { await navigator.clipboard.writeText([text, report.song, report.page, report.device].filter(Boolean).join('\n')); toast('Couldn’t send it, so it was copied. Please paste it in the team chat.'); }
      catch { toast('Couldn’t send the report. Please tell a worship leader.'); }
    } finally { $('#reportSend').disabled = false; }
  });
}
