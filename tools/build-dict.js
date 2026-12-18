// Builds dict/words.txt.gz: the Hunspell dictionaries in dict/source (.dic + .aff)
// + dict/add.txt - dict/remove.txt.   Usage: node tools/build-dict.js
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DICT = path.join(__dirname, '..', 'dict');
const dir = path.join(DICT, 'source');
const names = ['es', 'es-AR'];
const OUT = path.join(DICT, 'words.txt.gz');

// Tiles have no accents or diaeresis; Ñ is a letter of its own.
const norm = (w) => w.toUpperCase().replace(/Ñ/g, '\u0001').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0001/g, 'Ñ');

function parseAff(text) {
  const rules = new Map(); // flag -> { type, cross, list: [{ strip, add, cont, cond }] }
  for (const line of text.split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    if (p[0] !== 'SFX' && p[0] !== 'PFX') continue;
    const [type, flag] = p;
    if (!rules.has(flag)) { rules.set(flag, { type, cross: p[2] === 'Y', list: [] }); continue; }
    const [add, cont] = p[3].split('/');
    const cond = p[4] && p[4] !== '.' ? new RegExp(type === 'SFX' ? `(?:${p[4]})$` : `^(?:${p[4]})`, 'u') : null;
    rules.get(flag).list.push({ strip: p[2] === '0' ? '' : p[2], add: add === '0' ? '' : add, cont: cont || '', cond });
  }
  return rules;
}

function expand(word, flags, rules, emit) {
  const apply = (w, r, type) => {
    if (r.cond && !r.cond.test(w)) return null;
    if (type === 'SFX') return w.endsWith(r.strip) ? w.slice(0, w.length - r.strip.length) + r.add : null;
    return w.startsWith(r.strip) ? r.add + w.slice(r.strip.length) : null;
  };
  // Hunspell allows up to two suffixes in a row and one prefix.
  const forms = [[word, true]];
  const suffix = (w, fl, depth, cross) => {
    for (const f of fl) {
      const R = rules.get(f);
      if (!R || R.type !== 'SFX') continue;
      for (const r of R.list) {
        const x = apply(w, r, 'SFX');
        if (x === null) continue;
        forms.push([x, cross && R.cross]);
        if (r.cont && depth < 2) suffix(x, [...r.cont], depth + 1, cross && R.cross);
      }
    }
  };
  suffix(word, [...flags], 1, true);
  for (const [w] of forms) emit(w);
  for (const f of flags) {
    const R = rules.get(f);
    if (!R || R.type !== 'PFX') continue;
    for (const [w, cross] of forms) {
      if (w !== word && !(cross && R.cross)) continue;
      for (const r of R.list) { const x = apply(w, r, 'PFX'); if (x !== null) emit(x); }
    }
  }
}

// tools/build-levels.js uses these too.
module.exports = { names, dir, norm, parseAff, expand };
if (require.main !== module) return;

const words = new Set();
const verbs = new Set(); // infinitives, already normalized
const maybe = new Set(); // end in -ar/-er/-ir but have no conjugation in the .dic (irregular verbs, or nouns)
const nouns = new Set(); // nouns and adjectives ending in -o / -a
const add = (x) => {
  const n = norm(x);
  if (n.length >= 2 && /^[A-ZÑ]+$/.test(n) && /[AEIOUY]/.test(n)) words.add(n);
};
const rulesOf = {}, flagsOf = {};
for (const name of names) {
  const rules = (rulesOf[name] = parseAff(fs.readFileSync(path.join(dir, name + '.aff'), 'utf8')));
  flagsOf[name] = {};
  const lines = fs.readFileSync(path.join(dir, name + '.dic'), 'utf8').split(/\r?\n/).slice(1);
  for (const line of lines) {
    const [w, flags = ''] = line.trim().split(/\s+/)[0].split('/');
    // Leave out proper nouns and acronyms (uppercase), abbreviations and words with a hyphen or dot.
    if (!w || !/^[a-záéíóúüñ]+$/.test(w)) continue;
    flagsOf[name][w] = (flagsOf[name][w] || '') + flags;
    if (/([aei]r|ír)$/.test(w)) (/[RE]/.test(flags) ? verbs : maybe).add(norm(w));
    if (/[bcdfghjklmnñpqrstvwxyz][oa]$/.test(w) && /[SG]/.test(flags) && w.length >= 4) nouns.add(norm(w));
    expand(w, flags, rules, add);
  }
  console.log(name, 'running total', words.size);
}
// It is a verb if the dictionary accepts it with a pronoun attached (ponerlo, caerse).
for (const v of maybe) if (words.has(v + 'LO') || words.has(v + 'SE')) verbs.add(v);

