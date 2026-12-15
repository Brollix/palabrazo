'use strict';
const http = require('http');
const fs = require('fs');
const zlib = require('zlib');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const G = require('./public/game.js');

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
        const r = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${name}`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + (await gcsAuth()), 'Content-Type': 'application/json' },
          body: JSON.stringify(game),
        });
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

const saving = new Map();
function persist(game) {
  const prev = saving.get(game.id) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => store.save(game));
  saving.set(game.id, next);
  return next;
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
function log(game, text) {
  game.log.push({ t: Date.now(), text });
  if (game.log.length > 300) game.log.splice(0, game.log.length - 300);
}
const rackValue = (rack) => rack.reduce((s, l) => s + (G.VALUES[l] || 0), 0);
const names = (list) => list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' y ' + list[list.length - 1];

// New room: whoever creates it is the host and sets the options.
async function createRoom(players, config, host = 0) {
  const game = {
    id: await freshCode(), createdAt: Date.now(), version: 1, status: 'lobby',
    config: G.normConfig(config), host,
    players: [], bag: [], bagTotal: 0, board: G.emptyBoard(), turn: 0, firstTurn: 0, round: 1,
    scoreless: 0, deadline: null, log: [], lastMove: null, lastPlaced: [], winner: null, endReason: null, next: null,
  };
  for (const pl of players) game.players.push({ name: cleanName(pl.name), token: pl.token || newToken(), rack: [], score: 0, ready: false });
  return game;
}

function startGame(game) {
  const c = cfg(game);
  game.bag = newBag(c, game.players.length);
  game.bagTotal = game.bag.length;
  game.players.forEach((pl, i) => { pl.rack = []; pl.score = 0; draw(game, i); });
  game.status = 'playing';
  game.turn = game.firstTurn = crypto.randomInt(game.players.length);
  game.round = 1;
  setDeadline(game);
  log(game, `¡Arranca la partida con ${game.players.length} jugadores! Empieza ${game.players[game.turn].name}.`);
}
// Starts on its own with at least 2 players and 75% of them ready.
function maybeStart(game) {
  if (game.status !== 'lobby') return;
  const n = game.players.length;
  const ready = game.players.filter((pl) => pl.ready).length;
  if (n >= 2 && ready >= G.readyNeeded(n)) startGame(game);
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
  const { players, bag, board, turn, round, scoreless, status, lastPlaced, winner, winners, endReason } = game;
  return JSON.parse(JSON.stringify({ players, bag, board, turn, round, scoreless, status, lastPlaced, winner, winners: winners || null, endReason: endReason || null }));
}

function decideWinner(game) {
  const top = Math.max(...game.players.map((pl) => pl.score));
  const best = game.players.map((pl, i) => (pl.score === top ? i : -1)).filter((i) => i >= 0);
  game.winner = best.length === 1 ? best[0] : -1;
  game.winners = best;
  log(game, best.length === 1 ? `¡Ganó ${game.players[best[0]].name} con ${top} puntos!` : `¡Empate entre ${names(best.map((i) => game.players[i].name))} con ${top}!`);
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
function advance(game, p) {
  const n = game.players.length;
  game.turn = (p + 1) % n;
  if (game.turn === (game.firstTurn || 0)) game.round = (game.round || 1) + 1;
  const c = cfg(game);
  if (c.win === 'rounds' && game.round > c.rounds) { game.round = c.rounds; finish(game, null, 'rounds'); return; }
  if (game.scoreless >= scorelessLimit(game)) { finish(game, null, 'scoreless'); return; }
  setDeadline(game);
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
  const ev = G.evaluateMove(game.board, placed, G.moveOpts(c));
  if (!ev.ok) fail(ev.error);
  const unknown = c.dict === 'strict' || c.dict === 'warn' ? unknownWords(ev.words.map((w) => w.word)) : [];
  if (c.dict === 'strict' && unknown.length) fail(`${names(unknown)} no está${unknown.length > 1 ? 'n' : ''} en el diccionario. Probá otra jugada.`);

  const snap = snapshot(game);
  for (const t of placed) game.board[G.key(t.r, t.c)] = { l: t.l, b: t.b };
  pl.rack = rack;
  pl.score += ev.score;
  game.scoreless = 0;
  draw(game, p);
  game.lastPlaced = placed.map((t) => [t.r, t.c]);
  const words = ev.words.map((w) => w.word);
  const cross = ev.words.filter((w) => !w.main).map((w) => w.word);
  const main = ev.words.filter((w) => w.main).map((w) => w.word);
  game.lastMove = { player: p, words, cross, unknown, score: ev.score, snapshot: snap };
  const desc = main.length ? main.join(', ') + (cross.length ? ` (y cruzó ${cross.join(', ')})` : '') : words.join(', ');
  log(game, `${pl.name} jugó ${desc} por ${ev.score} puntos${ev.bingo ? ` (¡las ${c.rack} fichas! +${ev.bingoPts})` : ''}.`);
  if (c.win === 'target' && pl.score >= c.target) {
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
  log(game, `${pl.name} cambió ${letters.length} ficha${letters.length > 1 ? 's' : ''}.`);
  advance(game, p);
}

function pass(game, p, why) {
  game.scoreless++;
  game.lastMove = null;
  game.lastPlaced = [];
  log(game, why === 'time' ? `A ${game.players[p].name} se le acabó el tiempo: pasa.` : `${game.players[p].name} pasó.`);
  advance(game, p);
}

// Any other player can reject the last move while it is still the latest thing that happened.
// With two players the rejection is immediate; with more, it goes to a vote.
const VOTE_MS = +process.env.VOTE_MS || 60000;
function challenge(game, p) {
  const lm = game.lastMove;
  if (!cfg(game).challenges) fail('En esta sala no se pueden rechazar jugadas.');
  if (!lm || lm.player === p) fail('No hay jugada para rechazar.');
  if (game.next) fail('Ya empezó la revancha.');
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
  log(game, `${text} ${lm.words.join(', ')}. Las fichas vuelven a ${other}, que pierde el turno.`);
  // play continues with whoever follows the author of the move (with two, the one who rejected)
  advance(game, lm.player);
}

// Timed turns: an expired turn is passed automatically (checked whenever someone polls).
// The next player gets their full time.
function tick(game) {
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
function lobbyJoin(game, name) {
  const pl = { name: cleanName(name), token: newToken(), rack: [], score: 0, ready: false };
  game.players.push(pl);
  log(game, `${pl.name} entró a la sala.`);
  return pl.token;
}
function removePlayer(game, i, text) {
  const wasHost = game.host === i;
  const [pl] = game.players.splice(i, 1);
  log(game, text.replace('$', pl.name));
  if (game.host > i) game.host--;
  if (wasHost) {
    game.host = 0;
    if (game.players.length) log(game, `Ahora ${game.players[0].name} arma la configuración.`);
  }
  maybeStart(game);
}
function setConfig(game, p, patch) {
  if (p !== game.host) fail('Solo quien armó la sala puede cambiar la configuración.');
  const next = G.normConfig({ ...game.config, ...(patch || {}) }, game.config);
  if (JSON.stringify(next) === JSON.stringify(game.config)) return;
  game.config = next;
  game.players.forEach((pl) => (pl.ready = false));
  game.configRev = (game.configRev || 0) + 1;
}

// What the clock shows: time left in the vote if there is one, otherwise in the turn.
function clockIn(game) {
  const t = game.vote ? game.vote.until : game.deadline;
  return t ? Math.max(0, t - Date.now()) : null;
}

function view(game, p) {
  const lm = game.lastMove;
  const c = cfg(game);
  return {
    id: game.id, version: game.version, status: game.status, you: p, turn: game.turn,
    config: c, legacy: !game.config, host: game.host || 0, configRev: game.configRev || 0,
    bag: game.bag.length, bagTotal: game.bagTotal || 100, round: game.round || 1,
    deadlineIn: clockIn(game),
    players: game.players.map((pl) => ({ name: pl.name, score: pl.score, tiles: pl.rack.length, ready: !!pl.ready })),
    rack: p >= 0 ? game.players[p].rack : [],
    board: game.board, lastPlaced: game.lastPlaced, log: game.log.slice(-60),
    lastMove: lm ? { player: lm.player, words: lm.words, cross: lm.cross || [], unknown: lm.unknown || [], score: lm.score, upheld: !!lm.upheld } : null,
    vote: game.vote ? { by: game.vote.by, votes: game.vote.votes, needed: G.rejectNeeded(game.players.length) } : null,
    scoreless: game.scoreless, scorelessLimit: scorelessLimit(game),
    canChallenge: p >= 0 && c.challenges && !!lm && lm.player !== p && !game.next && !game.vote && !lm.upheld &&
      (game.config ? game.status !== 'lobby' : game.status === 'finished' || game.turn === p),
    winner: game.winner, winners: game.winners || (game.winner >= 0 ? [game.winner] : []), endReason: game.endReason || null, next: game.next,
  };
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

async function serveStatic(req, res, pathname) {
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!/^[a-z0-9_-]+\.(html|js|css|svg)$/i.test(file)) return send(res, 404, { error: 'No encontrado' });
  try {
    const data = await fsp.readFile(path.join(PUBLIC, file));
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' });
    res.end(data);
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
  const p = token ? game.players.findIndex((pl) => pl.token === token) : -1;
  const action = parts[3];

  if (req.method === 'GET' && !action) {
    if (tick(game)) { game.version++; await persist(game); }
    const since = Number(url.searchParams.get('since'));
    if (since && since === game.version) return send(res, 200, { unchanged: true, version: game.version, deadlineIn: clockIn(game) });
    return send(res, 200, view(game, p));
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido' });

  const body = await readBody(req);
  // saved separately: if the action then fails, the timeout still counts
  if (tick(game)) { game.version++; await persist(game); }
  const before = JSON.stringify(game);
  let extra = {};
  let me = p;
  try {
    if (action === 'join') {
      if (p >= 0) return send(res, 200, { ...view(game, p), token });
      if (game.status === 'lobby') extra.token = lobbyJoin(game, body.name);
      else if (game.status === 'waiting') extra.token = legacyJoin(game, body.name);
      else fail('La partida ya empezó. Podés mirarla, pero no sumarte.');
      me = game.players.findIndex((pl) => pl.token === extra.token);
    } else if (action === 'rematch') {
      if (p < 0) fail('No sos parte de esta partida.');
      if (game.status !== 'finished') fail('La partida todavía no terminó.');
      if (game.vote) fail('Esperá a que termine la votación.');
      if (!game.next) {
        const host = game.config ? game.host || 0 : p;
        const room = await createRoom(game.players, game.config || {}, host);
        room.players.forEach((pl) => (pl.ready = false));
        log(room, `Revancha de la sala ${game.id}. Pónganse listos para arrancar.`);
        await persist(room);
        cache.set(room.id, Promise.resolve(room));
        game.next = room.id;
        log(game, `${game.players[p].name} armó la revancha.`);
      }
      extra.next = game.next;
    } else if (game.status === 'lobby') {
      if (p < 0) fail('No estás en esta sala.');
      if (action === 'ready') { game.players[p].ready = !!body.ready; maybeStart(game); }
      else if (action === 'config') setConfig(game, p, body.config);
      else if (action === 'leave') { removePlayer(game, p, '$ salió de la sala.'); me = -1; }
      else if (action === 'kick') {
        if (p !== game.host) fail('Solo quien armó la sala puede sacar jugadores.');
        const i = Number(body.player);
        if (!Number.isInteger(i) || i < 0 || i >= game.players.length || i === p) fail('Jugador inválido.');
        removePlayer(game, i, `${game.players[p].name} sacó a $ de la sala.`);
        if (i < p) me = p - 1;
      } else return send(res, 404, { error: 'Acción desconocida' });
    } else {
      if (p < 0) fail('No sos parte de esta partida.');
      const free = action === 'challenge' || action === 'vote';
      if (game.vote && !free) fail('Hay una votación en curso: primero se decide la última jugada.');
      if (game.vote && action === 'challenge') body.reject = true; // two rejected at once: the second one counts as a vote
      if (game.status !== 'playing' && !free) fail('La partida no está en curso.');
      if (!free && game.turn !== p) fail('No es tu turno.');
      if (action === 'play') play(game, p, body.tiles);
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
  await persist(game);
  return send(res, 200, { ...view(game, me), ...extra });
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
