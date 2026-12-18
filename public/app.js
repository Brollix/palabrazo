'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- local storage
const LS = 'palabrazo.games';
const local = {
  all() { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } },
  get(id) { return this.all()[id]; },
  set(id, v) { const a = this.all(); a[id] = { ...a[id], ...v }; localStorage.setItem(LS, JSON.stringify(a)); },
  del(id) { const a = this.all(); delete a[id]; localStorage.setItem(LS, JSON.stringify(a)); },
};
const myName = () => localStorage.getItem('palabrazo.name') || '';
const saveName = (n) => localStorage.setItem('palabrazo.name', n);

// ---------------------------------------------------------------- state
const S = {
  id: null, token: null, g: null, version: 0, loop: 0,
  rack: [],      // [{id, l}] in the order the player chose
  pending: [],   // [{r, c, l, b, tid}]
  sel: null,     // id of the selected tile
  exch: null,    // Set of ids to swap (exchange mode)
  cursor: null,  // {r, c, dir:'h'|'v'}
  nextId: 1, busy: false,
  cfg: null,     // options the host changed that the server has not confirmed yet
  cfgDue: false, // it is time to send them
  want: null,    // ready mark that the server has not confirmed yet
  syncing: false, // a request with the mark or the options is on its way
  news: 0,       // when something last changed
  ctl: null,     // AbortController of the request waiting for news
  react: null,   // id of the chat entry with the emoji picker open
  seen: 0,       // last chat entry read
  typing: false, // writing in the chat right now
  shown: '',     // what the others already know about what this player is doing
  aim: null,     // power waiting for a square of the board (Bloqueo)
};

async function api(path, body, token = S.token, signal) {
  const r = await fetch('/api' + path, {
    signal,
    method: body !== undefined ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Token': token || '' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({ error: 'Error de conexión.' }));
  if (!r.ok) { const e = new Error(j.error || 'Error ' + r.status); e.status = r.status; throw e; }
  return j;
}

// ---------------------------------------------------------------- UI helpers
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 3200);
}
function modal(msg, buttons, bodyEl) {
  return new Promise((resolve) => {
    const m = $('#modal');
    $('#modalMsg').innerHTML = msg;
    const body = $('#modalBody'); body.innerHTML = ''; if (bodyEl) body.append(bodyEl);
    const btns = $('#modalBtns'); btns.innerHTML = '';
    const close = (v) => { m.hidden = true; document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    document.addEventListener('keydown', onKey, true);
    m.onclick = (e) => { if (e.target === m) close(null); };
    for (const b of buttons) {
      const el = document.createElement('button');
      el.className = 'btn' + (b.cls ? ' ' + b.cls : '');
      el.textContent = b.label;
      el.onclick = () => close(b.value);
      btns.append(el);
    }
    if (bodyEl) bodyEl.addEventListener('pick', (e) => close(e.detail));
    m.hidden = false;
    const focus = btns.querySelector('.primary') || btns.lastChild;
    if (focus) focus.focus();
  });
}
const confirmAsk = (msg, yes, cls = 'primary') => modal(msg, [{ label: 'Cancelar', value: false }, { label: yes, value: true, cls }]);
function pickLetter() {
  const grid = document.createElement('div');
  grid.className = 'letters';
  for (const l of Game.LETTERS) {
    const b = document.createElement('button');
    b.textContent = l;
    b.onclick = () => grid.dispatchEvent(new CustomEvent('pick', { detail: l }));
    grid.append(b);
  }
  return modal('¿Qué letra querés que sea el comodín?', [{ label: 'Cancelar', value: null }], grid);
}
const modalOpen = () => !$('#modal').hidden || rulesOpen();

// The rules open on top of everything and never take room on the page.
const rulesEl = $('#rules');
const rulesOpen = () => !rulesEl.hidden;
const hasGoal = () => !!S.g && (S.g.status === 'playing' || S.g.status === 'finished');
let rulesFrom = null; // what had the focus before
function openRules(on, tab = 'how') {
  if (on === rulesOpen()) return;
  if (on) { rulesFrom = document.activeElement; rulesTab(tab); }
  rulesEl.hidden = !on;
  for (const s of ['.top', 'main', '#panel']) $(s).inert = on; // the keyboard stays inside
  if (on) $('#rules .box').focus();
  else if (rulesFrom && rulesFrom.isConnected) rulesFrom.focus({ preventScroll: true });
}
function rulesTab(tab) {
  if (!hasGoal()) tab = 'how';
  $('#rulesTabs').hidden = !hasGoal();
  for (const b of $('#rulesTabs').children) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  $('#howBody').hidden = tab !== 'how';
  $('#goalBody').hidden = tab !== 'goal';
  $('#rules .rules-body').scrollTop = 0;
}
$('#rulesBtn').onclick = $('#panelRulesBtn').onclick = $('#homeRules').onclick = () => openRules(true);
$('#rulesClose').onclick = () => openRules(false);
rulesEl.onclick = (e) => { if (e.target === rulesEl) openRules(false); };
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !rulesOpen() || !$('#modal').hidden) return;
  e.stopImmediatePropagation();
  openRules(false);
}, true);
$('#rulesTabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) rulesTab(b.dataset.tab); };
function show(section) {
  for (const s of ['home', 'lobby', 'game', 'missing']) $('#' + s).hidden = s !== section;
  S.section = section;
  const inRoom = section === 'lobby' || section === 'game';
  $('#chatBtn').hidden = $('#menuBtn').hidden = $('#rulesBtn').hidden = !inRoom;
  document.documentElement.classList.toggle('in-room', inRoom);
}

// ---------------------------------------------------------------- navigation
function route() {
  const p = new URLSearchParams(location.hash.slice(1));
  const id = p.get('g');
  const t = p.get('t');
  if (id && t) { local.set(id, { token: t }); history.replaceState(null, '', '#g=' + id); }
  S.loop++;
  Object.assign(S, { id, g: null, version: 0, rack: [], pending: [], sel: null, exch: null, cursor: null, react: null, seen: 0, cfg: null, cfgDue: false, want: null, syncing: false, news: Date.now(), typing: false, shown: '' });
  if (S.ctl) S.ctl.abort();
  openChat(false);
  openPanel(false);
  openRules(false);
  $('#roomInfo').textContent = 'Sala'; $('#roomSub').hidden = true;
  for (const b of ['#copyGameLink', '#panelDanger']) $(b).hidden = true;
  $('#chatLog').innerHTML = ''; $('#chatLog')._html = null; $('#chatBadge').hidden = true;
  document.title = 'Palabrazo';
  if (!id) return renderHome();
  const saved = local.get(id) || {};
  S.token = saved.token || null;
  clearTimeout(cfgTimer); cfgTimer = null;
  clearTimeout(liveTimer); liveTimer = null;
  if (S.autoJoin !== id) S.autoJoin = null;
  const roomish = id.length === 4 && !['playing', 'finished'].includes(saved.status);
  show(roomish ? 'lobby' : 'game');
  if (roomish) { $('#roomCode').textContent = id.toUpperCase(); $('#lobbyPlayers').innerHTML = '<li class="muted">Cargando…</li>'; }
  B = null;
  setWindow(windowFor(null));
  resetZoom();
  S.fitPending = true;
  $('#players').innerHTML = '<div class="muted">Cargando…</div>'; $('#players')._html = $('#players')._turn = null;
  poll(S.loop);
}
window.addEventListener('hashchange', route);

// The server holds each request until something changes (25 s at most), so news arrive at once with
// few requests. After 10 minutes without any, it goes back to asking now and then.
async function poll(loop) {
  let fails = 0;
  while (loop === S.loop) {
    const asked = Date.now(), since = S.version, idle = asked - S.news > 600000;
    const ctl = (S.ctl = new AbortController());
    const timer = setTimeout(() => ctl.abort(), 40000);
    let changed = false;
    try {
      const online = S.g ? S.g.online.map(Number).join('') : '';
      const g = await api(`/games/${S.id}?since=${since}${since && !idle ? `&wait=${online}&live=${S.g.liveKey || 0}` : ''}`, undefined, S.token, ctl.signal);
      if (loop !== S.loop) return;
      fails = 0; $('#netStatus').textContent = '';
      if (g.unchanged) {
        if (g.version === S.version) setClock(g.deadlineIn);
        if (S.g && g.version === S.version && (String(g.online) !== String(S.g.online) || g.liveKey !== S.g.liveKey)) {
          changed = true;
          if (g.liveKey !== S.g.liveKey) S.news = Date.now();
          Object.assign(S.g, { online: g.online, live: g.live, liveKey: g.liveKey });
          render();
        }
      }
      // an answer to one of our own actions may have arrived first
      else if (g.version > S.version || (g.version !== S.version && since === S.version)) { changed = true; S.news = Date.now(); apply(g); }
      else changed = true;
    } catch (e) {
      if (loop !== S.loop) return;
      if (e.status === 404) { show('missing'); return; }
      if (++fails > 1) $('#netStatus').textContent = 'Reconectando…';
    } finally { clearTimeout(timer); }
    // An early answer without news means the server is not holding requests: do not hammer it.
    await sleep(fails ? 4000 : idle ? 30000 : changed || Date.now() - asked > 2000 ? 100 : 2000);
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !S.id) return;
  S.loop++; S.news = Date.now();
  if (S.ctl) S.ctl.abort(); // it may have died while the phone was asleep
  poll(S.loop);
});

function apply(g) {
  const prev = S.g;
  if (prev && prev.id === g.id && g.version < S.version) return; // late answer: we already have something newer
  S.g = g; S.version = g.version;
  if (S.aim && !myTurn()) S.aim = null;
  const fx = (pl) => (pl && pl.fx) || {};
  if (prev && prev.id === g.id && g.you >= 0 && prev.you === g.you) {
    const was = fx(prev.players[g.you]), now = fx(g.players[g.you]);
    if (now.frozen && !was.frozen) toast('❄️ Te congelaron: perdés tu próximo turno.');
    else if (now.tax && !was.tax) toast('💸 Te cobraron impuesto: tu próxima palabra vale la mitad.');
  }
  S.shown = JSON.stringify(doing((g.live || []).find((x) => x.p === g.you)));
  if (g.status !== 'lobby') S.cfg = S.want = null;
  setClock(g.deadlineIn);
  S.pending = S.pending.filter((p) => !Game.cellAt(g.board, p.r, p.c));
  syncRack(g.rack);
  if (S.cursor && Game.cellAt(g.board, S.cursor.r, S.cursor.c)) S.cursor = null;
  const section = g.status === 'lobby' ? 'lobby' : 'game';
  placeChat(section);
  if (S.section !== section) { show(section); if (section === 'game') { B = null; S.fitPending = true; } }
  setWindow(windowFor(g.board));
  if (S.fitPending && section === 'game') { S.fitPending = false; fitTiles(); }
  if (g.you >= 0) {
    const names = g.players.map((p) => p.name).join(g.players.length === 2 ? ' vs ' : ', ');
    local.set(g.id, { label: g.status === 'lobby' ? `Sala ${g.id} · ${names}` : names + (g.status === 'waiting' ? ' (esperando)' : ''), ts: Date.now(), status: g.status, host: g.you === g.host });
  }
  if (prev && prev.id === g.id) {
    if (prev.status === 'lobby' && g.status === 'playing') { toast('¡Arrancó la partida!'); if (navigator.vibrate) navigator.vibrate(100); }
    else if (prev.status === 'finished' && g.status === 'lobby') toast('De vuelta en la sala: pónganse listos para la próxima.');
    else if (prev.status === 'finished' && g.status === 'playing') toast('Se rechazó la última jugada: la partida sigue.');
    else if (g.status === 'lobby' && prev.configRev !== g.configRev && g.you !== g.host && g.you >= 0 && prev.you >= 0 && prev.players[prev.you].ready) toast(`${g.players[g.host].name} cambió la configuración: volvé a ponerte listo.`);
    else if (g.status === 'lobby' && prev.you >= 0 && g.you < 0 && !g.away && !S.leaving) toast('Te sacaron de la sala.');
  }
  // vote: tell the player when it starts and how it ended
  if (prev && prev.id === g.id) {
    if (g.vote && !prev.vote && g.vote.by !== g.you) {
      toast(`${g.players[g.vote.by].name} quiere rechazar la última jugada.`);
      if (navigator.vibrate) navigator.vibrate([100, 60, 100]);
    } else if (prev.vote && !g.vote) {
      const e = [...g.log].reverse().find((x) => !x.who && /^(Por votación|La jugada )/.test(x.text));
      if (e) toast(e.text);
    }
  }
  // A game started while this player was disconnected: they get their seat back on their own.
  if (g.away) joinRoom();
  else if (g.status !== 'waiting' && !g.locked && g.you < 0 && S.autoJoin === g.id && myName()) { S.autoJoin = null; joinRoom(myName()); }
  const mine = g.status === 'playing' && g.turn === g.you;
  document.title = (mine ? '● Tu turno — ' : '') + 'Palabrazo';
  if (prev && mine && !(prev.status === 'playing' && prev.turn === prev.you)) {
    toast('¡Te toca!');
    if (navigator.vibrate) navigator.vibrate(150);
    S.arrive = true;
    setTimeout(() => { S.arrive = false; $('#turnbar').classList.remove('arrive'); }, 2200);
  }
  render();
  cues(prev, g);
}

