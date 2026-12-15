// Key arithmetic used by the "Play in" picker and the capo hints (functions copied out of
// public/js/app.js by name, so the test follows the real code).
import fs from 'node:fs';

const code = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const grab = name => {
  const m = code.match(new RegExp(`^(const ${name} = .*|function ${name}\\(.*)$`, 'm'));
  if (!m) throw new Error('not found: ' + name);
  if (m[0].startsWith('const')) return m[0];
  const start = m.index, end = code.indexOf('\n}\n', start);
  return code.slice(start, end + 3);
};
const KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const f = new Function('KEYS', `${grab('keyName')}\n${grab('nearestShift')}\n${grab('capoHints')}\nreturn { keyName, nearestShift, capoHints };`)(KEYS);

let fails = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); if (!ok) fails++; };
const K = n => KEYS.indexOf(n);

eq('B → A is −2', f.nearestShift(K('B'), K('A')), -2);
eq('A → B is +2', f.nearestShift(K('A'), K('B')), 2);
eq('G → D is −5 (not +7)', f.nearestShift(K('G'), K('D')), -5);
eq('G → C is +5', f.nearestShift(K('G'), K('C')), 5);
eq('C → F# is −6 (tie goes down)', f.nearestShift(K('C'), K('F#')), -6);
eq('Ab → Ab is 0', f.nearestShift(K('Ab'), K('Ab')), 0);
eq('every pair lands on the target', KEYS.every((_, a) => KEYS.every((__, b) => (((a + f.nearestShift(a, b)) % 12) + 12) % 12 === b)), true);
eq('key names wrap', [f.keyName(-1), f.keyName(14), f.keyName(4, true)], ['B', 'D', 'Em']);
eq('capo for A major', f.capoHints(K('A'), false).replace(/<\/?b>/g, ''), 'No capo, A shapes &nbsp;·&nbsp; Capo 2, G shapes &nbsp;·&nbsp; Capo 5, E shapes');
eq('capo for Ab major', f.capoHints(K('Ab'), false).replace(/<\/?b>/g, ''), 'Capo 1, G shapes &nbsp;·&nbsp; Capo 4, E shapes &nbsp;·&nbsp; Capo 6, D shapes');
eq('capo for F#m', f.capoHints(K('F#'), true).replace(/<\/?b>/g, ''), 'Capo 2, Em shapes &nbsp;·&nbsp; Capo 4, Dm shapes');

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
