'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../public/game.js');
const Bot = require('../bot.js');
const { startServer, WORDS } = require('./helpers.js');

const cfg = { ...G.DEFAULTS };
const boardWith = (word, r, c) => Object.fromEntries([...word].map((l, i) => [G.key(r, c + i), { l, b: false }]));

test('the bot finds first moves through the star, all valid', () => {
  const moves = Bot.findMoves({}, [...'CASATOR'], cfg, WORDS);
  assert.ok(moves.length > 20);
  for (const m of moves) {
    assert.ok(m.tiles.some((t) => t.r === 0 && t.c === 0));
    assert.ok(G.evaluateMove({}, m.tiles, G.moveOpts(cfg)).ok);
    assert.ok(m.words.every((w) => WORDS.has(w)));
  }
});

test('the bot only plays words that exist, across too, and uses blanks', () => {
  const board = boardWith('CASA', 0, -1);
  const moves = Bot.findMoves(board, [...'EOLR?'], cfg, WORDS);
  assert.ok(moves.length > 20);
  for (const m of moves) {
    const ev = G.evaluateMove(board, m.tiles, G.moveOpts(cfg));
    assert.ok(ev.ok, ev.error);
    assert.equal(ev.score, m.score);
    assert.ok(ev.words.every((w) => WORDS.has(w.word)), ev.words.map((w) => w.word).join());
  }
  assert.ok(moves.some((m) => m.tiles.some((t) => t.b)));
});

test('the bot does not play on rocks, and has no move without tiles that fit', () => {
  const board = boardWith('SOL', 0, 0);
  const rocks = [];
  for (let r = -8; r <= 8; r++) for (let c = -8; c <= 10; c++) if (!board[G.key(r, c)]) rocks.push(G.key(r, c));
  assert.equal(Bot.findMoves(board, [...'AEIOUSR'], cfg, WORDS, rocks).length, 0);
  assert.equal(Bot.chooseMove([]), null);
});

// The words each level knows, as the server reads them.
const zlib = require('zlib');
const fs = require('fs');
const level = {};
{
  let n = 0;
  for (const w of zlib.gunzipSync(fs.readFileSync(require('path').join(__dirname, '..', 'dict', 'levels.txt.gz'))).toString('utf8').split('\n')) {
    if (w[0] === '#') n = +w.slice(2);
    else level[w] = n;
  }
}
const knows = (lv) => new Set(Object.keys(level).filter((w) => level[w] <= G.BOT_WORDS[lv]));

test('bots of each level know the most used words, and more of them the higher the level', () => {
  const [easy, normal, hard] = ['easy', 'normal', 'hard'].map(knows);
  assert.ok(easy.size < normal.size && normal.size < hard.size && hard.size < WORDS.size);
  for (const w of hard) assert.ok(WORDS.has(w), w);
  for (const w of ['CASA', 'PERRO', 'COMER', 'COMIMOS', 'JUGAS', 'AGUA']) assert.ok(easy.has(w), w);
  for (const w of ['GRANUJA', 'CAPATAZ']) assert.ok(normal.has(w) && !easy.has(w), w);
  for (const w of ['FEBLE', 'ZENIT']) assert.ok(!hard.has(w), w);
});

test('an easy bot only plays words it knows', () => {
  const easy = knows('easy');
  const board = boardWith('CASA', 0, -1);
  const moves = Bot.findMoves(board, [...'EOLRTNS'], cfg, easy);
  assert.ok(moves.length > 10);
  for (const m of moves) assert.ok(m.words.every((w) => easy.has(w)), m.words.join());
});

test('bots use the letter squares half of the time and the word squares a quarter of the time', () => {
  const board = boardWith('CASA', 0, -1);
  const moves = Bot.findMoves(board, [...'EOLRTNS'], cfg, WORDS);
  const on = (m, kinds) => m.tiles.some((t) => kinds.includes(G.premium(t.r, t.c)));
  const seq = (...xs) => { let i = 0; return () => xs[i++ % xs.length]; };
  // rolls: letters, words, then the aim
  for (let i = 0; i < 20; i++) {
    const none = Bot.chooseMove(moves, seq(0.9, 0.9, i / 20));
    assert.ok(!on(none, ['DL', 'TL', 'DP', 'TP']));
    const letters = Bot.chooseMove(moves, seq(0.4, 0.9, i / 20));
    assert.ok(!on(letters, ['DP', 'TP']));
  }
  let used = 0;
  for (let i = 0; i < 200; i++) if (on(Bot.chooseMove(moves), ['DP', 'TP'])) used++;
  assert.ok(used < 100, `word squares ${used} of 200`);
});