// Sounds, and the points that rise from the board, for what changed since the last answer.
function cues(prev, g) {
  if (!prev || prev.id !== g.id) return;
  const me = g.you, top = (log) => (log.length ? log[log.length - 1].id : 0);
  if (g.log.some((e) => e.who && !e.mine && e.id > top(prev.log))) Fx.sound('chat');
  if (prev.status !== 'playing' && g.status === 'playing') return Fx.sound('start');
  if (prev.status === 'playing' && g.status === 'finished') {
    const ws = g.winners && g.winners.length ? g.winners : g.winner >= 0 ? [g.winner] : [];
    return Fx.sound(me >= 0 && !ws.includes(me) ? 'lose' : 'win', 0.3);
  }
  if (g.status !== 'playing') return;
  if (g.vote && !prev.vote && g.vote.by !== me) Fx.sound('vote');
  let wait = 0;
  const placed = g.lastPlaced || [];
  if (g.lastMove && placed.length && JSON.stringify(placed) !== JSON.stringify(prev.lastPlaced || [])) {
    const p = g.lastMove.player, gain = g.players[p].score - (prev.players[p] ? prev.players[p].score : 0);
    Fx.sound(p === me ? 'play' : 'move', 0, gain);
    if (gain > 0) floatPts(placed, gain);
    wait = 0.4;
  }
  if (me >= 0 && prev.you === me && prev.players[me]) {
    const a = prev.players[me], b = g.players[me], fa = a.fx || {}, fb = b.fx || {};
    if (a.lv && b.lv > a.lv) Fx.sound('level', wait + 0.3);
    else if (b.held > (a.held || 0)) Fx.sound('gain', wait + 0.3);
    if ((fb.frozen && !fa.frozen) || (fb.tax && !fa.tax)) Fx.sound('hit');
  }
  if (g.turn === me && !(prev.status === 'playing' && prev.turn === prev.you)) Fx.sound('turn', wait);
}
function floatPts(cells, n) {
  const v = vp.getBoundingClientRect();
  const rs = cells.map(([r, c]) => cellEl(r, c)).filter(Boolean).map((el) => el.getBoundingClientRect());
  if (!rs.length || !v.width || S.section !== 'game') return;
  const x = rs.reduce((sum, r) => sum + r.left + r.width / 2, 0) / rs.length;
  const y = Math.min(...rs.map((r) => r.top));
  Fx.float('+' + n, clamp(x, v.left + 30, v.right - 30), clamp(y, v.top + 30, v.bottom - 30));
}

// What this player is doing, for the others to see: squares with tiles (never which ones), swapping, writing.
// It goes out at most once per second, and only when it changed and somebody is there to see it.
const doing = (x) => ({ cells: (x && x.cells) || [], swap: !!(x && x.swap), typing: !!(x && x.typing) });
let liveTimer = null, liveAt = 0, liveBusy = false;
function liveNow() {
  const mine = myTurn();
  return doing({ cells: mine ? S.pending.map((p) => [p.r, p.c]) : [], swap: mine && !!S.exch, typing: S.typing });
}
function showLive() {
  const g = S.g;
  if (!g || g.you < 0 || liveTimer || liveBusy || JSON.stringify(liveNow()) === S.shown) return;
  if (!g.online.some((on, i) => on && i !== g.you)) return;
  liveTimer = setTimeout(sendLive, Math.max(0, liveAt + 1000 - Date.now()));
}
async function sendLive() {
  liveTimer = null;
  const { id } = S, now = liveNow(), text = JSON.stringify(now);
  if (!S.g || text === S.shown) return;
  liveBusy = true; liveAt = Date.now();
  try {
    await api(`/games/${id}/live`, now);
    if (id === S.id) S.shown = text;
  } catch { liveAt = Date.now() + 2000; } // it is not worth a message: it tries again in a while
  finally { liveBusy = false; showLive(); }
}
// What the others are doing
const others = () => (S.g.live || []).filter((x) => x.p !== S.g.you);

function syncRack(letters) {
  const pool = [...letters];
  const kept = [];
  for (const t of S.rack) {
    const i = pool.indexOf(t.l);
    if (i >= 0) { pool.splice(i, 1); kept.push(t); }
  }
  for (const l of pool) kept.push({ id: S.nextId++, l });
  S.rack = kept;
  const ids = new Set(kept.map((t) => t.id));
  S.pending = S.pending.filter((p) => ids.has(p.tid));
  if (S.sel && !ids.has(S.sel)) S.sel = null;
  if (S.exch) for (const id of S.exch) if (!ids.has(id)) S.exch.delete(id);
}

// ---------------------------------------------------------------- home
function renderHome() {
  show('home');
  $('#homeName').value = myName();
  renderMyGames();
  if (myRooms().length) findMyRoom().then(() => { if (S.section === 'home') renderMyGames(); }, () => {});
}
function renderMyGames() {
  const games = Object.entries(local.all()).filter(([, v]) => v.token).sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0)).slice(0, 12);
  renderCreate();
  $('#myGamesCard').hidden = !games.length;
  $('#myGames').innerHTML = games.map(([id, v]) => `<li><a href="#g=${esc(id)}"><span>${esc(v.label || id)}</span><span class="when">${{ finished: 'terminada', waiting: 'esperando', lobby: 'en sala' }[v.status] || 'en curso'}</span></a></li>`).join('');
}
// If you already have a room that has not started, go back to it instead of creating another.
const myRooms = () => Object.entries(local.all()).filter(([, v]) => v.token && v.status === 'lobby' && v.host !== false).sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0));
function renderCreate() {
  const r = myRooms()[0];
  $('#createBtn').textContent = r ? `Volver a tu sala ${r[0]}` : 'Armar una sala';
  $('#createOr').textContent = r ? 'ya tenés una sala armada' : 'o armá una sala nueva';
}
// What is stored may be stale (started, kicked, gone), so it is checked with the server.
async function findMyRoom() {
  for (const [id, v] of myRooms()) {
    try {
      const g = await api('/games/' + id, undefined, v.token);
      if (g.status === 'lobby' && g.you >= 0 && g.you === g.host) return id;
      local.set(id, { status: g.status, host: false });
    } catch (e) {
      if (e.status !== 404) throw e;
      local.del(id);
    }
  }
  return null;
}
$('#createBtn').onclick = async () => {
  const btn = $('#createBtn');
  btn.disabled = true;
  try {
    const had = myRooms().length > 0;
    const open = await findMyRoom();
    if (open) { location.hash = 'g=' + open; return; }
    if (had) { renderMyGames(); return toast('Esa sala ya no está abierta. Podés armar otra.'); }
    const name = $('#homeName').value.trim();
    if (!name) { $('#homeName').focus(); return toast('Poné tu nombre.'); }
    saveName(name);
    const { id, token } = await api('/games', { name });
    local.set(id, { token, ts: Date.now(), label: `Sala ${id} · ${name}`, status: 'lobby', host: true });
    location.hash = 'g=' + id;
  } catch (e) { toast(e.message); } finally { btn.disabled = false; }
};
$('#homeName').onkeydown = (e) => { if (e.key === 'Enter') $($('#homeCode').value.trim() ? '#codeBtn' : '#createBtn').click(); };
$('#codeBtn').onclick = () => {
  const code = $('#homeCode').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 4) { $('#homeCode').focus(); return toast('El código tiene 4 letras o números.'); }
  const name = $('#homeName').value.trim();
  if (name) saveName(name);
  S.autoJoin = code;
  location.hash = 'g=' + code;
};
$('#homeCode').oninput = (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); };
$('#homeCode').onkeydown = (e) => { if (e.key === 'Enter') $('#codeBtn').click(); };

