'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../public/game.js');

const row = (word, r, c) => [...word].map((l, i) => ({ r, c: c + i, l, b: false }));
const boardWith = (tiles) => Object.fromEntries(tiles.map((t) => [G.key(t.r, t.c), { l: t.l, b: t.b }]));

test('the first word has to cross the center and have two letters', () => {
  assert.equal(G.evaluateMove({}, row('SOL', 3, 3)).ok, false);
  assert.equal(G.evaluateMove({}, row('A', 0, 0)).ok, false);
  assert.equal(G.evaluateMove({}, row('SOL', 0, 0)).ok, true);
});

test('tiles go in one line, without gaps, touching the board', () => {
  const board = boardWith(row('SOL', 0, 0));
  assert.equal(G.evaluateMove(board, row('MAR', 5, 5)).ok, false);
  assert.equal(G.evaluateMove(board, [{ r: 1, c: 0, l: 'I', b: false }, { r: 2, c: 1, l: 'N', b: false }]).ok, false);
  assert.equal(G.evaluateMove(board, [{ r: 1, c: 0, l: 'I', b: false }, { r: 3, c: 0, l: 'N', b: false }]).ok, false);
  assert.equal(G.evaluateMove(board, [{ r: 0, c: 1, l: 'A', b: false }]).ok, false);
});

test('cross words are found and scored along with the main word', () => {
  const board = boardWith(row('SOL', 0, 0));
  const move = G.evaluateMove(board, row('SI', 1, 0), { premiums: false });
  assert.deepEqual(move.words.map((w) => w.word).sort(), ['OI', 'SI', 'SS']);
  assert.equal(move.score, 6);
});

test('blanks score zero and using the whole rack earns the bonus', () => {
  const plain = G.evaluateMove({}, row('CASA', 0, 0), { premiums: false });
  const blank = G.evaluateMove({}, [{ r: 0, c: 0, l: 'C', b: true }, ...row('ASA', 0, 1)], { premiums: false });
  assert.equal(plain.score - blank.score, G.VALUES.C);
  const full = G.evaluateMove({}, row('PERRO', 0, 0), { premiums: false, rack: 5, bingo: 25 });
  assert.equal(full.bingo, true);
  assert.equal(full.score, full.words[0].score + 25);
});

test('the premium pattern repeats in every direction', () => {
  for (let r = -7; r <= 7; r++) {
    for (let c = -7; c <= 7; c++) {
      assert.equal(G.premium(r, c), G.premium(r + 14, c));
      assert.equal(G.premium(r, c), G.premium(r, c - 14));
    }
  }
});

test('the bag grows with the players and the target score', () => {
  const size = (n, c) => G.bagSize({ ...G.DEFAULTS, ...c }, n);
  for (const n of [2, 3, 6, 10, 40]) {
    assert.ok(size(n + 1) > size(n), `${n} players`);
    assert.ok(size(n) > n * G.DEFAULTS.rack, `${n} players`);
    for (const t of [100, 150, 200, 250]) assert.ok(size(n, { target: t + 50 }) > size(n, { target: t }), `${n} players, ${t} points`);
  }
  assert.equal(size(1), size(2));
});

test('blanks are counted per player, and there are none when they are off', () => {
  const blanks = (n, b) => G.bagCounts({ ...G.DEFAULTS, target: 300, blanks: b }, n)['?'];
  assert.equal(blanks(10, 0), 0);
  assert.equal(blanks(2, 2), 4);
  assert.equal(blanks(3, 4), 12);
  assert.equal(blanks(10, 4), 40);
});

test('players needed to start and votes needed to reject', () => {
  assert.deepEqual([2, 3, 4, 5, 8, 40].map((n) => G.readyNeeded(n)), [2, 3, 3, 4, 6, 30]);
  // with bots only people count, and one person alone with bots starts when ready
  assert.equal(G.readyNeeded(1, 3), 1);
  assert.equal(G.readyNeeded(2, 4), 2);
  assert.equal(G.readyNeeded(4, 6), 3);
  assert.deepEqual([2, 3, 4, 5, 6].map(G.rejectNeeded), [1, 2, 2, 3, 4]);
});

test('invalid options fall back to the defaults', () => {
  assert.deepEqual(G.normConfig({ rack: 1000, target: 7, win: 'rounds', bag: 'small' }), G.DEFAULTS);
});

test('the estimated length grows with the turn time, the players and the target', () => {
  const time = (n, c) => G.gameTime({ ...G.DEFAULTS, ...c }, n);
  assert.equal(time(4, { turnTime: 0 }), 0);
  assert.equal(time(4, { turnTime: 60, target: 200 }), 10 * 4 * 60);
  assert.equal(time(1, { turnTime: 60 }), time(2, { turnTime: 60 }));
  assert.ok(time(2, { turnTime: 60, target: 300 }) > time(2, { turnTime: 60, target: 100 }));
});
