// Rules shared by the server and the browser.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Game = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Borderless board: integer coordinates with the center (★) at 0,0.
  // It is stored as an object: { "r,c": {l, b} }.
  const CENTER = 0, RACK = 7, BINGO = 50, LIMIT = 100, PERIOD = 14;

  // letter: [count, points] (100 tiles in total)
  const TILES = {
    A: [12, 1], E: [12, 1], O: [9, 1], I: [6, 1], S: [6, 1], N: [6, 1], R: [6, 1],
    U: [5, 1], L: [5, 1], T: [4, 1], D: [5, 2], G: [2, 2],
    C: [4, 3], B: [2, 3], M: [2, 3], P: [2, 3],
    H: [2, 4], F: [1, 4], V: [1, 4], Y: [1, 4],
    Q: [1, 5], J: [1, 8], 'Ñ': [1, 8], X: [1, 8], Z: [1, 10],
    '?': [2, 0], // blank
  };
  const VALUES = {};
  for (const k in TILES) VALUES[k] = TILES[k][1];
  const LETTERS = 'ABCDEFGHIJKLMNÑOPQRSTUVWXYZ'.split('');

  // Premium squares: a symmetric 15×15 pattern of our own that repeats every 14 squares in
  // all directions, so the edge of one copy is also the edge of the next.
  const TILE15 = (function () {
    const g = Array.from({ length: 15 }, () => Array(15).fill(''));
    const defs = {
      TP: [[0, 3]],
      DP: [[1, 1], [4, 4], [2, 6], [7, 7]],
      TL: [[1, 5], [5, 5], [3, 7]],
      DL: [[0, 0], [2, 2], [3, 4], [6, 6], [0, 7], [5, 0]],
      PW: [[3, 3], [1, 7]], // ⚡: only exists in rooms with powers
    };
    for (const type in defs) {
      for (const [r, c] of defs[type]) {
        for (const [a, b] of [[r, c], [c, r]]) {
          for (const [x, y] of [[a, b], [14 - a, b], [a, 14 - b], [14 - a, 14 - b]]) g[x][y] = type;
        }
      }
    }
    return g;
  })();
  const mod = (n, m) => ((n % m) + m) % m;
  // powers: true shows the ⚡ squares, which are plain squares otherwise.
  const premium = (r, c, powers) => {
    const t = TILE15[mod(r + 7, PERIOD)][mod(c + 7, PERIOD)];
    return t === 'PW' && !powers ? '' : t;
  };
  const key = (r, c) => r + ',' + c;
  const cellAt = (board, r, c) => board[key(r, c)] || null;
  const emptyBoard = () => ({});
  const isEmptyBoard = (board) => Object.keys(board).length === 0;
  const inLimit = (r, c) => Math.abs(r) <= LIMIT && Math.abs(c) <= LIMIT;

  // Rectangle covered by the placed tiles (null if there are none).
  function bounds(board) {
    let b = null;
    for (const k in board) {
      const [r, c] = k.split(',').map(Number);
      if (!b) b = { r0: r, r1: r, c0: c, c1: c };
      else { b.r0 = Math.min(b.r0, r); b.r1 = Math.max(b.r1, r); b.c0 = Math.min(b.c0, c); b.c1 = Math.max(b.c1, c); }
    }
    return b;
  }

  // Old games stored a 15×15 grid with its center at 7,7.
  function fromGrid(grid) {
    const board = {};
    grid.forEach((row, r) => row.forEach((t, c) => { if (t) board[key(r - 7, c - 7)] = t; }));
    return board;
  }

  // placements: [{r, c, l, b}]  (b = played with a blank)
  // opts: { rack, bingo } taken from the room options. premiums: false scores plain letters (tests).
  // rocks: keys of the squares nobody can play on for now.
  function evaluateMove(board, placements, opts) {
    const o = opts || {};
    const rackSize = o.rack || RACK, bingoPts = o.bingo == null ? BINGO : o.bingo, usePrem = o.premiums !== false;
    const fail = (error) => ({ ok: false, error });
    if (!placements.length) return fail('Poné al menos una ficha.');

    const at = new Map();
    for (const t of placements) {
      if (!Number.isInteger(t.r) || !Number.isInteger(t.c) || !inLimit(t.r, t.c)) return fail('Casilla fuera del tablero.');
      if (!LETTERS.includes(t.l)) return fail('Letra inválida.');
      if (cellAt(board, t.r, t.c)) return fail('Esa casilla ya está ocupada.');
      if (o.rocks && o.rocks.includes(key(t.r, t.c))) return fail('Ahí hay una piedra: no se puede jugar hasta que se vaya.');
      const k = key(t.r, t.c);
      if (at.has(k)) return fail('Hay dos fichas en la misma casilla.');
      at.set(k, t);
    }
    const get = (r, c) => at.get(key(r, c)) || cellAt(board, r, c);

    const rows = new Set(placements.map((t) => t.r));
    const cols = new Set(placements.map((t) => t.c));
    let dir = null;
    if (rows.size === 1 && cols.size > 1) dir = [0, 1];
    else if (cols.size === 1 && rows.size > 1) dir = [1, 0];
    else if (rows.size > 1 && cols.size > 1) return fail('Las fichas tienen que ir en una sola fila o columna.');

    if (dir) {
      const horiz = dir[0] === 0;
      const fixed = horiz ? placements[0].r : placements[0].c;
      const vals = placements.map((t) => (horiz ? t.c : t.r));
      const min = Math.min(...vals), max = Math.max(...vals);
      for (let i = min; i <= max; i++) {
        if (!get(horiz ? fixed : i, horiz ? i : fixed)) return fail('Las fichas tienen que quedar pegadas, sin huecos.');
      }
    }

    if (isEmptyBoard(board)) {
      if (!at.has(key(CENTER, CENTER))) return fail('La primera palabra tiene que pasar por la estrella del centro.');
      if (placements.length < 2) return fail('La primera palabra necesita al menos 2 letras.');
    } else {
      const touches = placements.some((t) =>
        [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dr, dc]) => cellAt(board, t.r + dr, t.c + dc))
      );
      if (!touches) return fail('La palabra tiene que conectarse con las fichas del tablero.');
    }

    function cellsAt(r, c, dr, dc) {
      while (get(r - dr, c - dc)) { r -= dr; c -= dc; }
      const cells = [];
      while (get(r, c)) { cells.push([r, c]); r += dr; c += dc; }
      return cells;
    }
    function score(cells, main) {
      let sum = 0, mult = 1, word = '';
      for (const [r, c] of cells) {
        const t = get(r, c);
        word += t.l;
        let v = t.b ? 0 : VALUES[t.l] || 0;
        if (usePrem && at.has(key(r, c))) {
          const p = premium(r, c);
          if (p === 'DL') v *= 2;
          else if (p === 'TL') v *= 3;
          else if (p === 'DP') mult *= 2;
          else if (p === 'TP') mult *= 3;
        }
        sum += v;
      }
      return { word, score: sum * mult, cells, main };
    }

    // Main word: the one the new tiles run along. Cross words: the ones each new tile
    // forms in the other direction with letters already on the board.
    let main = dir || [0, 1];
    if (!dir && cellsAt(placements[0].r, placements[0].c, 0, 1).length < 2) main = [1, 0];
    const cross = [main[1], main[0]];
    const words = [];
    const first = cellsAt(placements[0].r, placements[0].c, main[0], main[1]);
    if (first.length > 1) words.push(score(first, true));
    for (const t of placements) {
      const cells = cellsAt(t.r, t.c, cross[0], cross[1]);
      if (cells.length > 1) words.push(score(cells, false));
    }
    if (!words.length) return fail('Formá una palabra de al menos 2 letras.');

    const bingo = placements.length === rackSize && bingoPts > 0;
    const total = words.reduce((s, w) => s + w.score, 0) + (bingo ? bingoPts : 0);
    return { ok: true, words, score: total, bingo, bingoPts };
  }

  const REACTIONS = ['😂', '🔥', '👏', '🤨', '💀', '🧠'];

  // ---- room options
  // Allowed values for each option. DEFAULTS is used when one is missing or invalid.
  const OPTIONS = {
    rack: [5, 7, 9],
    target: [100, 150, 200, 250, 300],
    turnTime: [0, 60, 120],
    blanks: [0, 2, 4],
    bingo: [0, 25, 50],
    dict: ['strict', 'warn', 'off'],
    powers: [false, true],
    bots: ['easy', 'normal', 'hard'],
  };
  // How many words the bots of each level know (tools/build-levels.js). An adult uses some 6,000-10,000
  // words and understands some 15,000-30,000.
  const BOT_WORDS = { easy: 3000, normal: 8000, hard: 20000 };
  const DEFAULTS = {
    rack: 7, target: 150, turnTime: 0,
    blanks: 2, bingo: 50, dict: 'strict', powers: false, bots: 'normal',
  };
  function normConfig(c, base) {
    const out = {};
    const b = base || DEFAULTS;
    for (const k in OPTIONS) {
      const v = c && c[k];
      out[k] = OPTIONS[k].includes(v) ? v : b[k];
    }
    return out;
  }
  // Games from before rooms existed: 2 players, classic rules.
  const LEGACY = { ...normConfig({ dict: 'off' }), win: 'classic' };
  // Rooms are always a race to a score. Games started before that keep their own way to win.
  const winMode = (cfg) => cfg.win || 'target';
  const moveOpts = (cfg) => ({ rack: cfg.rack, bingo: cfg.bingo });
  // A strict dictionary already decides what is valid. Otherwise the players do, by rejecting moves.
  const canReject = (cfg) => cfg.dict !== 'strict';
  // Tiles needed for somebody to reach the target, measured with tools/simulate-bag.js. It grows a
  // bit slower than the group, because with more players the fastest one gets there sooner.
  function bagTiles(cfg, players) {
    const n = Math.max(2, players);
    return n * cfg.rack + cfg.target * 0.25 * n ** 0.85;
  }
  // How many of each letter go in the bag. The blanks option is the count for each player.
  function bagCounts(cfg, players = 2) {
    const f = bagTiles(cfg, players) / 100;
    const out = {};
    for (const l in TILES) out[l] = l === '?' ? cfg.blanks * Math.max(2, players) : Math.max(1, Math.round(TILES[l][0] * f));
    return out;
  }
  const bagSize = (cfg, players) => Object.values(bagCounts(cfg, players)).reduce((s, n) => s + n, 0);
  // Turns each player takes until somebody reaches the target, for casual players. Measured with
  // tools/simulate-bag.js: the number of players and the rack size barely change it.
  const roundsFor = (cfg) => Math.ceil(cfg.target / 20);
  // How long a game lasts if everybody uses all of their time, in seconds. 0 without a turn limit.
  const gameTime = (cfg, players) => roundsFor(cfg) * Math.max(2, players) * cfg.turnTime;
  // Ready players needed to start: 75% rounded up, at least 2.
  // Bots are always ready and do not count: with bots, people = the connected people and all = everybody.
  const readyNeeded = (people, all = people) => Math.min(people, Math.max(all > people ? 1 : 2, Math.ceil(people * 0.75)));
  // Votes needed to reject a move: 2/3 of the other players (n = all players, author included).
  const rejectNeeded = (n) => Math.ceil(((n - 1) * 2) / 3);

  // ---- powers (rooms with the option on)
  // Every point scored is 1 XP and half a maná. XP only grows and sets the level; maná is spent in the shop.
  // Prices, levels and ⚡ squares measured with tools/simulate-powers.js.
  // target: what the power is aimed at. 'player': a rival; 'cell': an empty square; 'tile': a tile of your rack.
  const POWERS = {
    pick: { name: 'Elegir fichas', icon: '🎴', level: 1, cost: 8, target: 'self', text: 'Ves 3 fichas de la bolsa y cambiás una de tu atril por la que quieras.' },
    steal: { name: 'Robar ficha', icon: '🫳', level: 1, cost: 12, target: 'player', text: 'Le sacás una ficha al azar a un rival y le das una tuya a elección.' },
    blank: { name: 'Comodín al toque', icon: '🃏', level: 2, cost: 12, target: 'tile', text: 'Una ficha de tu atril se vuelve comodín.' },
    rock: { name: 'Bloqueo', icon: '🪨', level: 2, cost: 12, target: 'cell', text: 'Ponés una piedra en una casilla vacía: nadie juega ahí por 3 rondas.' },
    tax: { name: 'Impuesto', icon: '💸', level: 2, cost: 18, target: 'player', text: 'La próxima palabra de un rival vale la mitad.' },
    double: { name: '×2 a tu palabra', icon: '💥', level: 3, cost: 18, target: 'self', text: 'La palabra que juegues en este turno vale el doble.' },
    freeze: { name: 'Congelar', icon: '❄️', level: 3, cost: 25, target: 'player', text: 'Un rival pierde su próximo turno.' },
  };
  // XP needed for level 2 and 3, as a share of the room's target, so every game length gets to use them.
  const LEVELS = [0.2, 0.5];
  const levelXP = (target) => [0, ...LEVELS.map((f) => Math.round((target || DEFAULTS.target) * f))];
  const levelFor = (xp, target) => levelXP(target).filter((x) => (xp || 0) >= x).length;
  const ROCK_ROUNDS = 3, MAX_HELD = 2;
  const manaFor = (points) => Math.max(0, Math.floor(points / 2));

  return {
    CENTER, RACK, BINGO, LIMIT, TILES, VALUES, LETTERS, premium, key, cellAt, emptyBoard, isEmptyBoard, inLimit, bounds, fromGrid, evaluateMove,
    POWERS, LEVELS, ROCK_ROUNDS, MAX_HELD, levelXP, levelFor, manaFor,
    REACTIONS, OPTIONS, DEFAULTS, BOT_WORDS, LEGACY, normConfig, winMode, moveOpts, canReject, bagCounts, bagSize, roundsFor, gameTime, readyNeeded, rejectNeeded,
  };
});