// ---------------------------------------------------------------- room
const roomLink = () => `${location.origin}/#g=${S.g.id}`;
// On a computer copying is enough: sharing only makes sense on a phone.
const canShare = () => !!navigator.share && matchMedia('(hover: none) and (pointer: coarse)').matches;
// What can be configured, in display order.
const CFG_UI = [
  { k: 'target', label: 'Puntaje para ganar', hint: (c, n) => `${winText(c)}. La bolsa se calcula sola: <b>${Game.bagSize(c, n)}</b> fichas para ${Math.max(2, n)} jugadores.` },
  { k: 'rack', label: 'Fichas en el atril' },
  { k: 'turnTime', label: 'Tiempo por turno', fmt: (v) => (v ? (v % 60 ? v + ' s' : v / 60 + ' min') : 'Sin límite'), hint: timeText },
  { k: 'blanks', label: 'Comodines', fmt: (v, c, n) => (v ? `${{ 2: 'Normal', 4: 'Muchos' }[v]} (${Game.bagCounts({ ...c, blanks: v }, n)['?']})` : 'Ninguno') },
  { k: 'bingo', label: 'Premio por usar todas las fichas', fmt: (v) => (v ? '+' + v : 'Sin premio') },
  { k: 'powers', label: 'Poderes', fmt: (v) => (v ? 'Con poderes' : 'Sin poderes'), hint: (c) => (c.powers ? 'Tus puntos te dan maná ✨ y experiencia: subís de nivel y comprás poderes y ataques. Las casillas ⚡ regalan uno sorpresa.' : '') },
  { k: 'bots', label: 'Nivel de los bots', show: (g) => g.players.some((p) => p.bot), opts: { easy: 'Fácil', normal: 'Normal', hard: 'Difícil' }, hint: (c) => BOTS_TXT[c.bots] },
  { k: 'dict', label: 'Diccionario', opts: { strict: 'Estricto', warn: 'Solo avisa', off: 'Sin diccionario' }, hint: (c) => DICT_TXT[c.dict] },
];
const BOTS_TXT = {
  easy: 'Conocen unas <b>3.000</b> palabras: las de todos los días.',
  normal: 'Conocen unas <b>8.000</b> palabras: las que usa una persona promedio.',
  hard: 'Conocen unas <b>20.000</b> palabras: también las que una persona promedio entiende aunque no las use.',
};
const DICT_TXT = {
  strict: 'Solo se pueden jugar palabras que estén en el diccionario (conjugaciones incluidas).',
  warn: 'Marca las palabras que no encuentra, pero deja jugarlas. Los demás pueden rechazar la jugada.',
  off: 'No revisa nada: deciden ustedes, rechazando jugadas.',
};
function timeText(c, n) {
  if (!c.turnTime) return '';
  const min = Math.max(5, Math.round(Game.gameTime(c, n) / 300) * 5), h = Math.floor(min / 60), m = min % 60;
  const time = [h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ');
  return `Duración estimada: <b>${time}</b> si todos usan todo su tiempo (${Math.max(2, n)} jugadores, unos ${Game.roundsFor(c)} turnos cada uno).`;
}
function winText(c) {
  if (Game.winMode(c) === 'target') return `Gana el primero que llega a <b>${c.target}</b> puntos`;
  if (c.win === 'rounds') return `Gana quien tenga más puntos después de <b>${c.rounds}</b> rondas`;
  return 'Gana quien tenga más puntos cuando se terminan las fichas';
}
function renderLobby() {
  const g = S.g, n = g.players.length;
  const host = g.you === g.host;
  const c = host && S.cfg ? Game.normConfig({ ...g.config, ...S.cfg }, g.config) : g.config;
  const players = g.players.map((p, i) => (i === g.you && S.want !== null ? { ...p, ready: S.want } : p));
  const me = players[g.you], boss = players[g.host];
  const open = host && !me.ready; // the options can still be changed
  $('#roomCode').textContent = g.id;
  $('#roomLink').value = roomLink();
  $('#shareRoom').hidden = !canShare();
  document.title = `Sala ${g.id} — Palabrazo`;
  $('#roomGame').hidden = !g.gameNo;
  $('#roomGame').innerHTML = `Misma sala, mismo link · <b>Partida ${g.gameNo + 1}</b>`;
  // Final scores of every game played in this room, newest first. Only for the people in it.
  const past = g.results || [];
  const pastHtml = past.length ? `<h3>Partidas anteriores</h3><ol>${past.slice().reverse().map((r) => `<li><span class="pno">${r.no}</span><span class="prank">${r.ranking.map((p) => `<span class="${p.win ? 'pwin' : ''}">${p.win ? '🏆 ' : ''}${esc(p.name)} <b>${p.score}</b></span>`).join('')}</span></li>`).join('')}</ol>` : '';
  const pg = $('#pastGames');
  pg.hidden = !pastHtml;
  if (pg._html !== pastHtml) { pg.innerHTML = pastHtml; pg._html = pastHtml; }
  $('#lockedNote').hidden = !g.locked;

  $('#lobbyJoin').hidden = g.you >= 0 || g.locked || g.away;
  if (g.you < 0) {
    if (!$('#lobbyName').value) $('#lobbyName').value = myName();
    $('#lobbyJoinBtn').textContent = 'Entrar a la sala';
  }
  $('#lobbyCount').textContent = String(n);
  const html = players.map((p, i) => `<li class="${p.ready ? 'ready' : ''}${i === g.you ? ' me' : ''}${g.online[i] ? '' : ' off'}">
      <span class="lname">${i === g.host ? '<span title="Arma la configuración">👑</span> ' : ''}${esc(p.name)}${i === g.you ? ' <small>(vos)</small>' : ''}</span>
      ${p.wins ? `<span class="wins" title="Partidas ganadas en esta sala">🏆 ${p.wins}</span>` : ''}
      <span class="lstate">${!g.online[i] ? '💤 Desconectado' : p.ready ? '✓ Listo' : 'Esperando…'}</span>
      ${host && i !== g.you ? `<button class="kick" data-kick="${i}" title="Sacar de la sala" aria-label="Sacar a ${esc(p.name)}">✕</button>` : ''}
    </li>`).join('') + (n < 2 ? '<li class="slot muted">Esperando que entre alguien más</li>' : '');
  const lp = $('#lobbyPlayers');
  if (lp._html !== html) { lp.innerHTML = html; lp._html = html; }
  $('#addBotBtn').hidden = !host;

  // Only connected players count, and bots are always ready.
  const here = players.filter((_, i) => g.online[i]);
  const people = here.filter((p) => !p.bot);
  const ready = people.filter((p) => p.ready).length;
  const need = Game.readyNeeded(people.length, here.length);
  $('#readyInfo').innerHTML = here.length < 2
    ? 'Hacen falta al menos 2 jugadores para arrancar.'
    : `<div><b>${ready} de ${people.length}</b> listos · arranca cuando estén listos <b>${need}</b>${people.length < here.length ? '' : ' (el 75%)'}</div><span class="meter"><i style="width:${Math.min(100, (ready / need) * 100)}%"></i></span>`;
  const rb = $('#readyBtn');
  rb.hidden = g.you < 0;
  if (me) {
    rb.textContent = me.ready ? 'Ya no estoy listo' : '¡Estoy listo!';
    rb.className = 'btn big ' + (me.ready ? 'ready-on' : 'primary');
  }

  $('#cfgNote').innerHTML = open ? 'Vos elegís cómo se juega y los demás lo van viendo. Si cambiás algo, tienen que volver a ponerse listos.'
    : host ? 'Para cambiar algo, tocá <b>Ya no estoy listo</b>.'
    : `La configuración la elige <b>${esc(boss ? boss.name : '')}</b>.`;
  const form = CFG_UI.filter((u) => !u.show || u.show(g)).map((u) => {
    const chips = Game.OPTIONS[u.k].map((v) => {
      const label = u.opts ? u.opts[v] : u.fmt ? u.fmt(v, c, n) : String(v);
      return `<button class="chip${c[u.k] === v ? ' on' : ''}" data-k="${u.k}" data-v='${JSON.stringify(v)}' ${open ? '' : 'disabled'}>${esc(label)}</button>`;
    }).join('');
    const tip = u.hint ? u.hint(c, n) : '';
    const extra = tip ? `<div class="cfg-hint">${tip}</div>` : '';
    return `<div class="cfg-row"><div class="cfg-label">${u.label}</div><div class="chips">${chips}</div>${extra}</div>`;
  }).join('');
  const cf = $('#cfgForm');
  cf.classList.toggle('readonly', !open);
  if (cf._html !== form) { cf.innerHTML = form; cf._html = form; }
}
async function joinRoom(name) {
  if (S.joining) return;
  S.joining = true;
  try {
    const res = await api(`/games/${S.id}/join`, { name });
    S.token = res.token;
    local.set(S.id, { token: res.token, ts: Date.now() });
    apply(res);
  } catch (e) { toast(e.message); } finally { S.joining = false; }
}
$('#lobbyJoinBtn').onclick = () => {
  const name = $('#lobbyName').value.trim();
  if (!name) { $('#lobbyName').focus(); return toast('Poné tu nombre.'); }
  saveName(name);
  joinRoom(name);
};
$('#lobbyName').onkeydown = (e) => { if (e.key === 'Enter') $('#lobbyJoinBtn').click(); };
// The mark changes on screen right away and is sent behind.
$('#readyBtn').onclick = () => {
  const me = S.g && S.g.players[S.g.you];
  if (!me) return;
  S.want = !(S.want === null ? me.ready : S.want);
  renderLobby();
  syncRoom(S.id);
};
// The options change on screen right away too, and go out together at most once per second.
let cfgTimer = null;
function changeConfig(patch) {
  S.cfg = { ...S.cfg, ...patch };
  renderLobby();
  sendConfigIn(1000);
}
function sendConfigIn(ms) {
  if (!cfgTimer) cfgTimer = setTimeout(() => { cfgTimer = null; S.cfgDue = true; syncRoom(S.id); }, ms);
}
// One request at a time, so an old one never arrives after a newer one.
async function syncRoom(id) {
  if (S.syncing) return;
  S.syncing = true;
  try {
    while (S.id === id && (S.want !== null || (S.cfgDue && S.cfg))) {
      const ready = S.want, sent = S.cfg, now = S.g.config;
      S.cfgDue = false;
      if (ready === null && JSON.stringify(Game.normConfig({ ...now, ...sent }, now)) === JSON.stringify(Game.normConfig(now))) { S.cfg = null; break; }
      const res = ready === null
        ? await api(`/games/${id}/config`, { config: sent })
        : await api(`/games/${id}/ready`, { ready, rev: S.g.configRev, config: sent || undefined });
      if (S.id !== id) return;
      if (S.want === ready) S.want = null;
      if (S.cfg === sent) S.cfg = null;
      apply(res);
      if (ready && res.status === 'lobby' && res.you >= 0 && !res.players[res.you].ready) toast('Justo cambió la configuración: mirala y volvé a ponerte listo.');
    }
  } catch (e) {
    if (S.id !== id) return;
    const inLobby = S.g.status === 'lobby';
    if (S.want !== null || (e.status && inLobby)) toast(e.message);
    S.want = null;
    if (e.status || !inLobby) S.cfg = null;
    else if (S.cfg) sendConfigIn(3000); // no connection: try again
    render();
  } finally {
    if (S.id === id) S.syncing = false;
  }
}
$('#cfgForm').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  if (b.disabled || b.classList.contains('on')) return;
  changeConfig({ [b.dataset.k]: JSON.parse(b.dataset.v) });
});
$('#lobbyPlayers').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-kick]');
  if (!b) return;
  const i = +b.dataset.kick;
  const who = S.g.players[i];
  if (who && await confirmAsk(`¿Sacar a <b>${esc(who.name)}</b> de la sala?`, 'Sacar', 'danger')) act('kick', { player: i });
});
$('#addBotBtn').onclick = () => act('bot');
$('#leaveRoom').onclick = async () => {
  if (!(await confirmAsk('¿Salir de la sala?', 'Salir', 'danger'))) return;
  S.leaving = true;
  const res = await act('leave');
  S.leaving = false;
  if (res) { local.del(S.id); location.hash = ''; }
};
const toggleLock = () => act('lock', { locked: !S.g.locked });
$('#lockRoom').onclick = toggleLock;
$('#copyGameLink').onclick = async () => {
  try { await navigator.clipboard.writeText(roomLink()); toast('Link de la sala copiado.'); }
  catch { toast(roomLink()); }
};
$('#copyRoomLink').onclick = async () => {
  try { await navigator.clipboard.writeText($('#roomLink').value); toast('Link copiado.'); }
  catch { $('#roomLink').select(); toast('Copialo con Ctrl+C.'); }
};
$('#shareRoom').onclick = () => {
  navigator.share({ title: 'Palabrazo', text: `¿Jugamos Palabrazo? Sala ${S.g.id}`, url: roomLink() }).catch(() => {});
};

// ---------------------------------------------------------------- side panel
// Everything that is not needed to play. With room to spare it stays docked on the left (see --dock
// in the CSS); otherwise the menu button slides it in.
const panel = $('#panel');
const panelOpen = () => panel.classList.contains('open');
function openPanel(on) {
  const had = panel.contains(document.activeElement);
  panel.classList.toggle('open', on);
  $('#panelShade').hidden = !on;
  $('#menuBtn').setAttribute('aria-expanded', String(on));
  if (on) { openChat(false); $('#panelClose').focus(); }
  else if (had) document.activeElement.blur();
}
function renderPanel() {
  const g = S.g, lobby = g.status === 'lobby', host = !g.legacy && g.you >= 0 && g.you === g.host;
  $('#roomInfo').textContent = g.legacy ? 'Partida' : `Sala ${g.id}`;
  const sub = [!lobby && g.gameNo && `Partida ${g.gameNo}`, g.locked && '🔒 cerrada'].filter(Boolean).join(' · ');
  $('#roomSub').hidden = !sub;
  $('#roomSub').textContent = sub;
  $('#copyGameLink').hidden = g.legacy || g.locked || lobby; // the room has its own, next to the code
  $('#lockRoom').hidden = !host;
  $('#lockRoom').textContent = g.locked ? 'Abrir la sala' : 'Cerrar la sala';
  $('#lockRoom').classList.toggle('danger', !g.locked);
  $('#leaveRoom').hidden = !lobby || g.you < 0;
  $('#panelDanger').hidden = $('#lockRoom').hidden && $('#leaveRoom').hidden;
}
$('#menuBtn').onclick = () => openPanel(!panelOpen());
$('#panelClose').onclick = $('#panelShade').onclick = () => openPanel(false);
panel.addEventListener('click', (e) => { if (e.target.closest('.btn') && !e.target.closest('#soundBtn')) openPanel(false); });
function renderSound() {
  const on = Fx.soundOn();
  $('#soundBtn').textContent = on ? '🔊 Sonido: sí' : '🔇 Sonido: no';
  $('#soundBtn').setAttribute('aria-pressed', String(on));
}
renderSound();
$('#soundBtn').onclick = () => { Fx.setSound(!Fx.soundOn()); renderSound(); };
$('#goal').onclick = () => openRules(true, 'goal');
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !panelOpen() || modalOpen()) return;
  e.stopImmediatePropagation();
  openPanel(false);
});

