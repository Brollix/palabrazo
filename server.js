'use strict';
const http = require('http');
const fs = require('fs');
const zlib = require('zlib');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const G = require('./public/game.js');
const Bot = require('./bot.js');

const PORT = process.env.PORT || 8080;
const BUCKET = process.env.GCS_BUCKET || '';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC = path.join(__dirname, 'public');

// ---------------------------------------------------------------- dictionary
// Our own list of valid words (built by tools/build-dict.js). When the file changes it is
// reloaded on its own, no restart needed.
const DICT_FILE = path.join(__dirname, 'dict', 'words.txt.gz');
const readWords = () => new Set(zlib.gunzipSync(fs.readFileSync(DICT_FILE)).toString('utf8').split('\n'));
let WORDS = readWords();
if (!BUCKET) fs.watchFile(DICT_FILE, { interval: 5000 }, () => {
  try {
    const next = readWords();
    if (next.size > 1000) { WORDS = next; console.log('dictionary reloaded:', next.size); }
  } catch (e) { console.error('could not reload the dictionary:', e.message); }
});
// The words the bots of each level know: the most used ones (tools/build-levels.js), read the first time
// a bot of that level plays.
const LEVELS_FILE = path.join(__dirname, 'dict', 'levels.txt.gz');
const botWords = {};
function wordsFor(level) {
  if (!G.BOT_WORDS[level]) level = G.DEFAULTS.bots;
  if (!botWords[level]) {
    const upTo = G.BOT_WORDS[level], set = new Set();
    let n = 0;
    for (const w of zlib.gunzipSync(fs.readFileSync(LEVELS_FILE)).toString('utf8').split('\n')) {
      if (w[0] === '#') { n = +w.slice(2); continue; }
      if (n <= upTo && WORDS.has(w)) set.add(w);
    }
    botWords[level] = set;
  }
  return botWords[level];
}
const unknownWords = (list) => [...new Set(list)].filter((w) => !WORDS.has(w));

// ---------------------------------------------------------------- storage
// Each game is one JSON document: in a GCS bucket when GCS_BUCKET is set, in ./data otherwise.
let tokenCache = { value: null, exp: 0 };
async function gcsAuth() {
  if (tokenCache.value && Date.now() < tokenCache.exp) return tokenCache.value;
  const r = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' },
  });
  if (!r.ok) throw new Error('metadata token ' + r.status);
  const j = await r.json();
  tokenCache = { value: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return j.access_token;
}

