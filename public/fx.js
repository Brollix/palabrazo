// Sounds and motion. The sounds are made on the fly with the Web Audio API, so there is nothing to download;
// the motion is exponential smoothing (a lerp towards the target on every frame), so it never depends on the frame rate.
'use strict';
const Fx = (() => {
  // ---------------------------------------------------------------- motion
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const still = () => calm.matches;
  // How much of the way to cover in dt seconds, for a given speed: the same feel at 30, 60 or 120 fps.
  const ease = (dt, rate) => 1 - Math.exp(-dt * rate);
  const jobs = new Set();
  let raf = 0, last = 0;
  function frame(t) {
    const dt = Math.min(0.05, Math.max(0.001, (t - last) / 1000));
    last = t;
    for (const job of [...jobs]) if (job(dt) === false) jobs.delete(job);
    raf = jobs.size ? requestAnimationFrame(frame) : 0;
  }
  // A job runs once per frame until it answers false. Adding the same function twice does nothing.
  function run(job) {
    jobs.add(job);
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }

  // A copy of a tile glides from where it was to where the real one is now, which waits hidden underneath.
  // find() is asked on every frame, so the flight follows the board if it moves, or the tile if it is redrawn.
  const flights = new Map();
  function fly(key, from, find, land) {
    if (still() || flights.has(key)) return;
    const first = find();
    if (!first) return;
    const el = first.cloneNode(true);
    el.classList.remove('sel', 'exch', 'dragging', 'last');
    el.classList.add('flyer');
    el.removeAttribute('data-tid');
    el.style.opacity = '';
    const p = { x: from.left + from.width / 2, y: from.top + from.height / 2, s: from.width };
    const place = () => { el.style.left = p.x + 'px'; el.style.top = p.y + 'px'; el.style.setProperty('--s', p.s + 'px'); };
    place();
    document.body.append(el);
    let target = first, age = 0, landed = false;
    first.style.opacity = '0';
    const end = () => { el.remove(); if (target) target.style.opacity = ''; flights.delete(key); return false; };
    const job = (dt) => {
      age += dt;
      const t = find();
      if (target && target !== t) target.style.opacity = '';
      target = t;
      if (!t || age > 1.5) return end();
      t.style.opacity = '0';
      const r = t.getBoundingClientRect();
      const tx = r.left + r.width / 2, ty = r.top + r.height / 2, k = ease(dt, 17);
      p.x += (tx - p.x) * k; p.y += (ty - p.y) * k; p.s += (r.width - p.s) * k;
      const d = Math.hypot(tx - p.x, ty - p.y);
      if (!landed && d < 10) { landed = true; if (land) land(); }
      if (d < 0.6 && Math.abs(r.width - p.s) < 0.6) return end();
      place();
    };
    flights.set(key, job);
    run(job);
  }

  // Something that grows in from nothing: a tile that just came out of the bag.
  function pop(el, delay = 0) {
    if (still() || !el.animate) return;
    el.animate([{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(1.08)', opacity: 1, offset: 0.7 }, { transform: 'scale(1)', opacity: 1 }],
      { duration: 320, delay, easing: 'ease-out', fill: 'backwards' });
  }

  // "+12" that rises from the board and fades away.
  function float(text, x, y) {
    if (still()) return;
    const el = document.createElement('div');
    el.className = 'float-pts';
    el.textContent = text;
    document.body.append(el);
    let age = 0, dy = 0;
    run((dt) => {
      age += dt;
      dy += (-70 - dy) * ease(dt, 3);
      el.style.transform = `translate(-50%, calc(-50% + ${dy}px)) scale(${Math.min(1, 0.6 + age * 4)})`;
      el.style.opacity = String(age < 0.9 ? 1 : Math.max(0, 1 - (age - 0.9) / 0.5));
      el.style.left = x + 'px'; el.style.top = y + 'px';
      if (age > 1.4) { el.remove(); return false; }
    });
  }

  // ---------------------------------------------------------------- sound
  const KEY = 'palabrazo.sound';
  let on = localStorage.getItem(KEY) !== '0';
  let ctx = null, out = null, noiseBuf = null, touched = false;
  // Browsers only let a page make sound after the player touched it once.
  const touch = () => { touched = true; if (on) audio(); };
  addEventListener('pointerdown', touch, true);
  addEventListener('keydown', touch, true);
  function audio() {
    if (!on || !touched) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      out = ctx.createGain();
      out.gain.value = 0.55;
      out.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.3, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  function tone(t0, f, dur, { type = 'sine', vol = 0.2, to = 0, attack = 0.006 } = {}) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t0);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(out);
    o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function noise(t0, dur, { vol = 0.3, freq = 1800, q = 1.5 } = {}) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf;
    f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    s.connect(f).connect(g).connect(out);
    s.start(t0); s.stop(t0 + dur + 0.02);
  }
  // A tile on wood: a short knock with a little pitch.
  function knock(t0, pitch = 1, vol = 1) {
    const j = 0.92 + Math.random() * 0.16;
    noise(t0, 0.045, { vol: 0.35 * vol, freq: 1500 * pitch * j, q: 2.5 });
    tone(t0, 520 * pitch * j, 0.06, { vol: 0.16 * vol, to: 260 * pitch * j, type: 'triangle' });
  }
  const NOTE = (n) => 440 * Math.pow(2, (n - 69) / 12); // MIDI note number to Hz
  function chord(t0, notes, gap, dur, opts) { notes.forEach((n, i) => tone(t0 + i * gap, NOTE(n), dur, opts)); }
  function bell(t0, n, dur = 0.5, vol = 0.18) {
    tone(t0, NOTE(n), dur, { vol, type: 'sine' });
    tone(t0, NOTE(n) * 2.01, dur * 0.6, { vol: vol * 0.25, type: 'sine' });
  }

  const SOUNDS = {
    place: (t) => knock(t, 1),
    back: (t) => knock(t, 0.8, 0.6),
    lift: (t) => knock(t, 1.35, 0.45),
    shuffle: (t) => { for (let i = 0; i < 6; i++) knock(t + i * 0.04 + Math.random() * 0.015, 1 + Math.random() * 0.3, 0.55); },
    // pts: how much the move gave; a longer run of notes for a bigger move
    play: (t, pts = 0) => {
      for (let i = 0; i < 3; i++) knock(t + i * 0.05, 1, 0.7);
      const notes = [72, 76, 79, 84, 88, 91].slice(0, pts >= 40 ? 6 : pts >= 20 ? 5 : 4);
      chord(t + 0.12, notes, 0.07, 0.3, { type: 'triangle', vol: 0.13 });
    },
    move: (t) => { for (let i = 0; i < 3; i++) knock(t + i * 0.06, 0.9, 0.55); },
    turn: (t) => { bell(t, 79); bell(t + 0.16, 84, 0.7); },
    start: (t) => chord(t, [67, 72, 76, 79], 0.09, 0.4, { type: 'triangle', vol: 0.12 }),
    win: (t) => { chord(t, [72, 76, 79], 0.12, 0.3, { type: 'triangle', vol: 0.14 }); chord(t + 0.38, [84], 0, 0.9, { type: 'triangle', vol: 0.16 }); bell(t + 0.38, 88, 0.9, 0.1); },
    lose: (t) => chord(t, [67, 64, 60], 0.2, 0.45, { type: 'triangle', vol: 0.1 }),
    error: (t) => { tone(t, 220, 0.09, { type: 'triangle', vol: 0.16 }); tone(t + 0.11, 175, 0.14, { type: 'triangle', vol: 0.16 }); },
    chat: (t) => tone(t, 880, 0.09, { vol: 0.08, to: 1320 }),
    vote: (t) => { bell(t, 76, 0.3); bell(t + 0.15, 72, 0.3); bell(t + 0.3, 76, 0.45); },
    power: (t) => { for (let i = 0; i < 6; i++) tone(t + i * 0.045, 1100 + Math.random() * 1500, 0.14, { vol: 0.06 }); bell(t + 0.05, 91, 0.5, 0.08); },
    gain: (t) => { bell(t, 84, 0.3, 0.12); bell(t + 0.09, 91, 0.6, 0.12); },
    level: (t) => chord(t, [72, 76, 79, 84, 88, 91, 96], 0.05, 0.28, { type: 'triangle', vol: 0.1 }),
    hit: (t) => { tone(t, 420, 0.4, { type: 'sawtooth', vol: 0.05, to: 90 }); noise(t, 0.3, { vol: 0.12, freq: 400, q: 0.7 }); },
    tick: (t) => tone(t, 1600, 0.03, { type: 'square', vol: 0.03 }),
  };
  const lastPlayed = {};
  function sound(name, delay = 0, arg) {
    if (!audio() || !SOUNDS[name]) return;
    const now = performance.now();
    if (now - (lastPlayed[name] || 0) < 35) return; // the same sound twice at once is just louder
    lastPlayed[name] = now;
    try { SOUNDS[name](ctx.currentTime + 0.01 + delay, arg); } catch { /* sound is never worth an error */ }
  }
  function setSound(v) {
    on = v;
    localStorage.setItem(KEY, v ? '1' : '0');
    if (v) { touched = true; sound('gain'); } else if (ctx) ctx.suspend();
  }

  return { run, ease, still, fly, flying: (key) => flights.has(key), pop, float, sound, soundOn: () => on, setSound };
})();
