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

test('the bag grows with the number of players', () => {
  assert.equal(G.bagSize(G.DEFAULTS, 2), 100);
  assert.equal(G.bagSize(G.DEFAULTS, 6), 100);
  for (const n of [7, 20, 40, 100]) assert.ok(G.bagSize(G.DEFAULTS, n) > n * G.DEFAULTS.rack, `${n} players`);
});

test('players needed to start and votes needed to reject', () => {
  assert.deepEqual([2, 3, 4, 5, 8, 40].map(G.readyNeeded), [2, 3, 3, 4, 6, 30]);
  assert.deepEqual([2, 3, 4, 5, 6].map(G.rejectNeeded), [1, 2, 2, 3, 4]);
});

test('invalid options fall back to the defaults', () => {
  assert.deepEqual(G.normConfig({ rack: 1000, win: 'nope', extra: true }), G.DEFAULTS);
});
