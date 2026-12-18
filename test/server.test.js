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
  const room = await srv.lobby(4);
  assert.equal((await room.act(1, 'config', { config: { rack: 5 } })).http, 400);
  assert.equal((await room.act(1, 'kick', { player: 2 })).http, 400);
  assert.equal((await room.act(1, 'ready', { ready: true, config: { rack: 5 } })).config.rack, 7);
  let g = await room.act(0, 'config', { config: { rack: 9, target: 300 } });
  assert.equal(g.config.rack, 9);
  assert.equal(g.config.target, 300);
  assert.ok(g.players.every((p) => !p.ready));
  // turns last 1 or 2 min: 30 s and 45 s are no longer options
  assert.equal((await room.act(0, 'config', { config: { turnTime: 120 } })).config.turnTime, 120);
  assert.equal((await room.act(0, 'config', { config: { turnTime: 30 } })).config.turnTime, 120, 'an option that does not exist is ignored');
  assert.equal((await room.act(0, 'config', { config: { turnTime: 45 } })).config.turnTime, 120);
  // options and mark can come together
  await room.act(1, 'ready', { ready: true });
  g = await room.act(0, 'ready', { ready: true, config: { rack: 5 } });
  assert.equal(g.config.rack, 5);
  assert.deepEqual(g.players.map((p) => p.ready), [true, false, false, false]);
});

test('nobody accepts options they have not seen', async () => {
  const room = await srv.lobby(3);
  const { configRev } = await room.get(1);
  await room.act(0, 'config', { config: { rack: 9 } });
  assert.equal((await room.act(1, 'ready', { ready: true, rev: configRev })).players[1].ready, false);
  assert.equal((await room.act(1, 'ready', { ready: true, rev: configRev + 1 })).players[1].ready, true);
});

test('the host kicks a player', async () => {
  const room = await srv.lobby(3);
  assert.equal((await room.act(0, 'kick', { player: 2 })).players.length, 2);
  assert.equal((await room.get(2)).you, -1);
});

test('the game starts without the host when 75% are ready', async () => {
  const room = await srv.lobby(4);
  await room.act(0, 'config', { config: { rack: 5 } });
  for (const i of [1, 2]) assert.equal((await room.act(i, 'ready', { ready: true })).status, 'lobby');
  const g = await room.act(3, 'ready', { ready: true });
  assert.equal(g.status, 'playing');
  assert.ok(g.players.every((p) => p.tiles === 5));
});

test('a request waits for news and answers as soon as something changes', async () => {
  const quick = await startServer({ WAIT_MS: '1500' });
  try {
    const room = await quick.lobby(2);
    const { version } = await room.get(0);
    const ask = (wait) => quick.call(`/games/${room.id}?since=${version}&wait=${wait}`, room.tokens[0]);
    let t = Date.now();
    assert.equal((await ask('11')).unchanged, true);
    assert.ok(Date.now() - t >= 1400);
    // what the browser shows about who is connected is out of date: answers at once
    t = Date.now();
    assert.deepEqual((await ask('10')).online, [true, true]);
    assert.ok(Date.now() - t < 500);
    t = Date.now();
    const news = ask('11');
    await new Promise((ok) => setTimeout(ok, 200));
    await room.act(1, 'chat', { text: 'hola' });
    assert.equal((await news).log.at(-1).text, 'hola');
    assert.ok(Date.now() - t < 900);
  } finally { await quick.stop(); }
});

