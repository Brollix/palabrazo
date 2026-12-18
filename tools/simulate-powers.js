// Plays bot games on a real server with the "Poderes" option on, to tune prices, levels and ⚡ squares.
// The numbers in POWERS, LEVELS and the ⚡ squares (public/game.js) come from here.
// Usage: node tools/simulate-powers.js [games per size]
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const G = require('../public/game.js');
const { startServer } = require('../test/helpers.js');

const GAMES = +process.argv[2] || 30;
const WORDS = zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'dict', 'words.txt.gz'))).toString('utf8').split('\n').filter((w) => w.length > 1);
const VALID = new Set(WORDS);

// A casual player: words up to 6 letters, knows half the dictionary, looks at a few squares.
const LV = { len: 6, know: 0.5, spots: 6, compare: 8, trie: {} };
const hash = (w) => { let h = 2166136261; for (const ch of w) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return ((h >>> 0) % 1000) / 1000; };
for (const w of WORDS) {
  if (w.length > LV.len || (w.length > 2 && hash(w) >= LV.know)) continue;
  let n = LV.trie;
  for (const ch of w) n = n[ch] || (n[ch] = {});
  n.end = true;
}
const rnd = (n) => Math.floor(Math.random() * n);
function sample(list, n) {
  const a = [...list];
  for (let i = 0; i < Math.min(n, a.length); i++) { const j = i + rnd(a.length - i); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}
function movesAt(board, rack, r, c, dr, dc) {
  const out = [];
  const left = {};
  for (const l of rack) left[l] = (left[l] || 0) + 1;
  for (let back = 0; back < LV.len; back++) {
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
          break;
        }
      }
    };
    walk(LV.trie, 0);
  }
  return out;
}
const freeNext = (board) => {
  const free = new Set();
  for (const k in board) {
    const [r, c] = k.split(',').map(Number);
    for (const [a, b] of [[r + 1, c], [r - 1, c], [r, c + 1], [r, c - 1]]) if (!G.cellAt(board, a, b)) free.add(G.key(a, b));
  }
  return [...free].map((k) => k.split(',').map(Number));
};
function choose(board, rack, opts) {
  const spots = G.isEmptyBoard(board) ? [[0, 0]] : sample(freeNext(board), LV.spots);
  const all = spots.flatMap(([r, c]) => [...movesAt(board, rack, r, c, 0, 1), ...movesAt(board, rack, r, c, 1, 0)]);
  let best = null, seen = 0;
  for (const tiles of sample(all, 1500)) {
    const ev = G.evaluateMove(board, tiles, opts);
    if (!ev.ok || ev.words.some((w) => !VALID.has(w.word))) continue;
    if (!best || ev.score > best.score) best = { tiles, score: ev.score };
    if (++seen >= LV.compare) break;
  }
  return best;
}

// What each kind of player buys first. 'saver' never buys: it only uses the powers it finds on ⚡.
const PREFS = {
  saver: [],
  attacker: ['freeze', 'tax', 'steal', 'rock'],
  builder: ['double', 'blank', 'pick'],
  mixed: ['freeze', 'double', 'tax', 'blank', 'steal', 'pick', 'rock'],
};
const HARD = 'QXZJÑWKYHFV';
const worst = (rack) => [...rack].filter((l) => l !== '?').sort((a, b) => (G.VALUES[b] - G.VALUES[a]) || (HARD.indexOf(b) - HARD.indexOf(a)))[0];

// The body for a power, or null if it makes no sense right now.
function aim(id, g, i, mv) {
  const rivals = g.players.map((pl, k) => ({ ...pl, k })).filter((pl) => pl.k !== i && !pl.fx.safe);
  const leader = rivals.sort((a, b) => b.score - a.score)[0];
  if (id === 'pick') return g.bag ? {} : null;
  if (id === 'steal') return leader && leader.tiles && worst(g.rack) ? { target: leader.k, give: worst(g.rack) } : null;
  if (id === 'blank') return worst(g.rack) && G.VALUES[worst(g.rack)] >= 3 ? { tile: worst(g.rack) } : null;
  if (id === 'rock') {
    const rocks = g.powers.rocks.map(([r, c]) => G.key(r, c));
    const hot = freeNext(g.board).filter(([r, c]) => ['DP', 'TP', 'TL'].includes(G.premium(r, c)) && !rocks.includes(G.key(r, c)));
    return hot.length ? { cell: hot[rnd(hot.length)] } : null;
  }
  if (id === 'tax' || id === 'freeze') return leader ? { target: leader.k } : null;
  if (id === 'double') return mv && mv.score >= 12 ? {} : null;
  return null;
}

