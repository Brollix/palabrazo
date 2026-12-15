'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { WORDS } = require('./helpers.js');

const tiles = (w) => w.toUpperCase().replace(/Ñ/g, '_').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/_/g, 'Ñ');
const check = (list, expected) => assert.deepEqual(list.split(' ').filter((w) => WORDS.has(tiles(w)) !== expected), []);

test('conjugations, voseo and attached pronouns', () => {
  check('jugás jugá jugándolo jugalo jugátelo pudiéramos hubiésemos tenés vení decímelo andate quedate', true);
  check('muéstramelo mostrámelo cuéntaselo tomátelo llévenselo llevémoslo sentémonos digámoselo vámonos', true);
});

test('everyday Argentine words and loanwords', () => {
  check('pibe pibas bondi laburo laburás morfé garpá autito gatito ñoquis rugby whisky fútbol sushi wifi pizza show', true);
});

test('prepositions and short words', () => {
  check('de con por para según hacia ante bajo contra desde entre hasta sin sobre tras vos che ojalá', true);
});

test('abbreviations, acronyms, brands and typos stay out', () => {
  check('nro cta avda etc sra pág adn dvd ong usb google nike pepsi facebook whatsapp asdf perrro hiba', false);
});
