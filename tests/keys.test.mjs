// Key arithmetic, capo hints, safe links and YouTube-link parsing (public/js/keys.js).
import { KEYS, keyName, nearestShift, capoHints, keyLabel, playKey, safeUrl, videoIdFrom } from '../public/js/keys.js';

let fails = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); if (!ok) fails++; };
const K = n => KEYS.indexOf(n);
const plain = s => s.replace(/<\/?b>/g, '').replace(/&nbsp;/g, ' ');

eq('B → A is −2', nearestShift(K('B'), K('A')), -2);
eq('A → B is +2', nearestShift(K('A'), K('B')), 2);
eq('G → D is −5 (not +7)', nearestShift(K('G'), K('D')), -5);
eq('G → C is +5', nearestShift(K('G'), K('C')), 5);
eq('C → F# is −6 (tie goes down)', nearestShift(K('C'), K('F#')), -6);
eq('every pair lands on the target', KEYS.every((_, a) => KEYS.every((__, b) => (((a + nearestShift(a, b)) % 12) + 12) % 12 === b)), true);
eq('key names wrap', [keyName(-1), keyName(14), keyName(4, true)], ['B', 'D', 'Em']);
eq('labels', [keyLabel(K('G'), false, 2), keyLabel(K('G'), false, 0), keyLabel(undefined, false, -2), playKey(K('E'), true, -2)], ['G → A', 'G', '−2', 'Dm']);
eq('capo for A major', plain(capoHints(K('A'), false)), 'No capo, A shapes  ·  Capo 2, G shapes  ·  Capo 5, E shapes');
eq('capo for Ab major', plain(capoHints(K('Ab'), false)), 'Capo 1, G shapes  ·  Capo 4, E shapes  ·  Capo 6, D shapes');
eq('capo for F#m', plain(capoHints(K('F#'), true)), 'Capo 2, Em shapes  ·  Capo 4, Dm shapes');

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

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