test('the others see the tiles being placed face down, without the letters', async () => {
  const room = await srv.game(3);
  const { turn } = await room.get(0);
  const other = (turn + 1) % 3;
  const rack = (await room.get(turn)).rack;
  const { version } = await room.get(other);
  const sent = await room.act(turn, 'live', { cells: [[0, 0, rack[0]], [0, 1], [0, 1], [0.5, 2], ['x', 3], [9999, 0]], l: rack[0] });
  assert.deepEqual(sent, { ok: true, http: 200 });
  const seen = await room.get(other);
  assert.equal(seen.version, version); // nothing changed in the game
  assert.deepEqual(seen.live, [{ p: turn, cells: [[0, 0], [0, 1]], swap: false, typing: false }]);
  assert.deepEqual(seen.board, {});
  // never more than the tiles they have, and only whoever has the turn
  await room.act(turn, 'live', { cells: Array.from({ length: 50 }, (_, c) => [1, c]) });
  assert.equal((await room.get(other)).live[0].cells.length, rack.length);
  await room.act(other, 'live', { cells: [[5, 5]], swap: true, typing: true });
  assert.deepEqual((await room.get(turn)).live.find((x) => x.p === other), { p: other, cells: [], swap: false, typing: true });
  assert.equal((await srv.call(`/games/${room.id}/live`, 'stranger', { cells: [] })).http, 400);
  // the turn ends: nothing is left on the board, and sending the message ends the writing
  await room.act(turn, 'pass');
  await room.act(other, 'chat', { text: 'hola' });
  assert.deepEqual((await room.get(turn)).live, []);
});

test('news go out once per second at most', async () => {
  const room = await srv.game(2);
  const { turn } = await room.get(0);
  const other = 1 - turn;
  let g = await room.get(other);
  const ask = async () => {
    const r = await srv.call(`/games/${room.id}?since=${g.version}&wait=11&live=${g.liveKey}`, room.tokens[other]);
    g = { ...g, ...r };
    return Date.now();
  };
  await sleep(1100);
  const first = ask();
  await sleep(100);
  await room.act(turn, 'live', { cells: [[0, 0]] });
  const t1 = await first;
  assert.equal(g.unchanged, true);
  assert.equal(g.live[0].cells.length, 1);
  const second = ask();
  for (let c = 1; c < 5; c++) { await sleep(60); await room.act(turn, 'live', { cells: [[0, 0], [0, c]] }); }
  const t2 = await second;
  assert.ok(t2 - t1 >= 950 && t2 - t1 < 1500, `${t2 - t1} ms`);
  assert.deepEqual(g.live[0].cells, [[0, 0], [0, 4]]);
  // a player is not told about what they did themselves
  const own = await room.get(turn);
  await room.act(turn, 'live', { cells: [] });
  assert.equal((await room.get(turn)).liveKey, own.liveKey);
});

test('the next player becomes host when the host leaves', async () => {
  const room = await srv.lobby(2);
  assert.equal((await room.act(0, 'leave')).you, -1);
  const g = await room.get(1);
  assert.equal(g.you, 0);
  assert.equal(g.host, 0);
});

test('the game starts with 75% ready', async () => {
  const room = await srv.lobby(4);
  await room.act(0, 'ready', { ready: true });
  assert.equal((await room.act(1, 'ready', { ready: true })).status, 'lobby');
  assert.equal((await room.act(2, 'ready', { ready: true })).status, 'playing');
});

