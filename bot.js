// Move finder for the bots. Walks every row and column near the tiles, letter by letter, and only follows
// letters that still lead to a word of the dictionary.
const G = require('./public/game.js');

// The word list sorted, to ask whether any word starts with a prefix. Built once per list (one per level).
const sortedOf = new WeakMap();
function prefixes(words) {
  if (!sortedOf.has(words)) sortedOf.set(words, [...words].sort());
  const sorted = sortedOf.get(words);
  const seen = new Map();
  return (p) => {
    let v = seen.get(p);
    if (v !== undefined) return v;
    let lo = 0, hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < p) lo = mid + 1; else hi = mid; }
    v = lo < sorted.length && sorted[lo].startsWith(p);
    seen.set(p, v);
    return v;
  };
}

// Every move the rack can make on this board, as { tiles, score, words }.
// rocks: keys of the squares nobody can play on. ms: time budget, the moves found so far are kept.
function findMoves(board, rack, cfg, words, rocks = [], ms = 1500) {
  const until = Date.now() + ms;
  const has = prefixes(words);
  const opts = { ...G.moveOpts(cfg), rocks };
  const blocked = new Set(rocks);
  const counts = {};
  for (const l of rack) counts[l] = (counts[l] || 0) + 1;
  const b = G.bounds(board);
  const n = rack.length;
  const out = new Map();
  let steps = 0, late = false;

  // Letters that fit an empty square given the word they would make across the line (null: no word across).
  const crossCache = new Map();
  function crossAt(r, c, dr, dc) {
    const k = r + ',' + c + ',' + dr;
    if (crossCache.has(k)) return crossCache.get(k);
    let before = '', after = '', y = r - dr, x = c - dc;
    while (G.cellAt(board, y, x)) { before = G.cellAt(board, y, x).l + before; y -= dr; x -= dc; }
    y = r + dr; x = c + dc;
    while (G.cellAt(board, y, x)) { after += G.cellAt(board, y, x).l; y += dr; x += dc; }
    const set = before || after ? new Set(G.LETTERS.filter((l) => words.has(before + l + after))) : null;
    crossCache.set(k, set);
    return set;
  }

  function record(tiles) {
    const ev = G.evaluateMove(board, tiles, opts);
    if (!ev.ok || !ev.words.every((w) => words.has(w.word))) return;
    const key = tiles.map((t) => `${t.r},${t.c},${t.l},${t.b ? 1 : 0}`).sort().join(';');
    if (!out.has(key)) out.set(key, { tiles: tiles.map((t) => ({ ...t })), score: ev.score, words: ev.words.map((w) => w.word) });
  }

  // Along the line (dr, dc): from square (r, c), with the letters so far and the tiles put so far.
  function walk(r, c, dr, dc, prefix, tiles, touched) {
    if (late || (++steps % 2000 === 0 && Date.now() > until)) { late = true; return; }
    if (!G.inLimit(r, c)) return;
    const here = G.cellAt(board, r, c);
    const step = (l, tile, touch) => {
      const p = prefix + l;
      if (!has(p)) return;
      if (tile) tiles.push(tile);
      const t = touched || touch;
      if (tiles.length && (t || !b) && p.length > 1 && !G.cellAt(board, r + dr, c + dc) && words.has(p)) record(tiles);
      walk(r + dr, c + dc, dr, dc, p, tiles, t);
      if (tile) tiles.pop();
    };
    if (here) return step(here.l, null, true);
    if (tiles.length >= n || blocked.has(G.key(r, c))) return;
    const across = crossAt(r, c, dc, dr);
    const fits = (l) => !across || across.has(l);
    for (const l in counts) {
      if (!counts[l] || l === '?' || !fits(l)) continue;
      counts[l]--;
      step(l, { r, c, l, b: false }, !!across);
      counts[l]++;
    }
    if (counts['?']) {
      counts['?']--;
      for (const l of G.LETTERS) if (fits(l)) step(l, { r, c, l, b: true }, !!across);
      counts['?']++;
    }
  }

  if (!b) {
    // first move: along the middle row, through the star
    for (let c = 1 - n; c <= 0; c++) walk(0, c, 0, 1, '', [], false);
  } else {
    for (const [dr, dc] of [[0, 1], [1, 0]]) {
      const [a0, a1, l0, l1] = dr ? [b.c0, b.c1, b.r0, b.r1] : [b.r0, b.r1, b.c0, b.c1];
      for (let a = a0 - 1; a <= a1 + 1; a++) {
        for (let s = l0 - n; s <= l1 + 1; s++) {
          const [r, c] = dr ? [s, a] : [a, s];
          if (!G.cellAt(board, r - dr, c - dc)) walk(r, c, dr, dc, '', [], false);
        }
      }
    }
  }
  return [...out.values()];
}

// The bot does not always play its best: it aims at a share of the best score, so it can be beaten.
// Blanks are kept for when they are worth it.
// Bots are there to fill the table, not to win: each turn they use the letter squares (L×2, L×3) only
// half of the time and the word squares (P×2, P×3) only a quarter of the time.
const LETTER_SQ = ['DL', 'TL'], WORD_SQ = ['DP', 'TP'];
const lands = (m, kinds) => m.tiles.some((t) => kinds.includes(G.premium(t.r, t.c)));
function chooseMove(moves, random = Math.random) {
  if (!moves.length) return null;
  const letters = random() < 0.5, words = random() < 0.25;
  const plain = moves.filter((m) => (letters || !lands(m, LETTER_SQ)) && (words || !lands(m, WORD_SQ)));
  if (plain.length) moves = plain;
  const worth = (m) => m.score - 6 * m.tiles.filter((t) => t.b).length;
  const best = Math.max(...moves.map(worth));
  const aim = best * (0.35 + 0.45 * random());
  let pick = null;
  for (const m of moves) if (!pick || Math.abs(worth(m) - aim) < Math.abs(worth(pick) - aim)) pick = m;
  return worth(pick) > 0 ? pick : null;
}

module.exports = { findMoves, chooseMove };