// ---------------------------------------------------------------- chat and game log
const chatEl = $('#chat');
const narrow = matchMedia('(max-width: 899px), (max-width: 1279px) and (max-height: 899px)');
const chatVisible = () => !narrow.matches || chatEl.classList.contains('open');
// A single chat that moves with the player: it sits in the room or beside the board. On phones it is a sheet.
function placeChat(section) {
  const slot = $(section === 'lobby' ? '#chatLobby' : '#chatGame');
  if (chatEl.parentNode === slot) return;
  const typing = document.activeElement === $('#chatText');
  slot.append(chatEl);
  if (typing) $('#chatText').focus();
}
function openChat(on) {
  chatEl.classList.toggle('open', on);
  $('#chatShade').hidden = !on;
  $('#chatBtn').setAttribute('aria-expanded', String(on));
  if (on) { $('#chatLog').scrollTop = 0; renderChat(); }
}
function renderChat() {
  const g = S.g;
  if (!g) return;
  const last = g.log.length ? g.log[g.log.length - 1].id : 0;
  if (!S.seen) S.seen = (local.get(g.id) || {}).seen || last;
  if (chatVisible() && !document.hidden && S.seen < last) { S.seen = last; if (g.you >= 0) local.set(g.id, { seen: last }); }
  const unread = g.log.filter((e) => e.who && !e.mine && e.id > S.seen).length;
  const badge = $('#chatBadge');
  badge.hidden = !unread;
  badge.textContent = unread > 9 ? '9+' : unread;

  const can = g.you >= 0;
  $('#chatForm').hidden = !can;
  const typing = others().filter((x) => x.typing).map((x) => g.players[x.p].name);
  $('#chatTyping').textContent = !typing.length ? '' : typing.length === 1 ? `${typing[0]} está escribiendo…`
    : typing.length === 2 ? `${typing.join(' y ')} están escribiendo…` : `${typing.length} personas están escribiendo…`;
  const html = [...g.log].reverse().map((e) => {
    const chips = (e.r || []).map((x) => `<button class="rx${x.mine ? ' on' : ''}" data-e="${x.e}" title="${esc(x.names.join(', '))}" aria-label="${x.e} ${esc(x.names.join(', '))}" ${can ? '' : 'disabled'}>${x.e} ${x.names.length}</button>`).join('');
    const picker = can && S.react === e.id ? `<div class="rx-pick">${Game.REACTIONS.map((x) => `<button data-e="${x}" aria-label="Reaccionar ${x}">${x}</button>`).join('')}</div>` : '';
    return `<li data-id="${e.id}" class="${e.who ? 'msg' : 'ev'}${e.mine ? ' mine' : ''}${e.big ? ' big' : ''}">
      <div class="ctext">${e.who ? `<b>${esc(e.who)}</b> ` : ''}${esc(e.text)}${e.quip ? `<span class="quip">${esc(e.quip)}</span>` : ''}${chips ? `<div class="rxs">${chips}</div>` : ''}</div>
      ${can ? `<button class="rx-add" aria-label="Reaccionar" title="Reaccionar" aria-expanded="${S.react === e.id}">🙂<sup>+</sup></button>` : ''}${picker}</li>`;
  }).join('');
  const el = $('#chatLog');
  if (el._html === html) return;
  const { scrollTop, scrollHeight } = el;
  el.innerHTML = html; el._html = html;
  // stays at the bottom, unless the player scrolled up to read
  el.scrollTop = scrollTop > -5 ? 0 : el._last !== last ? scrollTop - (el.scrollHeight - scrollHeight) : scrollTop;
  el._last = last;
}
// Apart from act(): chatting never blocks the buttons of the game.
async function chatApi(name, body) {
  const { id } = S;
  try {
    const res = await api(`/games/${id}/${name}`, body);
    if (id === S.id && res.version > S.version) apply(res);
    return true;
  } catch (e) { toast(e.message); return false; }
}
let typingTimer;
function setTyping(on) {
  clearTimeout(typingTimer);
  if (on) typingTimer = setTimeout(() => setTyping(false), 4000);
  if (S.typing === on) return;
  S.typing = on;
  showLive();
}
$('#chatText').oninput = (e) => setTyping(!!e.target.value.trim());
$('#chatForm').onsubmit = async (e) => {
  e.preventDefault();
  clearTimeout(typingTimer);
  S.typing = false; // the message itself tells the others
  const input = $('#chatText'), text = input.value.trim();
  if (!text) return;
  input.value = '';
  $('#chatLog').scrollTop = 0;
  if (!(await chatApi('chat', { text })) && !input.value) input.value = text;
};
$('#chatLog').addEventListener('click', (e) => {
  const b = e.target.closest('button'), li = e.target.closest('li');
  if (!b || !li || !S.g) return;
  const id = +li.dataset.id;
  if (b.dataset.e) { S.react = null; chatApi('react', { id, emoji: b.dataset.e }); }
  else S.react = S.react === id ? null : id;
  renderChat();
});
// On desktop the chat has two fixed sizes; the choice is remembered.
function sizeChat(big) {
  document.documentElement.classList.toggle('chat-big', big);
  $('#chatSize').textContent = big ? 'Achicar' : 'Agrandar';
  $('#chatSize').setAttribute('aria-pressed', String(big));
}
sizeChat(localStorage.getItem('palabrazo.chatBig') === '1');
$('#chatSize').onclick = () => {
  const big = !document.documentElement.classList.contains('chat-big');
  localStorage.setItem('palabrazo.chatBig', big ? '1' : '');
  sizeChat(big);
};
$('#chatBtn').onclick = () => openChat(!chatEl.classList.contains('open'));
$('#chatClose').onclick = $('#chatShade').onclick = () => openChat(false);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !chatEl.classList.contains('open') || modalOpen()) return;
  e.stopImmediatePropagation();
  openChat(false);
});
narrow.addEventListener('change', () => openChat(false));

