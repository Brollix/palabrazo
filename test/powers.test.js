'use strict';
// The "Poderes" option: maná and XP from points, levels, the shop, ⚡ squares and the attacks.
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../public/game.js');
const { startServer } = require('./helpers.js');

let srv;
test.before(async () => { srv = await startServer(); });
test.after(() => srv.stop());

const POWERS = { powers: true, dict: 'warn' };
// 7 tiles along row 0 from column -6 to the star: the first one lands on a ⚡ square.
const BOLT_MOVE = [...'ABCDEFG'].map((l, i) => ({ r: 0, c: i - 6, l, b: false }));

// A running room with powers where everybody can buy anything, and the given racks (by seat, from whoever plays first).
async function rich(n, racks = []) {
  const room = await srv.game(n, POWERS);
  const turn = (await room.get(0)).turn;
  await srv.edit(room.id, (g) => {
    g.players.forEach((pl, i) => {
      Object.assign(pl, { mana: 200, xp: 1000 });
      const rack = racks[(i - turn + n) % n];
      if (rack) pl.rack = [...rack];
    });
  });
  // seats in play order: me is the one whose turn it is
  return { room, seat: (k) => (turn + k) % n };
}
const lastLog = (g) => g.log[g.log.length - 1].text;

test('engine: levels follow the target, maná is half the points, ⚡ only with powers, rocks block', () => {
  assert.deepEqual(G.levelXP(150), [0, 30, 75]);
  assert.deepEqual(G.levelXP(300), [0, 60, 150]);
  assert.deepEqual([0, 29, 30, 74, 75, 500].map((x) => G.levelFor(x, 150)), [1, 1, 2, 2, 3, 3]);
  assert.deepEqual([0, 1, 7, 20, -4].map(G.manaFor), [0, 0, 3, 10, 0]);
  assert.equal(G.premium(0, -6, true), 'PW');
  assert.notEqual(G.premium(0, -6), 'PW');
  const move = [{ r: 0, c: 0, l: 'L', b: false }, { r: 0, c: 1, l: 'A', b: false }];
  assert.ok(G.evaluateMove({}, move, {}).ok);
  assert.equal(G.evaluateMove({}, move, { rocks: [G.key(0, 1)] }).ok, false);
});

test('without the option the game has no powers at all', async () => {
  const room = await srv.game(2);
  const g = await room.get(0);
  assert.equal(g.powers, null);
  assert.ok(!('mana' in g.players[0]));
  const r = await room.act(g.turn, 'power', { id: 'double' });
  assert.equal(r.http, 400);
  assert.match(r.error, /sin poderes/);
});

test('points charge maná and XP; level and maná gate the shop', async () => {
  const room = await srv.game(2, POWERS);
  const me = (await room.get(0)).turn;
  let r = await room.act(me, 'power', { id: 'freeze', target: 1 - me });
  assert.match(r.error, /nivel 3/);
  r = await room.act(me, 'power', { id: 'pick' });
  assert.match(r.error, /maná/);
  await srv.edit(room.id, (g) => { g.players[me].rack = [...'ABCDEFG']; });
  r = await room.act(me, 'play', { tiles: BOLT_MOVE });
  assert.equal(r.http, 200);
  const g = await room.get(me);
  const pts = g.players[me].score;
  assert.equal(g.players[me].mana, Math.floor(pts / 2));
  assert.equal(g.powers.xp, pts);
  assert.equal(g.players[me].lv, G.levelFor(pts, 150));
  assert.ok(g.log.some((e) => /subió a nivel/.test(e.text)));
});

test('a ⚡ square gives a free power, rivals only see how many, and the cap is two', async () => {
  let room = await srv.game(2, POWERS);
  let me = (await room.get(0)).turn;
  await srv.edit(room.id, (g) => { g.players[me].rack = [...'ABCDEFG']; });
  await room.act(me, 'play', { tiles: BOLT_MOVE });
  let g = await room.get(me);
  assert.equal(g.powers.held.length, 1);
  assert.ok(G.POWERS[g.powers.held[0]]);
  assert.ok(g.log.some((e) => /pisó un rayo y se ganó/.test(e.text)));
  const other = await room.get(1 - me);
  assert.equal(other.players[me].held, 1);
  assert.deepEqual(other.powers.held, []);

  room = await srv.game(2, POWERS);
  me = (await room.get(0)).turn;
  await srv.edit(room.id, (s) => { s.players[me].rack = [...'ABCDEFG']; s.players[me].held = ['double', 'pick']; });
  await room.act(me, 'play', { tiles: BOLT_MOVE });
  g = await room.get(me);
  assert.deepEqual(g.powers.held, ['double', 'pick']);
  assert.ok(g.log.some((e) => /ya tiene 2 poderes/.test(e.text)));
});

test('a kept power is free, and only one power per turn, which does not end the turn', async () => {
  const room = await srv.game(2, POWERS);
  const me = (await room.get(0)).turn;
  await srv.edit(room.id, (g) => { g.players[me].held = ['double']; g.players[me].rack = [...'ABCDEFG']; });
  let r = await room.act(me, 'power', { id: 'double', held: true });
  assert.equal(r.http, 200);
  assert.equal(r.turn, me);
  assert.equal(r.players[me].mana, 0);
  assert.deepEqual(r.powers.held, []);
  assert.ok(r.players[me].fx.double);
  r = await room.act(me, 'power', { id: 'double', held: true });
  assert.match(r.error, /Ya usaste|guardado/);
  // ×2 doubles the whole move
  r = await room.act(me, 'play', { tiles: BOLT_MOVE });
  assert.equal(r.players[me].score, G.evaluateMove({}, BOLT_MOVE, G.moveOpts(r.config)).score * 2);
  assert.ok(!r.players[me].fx.double);
});

