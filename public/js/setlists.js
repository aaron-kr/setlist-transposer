// Which setlist is next, which are past, which are archived. Dates are local "YYYY-MM-DD" strings.

export const ARCHIVE_AFTER_MONTHS = 3;

/** Local calendar date (toISOString() is UTC, which is still yesterday in Korea until 9 am). */
export const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The coming Sunday (a week from today if today is Sunday). */
export function nextSunday(from = new Date()) {
  const d = new Date(from);
  d.setDate(d.getDate() + (7 - d.getDay()));
  return localDate(d);
}

/** Newest first; setlists without a date go on top. */
export const byDateDesc = (a, b) => (b.date || '9999').localeCompare(a.date || '9999');

/**
 * next: the nearest setlist dated today or later (the one to rehearse), or null
 * active: today, later and undated · past: before today · archived: put away
 */
export function groupSetlists(list, today = localDate()) {
  const sorted = [...list].sort(byDateDesc);
  const open = sorted.filter(p => !p.archived);
  const active = open.filter(p => !p.date || p.date >= today);
  return {
    next: active.filter(p => p.date).at(-1) || null,
    active,
    past: open.filter(p => p.date && p.date < today),
    archived: sorted.filter(p => p.archived),
  };
}

/** Cut-off date for "archive older than 3 months". */
export function archiveCutoff(from = new Date()) {
  const d = new Date(from.getFullYear(), from.getMonth() - ARCHIVE_AFTER_MONTHS, 1);
  // 31 May − 3 months is the last day of February, not 3 March
  d.setDate(Math.min(from.getDate(), new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return localDate(d);
}
export const archivable = (list, cutoff = archiveCutoff()) => list.filter(p => !p.archived && !p.trial && p.date && p.date < cutoff);

// ---------- sharing ----------
/** Outsiders may see a setlist until midnight at the end of its date in Korea (UTC+9, no summer time). */
export const publicUntil = date => new Date(Date.parse(`${date}T00:00:00+09:00`) + 24 * 3600 * 1000);

/** An instant YouTube playlist: YouTube builds it from the video IDs (up to 50). */
export const youtubePlaylistUrl = ids => `https://www.youtube.com/watch_videos?video_ids=${ids.slice(0, 50).join(',')}`;

/**
 * Read a setlist written the way it is shared in KakaoTalk:
 *   12/20 Advent 4 (Love)
 *   1. Noel [A](*B)
 *   https://…  (YouTube)
 *   https://…  (sheet music)
 * Returns { t, date, songs: [{ t, key, star, links }] } or null if there are no numbered songs.
 */
export function parseKakao(text, today = new Date()) {
  const out = { t: '', date: '', songs: [] };
  for (const line of String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean)) {
    const links = line.match(/https?:\/\/\S+/g);
    const song = /^(\d{1,2})[.)]\s*(.+)$/.exec(line);
    if (song && !/^https?:/.test(song[2])) {
      const key = /\[\s*([A-G][b#♭♯]?m?)\s*\]/.exec(line)?.[1], star = /\(\s*\*\s*([A-G][b#♭♯]?m?)\s*\)/.exec(line)?.[1];
      const t = song[2].replace(/\[\s*[A-G][b#♭♯]?m?\s*\]/, '').replace(/\(\s*\*[^)]*\)/, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
      out.songs.push({ t, key, star, links: links || [] });
    } else if (links) out.songs.at(-1)?.links.push(...links);
    else if (!out.songs.length && !out.t) {
      const d = /^(\d{1,2})\s*[/.]\s*(\d{1,2})\.?\s*(.*)$/.exec(line);
      if (d) {
        // no year in the message: take the one that puts the date closest to today
        const near = [-1, 0, 1].map(n => new Date(today.getFullYear() + n, d[1] - 1, d[2])).sort((a, b) => Math.abs(a - today) - Math.abs(b - today))[0];
        out.date = localDate(near);
      }
      out.t = d ? d[3] : line;
    }
  }
  return out.songs.length ? out : null;
}

/** Write a setlist for KakaoTalk in the team's format, with the app link on top. */
export function toKakao(pl, keyOf, appUrl) {
  const d = /^\d{4}-(\d\d)-(\d\d)$/.exec(pl.date || '');
  const head = [d ? `${+d[1]}/${+d[2]}` : '', pl.t].filter(Boolean).join(' ');
  const songs = pl.items.map((it, i) => {
    const key = keyOf(it), file = /^drive:(.+)/.exec(it.v || '')?.[1];
    const video = it.link || (file ? `https://drive.google.com/file/d/${file}/view` : it.v && `https://youtu.be/${it.v}`);
    return [`${i + 1}. ${it.t}${key ? ` [${key}]` : ''}${it.star ? `(*${it.star})` : ''}${video ? `\n${video}` : ''}`, it.sheet].filter(Boolean).join('\n\n');
  });
  return [head, appUrl && `▶ ${appUrl}`, ...songs].filter(Boolean).join('\n\n');
}
