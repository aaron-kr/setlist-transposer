// Key arithmetic, capo hints, safe links and YouTube-link parsing (public/js/keys.js).
import { KEYS, keyName, nearestShift, capoHints, keyLabel, playKey, safeUrl, videoIdFrom, parseKey, itemShift, itemKey } from '../public/js/keys.js';
import { groupSetlists, nextSunday, localDate, archiveCutoff, archivable, parseKakao, toKakao, publicUntil } from '../public/js/setlists.js';

let fails = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); if (!ok) fails++; };
const K = n => KEYS.indexOf(n);

eq('B → A is −2', nearestShift(K('B'), K('A')), -2);
eq('A → B is +2', nearestShift(K('A'), K('B')), 2);
eq('G → D is −5 (not +7)', nearestShift(K('G'), K('D')), -5);
eq('G → C is +5', nearestShift(K('G'), K('C')), 5);
eq('C → F# is −6 (tie goes down)', nearestShift(K('C'), K('F#')), -6);
eq('every pair lands on the target', KEYS.every((_, a) => KEYS.every((__, b) => (((a + nearestShift(a, b)) % 12) + 12) % 12 === b)), true);
eq('key names wrap', [keyName(-1), keyName(14), keyName(4, true)], ['B', 'D', 'Em']);
eq('labels', [keyLabel(K('G'), false, 2), keyLabel(K('G'), false, 0), keyLabel(undefined, false, -2), playKey(K('E'), true, -2)], ['G → A', 'G', '−2', 'Dm']);
eq('capo for A major', capoHints(K('A'), false), ['No capo: A shapes', 'Capo 2: G shapes', 'Capo 5: E shapes']);
eq('capo for Ab major', capoHints(K('Ab'), false), ['Capo 1: G shapes', 'Capo 4: E shapes', 'Capo 6: D shapes']);
eq('capo for F#m', capoHints(K('F#'), true), ['Capo 2: Em shapes', 'Capo 4: Dm shapes']);

// Sheet-music links are shown as clickable links, so only http(s) may pass.
eq('Drive link allowed', safeUrl('https://drive.google.com/file/d/abc/view?usp=sharing'), 'https://drive.google.com/file/d/abc/view?usp=sharing');
eq('javascript: refused', safeUrl('javascript:alert(1)'), null);
eq('data: refused', safeUrl('data:text/html,<script>x</script>'), null);
eq('garbage refused', safeUrl('not a url'), null);

eq('youtu.be link', videoIdFrom('https://youtu.be/dQw4w9WgXcQ?si=x'), 'dQw4w9WgXcQ');
eq('watch link with playlist', videoIdFrom('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1'), 'dQw4w9WgXcQ');
eq('shorts', videoIdFrom('youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
eq('bare 11-char word is a search, not an id', videoIdFrom('hallelujahs'), null);
eq('other site', videoIdFrom('https://vimeo.com/123'), null);

// Setlist order: newest first, the nearest upcoming one marked, past and archived separate
const lists = [['a', '2026-12-13'], ['b', '2026-12-27'], ['c', '2026-12-20'], ['d', ''], ['e', '2026-08-30'], ['f', '2025-12-21', true]].map(([id, date, archived]) => ({ id, date, archived }));
const g = groupSetlists(lists, '2026-12-16');
eq('next up is the nearest upcoming date', g.next.id, 'c');
eq('active, past, archived', [g.active, g.past, g.archived].map(l => l.map(p => p.id).join('')), ['dbc', 'ae', 'f']);
eq('a setlist dated today is still next', groupSetlists(lists, '2026-12-20').next.id, 'c');
eq('coming Sunday, early morning local time', nextSunday(new Date(2026, 11, 16, 1, 0)), '2026-12-20');
eq('date is local, not UTC', localDate(new Date(2026, 11, 20, 0, 30)), '2026-12-20');
eq('3-month cut-off at a month end', archiveCutoff(new Date(2026, 4, 31)), '2026-02-28');
eq('only old, unarchived team setlists', archivable([...lists, { id: 't', date: '2026-01-01', trial: true }], '2026-09-16').map(p => p.id), ['e']);

eq('keys as written', ['Bb', 'F#m', 'C♯', 'Cb', 'H', ''].map(parseKey), [10, 6, 1, 11, null, null]);
eq('play in A, recording in B', itemShift({ p: 9 }, { o: 11 }), -2);
eq('key is known before the recording is analysed', [itemShift({ p: 9 }, null), itemKey({ p: 9 }, null)], [0, 'A']);
eq('a chosen shift wins', itemKey({ k: 2, p: 0 }, { o: 7 }), 'A');

// The team's real KakaoTalk format
const msg = `12/20 Advent 4 (Love)

1. Noel [A](*B)
https://tinyurl.com/Noel-YT

https://tinyurl.com/Noel-keys

2. Joy to the World / The Joy [C]
https://tinyurl.com/JttWtJ-YT

https://tinyurl.com/JttWtJ-keys

5. Hymns: Angels(Glory to God) [E](*A)
https://tinyurl.com/mru7pt8j

https://tinyurl.com/4cnwdh6y`;
const p = parseKakao(msg, new Date(2026, 11, 16));
eq('KakaoTalk: date and title', [p.date, p.t], ['2026-12-20', 'Advent 4 (Love)']);
eq('KakaoTalk: songs', p.songs.map(s => [s.t, s.key, s.star, s.links.length]), [['Noel', 'A', 'B', 2], ['Joy to the World / The Joy', 'C', undefined, 2], ['Hymns: Angels(Glory to God)', 'E', 'A', 2]].map(x => x));
eq('KakaoTalk: January list pasted in December is next year', parseKakao('1/3 New Year\n1. Song', new Date(2026, 11, 16)).date, '2027-01-03');
eq('ordinary text is not a setlist', parseKakao('goodness of god'), null);
const again = toKakao({ t: p.t, date: p.date, items: p.songs.map(s => ({ t: s.t, star: s.star, key: s.key, link: s.links[0], sheet: s.links[1] })) }, it => it.key);
eq('KakaoTalk: written back exactly as it came', again, msg.replace('5. Hymns', '3. Hymns'));
eq('public until midnight at the end of Sunday in Korea', publicUntil('2026-12-20').toISOString(), '2026-12-20T15:00:00.000Z');

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
