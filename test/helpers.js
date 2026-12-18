'use strict';
// Starts a real server on a free port with its own temporary data folder.
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const WORDS = new Set(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'dict', 'words.txt.gz'))).toString('utf8').split('\n'));

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().on('error', reject).listen(0, () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

async function startServer(env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'palabrazo-'));
  let port, child;
  async function launch() {
    port = await freePort();
    child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, GCS_BUCKET: '', ...env, PORT: String(port), DATA_DIR: dataDir },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await new Promise((resolve, reject) => {
      child.stdout.once('data', resolve);
      child.once('exit', (code) => reject(new Error('server exited with code ' + code)));
    });
  }
  await launch();
  const halt = async () => {
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await gone;
  };

  async function call(url, token, body) {
    const r = await fetch(`http://localhost:${port}/api${url}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Token': token || '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { ...(await r.json()), http: r.status };
  }

  // A room with n players, not started yet.
  async function lobby(n, config) {
    const host = await call('/games', null, { name: 'P0', config });
    const tokens = [host.token];
    for (let i = 1; i < n; i++) tokens.push((await call(`/games/${host.id}/join`, null, { name: 'P' + i })).token);
    return {
      id: host.id,
      tokens,
      get: (i) => call(`/games/${host.id}`, tokens[i]),
      act: (i, action, body = {}) => call(`/games/${host.id}/${action}`, tokens[i], body),
    };
  }

  // A room with n players and the game already running.
  async function game(n, config) {
    const room = await lobby(n, config);
    for (let i = 0; i < n; i++) {
      if ((await room.act(i, 'ready', { ready: true })).status === 'playing') return room;
    }
    throw new Error('the game did not start');
  }

  // Changes a saved game while the server is down, to set up a situation without playing up to it.
  // The rooms already made keep working: they call whatever port the server is on.
  async function edit(id, change) {
    await new Promise((ok) => setTimeout(ok, 300)); // the last save reaches the disk
    await halt();
    const file = path.join(dataDir, id + '.json');
    const g = JSON.parse(fs.readFileSync(file, 'utf8'));
    change(g);
    fs.writeFileSync(file, JSON.stringify(g));
    await launch();
  }

  async function stop() {
    await halt();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  return { call, lobby, game, edit, stop };
}

// Opens the game with a two-letter word that is (or is not) in the dictionary,
// swapping tiles and passing the turn until somebody has one.
async function openWith(room, inDictionary) {
  for (let k = 0; k < 10; k++) {
    const author = (await room.get(0)).turn;
    const rack = (await room.get(author)).rack;
    const letters = rack.filter((l) => l !== '?');
    for (let i = 0; i < letters.length; i++) {
      for (let j = 0; j < letters.length; j++) {
        if (i === j || WORDS.has(letters[i] + letters[j]) !== inDictionary) continue;
        const tiles = [{ r: 0, c: 0, l: letters[i], b: false }, { r: 0, c: 1, l: letters[j], b: false }];
        return { author, word: letters[i] + letters[j], result: await room.act(author, 'play', { tiles }) };
      }
    }
    await room.act(author, 'exchange', { letters: rack.slice(0, 5) });
  }
  throw new Error('nobody could form the word');
}

module.exports = { startServer, openWith, WORDS };
