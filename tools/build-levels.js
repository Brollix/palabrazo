// Builds dict/levels.txt.gz: the words each bot level knows, by how many words a person knows.
// Usage: node tools/build-levels.js <es_full.txt>
// es_full.txt is the Spanish list of hermitdave/FrequencyWords (word counts from subtitles, CC BY-SA 4.0).
//
// A "word" here is a dictionary entry (comer), and knowing it means knowing all its forms (comimos,
// comételo). Entries are ranked by how often their forms show up in the subtitles; a level knows the
// first N. The forms the Hunspell rules do not make (voseo, attached pronouns, diminutives) go with
// the entry they come from.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { names, dir, norm, parseAff, expand } = require('./build-dict.js');

const LEVELS = [3000, 8000, 20000]; // see game.js BOT_LEVELS
const DICT = path.join(__dirname, '..', 'dict');
const OUT = path.join(DICT, 'levels.txt.gz');
const WORDS = new Set(zlib.gunzipSync(fs.readFileSync(path.join(DICT, 'words.txt.gz'))).toString('utf8').split('\n'));

const src = process.argv[2];
if (!src) { console.error('usage: node tools/build-levels.js <es_full.txt>'); process.exit(1); }

// how many times each form shows up, without accents, like the tiles
const count = new Map();
for (const line of fs.readFileSync(src, 'utf8').split('\n')) {
  const [w, n] = line.trim().split(' ');
  if (!w || !n) continue;
  const k = norm(w);
  if (WORDS.has(k)) count.set(k, (count.get(k) || 0) + +n);
}

// entry -> its forms, and form -> its entries
const formsOf = new Map(), entriesOf = new Map();
const link = (entry, form) => {
  if (!WORDS.has(form)) return;
  if (!formsOf.has(entry)) formsOf.set(entry, new Set());
  formsOf.get(entry).add(form);
  if (!entriesOf.has(form)) entriesOf.set(form, new Set());
  entriesOf.get(form).add(entry);
};
for (const name of names) {
  const rules = parseAff(fs.readFileSync(path.join(dir, name + '.aff'), 'utf8'));
  for (const line of fs.readFileSync(path.join(dir, name + '.dic'), 'utf8').split(/\r?\n/).slice(1)) {
    const [w, flags = ''] = line.trim().split(/\s+/)[0].split('/');
    if (!w || !/^[a-záéíóúüñ]+$/.test(w)) continue;
    const entry = norm(w);
    expand(w, flags, rules, (f) => link(entry, norm(f)));
  }
}

// The forms left over come from an entry: strip what was added until a known form shows up.
const PRON = ['MELO', 'MELA', 'MELOS', 'MELAS', 'TELO', 'TELA', 'TELOS', 'TELAS', 'SELO', 'SELA', 'SELOS', 'SELAS',
  'NOSLO', 'NOSLA', 'NOSLOS', 'NOSLAS', 'ME', 'TE', 'SE', 'NOS', 'LO', 'LA', 'LOS', 'LAS', 'LE', 'LES'];
function parent(w) {
  for (const e of PRON) if (w.endsWith(e) && entriesOf.has(w.slice(0, -e.length))) return w.slice(0, -e.length);
  for (const e of PRON) if (w.endsWith(e) && entriesOf.has(w.slice(0, -e.length) + 'S')) return w.slice(0, -e.length) + 'S'; // llevémoslo
  if (entriesOf.has(w + 'R')) return w + 'R'; // jugá -> jugar
  if (/S$/.test(w) && entriesOf.has(w.slice(0, -1) + 'R')) return w.slice(0, -1) + 'R'; // jugás -> jugar
  const d = w.match(/^(.+)IT([OA])S?$/); // casita -> casa
  if (d) for (const st of [d[1], d[1].replace(/QU$/, 'C').replace(/GU$/, 'G').replace(/C$/, 'Z')]) if (entriesOf.has(st + d[2])) return st + d[2];
  return null;
}
let own = 0;
for (const w of WORDS) {
  if (!w || entriesOf.has(w)) continue;
  const p = parent(w);
  if (p) for (const e of entriesOf.get(p)) link(e, w);
  else { link(w, w); own++; } // add.txt words and the rest: an entry of their own
}

// rank the entries by how much their forms are used
const score = [];
for (const [entry, forms] of formsOf) {
  let n = 0;
  for (const f of forms) n += count.get(f) || 0;
  if (n > 0) score.push([entry, n]);
}
score.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));

// each form goes in the first level that knows one of its entries
const level = new Map();
LEVELS.forEach((n, i) => {
  for (const [entry] of score.slice(0, n)) for (const f of formsOf.get(entry)) if (!level.has(f)) level.set(f, i);
});
const parts = LEVELS.map((n, i) => `# ${n}\n` + [...level].filter(([, l]) => l === i).map(([f]) => f).sort().join('\n'));
fs.writeFileSync(OUT, zlib.gzipSync(parts.join('\n'), { level: 9 }));

console.log('entries with uses', score.length, '· own entries', own);
LEVELS.forEach((n, i) => console.log(`${n} words -> ${[...level.values()].filter((l) => l <= i).length} forms · last ones: ${score.slice(n - 5, n).map((x) => x[0]).join(' ')}`));
console.log('file bytes', fs.statSync(OUT).size);
