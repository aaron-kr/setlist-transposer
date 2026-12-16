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