// Turn clock
function setClock(ms) { S.deadlineAt = ms == null ? null : Date.now() + ms; tickClock(); }
function tickClock() {
  const el = document.getElementById('clock');
  if (!el) return;
  if (S.deadlineAt == null) { el.textContent = ''; return; }
  const left = Math.max(0, Math.ceil((S.deadlineAt - Date.now()) / 1000));
  el.textContent = `⏱ ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  el.classList.toggle('low', left <= 15);
  if (left !== S.tickLeft && left > 0 && left <= 10 && myTurn()) Fx.sound('tick');
  S.tickLeft = left;
}
setInterval(tickClock, 250);

// ---------------------------------------------------------------- board
const LABELS = { TP: 'P×3', DP: 'P×2', TL: 'L×3', DL: 'L×2', PW: '⚡' };
// The board has no edges: we draw the area with tiles plus a margin of 7 squares on each
// side, and never less than 15×15.
const MARGIN = 7;
let B = null; // drawn window: { r0, c0, n } (a square of n×n cells)
function windowFor(board) {
  let r0 = -7, r1 = 7, c0 = -7, c1 = 7;
  const b = board && Game.bounds(board);
  if (b) {
    r0 = Math.min(r0, b.r0 - MARGIN); r1 = Math.max(r1, b.r1 + MARGIN);
    c0 = Math.min(c0, b.c0 - MARGIN); c1 = Math.max(c1, b.c1 + MARGIN);
  }
  const L = Game.LIMIT;
  r0 = Math.max(r0, -L); c0 = Math.max(c0, -L); r1 = Math.min(r1, L); c1 = Math.min(c1, L);
  const h = r1 - r0 + 1, w = c1 - c0 + 1, n = Math.max(h, w);
  return { r0: r0 - Math.floor((n - h) / 2), c0: c0 - Math.floor((n - w) / 2), n };
}
const inWindow = (r, c) => B && r >= B.r0 && c >= B.c0 && r < B.r0 + B.n && c < B.c0 + B.n;
const cellEl = (r, c) => (inWindow(r, c) ? boardEl.children[(r - B.r0) * B.n + (c - B.c0)] : null);
// Changes the drawn area without moving what the player is looking at.
function setWindow(nw) {
  if (B && nw.r0 === B.r0 && nw.c0 === B.c0 && nw.n === B.n) return;
  const s = vp.clientWidth || 1;
  let keep = null;
  if (B) {
    const cell = s / B.n;
    keep = { c: B.c0 + (s / 2 - Z.x) / Z.z / cell, r: B.r0 + (s / 2 - Z.y) / Z.z / cell, px: cell * Z.z };
  }
  B = nw;
  boardEl.style.setProperty('--n', B.n);
  boardEl.style.gap = B.n > 21 ? '1px' : '2px';
  const frag = document.createDocumentFragment();
  for (let r = B.r0; r < B.r0 + B.n; r++) for (let c = B.c0; c < B.c0 + B.n; c++) {
    const d = document.createElement('div');
    d.className = 'cell';
    d.dataset.r = r; d.dataset.c = c;
    const p = Game.premium(r, c, powersOn());
    if (p) d.classList.add('p-' + p);
    if (r === Game.CENTER && c === Game.CENTER) d.classList.add('center');
    frag.append(d);
  }
  boardEl.replaceChildren(frag);
  if (keep) {
    const cell = s / B.n;
    Z.z = clamp(keep.px / cell, 1, zmax());
    Z.x = s / 2 - (keep.c - B.c0) * cell * Z.z;
    Z.y = s / 2 - (keep.r - B.r0) * cell * Z.z;
    applyZoom();
  }
}
function tileHTML(l, blank, cls = '', attrs = '') {
  const letter = l === '?' ? '' : l;
  const v = blank || l === '?' ? '' : `<span class="v">${Game.VALUES[l] ?? ''}</span>`;
  return `<div class="tile ${blank ? 'blank ' : ''}${cls}" ${attrs}><span class="l">${esc(letter)}</span>${v}</div>`;
}
const pendingAt = (r, c) => S.pending.find((p) => p.r === r && p.c === c);
const at = (r, c) => Game.cellAt(S.g.board, r, c);
const occupied = (r, c) => !!(at(r, c) || pendingAt(r, c));
const canEdit = () => S.g && S.g.you >= 0 && S.g.status === 'playing';
const myTurn = () => S.g && S.g.status === 'playing' && S.g.turn === S.g.you && !S.g.vote;

// Dictionary: asks the server about the words in the move and remembers the answers.
const dictMode = () => (S.g && S.g.config && S.g.config.dict) || 'off';
const known = new Map(); // word -> true | false | null (asking)
let askTimer;
function checkWords(words) {
  clearTimeout(askTimer);
  if (dictMode() === 'off') return;
  const ask = [...new Set(words)].filter((w) => !known.has(w));
  if (!ask.length) return;
  // waits for a pause, so the halves of a word that is being built are not asked about
  askTimer = setTimeout(() => {
    ask.forEach((w) => known.set(w, null));
    api('/words?w=' + encodeURIComponent(ask.join(','))).then((r) => {
      ask.forEach((w) => (w in r.words ? known.set(w, r.words[w]) : known.delete(w)));
      if (S.g) render();
    }).catch(() => ask.forEach((w) => known.delete(w)));
  }, 400);
}
const isBad = (w) => dictMode() !== 'off' && known.get(w) === false;
const badWords = (ev) => (ev.ok ? [...new Set(ev.words.map((w) => w.word).filter(isBad))] : []);

function renderBoard() {
  const g = S.g;
  const last = new Set((g.lastPlaced || []).map(([r, c]) => Game.key(r, c)));
  // cells of the main word and the cross words in the current move
  const mw = new Set(), xw = new Set(), bw = new Set();
  if (S.pending.length) {
    const ev = Game.evaluateMove(g.board, S.pending, moveOpts());
    if (ev.ok) {
      checkWords(ev.words.map((w) => w.word));
      for (const w of ev.words) for (const [r, c] of w.cells) {
        (w.main ? mw : xw).add(Game.key(r, c));
        if (isBad(w.word)) bw.add(Game.key(r, c));
      }
    }
  }
  // tiles that whoever has the turn is placing: face down
  const down = new Set(others().flatMap((x) => x.cells.map(([r, c]) => Game.key(r, c))));
  const cells = boardEl.children;
  let i = 0;
  for (let r = B.r0; r < B.r0 + B.n; r++) for (let c = B.c0; c < B.c0 + B.n; c++, i++) {
    const el = cells[i];
    const k = Game.key(r, c);
    const t = g.board[k];
    const p = pendingAt(r, c);
    let html;
    if (t) html = tileHTML(t.l, t.b, last.has(k) ? 'last' : '');
    else if (p) html = tileHTML(p.l, p.b, 'pending', `data-tid="${p.tid}"`);
    else if (down.has(k)) html = '<div class="tile down" title="Ficha que está poniendo"></div>';
    else if (rockAt(r, c)) { const n = Math.ceil(rockAt(r, c)[2] / g.players.length); html = `<div class="rock" title="Piedra: nadie juega acá por ${n} ronda${n === 1 ? '' : 's'} más">🪨</div>`; }
    else if (r === Game.CENTER && c === Game.CENTER) html = '★';
    else html = LABELS[Game.premium(r, c, powersOn())] || '';
    if (el._html !== html) { el.innerHTML = html; el._html = html; }
    el.classList.toggle('mw', mw.has(k));
    el.classList.toggle('xw', xw.has(k));
    el.classList.toggle('bw', bw.has(k));
    el.classList.toggle('aim', !!S.aim && !t && !p && !rockAt(r, c));
    const cur = S.cursor && S.cursor.r === r && S.cursor.c === c;
    el.classList.toggle('cursor', !!cur);
    if (cur) el.dataset.arrow = S.cursor.dir === 'h' ? '→' : '↓';
  }
}

function renderRack() {
  const g = S.g;
  const rack = $('#rack');
  $('#rackWrap').hidden = g.you < 0;
  if (g.you < 0) return;
  const used = new Set(S.pending.map((p) => p.tid));
  const tiles = S.rack.filter((t) => !used.has(t.id));
  rack.style.setProperty('--r', Math.max(7, g.config.rack));
  const html = tiles.length
    ? tiles.map((t) => {
        const cls = S.exch ? (S.exch.has(t.id) ? 'exch' : '') : S.sel === t.id ? 'sel' : '';
        return tileHTML(t.l, false, cls, `data-tid="${t.id}"`);
      }).join('')
    : `<span class="empty">${S.pending.length ? 'Todas tus fichas están en el tablero' : 'Sin fichas'}</span>`;
  if (rack._html !== html) { rack.innerHTML = html; rack._html = html; }
}

const badText = (bad) => `${bad.map((w) => `<b class="w-bad">${esc(w)}</b>`).join(', ')} no está${bad.length > 1 ? 'n' : ''} en el diccionario`;

function renderPreview() {
  const el = $('#preview');
  const g = S.g;
  if (g.you < 0) { el.innerHTML = g.status === 'playing' ? '<span class="muted">Estás mirando esta partida.</span>' : ''; return; }
  if (S.exch) { el.innerHTML = 'Tocá las fichas que querés cambiar.'; return; }
  if (S.aim) { el.innerHTML = '🪨 Tocá una casilla vacía del tablero para poner la piedra.'; return; }
  if (!S.pending.length) {
    el.innerHTML = canEdit() && myTurn() ? 'Arrastrá fichas al tablero, o tocá una ficha y después una casilla.' : '';
    return;
  }
  const ev = Game.evaluateMove(g.board, S.pending, moveOpts());
  if (!ev.ok) { el.innerHTML = `<span class="err">${esc(ev.error)}</span>`; return; }
  const bad = badWords(ev);
  const fmt = (w) => `<b class="${isBad(w.word) ? 'w-bad' : w.main ? 'w-main' : 'w-cross'}">${esc(w.word)}</b> ${w.score}`;
  const main = ev.words.filter((w) => w.main), cross = ev.words.filter((w) => !w.main);
  el.innerHTML = (main.length ? main.map(fmt).join(', ') : '') +
    (cross.length ? `${main.length ? ' · ' : ''}<span class="w-cross">cruzada${cross.length > 1 ? 's' : ''}:</span> ${cross.map(fmt).join(', ')}` : '') +
    ` · <b>${myPts(ev.score)} pts</b>${ptsNote()}${ev.bingo ? ` (¡+${ev.bingoPts} por usar las ${g.config.rack}!)` : ''}` +
    (bad.length ? `<div class="err">${badText(bad)}</div>` : '');
}

function renderControls() {
  const g = S.g;
  const el = $('#controls');
  if (g.you < 0 || g.status === 'waiting') { el.innerHTML = ''; return; }
  const btn = (id, label, cls = '', dis = false) => `<button class="btn ${cls}" data-act="${id}" ${dis ? 'disabled' : ''}>${label}</button>`;
  let html = '';
  if (S.aim) {
    html = btn('aimCancel', 'Cancelar la piedra');
  } else if (S.exch) {
    html = btn('exchCancel', 'Cancelar') + btn('exchOk', `Cambiar ${S.exch.size} ficha${S.exch.size === 1 ? '' : 's'}`, 'primary', !S.exch.size);
  } else if (g.status === 'playing') {
    const ev = S.pending.length ? Game.evaluateMove(g.board, S.pending, moveOpts()) : { ok: false };
    const blocked = dictMode() === 'strict' && badWords(ev).length > 0;
    html =
      btn('play', myTurn() && ev.ok ? `Jugar · ${myPts(ev.score)} pts` : 'Jugar', 'primary', !myTurn() || !ev.ok || blocked || S.busy) +
      btn('recall', 'Recoger', '', !S.pending.length) +
      btn('shuffle', 'Mezclar') +
      btn('exchange', 'Cambiar', '', !myTurn() || g.bag < g.config.rack) +
      btn('pass', 'Pasar', '', !myTurn());
    if (powersOn() && g.powers && g.powers.offer && myTurn()) html += btn('offer', '🎴 Elegir ficha', 'primary');
    else if (powersOn()) html += btn('powers', `⚡ Poderes · ${g.players[g.you].mana || 0} ✨${g.powers && g.powers.held.length ? ` · ${g.powers.held.length} gratis` : ''}`, 'pw-btn');
  }
  if (g.canChallenge && !S.exch) html += btn('challenge', g.players.length > 2 ? 'Pedir rechazo' : 'Rechazar jugada', 'danger');
  el.innerHTML = html;
}

// Vote to reject the last move (games with more than two players)
function voteHTML(g, clock) {
  const v = g.vote, lm = g.lastMove;
  const who = esc(g.players[lm.player].name);
  const yes = Object.values(v.votes).filter(Boolean).length;
  const mine = v.votes[g.you];
  const canVote = g.you >= 0 && g.you !== lm.player;
  const list = g.players.map((p, i) => (i === lm.player ? '' :
    `<span class="vt ${v.votes[i] === true ? 'no' : v.votes[i] === false ? 'ok' : ''}">${v.votes[i] === true ? '✕' : v.votes[i] === false ? '✓' : '…'} ${esc(p.name)}</span>`)).join('');
  const btns = canVote
    ? `<span class="vbtns"><button class="btn danger${mine === true ? ' on' : ''}" data-act="voteNo" ${mine === true ? 'disabled' : ''}>${mine === true ? '✕ Votaste rechazar' : 'Rechazar'}</button><button class="btn${mine === false ? ' on' : ''}" data-act="voteOk" ${mine === false ? 'disabled' : ''}>${mine === false ? '✓ Votaste que vale' : 'Vale'}</button></span>`
    : `<span class="hint">${g.you === lm.player ? 'Es tu jugada: deciden los demás.' : 'Estás mirando la votación.'}</span>`;
  return `<span class="vhead"><span class="big">¿Se rechaza ${g.you === lm.player ? 'tu jugada' : 'la jugada de ' + who}?</span>${clock}</span>
    ${wordLinks(lm.words)}
    <span class="hint"><b>${yes} de ${v.needed}</b> votos para rechazar · quien no vota no suma</span><span class="vlist">${list}</span>${btns}`;
}

function renderTurn() {
  const g = S.g;
  const ps = g.players.map((p, i) => {
    const active = g.status === 'playing' && g.turn === i;
    const me = i === g.you;
    const top = g.status === 'finished' && (g.winners || []).includes(i);
    const name = `<div class="name"${g.online[i] ? '' : ' title="Desconectado"'}>${g.online[i] ? '' : '💤 '}${top ? '🏆 ' : ''}${active ? '<span class="arrow">▶</span>' : ''}${esc(p.name)}${me ? ' <small>(vos)</small>' : ''}</div>`;
    return `<div class="player${active ? ' active' : ''}${me ? ' me' : ''}${top ? ' top' : ''}${g.online[i] ? '' : ' off'}">${p.lv ? `<div class="pinfo">${name}${powerStat(p)}</div>` : name}<div class="score">${p.score}</div></div>`;
  });
  if (ps.length < 2) ps.push('<div class="player"><div class="name muted">Esperando rival…</div><div class="score">–</div></div>');
  const clock = (g.status === 'playing' || g.vote) && g.deadlineIn != null ? '<span id="clock" class="clock"></span>' : '';
  const pl = $('#players');
  const list = ps.join('');
  if (pl._html !== list) {
    const { scrollLeft, scrollTop } = pl;
    pl.innerHTML = list; pl._html = list;
    pl.scrollLeft = scrollLeft; pl.scrollTop = scrollTop;
  }
  countScores();
  pl.classList.toggle('live', g.status === 'playing');
  // With a crowd the list has a fixed height, so it scrolls itself to whoever is playing.
  pl.classList.toggle('many', ps.length > 6);
  const turnKey = g.id + ':' + g.turn;
  if (ps.length > 6 && pl._turn !== turnKey) {
    const el = pl.children[g.turn];
    if (el) pl.scrollTo({ left: el.offsetLeft - (pl.clientWidth - el.offsetWidth) / 2, top: el.offsetTop - (pl.clientHeight - el.offsetHeight) / 2 });
    pl._turn = turnKey;
  }

  let cls, html;
  if (g.vote) {
    cls = 'vote';
    html = voteHTML(g, clock);
  } else if (g.status === 'waiting') {
    cls = 'wait';
    html = g.you >= 0
      ? '<span class="big">Esperando que se sume alguien<span class="dots"></span></span><button class="btn" data-act="copyInvite">Copiar link de invitación</button>'
      : `<span class="big">${esc(g.players[0].name)} te invitó a jugar</span>`;
  } else if (g.status === 'finished') {
    const ws = g.winners && g.winners.length ? g.winners : g.winner >= 0 ? [g.winner] : [];
    cls = 'done' + (ws.includes(g.you) ? ' win' : '');
    const txt = ws.length > 1 ? (ws.includes(g.you) ? '¡Empataste arriba! 🤝' : `Empate entre ${ws.map((i) => esc(g.players[i].name)).join(' y ')}`)
      : g.winner === g.you ? '¡Ganaste! 🎉' : g.winner >= 0 ? `Ganó ${esc(g.players[g.winner].name)}` : '¡Empate!';
    let action = '';
    if (g.you >= 0) action = g.next ? '<button class="btn" data-act="goNext">Ir a la sala de la revancha</button>' : '<button class="btn" data-act="lobby">Volver a la sala</button>';
    const ranking = [...g.players].sort((a, b) => b.score - a.score).map((p) => esc(p.name) + ' ' + p.score).join(' · ');
    html = `<span><span class="big">${txt}</span> <span class="hint">${ranking}</span></span>${action}`;
  } else if (g.turn === g.you) {
    cls = 'mine';
    const lm = g.lastMove;
    const hint = g.canChallenge && lm ? `Revisá lo que jugó ${esc(g.players[lm.player].name)} o armá tu palabra`
      : g.bag === 0 ? 'Bolsa vacía: si usás todas tus fichas, termina la partida' : 'Armá tu palabra';
    html = `<span class="big">¡Te toca a vos!</span><span class="hint">${hint}</span>${clock}`;
  } else if (!g.online[g.turn]) {
    cls = 'theirs';
    html = `<span class="big">Turno de ${esc(g.players[g.turn].name)} 💤</span><span class="hint">Parece que se desconectó</span>${g.you >= 0 ? '<button class="btn" data-act="skip">Saltear turno</button>' : ''}${clock}`;
  } else {
    cls = 'theirs';
    const nextMe = g.you >= 0 && (g.turn + 1) % g.players.length === g.you && g.players.length > 2;
    const now = others().find((x) => x.p === g.turn), n = now ? now.cells.length : 0;
    const hint = n ? `Está armando su jugada: ${n} ficha${n === 1 ? '' : 's'} en el tablero`
      : now && now.swap ? 'Está eligiendo fichas para cambiar'
      : g.you < 0 ? 'Estás mirando la partida' : nextMe ? 'Después te toca a vos: andá armando tu jugada' : 'Mientras, podés ir armando tu jugada';
    html = `<span class="big">Turno de ${esc(g.players[g.turn].name)}<span class="dots"></span></span><span class="hint">${hint}</span>${clock}`;
  }
  const tb = $('#turnbar');
  tb.className = 'turnbar ' + cls + (S.arrive ? ' arrive' : '');
  if (tb._html !== html) { tb.innerHTML = html; tb._html = html; tickClock(); }
  vp.classList.toggle('mine', cls === 'mine');
}

function renderSide() {
  const g = S.g;
  const waiting = g.status === 'waiting';
  const out = g.you < 0 && !g.away;
  $('#joinCard').hidden = !out;
  if (out) {
    const shut = g.locked && !waiting;
    $('#joinTitle').textContent = waiting ? `${g.players[0].name} te invitó a jugar` : shut ? 'La sala está cerrada' : g.status === 'playing' ? 'Sumate a la partida' : 'Sumate a la sala';
    $('#joinSub').textContent = waiting ? '' : shut ? 'No entra nadie más, pero podés mirar.'
      : g.status === 'playing' ? 'Ya arrancó, pero entrás igual: jugás en el próximo turno, desde 0 puntos. Se puede remontar.' : 'Esta partida ya terminó: entrás para la próxima.';
    $('#joinForm').hidden = shut;
    if (!$('#joinName').value) $('#joinName').value = myName();
  }
  $('#inviteCard').hidden = !(waiting && g.you >= 0);
  if (waiting && g.you >= 0) $('#inviteLink').value = `${location.origin}/#g=${g.id}`;
  $('#shareInvite').hidden = !canShare();

  const lm = g.lastMove;
  $('#lastCard').hidden = !lm || !!g.vote; // the vote already shows the words
  if (lm) {
    const cross = [...(lm.cross || [])];
    const main = lm.words.filter((w) => { const i = cross.indexOf(w); if (i < 0) return true; cross.splice(i, 1); return false; });
    $('#lastMove').innerHTML = `<div class="muted">${esc(g.players[lm.player].name)} · ${lm.score} puntos</div>` +
      wordLinks(main) + ((lm.cross || []).length ? `<div class="xlabel">Palabras cruzadas que también formó</div>${wordLinks(lm.cross, 'cross')}` : '') +
      (lm.unknown && lm.unknown.length ? `<div class="err">${badText(lm.unknown)}</div>` : '') +
      (lm.upheld ? '<div class="muted">Se votó y la jugada quedó.</div>' : g.canChallenge ? `<div class="muted">${g.players.length > 2 ? `Si no te cierra, pedí rechazarla: se vota y hacen falta ${Game.rejectNeeded(g.players.length)} de ${g.players.length - 1}.` : 'Si no te cierra, podés rechazar la jugada.'}</div>` : '');
  }
  renderGoal();
}

