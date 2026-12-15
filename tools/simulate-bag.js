// Plays games between bots to measure how many tiles it takes to reach a target score.
// The constants in bagTiles (public/game.js) come from here.   Usage: node tools/simulate-bag.js [games]
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const G = require('../public/game.js');

const GAMES = +process.argv[2] || 100;
const WORDS = zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'dict', 'words.txt.gz'))).toString('utf8').split('\n').filter((w) => w.length > 1);
const VALID = new Set(WORDS);

// How well a bot plays: longest word it knows, share of the dictionary it knows, squares it
// looks at and moves it compares before choosing the best one.
const LEVELS = {
  beginner: { len: 5, know: 0.3, spots: 3, compare: 3 },
  casual: { len: 6, know: 0.5, spots: 6, compare: 8 },
  strong: { len: 8, know: 1, spots: 15, compare: 60 },
};

const hash = (w) => { let h = 2166136261; for (const ch of w) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return ((h >>> 0) % 1000) / 1000; };
for (const lv of Object.values(LEVELS)) {
  lv.trie = {};
  for (const w of WORDS) {
    if (w.length > lv.len || (w.length > 2 && hash(w) >= lv.know)) continue;
    let n = lv.trie;
    for (const ch of w) n = n[ch] || (n[ch] = {});
    n.end = true;
  }
}

const rnd = (n) => Math.floor(Math.random() * n);
function sample(list, n) {
  const a = [...list];
  for (let i = 0; i < Math.min(n, a.length); i++) { const j = i + rnd(a.length - i); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}

// Every placement through the square (r, c) along one direction.
function movesAt(board, rack, r, c, dr, dc, lv) {
  const out = [];
  const left = {};
  for (const l of rack) left[l] = (left[l] || 0) + 1;
  for (let back = 0; back < lv.len; back++) {
    const r0 = r - dr * back, c0 = c - dc * back;
    if (G.cellAt(board, r0 - dr, c0 - dc)) continue;
    const placed = [];
    const walk = (node, i) => {
      const y = r0 + dr * i, x = c0 + dc * i;
      const on = G.cellAt(board, y, x);
      if (node.end && !on && i > back && placed.length) out.push(placed.slice());
      if (on) { if (node[on.l]) walk(node[on.l], i + 1); return; }
      for (const l in node) {
        if (l === 'end') continue;
        for (const use of [l, '?']) {
          if (!left[use]) continue;
          left[use]--;
          placed.push({ r: y, c: x, l, b: use === '?' });
          walk(node[l], i + 1);
          placed.pop();
          left[use]++;
          break; // a blank only when the letter is missing
        }
      }
    };
    walk(lv.trie, 0);
  }
  return out;
}

function choose(board, rack, lv, opts) {
  let spots = [[0, 0]];
  if (!G.isEmptyBoard(board)) {
    const free = new Set();
    for (const k in board) {
      const [r, c] = k.split(',').map(Number);
      for (const [a, b] of [[r + 1, c], [r - 1, c], [r, c + 1], [r, c - 1]]) if (!G.cellAt(board, a, b)) free.add(G.key(a, b));
    }
    spots = sample(free, lv.spots).map((k) => k.split(',').map(Number));
  }
  const all = spots.flatMap(([r, c]) => [...movesAt(board, rack, r, c, 0, 1, lv), ...movesAt(board, rack, r, c, 1, 0, lv)]);
  let best = null, seen = 0;
  for (const tiles of sample(all, 1500)) {
    const ev = G.evaluateMove(board, tiles, opts);
    if (!ev.ok || ev.words.some((w) => !VALID.has(w.word))) continue;
    if (!best || ev.score > best.score) best = { tiles, score: ev.score };
    if (++seen >= lv.compare) break;
  }
  return best;
}

// One game with an endless bag. Returns the tiles drawn when somebody reaches each target.
function playGame(level, players, config, targets) {
  const lv = LEVELS[level], opts = G.moveOpts(config);
  const pool = [];
  for (const l in G.TILES) for (let i = 0; i < (l === '?' ? config.blanks : G.TILES[l][0]); i++) pool.push(l);
  let bag = [], drawn = 0, turns = 0;
  const draw = () => { if (!bag.length) bag = sample(pool, pool.length); drawn++; return bag.pop(); };
  const ps = Array.from({ length: players }, () => ({ score: 0, rack: Array.from({ length: config.rack }, draw) }));
  const board = {}, need = {};
  let next = 0;
  for (let p = 0; next < targets.length; p = (p + 1) % players) {
    const pl = ps[p];
    turns++;
    const mv = choose(board, pl.rack, lv, opts);
    if (!mv) { const back = pl.rack; pl.rack = back.map(() => pool[rnd(pool.length)]); continue; }
    for (const t of mv.tiles) { board[G.key(t.r, t.c)] = { l: t.l, b: t.b }; pl.rack.splice(pl.rack.indexOf(t.b ? '?' : t.l), 1); }
    pl.score += mv.score;
    while (next < targets.length && pl.score >= targets[next]) need[targets[next++]] = { drawn, turns: Math.ceil(turns / players) };
    while (pl.rack.length < config.rack) pl.rack.push(draw());
  }
  return need;
}

const pct = (a, q) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))];
const targets = G.OPTIONS.target;
function report(title, level, players, patch) {
  const config = { ...G.DEFAULTS, ...patch };
  const runs = Array.from({ length: GAMES }, () => playGame(level, players, config, targets));
  for (const t of targets) {
    const d = runs.map((r) => r[t].drawn);
    const bag = G.bagSize({ ...config, target: t }, players);
    console.log([title, level, players + 'p', t + 'pts', 'median ' + pct(d, 0.5), 'p95 ' + pct(d, 0.95), 'rounds ' + pct(runs.map((r) => r[t].turns), 0.5),
      'bag ' + bag, 'enough ' + Math.round((d.filter((x) => x <= bag).length / d.length) * 100) + '%'].join('\t'));
  }
}
for (const level of Object.keys(LEVELS)) for (const n of [2, 4, 6, 10]) report('default', level, n, {});
for (const n of [2, 6]) {
  for (const rack of [5, 9]) report('rack ' + rack, 'casual', n, { rack });
  for (const level of ['beginner', 'casual']) report('no extras', level, n, { premiums: false, bingo: 0 });
  report('rack 5, no extras', 'casual', n, { rack: 5, premiums: false, bingo: 0 });
}