test('40 players: everybody gets tiles, turns go around, the room keeps them all', async () => {
  const n = 40;
  const room = await srv.game(n, { rack: 9, target: 100 });
  let g = await room.get(0);
  assert.ok(g.players.every((p) => p.tiles === 9));
  assert.equal(g.bagTotal, G.bagSize(g.config, n));
  for (let i = 0; i < n; i++) g = await room.act(g.turn, 'pass');
  assert.equal(g.round, 2);
  while (g.status === 'playing') g = await room.act(g.turn, 'pass');
  await room.act(0, 'lobby');
  const again = await room.get(n - 1);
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
  const room = await srv.game(2, { dict: 'warn' });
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

test('with a strict dictionary moves cannot be rejected, whatever the config says', async () => {
  const room = await srv.game(2, { dict: 'strict', premiums: false, challenges: true });
  const { author } = await openWith(room, true);
  const g = await room.get(1 - author);
  assert.ok(!('premiums' in g.config) && !('challenges' in g.config));
  assert.equal(g.canChallenge, false);
  assert.equal((await room.act(1 - author, 'challenge')).http, 400);
});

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const join = (s, room, name, token = null) => s.call(`/games/${room.id}/join`, token, { name });
const playOut = async (room) => {
  let g = await room.get(0);
  while (g.status === 'playing') g = await room.act(g.turn, 'pass');
  return g;
};

test('after a game everybody goes back to the same room, with their wins', async () => {
  const room = await srv.game(3, { rack: 9 });
  assert.equal((await room.act(0, 'lobby')).http, 400);
  const end = await playOut(room);
  const g = await room.act(1, 'lobby');
  assert.equal(g.id, room.id);
  assert.equal(g.status, 'lobby');
  assert.equal(g.config.rack, 9);
  assert.equal(g.players.length, 3);
  assert.equal(g.players.some((p) => p.ready), false);
  assert.deepEqual(g.players.map((p) => p.wins), [0, 1, 2].map((i) => (end.winners.includes(i) ? 1 : 0)));
  assert.equal(g.results.length, 1);
  assert.equal(g.results[0].no, 1);
  assert.deepEqual(g.results[0].ranking.map((p) => p.score), end.players.map((p) => p.score).sort((a, b) => b - a));
  assert.deepEqual(g.results[0].ranking.filter((p) => p.win).map((p) => p.name).sort(), end.winners.map((i) => 'P' + i).sort());
  assert.deepEqual((await srv.call(`/games/${room.id}`, null)).results, [], 'only the people in the room see them');
  assert.equal((await room.act(2, 'lobby')).http, 400);
  for (let i = 0; i < 3; i++) await room.act(i, 'ready', { ready: true });
  const second = await room.get(0);
  assert.equal(second.status, 'playing');
  assert.equal(second.gameNo, 2);
  assert.ok(second.players.every((p) => p.score === 0 && p.tiles === 9));
  await playOut(room);
  const third = await room.act(0, 'lobby');
  assert.deepEqual(third.results.map((r) => r.no), [1, 2], 'every game of the room, oldest first');
});

test('late joiners play in the next turn, from 0, wherever the turn is', async () => {
  const room = await srv.game(2);
  for (let k = 0; k < 4; k++) {
    const before = await room.get(0);
    const late = await join(srv, room, 'Late' + k);
    assert.equal(late.http, 200);
    assert.equal(late.you, before.turn + 1);
    assert.equal(late.players[late.you].score, 0);
    assert.equal(late.rack.length, late.config.rack);
    assert.equal(late.players[late.turn].name, before.players[before.turn].name);
    room.tokens.splice(late.you, 0, late.token);
    const g = await room.act(late.turn, 'pass');
    assert.equal(g.turn, late.you);
    assert.equal(g.round, 1);
  }
});

test('a move can still be rejected after somebody joins, and the newcomer votes', async () => {
  const room = await srv.game(3, { dict: 'off' });
  const { author } = await openWith(room, false);
  const name = (await room.get(0)).players[author].name;
  await room.act((author + 1) % 3, 'challenge');
  const late = await join(srv, room, 'Late');
  room.tokens.splice(late.you, 0, late.token);
  assert.equal(late.players[late.lastMove.player].name, name);
  assert.equal(late.vote.needed, G.rejectNeeded(4));
  const g = await room.act(late.you, 'vote', { reject: true });
  assert.ok(!g.vote);
  assert.deepEqual(g.board, {});
  assert.equal(g.players.length, 4);
  assert.equal(g.rack.length, g.config.rack);
  assert.equal(g.players.find((p) => p.name === name).score, 0);
  assert.equal(g.turn, late.turn);
});

test('tiles add up after late joins and a rejection', async () => {
  const room = await srv.game(2, { dict: 'off' });
  const { author } = await openWith(room, false);
  const late = await join(srv, room, 'Late');
  room.tokens.splice(late.you, 0, late.token);
  const count = (g) => g.bag + g.players.reduce((n, p) => n + p.tiles, 0) + Object.keys(g.board).length;
  assert.equal(count(late), late.bagTotal);
  const who = late.players.findIndex((p, i) => i !== late.lastMove.player && i !== late.you);
  await room.act(who, 'challenge');
  const g = await room.act(late.you, 'vote', { reject: true });
  assert.deepEqual(g.board, {});
  assert.equal(count(g), g.bagTotal);
  assert.ok(author >= 0);
});

test('disconnected players do not hold the room back and get their seat back', async () => {
  const quick = await startServer({ ONLINE_MS: '400' });
  try {
    const room = await quick.lobby(3);
    await sleep(500);
    await room.get(0);
    const seen = await room.get(1);
    assert.deepEqual(seen.online, [true, true, false]);
    await room.act(0, 'ready', { ready: true });
    const g = await room.act(1, 'ready', { ready: true });
    assert.equal(g.status, 'playing');
    assert.equal(g.players.length, 2);
    const gone = await room.get(2);
    assert.equal(gone.you, -1);
    assert.equal(gone.away, true);
    const back = await join(quick, room, 'ignored', room.tokens[2]);
    assert.equal(back.token, room.tokens[2]);
    assert.equal(back.players[back.you].name, 'P2');
    assert.equal(back.you, back.turn + 1);
    assert.equal(back.away, false);
  } finally {
    await quick.stop();
  }
});

test('the turn of a disconnected player can be skipped, but not the turn of a connected one', async () => {
  const quick = await startServer({ ONLINE_MS: '400' });
  try {
    const room = await quick.game(2);
    const { turn } = await room.get(0);
    await room.get(turn);
    assert.equal((await room.act(1 - turn, 'skip')).http, 400);
    await sleep(500);
    assert.equal((await room.act(1 - turn, 'skip')).turn, 1 - turn);
  } finally {
    await quick.stop();
  }
});

test('chat and reactions share the feed, never reveal tokens and survive the next game', async () => {
  const room = await srv.game(2);
  assert.equal((await room.act(0, 'chat', { text: '   ' })).http, 400);
  const sent = await room.act(0, 'chat', { text: '  hola   <b>che</b> ' });
  const msg = sent.log.at(-1);
  assert.equal(msg.text, 'hola <b>che</b>');
  assert.equal(msg.who, 'P0');
  assert.equal(msg.mine, true);
  const find = (g) => g.log.find((e) => e.id === msg.id);
  assert.equal((await room.act(1, 'react', { id: msg.id, emoji: 'x' })).http, 400);
  assert.deepEqual(find(await room.act(1, 'react', { id: msg.id, emoji: '🔥' })).r, [{ e: '🔥', names: ['P1'], mine: true }]);
  const g = await room.act(1, 'react', { id: msg.id, emoji: '💀' });
  assert.deepEqual(find(g).r, [{ e: '💀', names: ['P1'], mine: true }]);
  assert.ok(!JSON.stringify(g).includes(room.tokens[0]) && !JSON.stringify(g).includes(room.tokens[1]));
  await playOut(room);
  const again = await room.act(0, 'lobby');
  assert.equal(find(again).r[0].names[0], 'P1');
  assert.ok(!find(await room.act(1, 'react', { id: msg.id, emoji: '💀' })).r);
  assert.equal((await srv.call(`/games/${room.id}/chat`, 'stranger', { text: 'hi' })).http, 400);
});

test('messages are limited per player', async () => {
  const room = await srv.lobby(2);
  for (let i = 0; i < 8; i++) assert.equal((await room.act(0, 'chat', { text: 'm' + i })).http, 200);
  assert.equal((await room.act(0, 'chat', { text: 'one more' })).http, 400);
  assert.equal((await room.act(1, 'chat', { text: 'me too' })).http, 200);
});

test('only the host closes the room, and then nobody new gets in', async () => {
  const room = await srv.lobby(2);
  assert.equal((await room.act(1, 'lock', { locked: true })).http, 400);
  assert.equal((await room.act(0, 'lock', { locked: true })).locked, true);
  assert.equal((await join(srv, room, 'Late')).http, 400);
  await room.act(0, 'lock', { locked: false });
  assert.equal((await join(srv, room, 'Late')).http, 200);
});