const wordLinks = (words, cls = '') => `<div class="words">${words
  .map((w) => `<a class="${cls}" href="https://dle.rae.es/${encodeURIComponent(w.toLowerCase())}" target="_blank" rel="noopener" title="Buscar en el diccionario de la RAE">${esc(w)} ↗</a>`)
  .join('')}</div>`;

// How the game is won and how much is left
const END_TXT = {
  out: 'alguien usó todas sus fichas con la bolsa vacía',
  scoreless: 'hubo demasiados turnos seguidos sin puntos',
  rounds: 'se jugaron todas las rondas',
};
function renderGoal() {
  const g = S.g, c = g.config;
  const el = $('#goal');
  el.hidden = !hasGoal();
  if (el.hidden) return;
  const sorted = [...g.players].sort((a, b) => b.score - a.score);
  const lead = sorted.length < 2 ? '' : sorted[0].score === sorted[1].score ? 'Van empatados arriba.' : `${esc(sorted[0].name)} va primero por ${sorted[0].score - sorted[1].score}.`;
  let parts = [], hot = false, pct;
  if (g.status === 'finished') {
    const why = g.endReason === 'target' ? `alguien llegó a ${c.target} puntos` : END_TXT[g.endReason] || 'terminó la partida';
    parts.push(`Terminó: ${why}`);
  } else {
    // just the score of the race, in one line: how it works is in the rules
    if (c.win === 'rounds') { parts.push(`Ronda <b>${g.round}</b> de ${c.rounds}`); hot = g.round >= c.rounds; pct = ((g.round - 1) / c.rounds) * 100; }
    if (Game.winMode(c) === 'target') { parts.push(`${sorted[1] && sorted[1].score === sorted[0].score ? 'Empate' : esc(sorted[0].name)} <b>${sorted[0].score}</b> de ${c.target}`); hot = sorted[0].score >= c.target * 0.8; pct = (sorted[0].score / c.target) * 100; }
    if (g.bag > 0) parts.push(`<b>${g.bag}</b> en la bolsa`);
    else { hot = true; parts.push('<b>bolsa vacía</b>'); }
    if (g.scoreless * 2 >= g.scorelessLimit) { hot = true; parts.push(`<b>${g.scoreless}/${g.scorelessLimit}</b> sin puntos`); }
    if (pct === undefined) pct = (1 - g.bag / (g.bagTotal || 100)) * 100;
  }
  el.classList.toggle('hot', hot);
  pct = Math.max(0, Math.min(100, Math.round(pct || 0)));
  const html = `<span class="goal-ico">🏁</span><span class="sum-txt">${parts.join(' · ')}</span>` + (g.status === 'playing' ? `<span class="meter" title="${pct}%"><i style="width:${pct}%"></i></span>` : '');
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
  const noPen = Game.winMode(c) !== 'classic' ? ` (si termina por ${c.win === 'rounds' ? 'rondas' : 'puntaje'}, no se resta nada)` : '';
  $('#goalBody').innerHTML = `<ul>
    <li><b>${winText(c)}.</b> ${g.status === 'playing' ? lead : ''}</li>
    <li>Siempre termina cuando <b>la bolsa está vacía y alguien usa todas sus fichas</b>: suma lo que les quedó a los demás, y cada uno lo resta.${g.bag > 0 ? ` Ahora quedan ${g.bag} en la bolsa.` : ` En el atril: ${g.players.map((p) => `${esc(p.name)} ${p.tiles}`).join(' · ')}.`}</li>
    <li>También termina con <b>${g.scorelessLimit} turnos seguidos sin puntos</b> (pasar, cambiar, jugadas rechazadas${c.turnTime ? ' o tiempo agotado' : ''}): cada uno resta lo que tiene en el atril.${g.scoreless ? ` Van ${g.scoreless}.` : ''}${noPen}</li>
    <li class="muted">${g.players.length} jugadores · atril de ${c.rack} · ${c.turnTime ? `${c.turnTime >= 60 ? c.turnTime / 60 + ' min' : c.turnTime + ' s'} por turno` : 'sin límite de tiempo'}${{ strict: ' · diccionario estricto', warn: ' · el diccionario solo avisa' }[c.dict] || ' · sin diccionario'}${c.powers ? ' · con poderes' : ''}${Game.canReject(c) ? (g.players.length > 2 ? ' · rechazos por votación (2/3)' : ' · se pueden rechazar jugadas') : ''}</li>
  </ul>`;
}

function render() {
  if (!S.g) return;
  showLive();
  renderChat();
  renderPanel();
  if (rulesOpen() && hasGoal() === $('#rulesTabs').hidden) rulesTab('how'); // the game started or ended meanwhile
  if (S.g.status === 'lobby') return renderLobby();
  if (G && G.t === 'tile' && G.started) return; // redrawn when the tile is dropped
  const before = tileRects();
  renderTurn();
  renderBoard();
  renderRack();
  renderPreview();
  renderControls();
  renderSide();
  glide(before);
}

// Scores count up (or down) to their new value instead of jumping.
const counts = new Map(); // player index -> { v: number on screen, to }
let countKey = '';
function countScores() {
  const g = S.g, key = g.id + ':' + (g.gameNo || 0);
  if (countKey !== key) { counts.clear(); countKey = key; }
  g.players.forEach((p, i) => {
    let c = counts.get(i);
    if (!c) counts.set(i, (c = { v: p.score, to: p.score }));
    if (c.to === p.score) return;
    c.to = p.score;
    if (Fx.still()) c.v = p.score; else Fx.run(countStep);
  });
  showCounts();
}
function showCounts() {
  const els = $('#players').children;
  counts.forEach((c, i) => { const el = els[i] && els[i].querySelector('.score'); if (el) el.textContent = Math.round(c.v); });
}
function countStep(dt) {
  let busy = false;
  counts.forEach((c) => {
    if (c.v === c.to) return;
    c.v += (c.to - c.v) * Fx.ease(dt, 4);
    if (Math.abs(c.to - c.v) < 0.5) c.v = c.to; else busy = true;
  });
  showCounts();
  return busy;
}

// My tiles glide to wherever they moved (rack, board, back), and the ones just out of the bag grow in.
const myTiles = () => document.querySelectorAll('#board .tile[data-tid], #rack .tile[data-tid]');
const myTile = (tid) => document.querySelector(`#board .tile[data-tid="${tid}"], #rack .tile[data-tid="${tid}"]`);
const seenTiles = new Set();
function tileRects() {
  const m = new Map();
  for (const el of myTiles()) {
    const rect = el.getBoundingClientRect();
    if (rect.width) m.set(+el.dataset.tid, { rect, board: !!el.closest('#board') });
  }
  if (S.flyFrom) { m.set(S.flyFrom.tid, { rect: S.flyFrom.rect, board: false }); S.flyFrom = null; }
  return m;
}
function glide(before) {
  let fresh = 0;
  for (const el of myTiles()) {
    const tid = +el.dataset.tid, was = before.get(tid);
    if (!seenTiles.has(tid)) { seenTiles.add(tid); if (!was && el.closest('#rack')) Fx.pop(el, 60 * fresh++); continue; }
    if (!was) continue;
    const now = el.getBoundingClientRect(), a = was.rect;
    const moved = Math.hypot(a.left + a.width / 2 - now.left - now.width / 2, a.top + a.height / 2 - now.top - now.height / 2) > 3 || Math.abs(a.width - now.width) > 2;
    if (!moved || Fx.flying(tid)) continue;
    const onBoard = !!el.closest('#board');
    Fx.fly(tid, a, () => myTile(tid), onBoard ? () => Fx.sound('place') : was.board ? () => Fx.sound('back') : null);
  }
}

// ---------------------------------------------------------------- board zoom and pan
const vp = $('#boardVp');
const boardEl = $('#board');
const Z = { z: 1, x: 0, y: 0, size: 0 };
// Fully zoomed out shows the whole area with tiles plus its margin; fully zoomed in, about 5 cells.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const zmax = () => Math.max(1.5, (B ? B.n : 15) / 5.5);
// Z is where the view is going; V is what is on screen, and with anim it glides there a bit every frame.
const V = { z: 1, x: 0, y: 0 };
let gliding = false;
function drawZoom() {
  boardEl.style.transform = V.z === 1 && !V.x && !V.y ? '' : `translate(${V.x}px, ${V.y}px) scale(${V.z})`;
}
function zoomStep(dt) {
  if (!gliding) return false;
  const k = Fx.ease(dt, 14);
  V.z += (Z.z - V.z) * k; V.x += (Z.x - V.x) * k; V.y += (Z.y - V.y) * k;
  const done = Math.abs(Z.z - V.z) < 0.002 && Math.abs(Z.x - V.x) < 0.4 && Math.abs(Z.y - V.y) < 0.4;
  if (done) { V.z = Z.z; V.x = Z.x; V.y = Z.y; gliding = false; }
  drawZoom();
  return !done;
}
function applyZoom(anim) {
  const s = vp.clientWidth || 1;
  Z.z = clamp(Z.z, 1, zmax());
  Z.x = clamp(Z.x, s - s * Z.z, 0);
  Z.y = clamp(Z.y, s - s * Z.z, 0);
  vp.classList.toggle('zoomed', Z.z > 1);
  if (anim && !Fx.still()) { gliding = true; Fx.run(zoomStep); return; }
  gliding = false;
  V.z = Z.z; V.x = Z.x; V.y = Z.y;
  drawZoom();
}
// Stops a glide where it is, so a drag or a pinch starts from what the player sees.
function holdZoom() {
  if (!gliding) return;
  gliding = false;
  Z.z = V.z; Z.x = V.x; Z.y = V.y;
}
function zoomAt(z, px, py, anim) {
  z = clamp(z, 1, zmax());
  const k = z / Z.z;
  Z.x = px - (px - Z.x) * k;
  Z.y = py - (py - Z.y) * k;
  Z.z = z;
  applyZoom(anim);
}
function resetZoom(anim) { Z.z = 1; Z.x = Z.y = 0; applyZoom(anim); }
// Frames the played tiles with some room around them (at least about 15 cells).
function fitTiles(anim) {
  const b = S.g && Game.bounds(S.g.board);
  if (!b || !B) return resetZoom(anim);
  const span = Math.max(15, b.r1 - b.r0 + 5, b.c1 - b.c0 + 5);
  const s = vp.clientWidth || 1, cell = s / B.n;
  Z.z = clamp(B.n / span, 1, zmax());
  Z.x = s / 2 - ((b.c0 + b.c1) / 2 - B.c0 + 0.5) * cell * Z.z;
  Z.y = s / 2 - ((b.r0 + b.r1) / 2 - B.r0 + 0.5) * cell * Z.z;
  applyZoom(anim);
}
function ensureVisible(r, c) {
  if (Z.z === 1) return;
  const cell = cellEl(r, c);
  if (!cell) return;
  const s = vp.clientWidth, m = cell.offsetWidth * Z.z;
  const x = cell.offsetLeft * Z.z + Z.x, y = cell.offsetTop * Z.z + Z.y;
  if (x < 0) Z.x -= x - m / 2; else if (x + m > s) Z.x -= x + m - s + m / 2;
  if (y < 0) Z.y -= y - m / 2; else if (y + m > s) Z.y -= y + m - s + m / 2;
  applyZoom(true);
}
new ResizeObserver(() => {
  const s = vp.clientWidth;
  if (Z.size && s && s !== Z.size) { Z.x *= s / Z.size; Z.y *= s / Z.size; }
  Z.size = s;
  applyZoom();
}).observe(vp);

vp.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && Z.z === 1 && e.deltaY > 0) return; // let the page scroll
  e.preventDefault();
  const r = vp.getBoundingClientRect();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  zoomAt(Z.z * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - r.left, e.clientY - r.top, true);
}, { passive: false });

document.querySelector('.zoom').addEventListener('click', (e) => {
  const b = e.target.closest('[data-z]');
  if (!b) return;
  const h = vp.clientWidth / 2;
  if (b.dataset.z === 'fit') { if (Z.z > 1.01) resetZoom(true); else fitTiles(true); }
  else zoomAt(Z.z * (b.dataset.z === 'in' ? 1.5 : 1 / 1.5), h, h, true);
});