const store = BUCKET
  ? {
      async load(id) {
        const obj = encodeURIComponent(`games/${id}.json`);
        const r = await fetch(`https://storage.googleapis.com/storage/v1/b/${BUCKET}/o/${obj}?alt=media`, {
          headers: { Authorization: 'Bearer ' + (await gcsAuth()) },
        });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('gcs load ' + r.status);
        return r.json();
      },
      async save(game) {
        const name = encodeURIComponent(`games/${game.id}.json`);
        let r;
        // The bucket takes about one write per second for each object: past that it answers 429.
        for (let i = 0; i < 4; i++) {
          if (i) await new Promise((ok) => setTimeout(ok, 250 * 2 ** i));
          r = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${name}`, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + (await gcsAuth()), 'Content-Type': 'application/json' },
            body: JSON.stringify(game),
          });
          if (r.status !== 429) break;
        }
        if (!r.ok) throw new Error('gcs save ' + r.status + ' ' + (await r.text()));
      },
    }
  : {
      async load(id) {
        try {
          return JSON.parse(await fsp.readFile(path.join(DATA_DIR, id + '.json'), 'utf8'));
        } catch (e) {
          if (e.code === 'ENOENT') return null;
          throw e;
        }
      },
      async save(game) {
        await fsp.mkdir(DATA_DIR, { recursive: true });
        await fsp.writeFile(path.join(DATA_DIR, game.id + '.json'), JSON.stringify(game));
      },
    };

// Games saved with the old 15×15 board move to the borderless one (center at 0,0).
function migrate(game) {
  const fix = (o) => {
    if (o && Array.isArray(o.board)) {
      o.board = G.fromGrid(o.board);
      o.lastPlaced = (o.lastPlaced || []).map(([r, c]) => [r - 7, c - 7]);
    }
  };
  fix(game);
  if (game.lastMove && game.lastMove.snapshot) fix(game.lastMove.snapshot);
  game.log.forEach((e, i) => { if (!e.id) e.id = i + 1; });
  game.logSeq = game.logSeq || game.log.length;
  game.away = game.away || [];
  // Rooms that have not started pick up new options. Started games keep their own rules.
  if (game.status === 'lobby') game.config = G.normConfig(game.config);
  return game;
}

const cache = new Map(); // id -> Promise<game|null>
// Ids: old games use 8 lowercase characters, rooms use a 4-character uppercase code.
function normId(id) {
  id = String(id || '');
  if (/^[a-z0-9]{8}$/.test(id)) return id;
  if (/^[a-z0-9]{4}$/i.test(id)) return id.toUpperCase();
  return null;
}
function getGame(rawId) {
  const id = normId(rawId);
  if (!id) return Promise.resolve(null);
  if (!cache.has(id)) {
    const p = store.load(id).then(
      (g) => { if (!g) cache.delete(id); return g && migrate(g); },
      (e) => { cache.delete(id); throw e; }
    );
    cache.set(id, p);
  }
  return cache.get(id);
}

// One save at a time per game. Changes that arrive meanwhile share the next one, which writes them all.
const saving = new Map(); // id -> { now, next }
function persist(game) {
  if (!saving.has(game.id)) saving.set(game.id, { now: Promise.resolve(), next: null });
  const s = saving.get(game.id);
  if (!s.next) {
    s.next = s.now.catch(() => {}).then(() => {
      s.next = null;
      return (s.now = store.save(game));
    });
  }
  return s.next;
}

// ---------------------------------------------------------------- rules
class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

const CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0 or 1: they look alike
const newCode = () => Array.from(crypto.randomBytes(4), (b) => CODE_ALPHA[b % CODE_ALPHA.length]).join('');
async function freshCode() {
  for (let i = 0; i < 50; i++) {
    const id = newCode();
    if (cache.has(id)) continue;
    if (!(await store.load(id))) return id;
  }
  throw new Error('no free room code');
}
const newToken = () => crypto.randomBytes(16).toString('hex');
const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 20) || 'Jugador';

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const cfg = (game) => game.config || G.LEGACY;
function newBag(config, players) {
  const bag = [];
  for (const [l, n] of Object.entries(G.bagCounts(config, players))) for (let i = 0; i < n; i++) bag.push(l);
  return shuffle(bag);
}
function draw(game, p) {
  const pl = game.players[p];
  const size = cfg(game).rack;
  while (pl.rack.length < size && game.bag.length) pl.rack.push(game.bag.pop());
}
// One feed for the game and the chat. Chat messages carry `who` (a name) and `by` (a token, never sent out).
// extra: { big } highlights the entry, { quip } adds a joke under it.
function log(game, text, extra) {
  game.logSeq = (game.logSeq || 0) + 1;
  game.log.push({ id: game.logSeq, t: Date.now(), text, ...extra });
  if (game.log.length > 300) game.log.splice(0, game.log.length - 300);
}
const rackValue = (rack) => rack.reduce((s, l) => s + (G.VALUES[l] || 0), 0);
const names = (list) => list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' y ' + list[list.length - 1];

const pick = (list) => list[crypto.randomInt(list.length)];
const QUIPS = {
  bingo: ['Dejó el atril pelado. Una falta de respeto.', 'Todas. Las usó todas.', 'Alguien que le revise los bolsillos.'],
  big: ['Se escuchó un silencio incómodo en la sala.', 'Los demás hacen como que no les importa.', 'Esto en un asado termina a los gritos.', 'Y lo va a recordar toda la semana.', 'Nadie preguntó qué significa. Todos quieren preguntar.'],
  small: ['Suma, dicen.', 'Todo granito de arena cuenta. Este, poquito.', 'Guardando energía para la próxima, seguro.'],
  odd: ['Nadie sabe si existe, pero ahí está.', 'La dijo con una seguridad admirable.'],
  pass: ['Estrategia pura. O no.', 'A veces la mejor jugada es hacerse el distraído.'],
  swap: ['La culpa siempre es de las fichas.', 'Pidió cartas nuevas, pero con letras.'],
  time: ['Se fue a buscar el mate y no volvió.', 'El reloj: 1. El resto: 0.'],
  reject: ['Que pase el que sigue.', 'Había que intentarlo.'],
  late: ['Llegó tarde, pero llegó con hambre.', 'Arranca de cero. Remontadas más raras se vieron.', 'Cae cuando ya está servido el asado.'],
  win: ['Se aceptan felicitaciones y excusas.', 'La revancha se pide abajo.'],
};

// ---------------------------------------------------------------- who is connected
// Kept in memory only: token -> { seen, hits }. Everybody keeps asking for news, so silence means they left.
const ONLINE_MS = +process.env.ONLINE_MS || 90000;
const BOOT = Date.now();
const presence = new Map();
function touch(token) {
  const a = presence.get(token) || { hits: [] };
  a.seen = Date.now();
  presence.set(token, a);
  return a;
}
// Right after a restart nobody has polled yet, so everybody gets the benefit of the doubt.
const isOnline = (pl) => !!pl.bot || Date.now() - (presence.has(pl.token) ? presence.get(pl.token).seen : BOOT) < ONLINE_MS;
const onlineKey = (game) => game.players.map((pl) => Number(isOnline(pl))).join('');
setInterval(() => {
  for (const [token, a] of presence) if (Date.now() - a.seen > 86400000) presence.delete(token);
}, 3600000).unref();
// Chat messages and reactions: at most 8 every 10 seconds per player.
function limitRate(token) {
  const a = touch(token);
  a.hits = a.hits.filter((t) => Date.now() - t < 10000);
  if (a.hits.length >= 8) fail('Pará un poco, que se prende fuego el teclado.');
  a.hits.push(Date.now());
}

// New room: whoever creates it is the host and sets the options.
const newPlayer = (name) => ({ name: cleanName(name), token: newToken(), rack: [], score: 0, wins: 0, ready: false });
async function createRoom(players, config, host = 0) {
  const game = {
    id: await freshCode(), createdAt: Date.now(), version: 1, status: 'lobby',
    config: G.normConfig(config), host,
    players: [], bag: [], bagTotal: 0, board: G.emptyBoard(), turn: 0, firstTurn: 0, round: 1,
    scoreless: 0, deadline: null, log: [], lastMove: null, lastPlaced: [], winner: null, endReason: null, next: null,
    logSeq: 0, gameNo: 0, locked: false, away: [], results: [],
  };
  for (const pl of players) game.players.push(newPlayer(pl.name));
  return game;
}

function startGame(game) {
  const c = cfg(game);
  // Whoever is not connected sits this one out and gets the seat back on returning.
  const host = game.players[game.host];
  game.away.push(...game.players.filter((pl) => !isOnline(pl)));
  game.players = game.players.filter(isOnline);
  game.host = game.players.indexOf(host);
  if (game.host < 0) { game.host = firstPerson(game); log(game, `Ahora ${game.players[game.host].name} arma la configuración.`); }
  game.gameNo = (game.gameNo || 0) + 1;
  game.bag = newBag(c, game.players.length);
  game.bagTotal = game.bag.length;
  game.players.forEach((pl, i) => { pl.rack = []; pl.score = 0; if (c.powers) Object.assign(pl, freshPowers()); draw(game, i); });
  if (c.powers) Object.assign(game, { rocks: [], powerUsed: false });
  game.status = 'playing';
  game.turn = game.firstTurn = crypto.randomInt(game.players.length);
  game.round = 1;
  setDeadline(game);
  log(game, `¡Arranca la partida ${game.gameNo} con ${game.players.length} jugadores! Empieza ${game.players[game.turn].name}.`);
}
// Starts on its own with at least 2 connected players and 75% of them ready, with or without the host.
function maybeStart(game) {
  if (game.status !== 'lobby') return false;
  const here = game.players.filter(isOnline);
  const people = here.filter((pl) => !pl.bot);
  if (here.length < 2 || !people.length || people.filter((pl) => pl.ready).length < G.readyNeeded(people.length, here.length)) return false;
  startGame(game);
  return true;
}

// Somebody arrives with the game running: they play right after the current turn, from 0 points.
// They bring their own tiles, so nobody else's bag runs out sooner. Once it is over, they go last.
function joinRunning(game, pl, back) {
  const c = cfg(game), n = game.players.length;
  const at = game.status === 'playing' ? game.turn + 1 : n;
  const extra = newBag(c, n).slice(0, Math.max(c.rack, G.bagSize(c, n + 1) - G.bagSize(c, n)));
  Object.assign(pl, { rack: extra.splice(0, c.rack), score: 0, ready: false }, c.powers ? freshPowers() : {});
  const shift = (i) => (i >= at ? i + 1 : i);
  // The state saved to undo the last move needs the new player too.
  const lm = game.lastMove;
  for (const o of lm ? [game, lm.snapshot] : [game]) {
    o.players.splice(at, 0, o === game ? pl : JSON.parse(JSON.stringify(pl)));
    o.bag = shuffle([...o.bag, ...extra]);
    o.turn = shift(o.turn);
  }
  game.bagTotal += c.rack + extra.length;
  game.firstTurn = shift(game.firstTurn || 0);
  game.host = shift(game.host || 0);
  if (lm) lm.player = shift(lm.player);
  if (game.vote) {
    game.vote.by = shift(game.vote.by);
    game.vote.votes = Object.fromEntries(Object.entries(game.vote.votes).map(([i, v]) => [shift(+i), v]));
  }
  if (game.status === 'playing') log(game, `${pl.name} ${back ? 'volvió' : 'se sumó'} y juega en el próximo turno.`, { quip: pick(QUIPS.late) });
  else log(game, `${pl.name} ${back ? 'volvió' : 'se sumó'} para la próxima partida.`);
}

// Final scores of the room's games, oldest first. Rooms saved before the list only kept the last one.
const MAX_RESULTS = 50;
const pastGames = (game) => game.results || (game.lastResult ? [{ no: Math.max(1, (game.gameNo || 1) - 1), ...game.lastResult }] : []);

// A finished game goes back to the room: same code, same people, same options.
function reopen(game, p) {
  const won = game.winners || [];
  game.results = [...pastGames(game), {
    no: game.gameNo || 1,
    ranking: game.players.map((pl, i) => ({ name: pl.name, score: pl.score, win: won.includes(i) })).sort((a, b) => b.score - a.score),
  }].slice(-MAX_RESULTS);
  delete game.lastResult;
  game.config = G.normConfig(game.config || {});
  game.players.forEach((pl) => Object.assign(pl, { rack: [], score: 0, ready: !!pl.bot }));
  Object.assign(game, {
    status: 'lobby', bag: [], bagTotal: 0, board: G.emptyBoard(), lastMove: null, lastPlaced: [], scoreless: 0, round: 1,
    deadline: null, winner: null, winners: null, endReason: null, host: game.host || 0, rocks: [], powerUsed: false,
  });
  log(game, `${game.players[p].name} volvió a abrir la sala. Pónganse listos para la próxima.`);
}

function say(game, p, text) {
  text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!text) fail('Escribí algo primero.');
  limitRate(game.players[p].token);
  log(game, text, { who: game.players[p].name, by: game.players[p].token });
}
// One reaction per player and entry: the same one again removes it.
function react(game, p, id, emoji) {
  const e = game.log.find((x) => x.id === id);
  if (!e || !G.REACTIONS.includes(emoji)) fail('No se pudo reaccionar.');
  const { token } = game.players[p];
  limitRate(token);
  e.r = e.r || {};
  if (e.r[token] && e.r[token].e === emoji) delete e.r[token];
  else e.r[token] = { e: emoji, name: game.players[p].name };
}
function viewEntry(e, token) {
  const r = Object.entries(e.r || {});
  return {
    id: e.id, t: e.t, text: e.text, who: e.who, big: e.big, quip: e.quip, mine: e.by && e.by === token ? true : undefined,
    r: r.length ? G.REACTIONS.map((x) => {
      const by = r.filter(([, v]) => v.e === x);
      return { e: x, names: by.map(([, v]) => v.name), mine: by.some(([t]) => t === token) };
    }).filter((x) => x.names.length) : undefined,
  };
}

// Old games (before rooms) started as soon as the second player joined.
function legacyJoin(game, name) {
  game.players.push({ name: cleanName(name), token: newToken(), rack: [], score: 0 });
  draw(game, 1);
  game.status = 'playing';
  game.turn = crypto.randomInt(2);
  log(game, `${game.players[1].name} se unió. Empieza ${game.players[game.turn].name}.`);
  return game.players[1].token;
}

function setDeadline(game) {
  const t = cfg(game).turnTime;
  game.deadline = t && game.status === 'playing' ? Date.now() + t * 1000 : null;
}

function snapshot(game) {
  const { players, bag, board, turn, round, scoreless, status, lastPlaced, winner, winners, endReason, rocks } = game;
  return JSON.parse(JSON.stringify({ players, bag, board, turn, round, scoreless, status, lastPlaced, winner, winners: winners || null, endReason: endReason || null, rocks }));
}

function decideWinner(game) {
  const top = Math.max(...game.players.map((pl) => pl.score));
  const best = game.players.map((pl, i) => (pl.score === top ? i : -1)).filter((i) => i >= 0);
  game.winner = best.length === 1 ? best[0] : -1;
  game.winners = best;
  for (const i of best) game.players[i].wins = (game.players[i].wins || 0) + 1;
  log(game, best.length === 1 ? `¡Ganó ${game.players[best[0]].name} con ${top} puntos!` : `¡Empate entre ${names(best.map((i) => game.players[i].name))} con ${top}!`, { big: true, quip: pick(QUIPS.win) });
}

// out: the player who ran out of tiles (or null). reason: 'out' | 'scoreless' | 'target' | 'rounds'
function finish(game, out, reason) {
  const pen = game.players.map((pl) => rackValue(pl.rack));
  if (reason === 'out') {
    const others = pen.reduce((s, v, i) => (i === out ? s : s + v), 0);
    game.players.forEach((pl, i) => { if (i !== out) pl.score -= pen[i]; });
    game.players[out].score += others;
    if (others) log(game, `${game.players[out].name} se quedó sin fichas: suma ${others} y los demás restan lo que les quedó.`);
  } else if (reason === 'scoreless') {
    game.players.forEach((pl, i) => (pl.score -= pen[i]));
    log(game, `${scorelessLimit(game)} turnos seguidos sin puntos: termina la partida. Cada uno resta sus fichas.`);
  } else if (reason === 'rounds') {
    log(game, `Se jugaron las ${cfg(game).rounds} rondas.`);
  }
  game.status = 'finished';
  game.endReason = reason;
  game.deadline = null;
  decideWinner(game);
}

const scorelessLimit = (game) => 3 * game.players.length;
// Moves on to the next player, counts rounds and ends the game when they run out.
// A frozen player loses the turn and it goes on to the one after.
function advance(game, p) {
  endTurn(game, p);
  const n = game.players.length;
  const c = cfg(game);
  for (let k = 0; k < n; k++) {
    game.turn = (p + 1) % n;
    if (game.turn === (game.firstTurn || 0)) game.round = (game.round || 1) + 1;
    if (G.winMode(c) === 'rounds' && game.round > c.rounds) { game.round = c.rounds; finish(game, null, 'rounds'); return; }
    if (c.powers) ageEffects(game);
    const next = game.players[game.turn];
    if (!(c.powers && next.fx && next.fx.frozen)) break;
    next.fx.frozen = false;
    log(game, `❄️ ${next.name} está congelado: pierde este turno.`);
    p = game.turn;
  }
  if (game.scoreless >= scorelessLimit(game)) { finish(game, null, 'scoreless'); return; }
  setDeadline(game);
}

// ---------------------------------------------------------------- powers
// Rooms with the "Poderes" option. The points you score charge maná and XP, and the level opens the shop.
const freshPowers = () => ({ mana: 0, xp: 0, held: [], fx: {}, offer: null });
const rockKeys = (game) => (game.rocks || []).map((x) => G.key(x.r, x.c));
// Rocks and breathers count down one turn at a time.
function ageEffects(game) {
  game.rocks = (game.rocks || []).filter((x) => --x.left > 0);
  for (const pl of game.players) if (pl.fx && pl.fx.safe) pl.fx.safe--;
}
// What lasts only while it is your turn: the ×2, the tiles you took out to choose from, the one power per turn.
function endTurn(game, p) {
  if (!cfg(game).powers) return;
  game.powerUsed = false;
  const pl = game.players[p];
  if (!pl || !pl.fx) return;
  if (pl.offer) { game.bag.push(...pl.offer); shuffle(game.bag); pl.offer = null; }
  pl.fx.double = false;
}
// A rival who was attacked gets a breather: nobody attacks them again until a whole round has gone by,
// so not even the same attacker on their next turn.
function rival(game, p, t) {
  const target = game.players[t];
  if (!Number.isInteger(t) || !target || t === p) fail('Elegí a qué rival.');
  if (target.fx.safe) fail(`${target.name} está en su respiro: recibió un ataque hace menos de una ronda.`);
  return target;
}
function rackIndex(pl, l) {
  const i = pl.rack.indexOf(String(l));
  if (i < 0) fail('Elegí una ficha de tu atril.');
  return i;
}
function usePower(game, p, body) {
  if (!cfg(game).powers) fail('Esta sala juega sin poderes.');
  const id = String(body.id || '');
  const pw = G.POWERS[id];
  if (!pw) fail('Ese poder no existe.');
  if (game.powerUsed) fail('Ya usaste un poder en este turno.');
  const pl = game.players[p];
  if (pl.offer) fail('Primero elegí una de las fichas que sacaste.');
  const held = !!body.held;
  if (held && !pl.held.includes(id)) fail('No tenés ese poder guardado.');
  if (!held && G.levelFor(pl.xp, cfg(game).target) < pw.level) fail(`${pw.name} se desbloquea en el nivel ${pw.level}.`);
  if (!held && pl.mana < pw.cost) fail(`Te falta maná: ${pw.name} cuesta ${pw.cost}.`);
  const me = pl.name;
  let target = null;
  if (id === 'pick') {
    if (!game.bag.length) fail('La bolsa está vacía.');
    pl.offer = game.bag.splice(-3);
    log(game, `${pw.icon} ${me} saca fichas de la bolsa para elegir.`);
  } else if (id === 'steal') {
    target = rival(game, p, Number(body.target));
    if (!target.rack.length) fail(`${target.name} no tiene fichas.`);
    const give = rackIndex(pl, body.give);
    const [got] = target.rack.splice(crypto.randomInt(target.rack.length), 1);
    target.rack.push(pl.rack[give]);
    pl.rack[give] = got;
    log(game, `${pw.icon} ${me} le robó una ficha a ${target.name} y le dejó otra a cambio.`);
  } else if (id === 'blank') {
    if (body.tile === '?') fail('Esa ya es un comodín.');
    const i = rackIndex(pl, body.tile);
    game.bag.push(pl.rack[i]);
    shuffle(game.bag);
    pl.rack[i] = '?';
    log(game, `${pw.icon} ${me} convirtió una ficha en comodín.`);
  } else if (id === 'rock') {
    const [r, c] = Array.isArray(body.cell) ? body.cell.map(Number) : [];
    if (!Number.isInteger(r) || !Number.isInteger(c) || !G.inLimit(r, c)) fail('Elegí una casilla del tablero.');
    if (G.cellAt(game.board, r, c) || rockKeys(game).includes(G.key(r, c))) fail('Esa casilla no está libre.');
    if (G.isEmptyBoard(game.board) && r === G.CENTER && c === G.CENTER) fail('La estrella del centro no se puede tapar.');
    game.rocks.push({ r, c, left: G.ROCK_ROUNDS * game.players.length });
    log(game, `${pw.icon} ${me} puso una piedra en el tablero: nadie juega ahí por ${G.ROCK_ROUNDS} rondas.`);
  } else if (id === 'tax') {
    target = rival(game, p, Number(body.target));
    target.fx.tax = true;
    log(game, `${pw.icon} ${me} le cobró impuesto a ${target.name}: su próxima palabra vale la mitad.`);
  } else if (id === 'double') {
    pl.fx.double = true;
    log(game, `${pw.icon} ${me} activó ×2: la palabra de este turno vale el doble.`);
  } else if (id === 'freeze') {
    target = rival(game, p, Number(body.target));
    target.fx.frozen = true;
    log(game, `${pw.icon} ${me} congeló a ${target.name}: pierde su próximo turno.`);
  }
  if (held) pl.held.splice(pl.held.indexOf(id), 1);
  else pl.mana -= pw.cost;
  game.powerUsed = true;
  if (target) target.fx.safe = game.players.length + 1;
  // the game changed after the last move, so it can no longer be undone
  if (game.lastMove) game.lastMove.upheld = true;
}
// After "Elegir fichas": take one of the tiles in exchange for one of yours, or none. The rest go back to the bag.
function pickOffer(game, p, body) {
  const pl = game.players[p];
  if (!pl.offer) fail('No sacaste fichas para elegir.');
  const i = Number(body.take);
  if (Number.isInteger(i) && i >= 0 && i < pl.offer.length) {
    const j = rackIndex(pl, body.give);
    [pl.rack[j], pl.offer[i]] = [pl.offer[i], pl.rack[j]];
  }
  game.bag.push(...pl.offer);
  shuffle(game.bag);
  pl.offer = null;
}
// What a move gives: XP and maná for the points, and a surprise power for each ⚡ square covered.
function gainPowers(game, p, pts, placed) {
  const pl = game.players[p];
  const before = G.levelFor(pl.xp, cfg(game).target);
  pl.xp += Math.max(0, pts);
  pl.mana += G.manaFor(pts);
  const lv = G.levelFor(pl.xp, cfg(game).target);
  if (lv > before) {
    const open = Object.values(G.POWERS).filter((x) => x.level > before && x.level <= lv).map((x) => x.name);
    log(game, `⬆️ ${pl.name} subió a nivel ${lv}: ya puede comprar ${names(open)}.`);
  }
  for (const t of placed) {
    if (G.premium(t.r, t.c, true) !== 'PW') continue;
    if (pl.held.length >= G.MAX_HELD) { log(game, `⚡ ${pl.name} pisó un rayo, pero ya tiene ${G.MAX_HELD} poderes guardados.`); continue; }
    pl.held.push(pick(Object.keys(G.POWERS)));
    log(game, `⚡ ${pl.name} pisó un rayo y se ganó un poder sorpresa.`);
  }
}

const BIG_MOVE = 25;
function moveMood(ev, unknown) {
  const kind = ev.bingo ? 'bingo' : unknown.length ? 'odd' : ev.score >= BIG_MOVE ? 'big' : ev.score <= 4 ? 'small' : null;
  return kind && { big: ev.bingo || ev.score >= BIG_MOVE || undefined, quip: pick(QUIPS[kind]) };
}

function play(game, p, tiles) {
  const c = cfg(game);
  if (!Array.isArray(tiles) || tiles.length < 1 || tiles.length > c.rack) fail('Jugada inválida.');
  const placed = tiles.map((t) => ({
    r: Number(t.r), c: Number(t.c), l: String(t.l || '').toUpperCase(), b: !!t.b,
  }));
  const pl = game.players[p];
  const rack = [...pl.rack];
  for (const t of placed) {
    const need = t.b ? '?' : t.l;
    const i = rack.indexOf(need);
    if (i < 0) fail(`No tenés la ficha ${need === '?' ? 'comodín' : need}.`);
    rack.splice(i, 1);
  }
  const ev = G.evaluateMove(game.board, placed, { ...G.moveOpts(c), rocks: c.powers ? rockKeys(game) : null });
  if (!ev.ok) fail(ev.error);
  const unknown = c.dict === 'strict' || c.dict === 'warn' ? unknownWords(ev.words.map((w) => w.word)) : [];
  if (c.dict === 'strict' && unknown.length) fail(`${names(unknown)} no está${unknown.length > 1 ? 'n' : ''} en el diccionario. Probá otra jugada.`);

  const snap = snapshot(game);
  for (const t of placed) game.board[G.key(t.r, t.c)] = { l: t.l, b: t.b };
  pl.rack = rack;
  // ×2 and Impuesto change the points of this move; both together leave them as they were
  let pts = ev.score;
  const notes = [];
  if (c.powers && pl.fx.double) { pts *= 2; pl.fx.double = false; notes.push('💥 ×2'); }
  if (c.powers && pl.fx.tax) { pts = Math.floor(pts / 2); pl.fx.tax = false; notes.push('💸 con impuesto'); }
  pl.score += pts;
  game.scoreless = 0;
  draw(game, p);
  game.lastPlaced = placed.map((t) => [t.r, t.c]);
  const words = ev.words.map((w) => w.word);
  const cross = ev.words.filter((w) => !w.main).map((w) => w.word);
  const main = ev.words.filter((w) => w.main).map((w) => w.word);
  game.lastMove = { player: p, words, cross, unknown, score: pts, snapshot: snap };
  const desc = main.length ? main.join(', ') + (cross.length ? ` (y cruzó ${cross.join(', ')})` : '') : words.join(', ');
  log(game, `${pl.name} jugó ${desc} por ${pts} puntos${ev.bingo ? ` (¡las ${c.rack} fichas! +${ev.bingoPts})` : ''}${notes.length ? ` (${notes.join(', ')})` : ''}.`, moveMood({ ...ev, score: pts }, unknown));
  if (c.powers) gainPowers(game, p, pts, placed);
  if (G.winMode(c) === 'target' && pl.score >= c.target) {
    log(game, `${pl.name} llegó a ${c.target} puntos.`);
    finish(game, p, 'target');
  } else if (pl.rack.length === 0 && game.bag.length === 0) finish(game, p, 'out');
  else {
    if (game.bag.length === 0 && snap.bag.length > 0) log(game, 'Se vació la bolsa: el primero que se quede sin fichas termina la partida.');
    advance(game, p);
  }
}

function exchange(game, p, letters) {
  const size = cfg(game).rack;
  if (game.bag.length < size) fail(`Solo se puede cambiar si quedan ${size} o más fichas en la bolsa.`);
  if (!Array.isArray(letters) || !letters.length || letters.length > size) fail('Elegí qué fichas cambiar.');
  const pl = game.players[p];
  const rack = [...pl.rack];
  for (const l of letters) {
    const i = rack.indexOf(String(l));
    if (i < 0) fail('No tenés esa ficha.');
    rack.splice(i, 1);
  }
  pl.rack = rack;
  draw(game, p);
  game.bag.push(...letters.map(String));
  shuffle(game.bag);
  game.scoreless++;
  game.lastMove = null;
  game.lastPlaced = [];
  log(game, `${pl.name} cambió ${letters.length} ficha${letters.length > 1 ? 's' : ''}.`, { quip: pick(QUIPS.swap) });
  advance(game, p);
}

function pass(game, p, why) {
  game.scoreless++;
  game.lastMove = null;
  game.lastPlaced = [];
  const { name } = game.players[p];
  log(game, why === 'time' ? `A ${name} se le acabó el tiempo: pasa.` : why === 'away' ? `${name} no está: se saltea su turno.` : `${name} pasó.`, { quip: pick(QUIPS[why === 'time' ? 'time' : why === 'away' ? 'time' : 'pass']) });
  advance(game, p);
}

// Any other player can reject the last move while it is still the latest thing that happened.
// With two players the rejection is immediate; with more, it goes to a vote.
const VOTE_MS = +process.env.VOTE_MS || 60000;
function challenge(game, p) {
  const lm = game.lastMove;
  if (!G.canReject(cfg(game))) fail('Con el diccionario estricto no se rechazan jugadas.');
  if (!lm || lm.player === p) fail('No hay jugada para rechazar.');
  if (lm.upheld) fail('Esa jugada ya se votó y quedó.');
  if (game.players.length === 2) return reject(game, `${game.players[p].name} rechazó`);
  // Nobody plays during a vote and the turn clock is paused.
  game.vote = { by: p, votes: { [p]: true }, until: Date.now() + VOTE_MS, left: game.deadline ? Math.max(0, game.deadline - Date.now()) : null };
  game.deadline = null;
  log(game, `${game.players[p].name} quiere rechazar ${lm.words.join(', ')}. A votar: hacen falta ${G.rejectNeeded(game.players.length)} de ${game.players.length - 1}.`);
  settleVote(game);
}
function castVote(game, p, yes) {
  if (!game.vote) fail('La votación ya terminó.');
  if (p === game.lastMove.player) fail('No podés votar tu propia jugada.');
  game.vote.votes[p] = yes;
  settleVote(game);
}
// Closes the vote as soon as the result cannot change, or when time is up
// (not voting does not count as a rejection).
function settleVote(game, timeUp) {
  const all = Object.values(game.vote.votes);
  const yes = all.filter(Boolean).length, others = game.players.length - 1;
  const need = G.rejectNeeded(game.players.length);
  if (yes >= need) return reject(game, `Por votación (${yes} de ${others}) se rechazó`);
  if (!timeUp && yes + others - all.length >= need) return;
  const { left } = game.vote;
  delete game.vote;
  game.lastMove.upheld = true;
  if (game.status === 'playing' && left != null) game.deadline = Date.now() + Math.max(left, 15000);
  log(game, `La jugada ${game.lastMove.words.join(', ')} queda: ${yes} de ${others} votaron rechazarla y hacían falta ${need}.`);
}
function reject(game, text) {
  const lm = game.lastMove;
  delete game.vote;
  Object.assign(game, lm.snapshot);
  game.lastMove = null;
  game.lastPlaced = [];
  game.scoreless++;
  const other = game.players[lm.player].name;
  log(game, `${text} ${lm.words.join(', ')}. Las fichas vuelven a ${other}, que pierde el turno.`, { quip: pick(QUIPS.reject) });
  // play continues with whoever follows the author of the move (with two, the one who rejected)
  advance(game, lm.player);
}

// Timed turns: an expired turn is passed automatically (checked whenever someone polls).
// The next player gets their full time.
function tick(game) {
  if (game.status === 'lobby') return maybeStart(game); // someone may have disconnected
  if (game.vote) {
    if (Date.now() <= game.vote.until) return false;
    settleVote(game, true);
    return true;
  }
  if (game.status !== 'playing' || !game.deadline || Date.now() <= game.deadline) return false;
  pass(game, game.turn, 'time');
  return true;
}

// In the room: join, leave, kick, configure, ready.
function joinRoom(game, name) {
  if (game.locked) fail('La sala está cerrada: no entra nadie más.');
  const pl = newPlayer(name);
  touch(pl.token);
  if (game.status === 'lobby') { game.players.push(pl); log(game, `${pl.name} entró a la sala.`); }
  else joinRunning(game, pl);
  return pl.token;
}
// Back from being away: same seat, name and wins.
function comeBack(game, token) {
  const [pl] = game.away.splice(game.away.findIndex((x) => x.token === token), 1);
  pl.ready = false;
  if (game.status === 'lobby') { game.players.push(pl); log(game, `${pl.name} volvió a la sala.`); }
  else joinRunning(game, pl, true);
}
function removePlayer(game, i, text) {
  const wasHost = game.host === i;
  const [pl] = game.players.splice(i, 1);
  log(game, text.replace('$', pl.name));
  if (game.host > i) game.host--;
  if (wasHost) {
    game.host = firstPerson(game);
    if (game.players.length) log(game, `Ahora ${game.players[game.host].name} arma la configuración.`);
  }
  maybeStart(game);
}
// Bots: the host adds them in the room. They are always ready and play on the server.
const BOT_NAMES = ['Rulo', 'Pocha', 'Tito', 'Chela', 'Coco', 'Nina', 'Lalo', 'Mimí', 'Toto', 'Lola', 'Pipo', 'Kuka'];
const MAX_BOTS = 7;
const firstPerson = (game) => Math.max(0, game.players.findIndex((pl) => !pl.bot));
function addBot(game, p) {
  if (p !== game.host) fail('Solo quien armó la sala puede sumar bots.');
  if (game.players.filter((pl) => pl.bot).length >= MAX_BOTS) fail(`Hasta ${MAX_BOTS} bots por sala.`);
  const taken = new Set([...game.players, ...game.away].map((pl) => pl.name));
  const name = '🤖 ' + (BOT_NAMES.find((x) => !taken.has('🤖 ' + x)) || 'Bot ' + (game.players.length + 1));
  game.players.push({ ...newPlayer(name), bot: true, ready: true });
  game.players[p].ready = false; // so the game does not start before they finish adding
  log(game, `${game.players[p].name} sumó a ${name}.`);
  maybeStart(game);
}

// `rev` is the version of the options the player was looking at: nobody accepts options they have not seen.
function setReady(game, p, body) {
  if (body.config && p === game.host) setConfig(game, p, body.config);
  else if (body.ready && Number.isInteger(body.rev) && body.rev !== (game.configRev || 0)) return;
  game.players[p].ready = !!body.ready;
  maybeStart(game);
}
function setConfig(game, p, patch) {
  if (p !== game.host) fail('Solo quien armó la sala puede cambiar la configuración.');
  const next = G.normConfig({ ...game.config, ...(patch || {}) }, game.config);
  if (JSON.stringify(next) === JSON.stringify(game.config)) return;
  game.config = next;
  game.players.forEach((pl) => (pl.ready = !!pl.bot));
  game.configRev = (game.configRev || 0) + 1;
}

// What the clock shows: time left in the vote if there is one, otherwise in the turn.
function clockIn(game) {
  const t = game.vote ? game.vote.until : game.deadline;
  return t ? Math.max(0, t - Date.now()) : null;
}

// Holds a request until the game changes, so the players do not have to keep asking.
// Only looks: if the clock ran out it answers, and the next request does the rest.
const WAIT_MS = +process.env.WAIT_MS || 25000;
const MAX_HELD = 60; // the service takes 80 requests at once and the actions need room
const waiting = new Map(); // id -> Set of functions that wake the held requests
let held = 0;
// Everybody hears about a room at most once per second: changes that come closer together go out as one.
const BEAT = 1000;
const beats = new Map(); // id -> { at, timer } last time the room was told, and the next one if it is already due
function wake(game) {
  const b = beats.get(game.id) || { at: 0, timer: null };
  beats.set(game.id, b);
  if (b.timer) return;
  const tell = () => { b.at = Date.now(); b.timer = null; (waiting.get(game.id) || []).forEach((go) => go()); };
  const ms = b.at + BEAT - Date.now();
  if (ms > 0) b.timer = setTimeout(tell, ms);
  else tell();
}

// What each player is doing right now: it is only shown to the others, never saved and does not count as a change
// in the game. Only the squares with tiles get here, never the letters.
const lives = new Map(); // id -> Map(token -> { cells, swap, typing, turn, n })
let liveSeq = Date.now(); // keeps growing across restarts
const turnKey = (game) => [game.gameNo || 0, game.turn, game.round, game.scoreless, Object.keys(game.board).length].join();
function setLive(game, p, body) {
  const { token, rack } = game.players[p];
  if (!lives.has(game.id)) lives.set(game.id, new Map());
  const turn = game.status === 'playing' && game.turn === p && !game.vote;
  const cells = new Map();
  if (turn && Array.isArray(body.cells)) {
    for (const x of body.cells.slice(0, rack.length)) {
      const [r, c] = Array.isArray(x) ? x : [];
      if (Number.isInteger(r) && Number.isInteger(c) && G.inLimit(r, c) && !G.cellAt(game.board, r, c)) cells.set(G.key(r, c), [r, c]);
    }
  }
  const next = { cells: [...cells.values()], swap: turn && !!body.swap, typing: !!body.typing, turn: turnKey(game) };
  const { n, ...old } = lives.get(game.id).get(token) || { cells: [], swap: false, typing: false, turn: next.turn };
  if (JSON.stringify(old) === JSON.stringify(next)) return;
  lives.get(game.id).set(token, { ...next, n: ++liveSeq });
  wake(game);
}
// Tiles on the board and swaps are only valid during the turn in which they were sent.
function viewLive(game) {
  const here = lives.get(game.id);
  if (!here) return [];
  const now = turnKey(game);
  return game.players.flatMap((pl, p) => {
    const l = here.get(pl.token);
    if (!l || !isOnline(pl)) return [];
    const turn = l.turn === now && game.status === 'playing' && !game.vote;
    const e = { p, cells: turn ? l.cells : [], swap: turn && l.swap, typing: l.typing };
    return e.cells.length || e.swap || e.typing ? [e] : [];
  });
}
// Number of the last thing the others did: a player is not told about what they did themselves.
const liveKey = (game, token) => Math.max(0, ...[...(lives.get(game.id) || [])].map(([t, l]) => (t === token ? 0 : l.n)));

async function waitForNews(game, since, online, live, token, res) {
  if (held >= MAX_HELD) return;
  const until = Date.now() + WAIT_MS;
  let open = true, go = () => {};
  const wakeMe = () => go();
  // news that arrive right after the last ones wait for their turn to go out
  const hold = () => (game.version === since && liveKey(game, token) === live) || !!(beats.get(game.id) || {}).timer;
  res.on('close', () => { open = false; go(); });
  if (!waiting.has(game.id)) waiting.set(game.id, new Set());
  const set = waiting.get(game.id).add(wakeMe);
  held++;
  try {
    while (open && Date.now() < until && hold() && onlineKey(game) === online && clockIn(game) !== 0) {
      if (game.players.some((pl) => pl.token === token)) touch(token);
      await new Promise((ok) => { const t = setTimeout(ok, 1000); go = () => { clearTimeout(t); ok(); }; });
    }
  } finally {
    held--;
    set.delete(wakeMe);
    if (!set.size && waiting.get(game.id) === set) waiting.delete(game.id);
  }
}

function view(game, p, token) {
  const lm = game.lastMove;
  const c = cfg(game);
  return {
    id: game.id, version: game.version, status: game.status, you: p, turn: game.turn,
    config: c, legacy: !game.config, host: game.host || 0, configRev: game.configRev || 0,
    bag: game.bag.length, bagTotal: game.bagTotal || 100, round: game.round || 1,
    deadlineIn: clockIn(game),
    players: game.players.map((pl) => ({
      name: pl.name, score: pl.score, tiles: pl.rack.length, ready: !!pl.ready, wins: pl.wins || 0, ...(pl.bot ? { bot: true } : {}),
      // with powers: level, maná and effects are public; which powers somebody keeps is not, only how many
      ...(c.powers && pl.fx && game.status !== 'lobby' ? { lv: G.levelFor(pl.xp, cfg(game).target), mana: pl.mana, held: pl.held.length, fx: pl.fx } : {}),
    })),
    powers: c.powers && p >= 0 && game.status !== 'lobby' && game.players[p].fx
      ? { xp: game.players[p].xp, held: game.players[p].held, offer: game.players[p].offer, used: !!game.powerUsed, rocks: (game.rocks || []).map((x) => [x.r, x.c, x.left]) }
      : c.powers && game.status !== 'lobby' ? { rocks: (game.rocks || []).map((x) => [x.r, x.c, x.left]) } : null,
    online: game.players.map(isOnline), live: viewLive(game), liveKey: liveKey(game, token), away: !!token && game.away.some((pl) => pl.token === token),
    gameNo: game.gameNo || 0, locked: !!game.locked, results: p >= 0 ? pastGames(game) : [],
    rack: p >= 0 ? game.players[p].rack : [],
    board: game.board, lastPlaced: game.lastPlaced, log: game.log.slice(-80).map((e) => viewEntry(e, token)),
    lastMove: lm ? { player: lm.player, words: lm.words, cross: lm.cross || [], unknown: lm.unknown || [], score: lm.score, upheld: !!lm.upheld } : null,
    vote: game.vote ? { by: game.vote.by, votes: game.vote.votes, needed: G.rejectNeeded(game.players.length) } : null,
    scoreless: game.scoreless, scorelessLimit: scorelessLimit(game),
    canChallenge: p >= 0 && G.canReject(c) && !!lm && lm.player !== p && !game.vote && !lm.upheld &&
      (game.config ? game.status !== 'lobby' : game.status === 'finished' || game.turn === p),
    winner: game.winner, winners: game.winners || (game.winner >= 0 ? [game.winner] : []), endReason: game.endReason || null, next: game.next,
  };
}

// ---------------------------------------------------------------- bots
// What a bot does when it is its turn, or when there is something to vote on. It waits a moment, as a
// person would, and only while some person is connected: a room left alone stops until they come back.
const botTimers = new Map(); // id -> timer
function botsGo(game) {
  if (botTimers.has(game.id) || !botDue(game)) return;
  botTimers.set(game.id, setTimeout(() => {
    botTimers.delete(game.id);
    if (!botDue(game)) return;
    const before = JSON.stringify(game);
    try {
      botAct(game);
    } catch (e) {
      for (const k of Object.keys(game)) delete game[k];
      Object.assign(game, JSON.parse(before));
      console.error('bot:', e.message);
      try { pass(game, game.turn); } catch {} // it should not get stuck
    }
    game.version++;
    wake(game);
    persist(game).catch((e) => console.error(e));
    botsGo(game);
  }, 1200 + crypto.randomInt(1300)));
}
const notVoted = (game) => game.players.findIndex((pl, i) => pl.bot && !(i in game.vote.votes) && i !== game.lastMove.player);
function botDue(game) {
  if (game.status !== 'playing' || !game.players.some((pl) => !pl.bot && isOnline(pl))) return false;
  if (game.vote) return notVoted(game) >= 0;
  return !!game.players[game.turn].bot;
}
// A word that is not in the dictionary: the bots reject it, when the room lets them.
const doubtful = (game) => {
  const lm = game.lastMove;
  return lm && !lm.upheld && G.canReject(cfg(game)) && unknownWords(lm.words).length > 0;
};
function botAct(game) {
  if (game.vote) {
    const i = notVoted(game);
    return castVote(game, i, unknownWords(game.lastMove.words).length > 0);
  }
  const p = game.turn, pl = game.players[p], c = cfg(game);
  if (doubtful(game) && game.lastMove.player !== p) return challenge(game, p);
  const move = Bot.chooseMove(Bot.findMoves(game.board, pl.rack, c, wordsFor(c.bots), c.powers ? rockKeys(game) : []));
  if (move) return play(game, p, move.tiles);
  if (game.bag.length >= c.rack) return exchange(game, p, pl.rack.filter((l) => l !== '?').slice(0, c.rack));
  pass(game, p);
}

// ---------------------------------------------------------------- HTTP
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      data += c;
      if (data.length > 20000) { reject(new UserError('Pedido demasiado grande.')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new UserError('JSON inválido.')); }
    });
    req.on('error', reject);
  });
}

// Compressed, and not sent again while the browser has the current copy.
async function serveStatic(req, res, pathname) {
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!/^[a-z0-9_-]+\.(html|js|css|svg)$/i.test(file)) return send(res, 404, { error: 'No encontrado' });
  try {
    const data = await fsp.readFile(path.join(PUBLIC, file));
    const etag = `W/"${crypto.createHash('sha1').update(data).digest('base64url')}"`;
    const headers = { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (gzip) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(gzip ? zlib.gzipSync(data) : data);
  } catch {
    send(res, 404, { error: 'No encontrado' });
  }
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api','games',id,action]
  const token = String(req.headers['x-token'] || '');

  if (req.method === 'POST' && parts.length === 2 && parts[1] === 'games') {
    const body = await readBody(req);
    const game = await createRoom([{ name: body.name }], body.config);
    log(game, `${game.players[0].name} armó la sala.`);
    await persist(game);
    cache.set(game.id, Promise.resolve(game));
    return send(res, 200, { id: game.id, token: game.players[0].token });
  }

  // Do these words exist? (used to warn while a move is being put together)
  if (req.method === 'GET' && parts[1] === 'words') {
    const list = String(url.searchParams.get('w') || '').toUpperCase().split(',').filter((w) => /^[A-ZÑ]{1,40}$/.test(w)).slice(0, 30);
    return send(res, 200, { words: Object.fromEntries(list.map((w) => [w, WORDS.has(w)])) });
  }

  if (parts[1] !== 'games' || !parts[2]) return send(res, 404, { error: 'No encontrado' });
  const game = await getGame(parts[2]);
  if (!game) return send(res, 404, { error: 'No existe ninguna sala con ese código.' });
  const seat = (t) => (t ? game.players.findIndex((pl) => pl.token === t) : -1);
  if (seat(token) >= 0) touch(token);
  const action = parts[3];

  if (req.method === 'GET' && !action) {
    if (tick(game)) { game.version++; wake(game); await persist(game); }
    botsGo(game);
    const since = Number(url.searchParams.get('since')), online = url.searchParams.get('wait');
    if (since && online) await waitForNews(game, since, online, Number(url.searchParams.get('live')), token, res);
    if (since && since === game.version) {
      return send(res, 200, { unchanged: true, version: game.version, deadlineIn: clockIn(game), online: game.players.map(isOnline), live: viewLive(game), liveKey: liveKey(game, token) });
    }
    return send(res, 200, view(game, seat(token), token));
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido' });

  const body = await readBody(req);
  // saved separately: if the action then fails, the timeout still counts
  if (tick(game)) { game.version++; wake(game); await persist(game); }
  const p = seat(token);
  if (action === 'live') {
    if (p < 0) fail('No estás en esta sala.');
    setLive(game, p, body);
    return send(res, 200, { ok: true });
  }
  const before = JSON.stringify(game);
  let extra = {};
  let me = token;
  try {
    if (action === 'join') {
      if (p >= 0) return send(res, 200, { ...view(game, p, token), token });
      if (token && game.away.some((pl) => pl.token === token)) { touch(token); comeBack(game, token); extra.token = token; }
      else extra.token = game.status === 'waiting' ? legacyJoin(game, body.name) : joinRoom(game, body.name);
      me = extra.token;
    } else if (action === 'lobby') {
      if (p < 0) fail('No sos parte de esta partida.');
      if (game.status !== 'finished') fail('La partida todavía no terminó.');
      if (game.vote) fail('Esperá a que termine la votación.');
      reopen(game, p);
    } else if (action === 'chat' || action === 'react' || action === 'lock') {
      if (p < 0) fail('No estás en esta sala.');
      if (action === 'chat') {
        say(game, p, body.text);
        const l = (lives.get(game.id) || new Map()).get(token);
        if (l) l.typing = false;
      }
      else if (action === 'react') react(game, p, body.id, body.emoji);
      else {
        if (p !== (game.host || 0)) fail('Solo quien armó la sala puede cerrarla.');
        if (game.locked !== !!body.locked) log(game, `${game.players[p].name} ${body.locked ? 'cerró la sala: no entra nadie más' : 'abrió la sala de nuevo'}.`);
        game.locked = !!body.locked;
      }
    } else if (game.status === 'lobby') {
      if (p < 0) fail('No estás en esta sala.');
      if (action === 'ready') setReady(game, p, body);
      else if (action === 'config') setConfig(game, p, body.config);
      else if (action === 'leave') removePlayer(game, p, '$ salió de la sala.');
      else if (action === 'bot') addBot(game, p);
      else if (action === 'kick') {
        if (p !== game.host) fail('Solo quien armó la sala puede sacar jugadores.');
        const i = Number(body.player);
        if (!Number.isInteger(i) || i < 0 || i >= game.players.length || i === p) fail('Jugador inválido.');
        removePlayer(game, i, `${game.players[p].name} sacó a $ de la sala.`);
      } else return send(res, 404, { error: 'Acción desconocida' });
    } else {
      if (p < 0) fail('No sos parte de esta partida.');
      const free = action === 'challenge' || action === 'vote' || action === 'skip';
      if (game.vote && !free) fail('Hay una votación en curso: primero se decide la última jugada.');
      if (game.vote && action === 'challenge') body.reject = true; // two rejected at once: the second one counts as a vote
      if (game.status !== 'playing' && !free) fail('La partida no está en curso.');
      if (!free && game.turn !== p) fail('No es tu turno.');
      if (action === 'skip') {
        if (game.status !== 'playing' || game.vote) fail('Ahora no se puede saltear.');
        if (isOnline(game.players[game.turn])) fail('Sigue conectado: hay que esperar que juegue.');
        pass(game, game.turn, 'away');
      } else if (action === 'play') play(game, p, body.tiles);
      else if (action === 'power') usePower(game, p, body);
      else if (action === 'pick') pickOffer(game, p, body);
      else if (action === 'exchange') exchange(game, p, body.letters);
      else if (action === 'pass') pass(game, p);
      else if (action === 'vote' || (action === 'challenge' && game.vote)) castVote(game, p, !!body.reject);
      else if (action === 'challenge') challenge(game, p);
      else return send(res, 404, { error: 'Acción desconocida' });
    }
  } catch (e) {
    // put the game back as it was if something failed halfway
    for (const k of Object.keys(game)) delete game[k];
    Object.assign(game, JSON.parse(before));
    throw e;
  }
  game.version++;
  wake(game);
  await persist(game);
  botsGo(game);
  return send(res, 200, { ...view(game, seat(me), me), ...extra });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method === 'GET') return await serveStatic(req, res, url.pathname);
    send(res, 404, { error: 'No encontrado' });
  } catch (e) {
    if (e instanceof UserError) return send(res, 400, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Error del servidor. Probá de nuevo.' });
  }
});

server.listen(PORT, () => console.log(`Palabrazo on http://localhost:${PORT} (${BUCKET ? 'GCS: ' + BUCKET : 'local disk'}, ${WORDS.size} words)`));