test('Impuesto halves the next word of the rival', async () => {
  const { room, seat } = await rich(2, [null, 'ABCDEFG']);
  let r = await room.act(seat(0), 'power', { id: 'tax', target: seat(1) });
  assert.equal(r.http, 200);
  assert.equal(r.players[seat(0)].mana, 200 - G.POWERS.tax.cost);
  r = await room.act(seat(0), 'power', { id: 'double' });
  assert.match(r.error, /Ya usaste/);
  await room.act(seat(0), 'pass');
  r = await room.act(seat(1), 'play', { tiles: BOLT_MOVE });
  assert.equal(r.players[seat(1)].score, Math.floor(G.evaluateMove({}, BOLT_MOVE, G.moveOpts(r.config)).score / 2));
  assert.ok(!r.players[seat(1)].fx.tax);
});

test('Congelar skips the next turn, and the victim gets a breather of a whole round', async () => {
  const { room, seat } = await rich(3);
  let r = await room.act(seat(0), 'power', { id: 'freeze', target: seat(1) });
  assert.equal(r.http, 200);
  assert.ok(r.players[seat(1)].fx.frozen && r.players[seat(1)].fx.safe);
  r = await room.act(seat(0), 'pass');
  assert.equal(r.turn, seat(2));
  assert.ok(r.log.some((e) => /congelado: pierde este turno/.test(e.text)));
  r = await room.act(seat(2), 'power', { id: 'tax', target: seat(1) });
  assert.match(r.error, /respiro/);
  r = await room.act(seat(2), 'power', { id: 'tax', target: seat(0) });
  assert.equal(r.http, 200);
  await room.act(seat(2), 'pass');
  // the same attacker cannot hit again on their next turn
  r = await room.act(seat(0), 'power', { id: 'freeze', target: seat(1) });
  assert.match(r.error, /respiro/);
});

test('Robar ficha swaps one tile each way, and a failed attack leaves no breather', async () => {
  const { room, seat } = await rich(2, ['AAAAAAA', 'EEEEEEE']);
  let r = await room.act(seat(0), 'power', { id: 'steal', target: seat(1), give: 'Z' });
  assert.equal(r.http, 400);
  r = await room.act(seat(0), 'power', { id: 'steal', target: seat(1), give: 'A' });
  assert.equal(r.http, 200);
  assert.deepEqual([...r.rack].sort().join(''), 'AAAAAAE');
  const rival = await room.get(seat(1));
  assert.deepEqual([...rival.rack].sort().join(''), 'AEEEEEE');
  assert.match(lastLog(r), /robó una ficha/);
});

test('Comodín al toque turns a tile into a blank', async () => {
  const { room, seat } = await rich(2, ['ABCDEFG']);
  const bag = (await room.get(0)).bag;
  const r = await room.act(seat(0), 'power', { id: 'blank', tile: 'C' });
  assert.equal(r.http, 200);
  assert.deepEqual([...r.rack].sort().join(''), '?ABDEFG');
  assert.equal(r.bag, bag + 1); // the old tile goes back to the bag
});

test('Bloqueo puts a rock nobody can play on, never on the starting star', async () => {
  const { room, seat } = await rich(2, ['LAXXXXX']);
  let r = await room.act(seat(0), 'power', { id: 'rock', cell: [0, 0] });
  assert.match(r.error, /estrella/);
  r = await room.act(seat(0), 'power', { id: 'rock', cell: [0, 1] });
  assert.equal(r.http, 200);
  assert.deepEqual(r.powers.rocks, [[0, 1, G.ROCK_ROUNDS * 2]]);
  r = await room.act(seat(0), 'play', { tiles: [{ r: 0, c: 0, l: 'L', b: false }, { r: 0, c: 1, l: 'A', b: false }] });
  assert.match(r.error, /piedra/);
  // spectators see it too
  assert.deepEqual((await srv.call(`/games/${room.id}`, null)).powers.rocks.length, 1);
});

test('Elegir fichas shows 3 from the bag and swaps one; the rest go back', async () => {
  const { room, seat } = await rich(2, ['ABCDEFG']);
  const bag = (await room.get(0)).bag;
  let r = await room.act(seat(0), 'power', { id: 'pick' });
  assert.equal(r.powers.offer.length, 3);
  assert.equal(r.bag, bag - 3);
  r = await room.act(seat(0), 'power', { id: 'double' });
  assert.match(r.error, /Ya usaste|Primero elegí/);
  const offer = (await room.get(seat(0))).powers.offer;
  r = await room.act(seat(0), 'pick', { take: 1, give: 'A' });
  assert.equal(r.http, 200);
  assert.equal(r.powers.offer, null);
  assert.equal(r.bag, bag);
  assert.ok(r.rack.includes(offer[1]) && r.rack.length === 7);
  assert.equal(r.turn, seat(0));
});

test('a rejected move gives back the maná, XP and ⚡ power it earned', async () => {
  const room = await srv.game(2, POWERS);
  const me = (await room.get(0)).turn;
  await srv.edit(room.id, (g) => { g.players[me].rack = [...'ABCDEFG']; });
  await room.act(me, 'play', { tiles: BOLT_MOVE });
  const r = await room.act(1 - me, 'challenge');
  assert.equal(r.http, 200);
  const g = await room.get(me);
  assert.equal(g.players[me].score, 0);
  assert.equal(g.players[me].mana, 0);
  assert.equal(g.powers.xp, 0);
  assert.deepEqual(g.powers.held, []);
});