// Gestures with pointer events (mouse, finger, pen):
//  - dragging a tile (from the rack or placed this turn) moves it
//  - dragging the board pans it when zoomed in; two fingers zoom
const ptrs = new Map();
let G = null;
let quietUntil = 0; // ignore the click the browser sends after a gesture
const quiet = () => (quietUntil = performance.now() + 400);
const muted = () => performance.now() < quietUntil;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function vpPoint(x, y) { const r = vp.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; }
function startPinch() {
  holdZoom();
  const [a, b] = [...ptrs.values()];
  const c = vpPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
  G = { t: 'pinch', d0: dist(a, b) || 1, z0: Z.z, bx: (c.x - Z.x) / Z.z, by: (c.y - Z.y) / Z.z };
}

document.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (modalOpen() || !S.g) return;
  const inVp = vp.contains(e.target);
  const tileEl = e.target.closest && e.target.closest('.tile[data-tid]');
  if (!inVp && !tileEl) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 2) {
    if (G && G.inVp && !(G.t === 'tile' && G.started)) startPinch();
    return;
  }
  if (ptrs.size > 2) return;
  const p = { x: e.clientX, y: e.clientY, inVp, touch: e.pointerType !== 'mouse' };
  if (tileEl && canEdit() && !S.exch) {
    G = { t: 'tile', ...p, tid: +tileEl.dataset.tid, src: tileEl, started: false };
    if (e.pointerType === 'mouse') e.preventDefault();
  } else if (inVp) { holdZoom(); G = { t: 'pan', ...p, ox: Z.x, oy: Z.y, moved: false }; }
  else G = null;
});

window.addEventListener('pointermove', (e) => {
  const pt = ptrs.get(e.pointerId);
  if (!pt || !G) return;
  pt.x = e.clientX; pt.y = e.clientY;
  if (G.t === 'pinch') {
    if (ptrs.size < 2) return;
    const [a, b] = [...ptrs.values()];
    const c = vpPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
    Z.z = clamp(G.z0 * dist(a, b) / G.d0, 1, zmax());
    Z.x = c.x - G.bx * Z.z;
    Z.y = c.y - G.by * Z.z;
    applyZoom();
    return;
  }
  const far = Math.hypot(e.clientX - G.x, e.clientY - G.y) > (G.touch ? 10 : 5);
  if (G.t === 'pan') {
    if (!G.moved && !far) return;
    G.moved = true;
    Z.x = G.ox + e.clientX - G.x;
    Z.y = G.oy + e.clientY - G.y;
    applyZoom();
  } else if (G.t === 'tile') {
    if (!G.started) { if (!far) return; if (!startDrag()) { G = null; return; } }
    moveDrag(e.clientX, e.clientY);
  }
});

function endPointer(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (!G) return;
  if (G.t === 'pinch') {
    quiet();
    if (Z.z < 1.05) resetZoom(true);
    if (ptrs.size === 1) {
      const [p] = ptrs.values();
      G = { t: 'pan', x: p.x, y: p.y, inVp: true, touch: true, ox: Z.x, oy: Z.y, moved: true };
    } else if (!ptrs.size) G = null;
    return;
  }
  if (G.t === 'tile' && G.started) { quiet(); finishDrag(e.type === 'pointerup'); }
  else if (G.t === 'pan' && G.moved) quiet();
  if (!ptrs.size) G = null;
}
window.addEventListener('pointerup', endPointer);
window.addEventListener('pointercancel', endPointer);

let ghost = null;
function startDrag() {
  const p = S.pending.find((x) => x.tid === G.tid);
  const t = S.rack.find((x) => x.id === G.tid);
  if (!t) return false;
  G.started = true;
  S.sel = null;
  const size = clamp((vp.clientWidth / B.n) * Z.z * 1.15, 42, 72);
  const tmp = document.createElement('div');
  tmp.innerHTML = tileHTML(p ? p.l : t.l, p ? p.b : false, 'ghost');
  ghost = tmp.firstChild;
  ghost.style.setProperty('--s', size + 'px');
  document.body.append(ghost);
  G.off = G.touch ? size * 0.8 : 0; // with a finger, the tile floats above it so it stays visible
  G.src.classList.add('dragging');
  Fx.sound('lift');
  return true;
}
function dropTarget(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const cell = el.closest('.cell');
  if (cell && vp.contains(cell)) {
    const r = +cell.dataset.r, c = +cell.dataset.c;
    const p = pendingAt(r, c);
    if (at(r, c) || rockAt(r, c) || (p && p.tid !== G.tid)) return null;
    return { cell, r, c };
  }
  if (el.closest('#rackWrap')) return { rack: true, x };
  return null;
}
function moveDrag(x, y) {
  const gy = y - G.off;
  ghost.style.left = x + 'px';
  ghost.style.top = gy + 'px';
  const t = dropTarget(x, gy);
  document.querySelectorAll('.cell.drop').forEach((c) => c !== (t && t.cell) && c.classList.remove('drop'));
  if (t && t.cell) t.cell.classList.add('drop');
  $('#rackWrap').classList.toggle('over', !!(t && t.rack));
  G.target = t;
}
function finishDrag(drop) {
  if (ghost) { S.flyFrom = { tid: G.tid, rect: ghost.getBoundingClientRect() }; ghost.remove(); }
  ghost = null;
  document.querySelectorAll('.cell.drop').forEach((c) => c.classList.remove('drop'));
  $('#rackWrap').classList.remove('over');
  G.src.classList.remove('dragging');
  const { tid, target } = G;
  G = null;
  if (drop && target && target.cell) { placeTile(tid, target.r, target.c); return; }
  if (drop && target && target.rack) returnToRack(tid, target.x);
  render();
}
function returnToRack(tid, x) {
  S.pending = S.pending.filter((p) => p.tid !== tid);
  const before = [...$('#rack').querySelectorAll('.tile[data-tid]')]
    .filter((el) => +el.dataset.tid !== tid)
    .find((el) => { const r = el.getBoundingClientRect(); return x < r.left + r.width / 2; });
  const from = S.rack.findIndex((t) => t.id === tid);
  if (from < 0) return;
  const [moved] = S.rack.splice(from, 1);
  const to = before ? S.rack.findIndex((t) => t.id === +before.dataset.tid) : S.rack.length;
  S.rack.splice(to < 0 ? S.rack.length : to, 0, moved);
}

// ---------------------------------------------------------------- playing
async function placeTile(tid, r, c, letter) {
  const t = S.rack.find((x) => x.id === tid);
  if (!t || !canEdit() || at(r, c) || rockAt(r, c)) return false;
  const other = pendingAt(r, c);
  if (other && other.tid !== tid) return false;
  let l = t.l, b = false;
  if (l === '?') {
    b = true;
    const moving = S.pending.find((p) => p.tid === tid);
    l = letter || (moving && moving.l) || (await pickLetter());
    if (!l) return false;
  }
  S.pending = S.pending.filter((p) => p.tid !== tid);
  S.pending.push({ r, c, l, b, tid });
  S.sel = null;
  render();
  return true;
}

$('#board').addEventListener('click', async (e) => {
  const cell = e.target.closest('.cell');
  if (!cell || !canEdit() || S.exch || muted()) return;
  const r = +cell.dataset.r, c = +cell.dataset.c;
  const p = pendingAt(r, c);
  if (S.aim) {
    if (at(r, c) || p || rockAt(r, c)) return toast('Elegí una casilla vacía.');
    const body = { ...S.aim, cell: [r, c] };
    S.aim = null;
    usePowerNow(body);
    return;
  }
  if (rockAt(r, c)) return toast('Ahí hay una piedra: no se puede jugar hasta que se vaya.');
  if (p) {
    S.pending = S.pending.filter((x) => x !== p);
    S.cursor = { r, c, dir: S.cursor ? S.cursor.dir : 'h' };
    render();
    return;
  }
  if (at(r, c)) return;
  if (S.sel) { await placeTile(S.sel, r, c); return; }
  if (S.cursor && S.cursor.r === r && S.cursor.c === c) S.cursor.dir = S.cursor.dir === 'h' ? 'v' : 'h';
  else S.cursor = { r, c, dir: 'h' };
  render();
});

// Right click on a tile placed this turn (not played yet) sends it back to the rack.
$('#board').addEventListener('contextmenu', (e) => {
  const cell = e.target.closest('.cell');
  const p = cell && pendingAt(+cell.dataset.r, +cell.dataset.c);
  if (!p) return; // anywhere else, the usual menu
  e.preventDefault();
  if (!canEdit() || S.exch || muted()) return;
  S.pending = S.pending.filter((x) => x !== p);
  render();
});

$('#rack').addEventListener('click', (e) => {
  const t = e.target.closest('.tile');
  if (!t || !S.g || S.g.you < 0 || muted()) return;
  const id = +t.dataset.tid;
  if (S.exch) { S.exch.has(id) ? S.exch.delete(id) : S.exch.add(id); render(); return; }
  if (!canEdit()) return;
  S.sel = S.sel === id ? null : id;
  if (S.sel) Fx.sound('lift');
  render();
});

