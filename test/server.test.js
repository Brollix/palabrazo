'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../public/game.js');
const { startServer, openWith, WORDS } = require('./helpers.js');

const VOTE_MS = 1500;
let srv;
test.before(async () => { srv = await startServer(); });
test.after(() => srv.stop());

test('a room has a 4-character code that works in lowercase', async () => {
  const room = await srv.lobby(1);
  assert.match(room.id, /^[A-Z2-9]{4}$/);
  const seen = await srv.call('/games/' + room.id.toLowerCase(), room.tokens[0]);
  assert.equal(seen.http, 200);
  assert.equal(seen.you, 0);
});

test('only the host configures and kicks, and changing the options clears the ready marks', async () => {
  const room = await srv.lobby(3);
  assert.equal((await room.act(1, 'config', { config: { rack: 9 } })).http, 400);
  assert.equal((await room.act(1, 'kick', { player: 2 })).http, 400);
  await room.act(1, 'ready', { ready: true });
  const g = await room.act(0, 'config', { config: { rack: 9, win: 'rounds' } });
  assert.equal(g.config.rack, 9);
  assert.equal(g.players.some((p) => p.ready), false);
  assert.equal((await room.act(0, 'kick', { player: 2 })).players.length, 2);
  assert.equal((await room.get(2)).you, -1);
});

test('the next player becomes host when the host leaves', async () => {
  const room = await srv.lobby(2);
  assert.equal((await room.act(0, 'leave')).you, -1);
  const g = await room.get(1);
  assert.equal(g.you, 0);
  assert.equal(g.host, 0);
});

test('the game starts with 75% ready and nobody joins after that', async () => {
  const room = await srv.lobby(4);
  await room.act(0, 'ready', { ready: true });
  assert.equal((await room.act(1, 'ready', { ready: true })).status, 'lobby');
  assert.equal((await room.act(2, 'ready', { ready: true })).status, 'playing');
  assert.equal((await srv.call(`/games/${room.id}/join`, null, { name: 'Late' })).http, 400);
});

test('40 players: everybody gets tiles, turns go around, rematch keeps them all', async () => {
  const n = 40;
  const room = await srv.game(n, { rack: 9, bag: 'small' });
  let g = await room.get(0);
  assert.ok(g.players.every((p) => p.tiles === 9));
  assert.equal(g.bagTotal, G.bagSize(g.config, n));
  for (let i = 0; i < n; i++) g = await room.act(g.turn, 'pass');
  assert.equal(g.round, 2);
  while (g.status === 'playing') g = await room.act(g.turn, 'pass');
  const { next } = await room.act(0, 'rematch');
  const again = await srv.call('/games/' + next, room.tokens[n - 1]);
  assert.equal(again.status, 'lobby');
  assert.equal(again.players.length, n);
  assert.equal(again.you, n - 1);
});

test('strict dictionary blocks unknown words without costing the turn', async () => {
  const room = await srv.game(2);
  const { author, word, result } = await openWith(room, false);
  assert.equal(result.http, 400);
  assert.ok(result.error.includes(word));
  assert.equal((await room.get(author)).turn, author);
});

test('strict dictionary also blocks a valid word that forms an invalid cross word', async () => {
  const room = await srv.game(2);
  const { word: opening } = await openWith(room, true);
  const { board } = await room.get(0);
  for (let k = 0; k < 8; k++) {
    const { turn } = await room.get(0);
    const { rack } = await room.get(turn);
    const letters = rack.filter((l) => l !== '?');
    for (const [i, a] of letters.entries()) {
      for (const [j, b] of letters.entries()) {
        // right below the opening word, so each tile also makes a vertical word
        const cross = [opening[0] + a, opening[1] + b].filter((w) => !WORDS.has(w));
        if (i === j || !WORDS.has(a + b) || !cross.length) continue;
        const tiles = [{ r: 1, c: 0, l: a, b: false }, { r: 1, c: 1, l: b, b: false }];
        const result = await room.act(turn, 'play', { tiles });
        assert.equal(result.http, 400);
        for (const w of cross) assert.ok(result.error.includes(w));
        const after = await room.get(turn);
        assert.deepEqual(after.board, board);
        assert.equal(after.turn, turn);
        return;
      }
    }
    if (k < 5) await room.act(turn, 'exchange', { letters: rack.slice(0, 5) });
    else await room.act(turn, 'pass');
  }
  assert.fail('nobody could form the move');
});

test('with the dictionary on "warn" the word is played and flagged', async () => {
  const room = await srv.game(2, { dict: 'warn' });
  const { word, result } = await openWith(room, false);
  assert.equal(result.http, 200);
  assert.deepEqual(result.lastMove.unknown, [word]);
});

test('with two players a rejection is immediate', async () => {
  const room = await srv.game(2);
  const { author } = await openWith(room, true);
  const g = await room.act(1 - author, 'challenge');
  assert.equal(g.http, 200);
  assert.ok(!g.vote);
  assert.deepEqual(g.board, {});
  assert.equal(g.players[author].score, 0);
});

for (const n of [3, 4, 5, 6]) {
  test(`${n} players: a move is rejected with ${G.rejectNeeded(n)} votes`, async () => {
    const room = await srv.game(n, { dict: 'off' });
    const { author } = await openWith(room, false);
    const others = [...Array(n).keys()].filter((i) => i !== author);
    assert.equal((await room.act(author, 'challenge')).http, 400);
    let g = await room.act(others[0], 'challenge');
    assert.equal(g.vote.needed, G.rejectNeeded(n));
    assert.equal((await room.act(g.turn, 'pass')).http, 400);
    assert.equal((await room.act(author, 'vote', { reject: false })).http, 400);
    for (let i = 1; i < G.rejectNeeded(n); i++) {
      assert.ok((await room.get(0)).vote);
      g = await room.act(others[i], 'vote', { reject: true });
    }
    assert.ok(!g.vote);
    assert.deepEqual(g.board, {});
    assert.equal(g.turn, (author + 1) % n);
  });
}

test('a vote without enough rejections keeps the move when time runs out', async () => {
  const quick = await startServer({ VOTE_MS: String(VOTE_MS) });
  try {
    const room = await quick.game(4, { dict: 'off' });
    const { author } = await openWith(room, false);
    assert.ok((await room.act((author + 1) % 4, 'challenge')).vote);
    await new Promise((resolve) => setTimeout(resolve, VOTE_MS + 300));
    const g = await room.get(0);
    assert.ok(!g.vote);
    assert.equal(g.lastMove.upheld, true);
    assert.equal(g.players[author].score, g.lastMove.score);
  } finally {
    await quick.stop();
  }
});