async function turn(room, i, kind, st) {
  let g = await room.get(i);
  g.powers = g.powers || { rocks: [], held: [] };
  const opts = () => ({ ...G.moveOpts(g.config), rocks: g.powers.rocks.map(([r, c]) => G.key(r, c)) });
  let mv = choose(g.board, g.rack, opts());
  const me = g.players[i];
  // a power found on ⚡ first, otherwise the first one this player likes, can pay and makes sense now
  const tries = [...g.powers.held.map((id) => ({ id, held: true })), ...PREFS[kind].map((id) => ({ id, held: false }))];
  for (const t of tries) {
    const pw = G.POWERS[t.id];
    if (!t.held && (me.lv < pw.level || me.mana < pw.cost)) continue;
    const body = aim(t.id, g, i, mv);
    if (!body) continue;
    const r = await room.act(i, 'power', { id: t.id, held: t.held, ...body });
    if (r.error) throw new Error(t.id + ': ' + r.error);
    g = r;
    g.powers = g.powers || { rocks: [], held: [] };
    st.used[t.held ? 'held' : 'shop']++;
    st.by[t.id] = (st.by[t.id] || 0) + 1;
    st.kinds[kind].used++;
    if (t.id === 'pick') {
      const offer = g.powers.offer;
      const take = offer.findIndex((l) => G.VALUES[l] <= 1 || l === '?');
      g = await room.act(i, 'pick', take >= 0 ? { take, give: worst(g.rack) } : {});
    }
    if (t.id !== 'double') mv = choose(g.board, g.rack, opts());
    break;
  }
  if (g.status !== 'playing' || g.turn !== i) return g;
  if (mv) {
    const r = await room.act(i, 'play', { tiles: mv.tiles });
    if (r.error) throw new Error('play: ' + r.error);
    return r;
  }
  if (g.bag >= g.config.rack) return room.act(i, 'exchange', { letters: g.rack });
  return room.act(i, 'pass');
}

const pct = (a, q) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))];
const avg = (a) => (a.reduce((s, x) => s + x, 0) / Math.max(1, a.length));

async function series(srv, n, powers) {
  const kinds = Object.keys(PREFS);
  const st = { used: { held: 0, shop: 0 }, by: {}, kinds: Object.fromEntries(kinds.map((k) => [k, { seats: 0, wins: 0, used: 0, score: 0 }])) };
  const rounds = [], turns = [], lv2 = [], lv3 = [], finalLv = [], bolts = [], frozen = [], tops = [];
  for (let gNo = 0; gNo < GAMES; gNo++) {
    const room = await srv.game(n, { powers, turnTime: 0 });
    const seat = Array.from({ length: n }, () => kinds[rnd(kinds.length)]);
    let g = await room.get(0), count = 0;
    const reached = {};
    while (g.status === 'playing' && count < 400) {
      const i = g.turn;
      g = await turn(room, i, powers ? seat[i] : 'saver', st);
      count++;
      if (powers) g.players.forEach((pl, k) => {
        for (const lv of [2, 3]) if (pl.lv >= lv && !reached[k + ':' + lv]) { reached[k + ':' + lv] = 1; (lv === 2 ? lv2 : lv3).push(g.round); }
      });
    }
    const log = g.log.map((e) => e.text).join('\n');
    bolts.push((log.match(/pisó un rayo/g) || []).length);
    frozen.push((log.match(/está congelado/g) || []).length);
    rounds.push(g.round);
    turns.push(count / n);
    tops.push(Math.max(...g.players.map((p) => p.score)));
    if (powers) g.players.forEach((pl) => finalLv.push(pl.lv));
    seat.forEach((k, i) => {
      st.kinds[k].seats++;
      st.kinds[k].score += g.players[i].score;
      if (g.winners.includes(i)) st.kinds[k].wins += 1 / g.winners.length;
    });
  }
  const turnsAll = avg(turns) * n * GAMES;
  console.log(`\n== ${n} players, powers ${powers ? 'on' : 'off'} (${GAMES} games)`);
  console.log(`rounds median ${pct(rounds, 0.5)}  p90 ${pct(rounds, 0.9)}   winning score median ${pct(tops, 0.5)}`);
  if (!powers) return;
  const used = st.used.held + st.used.shop;
  console.log(`powers used ${used} (shop ${st.used.shop}, ⚡ ${st.used.held}) = one every ${(turnsAll / used).toFixed(1)} turns per player`);
  console.log(`⚡ found per game ${avg(bolts).toFixed(1)}   frozen turns per game ${avg(frozen).toFixed(1)}`);
  console.log(`level 2 reached in round ${pct(lv2, 0.5) || '-'} (${lv2.length}/${n * GAMES} players), level 3 in round ${pct(lv3, 0.5) || '-'} (${lv3.length}/${n * GAMES})`);
  console.log('by power', JSON.stringify(st.by));
  for (const k of kinds) {
    const x = st.kinds[k];
    if (!x.seats) continue;
    console.log(`  ${k.padEnd(9)} win ${(100 * x.wins / x.seats).toFixed(0).padStart(3)}%  avg score ${(x.score / x.seats).toFixed(0)}  powers per game ${(x.used / x.seats).toFixed(1)}`);
  }
}

(async () => {
  const srv = await startServer();
  try {
    for (const n of [2, 4, 8]) {
      await series(srv, n, false);
      await series(srv, n, true);
    }
  } finally { await srv.stop(); }
})().catch((e) => { console.error(e); process.exit(1); });