// ---- our own additions
const lines = (f) => fs.readFileSync(path.join(DICT, f), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l[0] !== '#');
const MODEL = { car: 'sacar', gar: 'pagar', zar: 'utilizar', ar: 'llevar', er: 'comer', ir: 'subir' };
for (const line of lines('add.txt')) {
  const [w, kind] = line.split(/\s+/);
  add(w);
  if (kind === 's') add(w + 's');
  else if (kind === 'es') add(w + 'es');
  else if (kind === 'f') {
    const stem = /[oe]$/.test(w) ? w.slice(0, -1) : w;
    for (const x of [w + (stem === w ? 'es' : 's'), stem + 'a', stem + 'as']) add(x);
  } else if (kind === 'v') {
    const model = MODEL[w.slice(-3)] || MODEL[w.slice(-2)];
    for (const name of names) {
      // suffixes only: the prefixes of the model verb (re-, des-…) do not apply
      const R = rulesOf[name];
      expand(w, [...(flagsOf[name][model] || '')].filter((f) => R.has(f) && R.get(f).type === 'SFX').join(''), R, add);
    }
    verbs.add(norm(w));
  } else if (kind) throw new Error('add.txt: cannot parse "' + line + '"');
}

// ---- voseo and attached pronouns that the base dictionary does not fully cover
const ONE = ['ME', 'TE', 'SE', 'NOS', 'LO', 'LA', 'LOS', 'LAS', 'LE', 'LES'];
const TWO = [];
for (const a of ['ME', 'TE', 'SE', 'NOS']) for (const b of ['LO', 'LA', 'LOS', 'LAS']) TWO.push(a + b);
const soft = (st) => st.replace(/C$/, 'QU').replace(/G$/, 'GU').replace(/Z$/, 'C'); // sacar -> saque
const hard = (st) => st.replace(/GU$/, 'G').replace(/QU$/, 'C').replace(/G$/, 'J').replace(/C$/, 'Z'); // coger -> coja
const base = new Set(words);
const nosotros = new Set('HAGAMOS DIGAMOS PONGAMOS TRAIGAMOS VEAMOS OIGAMOS DEMOS PIDAMOS SIGAMOS'.split(' '));
for (const v of verbs) {
  const st = v.slice(0, -2), t = v.slice(-2, -1);
  if (v !== 'IR' && v !== 'SER' && v !== 'HABER') { add(v.slice(0, -1)); add(v.slice(0, -1) + 'S'); } // jugá, jugás
  if (!base.has(v + 'LO')) continue; // no direct object: keep whatever the dictionary has
  const ger = [st + 'ANDO', st + 'IENDO', st + 'YENDO'].find((x) => base.has(x) && (t === 'A') === x.endsWith('ANDO'));
  for (const b of [v, ger, v.slice(0, -1)]) if (b) for (const e of [...ONE, ...TWO]) add(b + e);
  const sub = t === 'A' ? soft(st) + 'EMOS' : hard(st) + 'AMOS';
  if (base.has(sub)) nosotros.add(sub);
}
for (const s of nosotros) { // llevémoslo, sentémonos, digámoselo
  for (const e of ['LO', 'LA', 'LOS', 'LAS', 'LE', 'LES']) add(s + e);
  const c = s.slice(0, -1);
  for (const b of ['LO', 'LA', 'LOS', 'LAS']) { add(c + 'SE' + b); add(c + 'NOS' + b); }
  add(c + 'NOS');
}
add('VAMONOS');
// Stem-changing imperatives (muestra, cuenten): if they take one pronoun, they take two.
const KNOWN = ['ME', 'LO', 'LA', 'LOS', 'LAS', 'LE', 'LES'];
for (const w of base) {
  if (w.length < 3 || !/[AEN]$/.test(w) || /(R|NDO)(ME|TE|SE|LE)$/.test(w)) continue;
  const n = KNOWN.filter((e) => base.has(w + e)).length;
  const accepts = (base.has(w + 'LO') && base.has(w + 'LA')) || (base.has(w + 'ME') && base.has(w + 'LE') && base.has(w + 'LES'));
  if (accepts && n >= (w.length > 4 ? 3 : 7)) for (const e of TWO) add(w + e);
}

// ---- regular diminutives of words ending in -o / -a
for (const n of nouns) {
  const g = n.slice(-1), st = soft(n.slice(0, -1));
  if (/(IT|ISIM|AD|ID)$/.test(st)) continue;
  add(st + 'IT' + g); add(st + 'IT' + g + 'S');
}

for (const l of lines('remove.txt')) for (const w of l.split(/\s+/)) { words.delete(norm(w)); words.delete(norm(w) + 'S'); }

const sorted = [...words].sort();
fs.writeFileSync(OUT, zlib.gzipSync(sorted.join('\n'), { level: 9 }));
console.log('words', sorted.length, 'file bytes', fs.statSync(OUT).size);