test('a bot joins the room, the game starts with one person ready and the bot plays its turns', async () => {
  const srv = await startServer();
  try {
    const host = await srv.call('/games', null, { name: 'Ana', config: { dict: 'strict' } });
    const act = (a, b = {}) => srv.call(`/games/${host.id}/${a}`, host.token, b);
    let g = await act('bot');
    assert.equal(g.players.length, 2);
    assert.ok(g.players[1].bot && g.players[1].ready && g.players[1].name.startsWith('🤖'));
    assert.equal(g.status, 'lobby');
    // only the host adds bots
    const other = await srv.call(`/games/${host.id}/join`, null, { name: 'Beto' });
    assert.equal((await srv.call(`/games/${host.id}/bot`, other.token, {})).http, 400);
    await srv.call(`/games/${host.id}/kick`, host.token, { player: 2 });
    g = await act('ready', { ready: true });
    assert.equal(g.status, 'playing');
    // whoever starts, after a few seconds the bot has played and it is Ana's turn
    if (g.turn === 0) g = await act('pass');
    for (let i = 0; i < 40 && g.turn !== 0; i++) {
      await new Promise((ok) => setTimeout(ok, 250));
      g = await srv.call(`/games/${host.id}`, host.token);
    }
    assert.equal(g.turn, 0);
    assert.ok(g.log.some((e) => /^🤖 \S+ (jugó|cambió|pasó)/.test(e.text)), g.log.map((e) => e.text).join('\n'));
  } finally {
    await srv.stop();
  }
});

test('in a room that lets people reject, a bot rejects a word that is not in the dictionary', async () => {
  const srv = await startServer();
  try {
    const host = await srv.call('/games', null, { name: 'Ana', config: { dict: 'warn' } });
    const act = (a, b = {}) => srv.call(`/games/${host.id}/${a}`, host.token, b);
    await act('bot');
    let g = await act('ready', { ready: true });
    for (let i = 0; i < 40 && g.turn !== 0; i++) {
      await new Promise((ok) => setTimeout(ok, 250));
      g = await srv.call(`/games/${host.id}`, host.token);
    }
    // two tiles of the rack as a made-up word, somewhere it can go
    const [a, b] = g.rack.filter((l) => l !== '?');
    const empty = !Object.keys(g.board).length;
    let tiles = null;
    if (empty) tiles = [{ r: 0, c: 0, l: a, b: false }, { r: 0, c: 1, l: b, b: false }];
    else {
      for (const k of Object.keys(g.board)) {
        const [r, c] = k.split(',').map(Number);
        for (const t of [[{ r: r - 2, c }, { r: r - 1, c }], [{ r, c: c - 2 }, { r, c: c - 1 }]]) {
          const try1 = [{ ...t[0], l: a, b: false }, { ...t[1], l: b, b: false }];
          const ev = G.evaluateMove(g.board, try1, G.moveOpts(g.config));
          if (ev.ok && ev.words.some((w) => !WORDS.has(w.word))) { tiles = try1; break; }
        }
        if (tiles) break;
      }
    }
    const ev = G.evaluateMove(g.board, tiles, G.moveOpts(g.config));
    if (ev.words.every((w) => WORDS.has(w.word))) return; // happened to be a word
    const before = g.players[0].score;
    await act('play', { tiles });
    for (let i = 0; i < 40; i++) {
      await new Promise((ok) => setTimeout(ok, 250));
      g = await srv.call(`/games/${host.id}`, host.token);
      if (g.log.some((e) => /rechazó/.test(e.text))) break;
    }
    assert.ok(g.log.some((e) => /^🤖 \S+ rechazó/.test(e.text)), g.log.map((e) => e.text).join('\n'));
    assert.equal(g.players[0].score, before);
  } finally {
    await srv.stop();
  }
});