// keyboard
document.addEventListener('keydown', (e) => {
  if (!canEdit() || modalOpen() || S.exch) return;
  if (S.aim) { if (e.key === 'Escape') { S.aim = null; render(); } return; }
  if (e.target.closest && e.target.closest('input, textarea, .chat')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  if (panelOpen() || ((k === 'Enter' || k === ' ') && e.target.closest && e.target.closest('.panel, .menu-btn, .rules-btn, .goal'))) return;
  // a button reached with Tab presses itself
  if ((k === 'Enter' || k === ' ') && e.target.matches && e.target.matches('button:focus-visible, a:focus-visible, select:focus-visible')) return;
  if (k === '+' || k === '=' || k === '-') { e.preventDefault(); const h = vp.clientWidth / 2; zoomAt(Z.z * (k === '-' ? 1 / 1.5 : 1.5), h, h, true); return; }
  if (k === 'Enter') { e.preventDefault(); doPlay(); return; }
  if (k === 'Escape') { recall(); return; }
  if (k === 'Backspace') {
    e.preventDefault();
    const p = S.pending.pop();
    if (p) { S.cursor = { r: p.r, c: p.c, dir: S.cursor ? S.cursor.dir : 'h' }; render(); }
    return;
  }
  const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  if (arrows[k] && !S.cursor) {
    // the first arrow shows the cursor in the middle of what is on screen
    const v = vp.getBoundingClientRect();
    const cell = document.elementFromPoint(v.left + v.width / 2, v.top + v.height / 2);
    const el = cell && cell.closest && cell.closest('#board .cell');
    if (!el) return;
    e.preventDefault();
    S.cursor = { r: +el.dataset.r, c: +el.dataset.c, dir: k === 'ArrowUp' || k === 'ArrowDown' ? 'v' : 'h' };
    render();
    return;
  }
  if (!S.cursor) return;
  if (k === 'Delete') {
    // takes back the tile under the cursor
    const p = pendingAt(S.cursor.r, S.cursor.c);
    if (p) { e.preventDefault(); S.pending = S.pending.filter((x) => x !== p); render(); }
    return;
  }
  if (arrows[k]) {
    e.preventDefault();
    const [dr, dc] = arrows[k];
    const r = S.cursor.r + dr, c = S.cursor.c + dc;
    if (inWindow(r, c)) S.cursor = { r, c, dir: dc ? 'h' : 'v' };
    render();
    ensureVisible(S.cursor.r, S.cursor.c);
    return;
  }
  if (k === ' ') { e.preventDefault(); S.cursor.dir = S.cursor.dir === 'h' ? 'v' : 'h'; render(); return; }
  if (k.length !== 1) return;
  const L = k.toUpperCase();
  if (!Game.LETTERS.includes(L)) return;
  e.preventDefault();
  const [dr, dc] = S.cursor.dir === 'h' ? [0, 1] : [1, 0];
  let { r, c } = S.cursor;
  while (inWindow(r, c) && occupied(r, c)) { r += dr; c += dc; }
  if (!inWindow(r, c)) return;
  const used = new Set(S.pending.map((p) => p.tid));
  const free = S.rack.filter((t) => !used.has(t.id));
  const t = free.find((x) => x.l === L) || free.find((x) => x.l === '?');
  if (!t) return toast(`No tenés la ${L}.`);
  S.pending.push({ r, c, l: L, b: t.l === '?', tid: t.id });
  S.sel = null;
  r += dr; c += dc;
  while (inWindow(r, c) && occupied(r, c)) { r += dr; c += dc; }
  S.cursor = inWindow(r, c) ? { r, c, dir: S.cursor.dir } : null;
  render();
  if (S.cursor) ensureVisible(S.cursor.r, S.cursor.c);
});

function recall() {
  S.pending = []; S.sel = null;
  render();
}

// ---------------------------------------------------------------- powers
const powersOn = () => !!(S.g && S.g.config && S.g.config.powers);
const rocks = () => (powersOn() && S.g.powers && S.g.powers.rocks) || [];
const rockAt = (r, c) => rocks().find(([y, x]) => y === r && x === c);
const moveOpts = () => ({ ...Game.moveOpts(S.g.config), rocks: rocks().map(([r, c]) => Game.key(r, c)) });
const myFx = () => (S.g.you >= 0 && S.g.players[S.g.you].fx) || {};
// What a move is worth for this player once ×2 and Impuesto count, as the server adds it up.
function myPts(score) {
  const fx = myFx();
  if (fx.double) score *= 2;
  if (fx.tax) score = Math.floor(score / 2);
  return score;
}
const ptsNote = () => { const fx = myFx(); return fx.double && fx.tax ? ' (💥 ×2 y 💸 impuesto)' : fx.double ? ' (💥 ×2)' : fx.tax ? ' (💸 impuesto)' : ''; };
const FX = { frozen: '❄️ Congelado: pierde su próximo turno', tax: '💸 Impuesto: su próxima palabra vale la mitad', double: '💥 ×2 en este turno', safe: '🌿 En respiro: no se lo puede atacar' };
function powerStat(p) {
  const fx = Object.keys(FX).filter((k) => p.fx && p.fx[k]).map((k) => `<span title="${FX[k].slice(3)}">${FX[k].slice(0, 2)}</span>`).join('');
  return `<div class="pstat" title="Nivel ${p.lv} · ${p.mana} de maná${p.held ? ` · ${p.held} poder${p.held > 1 ? 'es' : ''} guardado${p.held > 1 ? 's' : ''}` : ''}">Nv ${p.lv} · ${p.mana}✨${p.held ? ` · ⚡${p.held}` : ''}${fx ? ' ' + fx : ''}</div>`;
}
function powersBody() {
  const g = S.g, me = g.players[g.you], pw = g.powers;
  const steps = Game.levelXP(g.config.target), next = steps[me.lv];
  const can = myTurn() && !pw.used && !pw.offer;
  const item = (id, held) => {
    const x = Game.POWERS[id], locked = !held && me.lv < x.level, poor = !held && me.mana < x.cost;
    const tag = held ? 'Gratis' : locked ? `🔒 Nivel ${x.level}` : `${x.cost} ✨`;
    return `<button class="pw${locked ? ' locked' : ''}" data-id="${id}" data-held="${held ? 1 : ''}" ${!can || locked || poor ? 'disabled' : ''}>
      <span class="pw-ico">${x.icon}</span><span class="pw-txt"><b>${x.name}</b><small>${x.text}</small></span><span class="pw-tag">${tag}</span></button>`;
  };
  const box = document.createElement('div');
  box.className = 'powers';
  box.innerHTML = `<div class="pw-head"><span>Nivel <b>${me.lv}</b>${next ? ` · ${pw.xp}/${next} XP para el ${me.lv + 1}` : ' · el máximo'}</span><span class="pw-mana"><b>${me.mana}</b> ✨ maná</span></div>` +
    (next ? `<span class="meter"><i style="width:${Math.min(100, ((pw.xp - steps[me.lv - 1]) / (next - steps[me.lv - 1])) * 100)}%"></i></span>` : '') +
    `<p class="pw-note">${!myTurn() ? 'Los poderes se usan en tu turno, antes de jugar.' : pw.used ? 'Ya usaste un poder en este turno.' : 'Uno por turno, antes de jugar. No gasta el turno.'}</p>` +
    (pw.held.length ? `<h3>Guardados (⚡)</h3>${pw.held.map((id) => item(id, true)).join('')}` : '') +
    `<h3>Tienda</h3>${Object.keys(Game.POWERS).map((id) => item(id, false)).join('')}`;
  box.onclick = (e) => {
    const b = e.target.closest('.pw');
    if (b && !b.disabled) box.dispatchEvent(new CustomEvent('pick', { detail: { id: b.dataset.id, held: !!b.dataset.held } }));
  };
  return box;
}
// A row of tiles to choose from; answers with the index.
function tilesPick(letters, ok = () => true) {
  const row = document.createElement('div');
  row.className = 'letters pick-tiles';
  letters.forEach((l, i) => {
    const b = document.createElement('button');
    b.innerHTML = l === '?' ? '<small>comodín</small>' : esc(l);
    b.disabled = !ok(l);
    b.onclick = () => row.dispatchEvent(new CustomEvent('pick', { detail: i }));
    row.append(b);
  });
  return row;
}
async function pickMine(msg, ok) {
  const rack = S.rack.map((t) => t.l);
  const i = await modal(msg, [{ label: 'Cancelar', value: null }], tilesPick(rack, ok));
  return i == null ? null : rack[i];
}
function pickRival(msg) {
  const g = S.g;
  const list = document.createElement('div');
  list.className = 'pick-rivals';
  g.players.forEach((p, i) => {
    if (i === g.you) return;
    const b = document.createElement('button');
    b.className = 'btn';
    const safe = p.fx && p.fx.safe;
    b.innerHTML = `${esc(p.name)} <small>${p.score} pts${safe ? ' · 🌿 en respiro' : ''}</small>`;
    b.disabled = !!safe;
    b.onclick = () => list.dispatchEvent(new CustomEvent('pick', { detail: i }));
    list.append(b);
  });
  return modal(msg, [{ label: 'Cancelar', value: null }], list);
}
async function powerFlow() {
  const g = S.g;
  if (!powersOn() || g.you < 0 || !g.powers) return;
  const pick = await modal('<b>⚡ Poderes</b>', [{ label: 'Cerrar', value: null }], powersBody());
  if (!pick || !myTurn()) return;
  const x = Game.POWERS[pick.id];
  const body = { id: pick.id, held: pick.held };
  if (x.target === 'player') {
    const t = await pickRival(`${x.icon} <b>${x.name}</b>: ¿a quién?`);
    if (t == null) return;
    body.target = t;
    if (pick.id === 'steal') {
      body.give = await pickMine(`${x.icon} ¿Qué ficha tuya le dejás a ${esc(g.players[t].name)} a cambio?`);
      if (!body.give) return;
    }
  } else if (x.target === 'tile') {
    body.tile = await pickMine(`${x.icon} ¿Qué ficha se vuelve comodín?`, (l) => l !== '?');
    if (!body.tile) return;
  } else if (x.target === 'cell') {
    S.aim = body; S.sel = null; S.cursor = null;
    render();
    return;
  }
  usePowerNow(body);
}
async function usePowerNow(body) {
  const res = await act('power', body);
  if (res) Fx.sound('power');
  if (res && res.powers && res.powers.offer) offerFlow();
}
async function offerFlow() {
  const offer = S.g.powers && S.g.powers.offer;
  if (!offer) return;
  const take = await modal('🎴 Sacaste estas fichas de la bolsa. ¿Con cuál te quedás?', [{ label: 'Ninguna', value: -1 }], tilesPick(offer));
  if (take == null) return; // closed: the button stays there to decide later
  if (take < 0) return act('pick', {});
  const shown = offer[take] === '?' ? 'el comodín' : `la ${offer[take]}`;
  const give = await pickMine(`🎴 ¿Qué ficha tuya cambiás por ${shown}?`);
  if (give) act('pick', { take, give });
}

async function act(name, body) {
  if (S.busy) return null;
  S.busy = true;
  try {
    const res = await api(`/games/${S.id}/${name}`, body || {});
    apply(res);
    return res;
  } catch (e) {
    toast(e.message);
    Fx.sound('error');
    return null;
  } finally {
    S.busy = false;
    render();
  }
}

async function doPlay() {
  if (!myTurn() || !S.pending.length) return;
  const ev = Game.evaluateMove(S.g.board, S.pending, moveOpts());
  if (!ev.ok) { Fx.sound('error'); return toast(ev.error); }
  const bad = badWords(ev), mode = dictMode();
  if (bad.length && mode === 'strict') return Fx.sound('error'), toast(`${bad.join(', ')} no está${bad.length > 1 ? 'n' : ''} en el diccionario.`);
  if (bad.length) {
    const ok = await modal(`${badText(bad)}. ¿La jugás igual? Te la pueden rechazar.`,
      [{ label: 'Revisar', value: false }, { label: `Jugar igual · ${ev.score} pts`, value: true, cls: 'primary' }]);
    if (!ok || !myTurn()) return;
  }
  const cross = ev.words.filter((w) => !w.main).map((w) => w.word);
  if (mode === 'off' && cross.length) {
    const others = S.g.players.filter((_, i) => i !== S.g.you);
    const who = others.length === 1 ? esc(others[0].name) + ' puede' : 'los demás pueden votar';
    const main = ev.words.filter((w) => w.main).map((w) => w.word);
    const ok = await modal(
      `${main.length ? `Además de <b>${main.map(esc).join(', ')}</b>, tu` : 'Tu'} jugada forma ${cross.length > 1 ? 'estas palabras cruzadas' : 'esta palabra cruzada'} con fichas que ya estaban:` +
        wordLinks(cross, 'cross') + `¿Existe${cross.length > 1 ? 'n todas' : ''}? Si no, ${who} rechazar la jugada y perdés el turno.`,
      [{ label: 'Revisar', value: false }, { label: `Sí, jugar · ${ev.score} pts`, value: true, cls: 'primary' }]
    );
    if (!ok || !myTurn()) return;
  }
  const tiles = S.pending.map(({ r, c, l, b }) => ({ r, c, l, b }));
  const res = await act('play', { tiles });
  if (res) S.cursor = null;
}

$('#controls').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const a = b.dataset.act;
  if (a === 'play') doPlay();
  else if (a === 'recall') recall();
  else if (a === 'shuffle') {
    for (let i = S.rack.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [S.rack[i], S.rack[j]] = [S.rack[j], S.rack[i]]; }
    Fx.sound('shuffle');
    render();
  } else if (a === 'exchange') { S.pending = []; S.sel = null; S.exch = new Set(); render(); }
  else if (a === 'exchCancel') { S.exch = null; render(); }
  else if (a === 'powers') powerFlow();
  else if (a === 'offer') offerFlow();
  else if (a === 'aimCancel') { S.aim = null; render(); }
  else if (a === 'exchOk') {
    const letters = S.rack.filter((t) => S.exch.has(t.id)).map((t) => t.l);
    const res = await act('exchange', { letters });
    if (res) { S.exch = null; Fx.sound('shuffle'); render(); }
  } else if (a === 'pass') {
    if (await confirmAsk('¿Pasar el turno sin jugar?', 'Pasar')) act('pass');
  } else if (a === 'challenge') {
    const lm = S.g.lastMove;
    const who = esc(S.g.players[lm.player].name);
    const n = S.g.players.length;
    if (n > 2) {
      if (await confirmAsk(`¿Pedir que se rechace <b>${lm.words.map(esc).join(', ')}</b>? Se vota: con <b>${Game.rejectNeeded(n)} de ${n - 1}</b> votos (el tuyo ya cuenta), las fichas vuelven al atril de ${who}. La partida espera hasta un minuto.`, 'Pedir votación', 'danger')) act('challenge');
    } else if (await confirmAsk(`¿Rechazar <b>${lm.words.map(esc).join(', ')}</b>? Las fichas vuelven al atril de ${who}, que pierde la jugada y los ${lm.score} puntos.`, 'Rechazar', 'danger')) act('challenge');
  }
});

$('#turnbar').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  if (b.dataset.act === 'voteNo' || b.dataset.act === 'voteOk') act('vote', { reject: b.dataset.act === 'voteNo' });
  else if (b.dataset.act === 'copyInvite') $('#copyInvite').click();
  else if (b.dataset.act === 'lobby' || b.dataset.act === 'skip') act(b.dataset.act);
  else if (b.dataset.act === 'goNext') goTo(S.g.next);
});
function goTo(id) {
  local.set(id, { token: S.token, ts: Date.now() });
  location.hash = 'g=' + id;
}

// join / invite
$('#joinBtn').onclick = async () => {
  const name = $('#joinName').value.trim();
  if (!name) { $('#joinName').focus(); return toast('Poné tu nombre.'); }
  saveName(name);
  joinRoom(name);
};
$('#joinName').onkeydown = (e) => { if (e.key === 'Enter') $('#joinBtn').click(); };
$('#copyInvite').onclick = async () => {
  try { await navigator.clipboard.writeText($('#inviteLink').value); toast('Link copiado.'); }
  catch { $('#inviteLink').select(); toast('Copialo con Ctrl+C.'); }
};
$('#shareInvite').onclick = () => {
  navigator.share({ title: 'Palabrazo', text: '¿Jugamos una partida de Palabrazo?', url: $('#inviteLink').value }).catch(() => {});
};

route();
