import * as THREE from 'three';
import { MAPS, Grid, generateMap } from './map.js';
import { getRoomApi, rid } from './net.js';

// ================================================================ helpers
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const rnd = (a, b) => a + Math.random() * (b - a);
const r2 = (v) => Math.round(v * 100) / 100;
const now = () => performance.now();
function mulberry(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle(arr, r) { for (let i = arr.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
const fmtTime = (s) => { s = Math.max(0, Math.ceil(s)); return `${(s / 60) | 0}:${String(s % 60).padStart(2, '0')}`; };

const CFG = {
  r: 0.3,
  aSpeed: 5.0, botWalk: 1.75, botRun: 3.2,
  react: 0.3, hp: 100,
  killR: 1.3, hearR: 9, radioR: 11,
  healTime: 1.4, healAmt: 45, healRespawn: 30, healNoise: 8,
  killHeal: 15, regenDelay: 4, regenRate: 5,
};
// cone: [full angle in degrees, range]. Alert widens it (see coneParams).
const WEAPONS = {
  rifle: { name: 'Rifle', cone: [64, 6.4], fire: 0.24, botFire: 0.34, dmg: 13, pellets: 1, spread: 0.045, speed: 18, life: 0.6, react: 0.3, turn: 6.5, move: 3.4, helmet: 0x1a1d26 },
  shotgun: { name: 'Shotgun', cone: [86, 4.9], fire: 0.75, botFire: 0.95, dmg: 10, pellets: 6, spread: 0.24, speed: 16, life: 0.36, react: 0.22, turn: 6.5, move: 3.4, helmet: 0xd02a40 },
  sniper: { name: 'Sniper', cone: [30, 11.5], fire: 1.3, botFire: 1.6, dmg: 48, pellets: 1, spread: 0.006, speed: 34, life: 0.42, react: 0.5, turn: 3.4, move: 3.1, helmet: 0x41613a, laser: true },
  shield: { name: 'Shield', cone: [62, 5.6], fire: 0.4, botFire: 0.5, dmg: 11, pellets: 1, spread: 0.06, speed: 17, life: 0.45, react: 0.3, turn: 4.8, move: 3.0, helmet: 0x9aa3b6, shield: true },
  shieldShotgun: { name: 'Shield + shotgun', cone: [76, 4.6], fire: 0.9, botFire: 1.1, dmg: 10, pellets: 5, spread: 0.24, speed: 16, life: 0.34, react: 0.28, turn: 4.4, move: 2.9, helmet: 0x9aa3b6, shield: true },
};
const WEAPON_KEYS = Object.keys(WEAPONS);
// per-match limits so a team can't be all shields and shotguns
const WEAPON_LIMIT = { shieldShotgun: 1, sniper: 1, shield: 2, shotgun: 2, rifle: 99 };
const WEAPON_FALLBACK = { shieldShotgun: ['shield', 'shotgun'], sniper: [], shield: ['shotgun'], shotgun: [], rifle: [] };
const GUARD_CAP = [12, 10]; // Warehouse, Offices; generated maps get 12
const MAX_BOTS = 11;
const guardCap = (mapKey) => (typeof mapKey === 'number' ? GUARD_CAP[mapKey] || 12 : 12);
function assignWeapons(prefs, used = {}) {
  return prefs.map((w) => {
    for (const k of [w, ...(WEAPON_FALLBACK[w] || []), 'rifle']) {
      if (WEAPONS[k] && (used[k] || 0) < WEAPON_LIMIT[k]) { used[k] = (used[k] || 0) + 1; return k; }
    }
    return 'rifle';
  });
}
function balancedBots(n, used, r) {
  const want = shuffle(['shotgun', 'shield', 'sniper', 'shieldShotgun', 'shotgun', 'shield'], r);
  const out = [];
  for (let i = 0; i < n; i++) {
    let pick = 'rifle';
    if (r() < 0.62) for (const k of want) if ((used[k] || 0) < WEAPON_LIMIT[k]) { pick = k; break; }
    used[pick] = (used[pick] || 0) + 1;
    out.push(pick);
  }
  return out;
}
const ALERT = [[1, 1], [1.4, 1.15], [1.65, 1.3]];
const GUARD_COLORS = [0x4da3ff, 0x3fd0b0, 0xffa14a, 0xc58bff, 0xff7aa8, 0x9ad14a];
const BOT_COLOR = 0x7f8c5a;
const ASSASSIN_COLOR = 0x46357a;

// ================================================================ cosmetics + player profile
// Everything here is cosmetic: no item changes how the game plays.
const COSMETICS = {
  sk: { // assassin skins: body, accent (scarf/mask), emissive, translucent
    def: { name: 'Shadow Cloak', price: 0, body: 0x46357a, accent: 0xff2e54, em: 0x1a0d33 },
    crimson: { name: 'Crimson', price: 300, body: 0x7a1022, accent: 0x15151c, em: 0x2a0408 },
    night: { name: 'Midnight', price: 500, body: 0x15151c, accent: 0x8f6bff, em: 0x0a0618 },
    neon: { name: 'Neon', price: 800, body: 0x0d6f7d, accent: 0x39ffe0, em: 0x0a5a66 },
    ghost: { name: 'Ghost', price: 1200, body: 0xd8e2ff, accent: 0x8fb0ff, em: 0x334477, ghost: true },
    gold: { name: 'Golden', price: 2000, body: 0xc99a2e, accent: 0x17171c, em: 0x3a2a06, metal: true },
  },
  gk: { // guard skins (human guards): body colour, helmet tint
    def: { name: 'Team colour', price: 0 },
    desert: { name: 'Desert', price: 300, body: 0xc9a46a, helmet: 0x8a6a3a },
    arctic: { name: 'Arctic', price: 400, body: 0xe8eef6, helmet: 0xaab8c8 },
    ops: { name: 'Night Ops', price: 500, body: 0x23272f, helmet: 0x111318 },
    royal: { name: 'Royal', price: 900, body: 0x3046d1, helmet: 0xd4a630 },
    gold: { name: 'Golden', price: 2000, body: 0xd4a630, helmet: 0xfff0b0, metal: true },
  },
  kf: { // assassin kill effects: particle colour + ring
    def: { name: 'Classic', price: 0, part: 'blood', ring: null },
    shadow: { name: 'Shadow Smoke', price: 400, part: 'shadow', ring: 0x8f6bff },
    ice: { name: 'Ice Shatter', price: 600, part: 'ice', ring: 0x7fe8ff },
    fire: { name: 'Inferno', price: 600, part: 'fire', ring: 0xff7a2e },
    coins: { name: 'Jackpot', price: 1000, part: 'coin', ring: 0xffd24a },
    bolt: { name: 'Lightning', price: 1200, part: 'bolt', ring: 0xbfe0ff, flash: true },
  },
  tr: { // assassin trail after kills
    def: { name: 'Streak colours', price: 0, color: null },
    neon: { name: 'Neon Trail', price: 350, color: 0x39ffe0 },
    flame: { name: 'Flame Trail', price: 450, color: 0xff5a1f },
    void: { name: 'Void Trail', price: 450, color: 0x9a4dff },
    rainbow: { name: 'Rainbow Trail', price: 1500, color: 'rainbow' },
  },
};
const COS_KEYS = ['sk', 'gk', 'kf', 'tr'];
const cosItem = (slot, id) => COSMETICS[slot][id] || COSMETICS[slot].def;
const DEFAULT_PROFILE = () => ({
  v: 1, coins: 150, owned: { sk: ['def'], gk: ['def'], kf: ['def'], tr: ['def'] }, eq: { sk: 'def', gk: 'def', kf: 'def', tr: 'def' },
  stats: { matches: 0, wins: 0, a: { p: 0, w: 0 }, g: { p: 0, w: 0 }, kills: 0, deaths: 0, dmg: 0, best: 0, time: 0, online: 0 },
  updated: 0,
});
function cleanProfile(p) {
  const d = DEFAULT_PROFILE();
  if (!p || typeof p !== 'object') return d;
  const num = (v, max = 1e9) => (Number.isFinite(+v) ? Math.max(0, Math.min(max, Math.floor(+v))) : 0);
  d.coins = num(p.coins, 1e7);
  for (const k of COS_KEYS) {
    const own = Array.isArray(p.owned && p.owned[k]) ? p.owned[k].filter((id) => COSMETICS[k][id]) : [];
    d.owned[k] = [...new Set(['def', ...own])];
    const e = p.eq && p.eq[k]; d.eq[k] = d.owned[k].includes(e) ? e : 'def';
  }
  const st = p.stats || {};
  for (const k of ['matches', 'wins', 'kills', 'deaths', 'dmg', 'best', 'time', 'online']) d.stats[k] = num(st[k]);
  for (const r of ['a', 'g']) d.stats[r] = { p: num(st[r] && st[r].p), w: num(st[r] && st[r].w) };
  d.updated = num(p.updated, 9e15);
  if (typeof p.uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(p.uid)) d.uid = p.uid;
  return d;
}
let PROFILE = (() => { try { return cleanProfile(JSON.parse(localStorage.getItem('blindside:profile'))); } catch { return DEFAULT_PROFILE(); } })();
const profileListeners = [];
function saveProfile(touch = true) {
  if (touch) PROFILE.updated = Date.now();
  try { localStorage.setItem('blindside:profile', JSON.stringify(PROFILE)); } catch {}
  for (const f of profileListeners) try { f(PROFILE); } catch {}
}
const myCos = () => ({ ...PROFILE.eq });
const cosStr = (c) => COS_KEYS.map((k) => (c && COSMETICS[k][c[k]] ? c[k] : 'def')).join('.');
const parseCos = (s) => { const a = String(s || '').split('.'); const o = {}; COS_KEYS.forEach((k, i) => { o[k] = COSMETICS[k][a[i]] ? a[i] : 'def'; }); return o; };
const winRate = (w, p) => (p ? Math.round((w / p) * 100) + '%' : '—');

// ================================================================ audio
const Sfx = {
  ctx: null, nb: null, master: null,
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    try {
      const C = window.AudioContext || window.webkitAudioContext;
      this.ctx = new C();
      const c = this.ctx;
      // gentle bus compressor, then a hard limiter so stacked sounds never clip
      const comp = c.createDynamicsCompressor(); comp.threshold.value = -24; comp.knee.value = 18; comp.ratio.value = 5; comp.attack.value = 0.004; comp.release.value = 0.3;
      const lim = c.createDynamicsCompressor(); lim.threshold.value = -4; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.12;
      const fin = c.createGain(); fin.gain.value = 0.85;
      comp.connect(lim); lim.connect(fin); fin.connect(c.destination);
      this.out = c.createGain(); this.out.gain.value = 0.7;
      // tame the harsh top end (phone speakers turn it into a crackle)
      const shelf = c.createBiquadFilter(); shelf.type = 'highshelf'; shelf.frequency.value = 5000; shelf.gain.value = -5;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 11000; lp.Q.value = 0.5;
      this.out.connect(shelf); shelf.connect(lp); lp.connect(comp);
      this.master = c.createGain(); this.master.gain.value = this.sfxOn() ? 0.45 : 0; this.master.connect(this.out);
      // a short room reverb, used by screams, thuds and music
      const irLen = c.sampleRate * 1.6, ir = c.createBuffer(2, irLen, c.sampleRate);
      for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < irLen; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / irLen, 3); }
      this.verb = c.createConvolver(); this.verb.buffer = ir;
      this.verbIn = c.createGain(); this.verbIn.gain.value = 0.5;
      this.verbIn.connect(this.verb); this.verb.connect(this.out);
      this.grit = c.createWaveShaper();
      const curve = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 1.8) / Math.tanh(1.8); }
      this.grit.curve = curve;
      setTimeout(() => Music.start(), 0);
      const len = this.ctx.sampleRate * 0.5;
      const b = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.nb = b;
    } catch (e) { this.ctx = null; }
  },
  sfxOn() { return store.get('sfx', '1') === '1'; },
  setSfx(on) { store.set('sfx', on ? '1' : '0'); if (this.master) this.master.gain.value = on ? 0.45 : 0; },
  // A death cry. Several detuned voices with jitter and breath go through
  // vowel formants that slide AH -> OH -> UGH. Three kinds: long scream,
  // short choke, and a shout whose pitch cracks at the top.
  scream(vol, seed, x, z) {
    const c = this.ctx, t = c.currentTime + 0.02;
    // a multi-kill would stack several screams at once, which overloads phone audio (crackle):
    // at most 2 at a time, and never two starting within 0.3 s
    this.screams = (this.screams || []).filter((e) => e > t);
    if (this.screams.length >= 2 || t - (this.lastScream || -9) < 0.3) return;
    this.lastScream = t;
    const kind = (seed + ((Math.random() * 3) | 0)) % 3;
    const out = x !== undefined ? this.panTo(x, z) : this.master;
    const base = 190 + (seed % 9) * 16 + Math.random() * 25;
    const len = kind === 0 ? 1.15 : kind === 1 ? 0.55 : 0.9;
    this.screams.push(t + len + 0.15);
    // pitch contour
    const pts = kind === 0 ? [[0, 0.8], [0.07, 1.35], [0.5, 1.25], [0.85, 0.75], [len, 0.45]]
      : kind === 1 ? [[0, 1.0], [0.05, 1.2], [0.25, 0.8], [len, 0.42]]
      : [[0, 0.9], [0.08, 1.3], [0.3, 1.45], [0.32, 1.9], [0.42, 1.2], [len, 0.5]];
    // slow random jitter for the voice
    const jitter = c.createBufferSource(); jitter.buffer = this.nb; jitter.loop = true;
    const jf = c.createBiquadFilter(); jf.type = 'lowpass'; jf.frequency.value = 18;
    const jg = c.createGain(); jg.gain.value = base * 0.45;
    jitter.connect(jf); jf.connect(jg);
    const voice = c.createGain(); voice.gain.value = 0.5;
    const oscs = [];
    for (const [type, det, g] of [['sawtooth', 0, 0.6], ['sawtooth', 9, 0.35], ['square', -6, 0.18]]) {
      const o = c.createOscillator(); o.type = type; o.detune.value = det;
      o.frequency.setValueAtTime(base * pts[0][1], t);
      for (const [tt, k] of pts.slice(1)) o.frequency.linearRampToValueAtTime(base * k, t + tt);
      jg.connect(o.frequency);
      const og = c.createGain(); og.gain.value = g; o.connect(og); og.connect(voice);
      oscs.push(o);
    }
    // soften the buzz, add breath
    const soft = c.createBiquadFilter(); soft.type = 'lowpass'; soft.frequency.value = 3200; voice.connect(soft);
    const breath = c.createBufferSource(); breath.buffer = this.nb; breath.loop = true;
    const bf = c.createBiquadFilter(); bf.type = 'highpass'; bf.frequency.value = 900;
    const bg = c.createGain(); bg.gain.value = 0.22; breath.connect(bf); bf.connect(bg); bg.connect(soft);
    // formants AH -> OH -> UGH
    const F = [[[850, 1250, 2700], [620, 1000, 2550], [420, 900, 2400]], [[760, 1300, 2600], [560, 1050, 2500], [380, 800, 2300]], [[900, 1400, 2800], [700, 1150, 2600], [480, 950, 2450]]][kind];
    const mix = c.createGain();
    for (let k = 0; k < 3; k++) {
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = [6, 9, 12][k];
      bp.frequency.setValueAtTime(F[0][k], t);
      bp.frequency.linearRampToValueAtTime(F[1][k], t + len * 0.55);
      bp.frequency.linearRampToValueAtTime(F[2][k], t + len);
      const g = c.createGain(); g.gain.value = [3.6, 2.4, 1.1][k];
      soft.connect(bp); bp.connect(g); g.connect(mix);
    }
    const env = c.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(vol * 0.8, t + 0.05);
    env.gain.setValueAtTime(vol * 0.72, t + len * 0.45);
    env.gain.exponentialRampToValueAtTime(vol * 0.25, t + len * 0.85);
    env.gain.exponentialRampToValueAtTime(0.0001, t + len + 0.08);
    const sh = c.createWaveShaper(); sh.curve = this.grit.curve;
    const pre = c.createGain(); pre.gain.value = 0.55;
    mix.connect(pre); pre.connect(sh); sh.connect(env); env.connect(out);
    const end = t + len + 0.12;
    for (const o of oscs) { o.start(t); o.stop(end); }
    jitter.start(t, Math.random()); jitter.stop(end); breath.start(t, Math.random()); breath.stop(end);
    // a gasp before the long scream, a wet choke after the short one
    const prev = this.dest; this.dest = out;
    if (kind === 0) this.noise(0.12, 'bandpass', 2200, 2, 0.18 * vol, -0.02);
    if (kind === 1) for (let i = 0; i < 5; i++) this.tone(0.05, 'sine', 160 - i * 14, 85, 0.16 * vol, len - 0.05 + i * 0.065);
    this.dest = prev;
  },
  thud(vol, t0, x, z) {
    const prev = this.dest; if (x !== undefined) this.dest = this.panTo(x, z);
    this.tone(0.22, 'sine', 95, 38, 0.7 * vol, t0);
    this.noise(0.18, 'lowpass', 380, 1, 0.5 * vol, t0);
    this.noise(0.1, 'lowpass', 900, 1, 0.2 * vol, t0 + 0.12);
    this.dest = prev;
  },
  // where the next sounds go: the master bus, or a stereo panner for positioned sounds
  dest: null,
  panTo(x, z) {
    const c = this.ctx, l = listener();
    const p = c.createStereoPanner(); p.pan.value = clamp((x - l.x) / 7, -0.9, 0.9);
    p.connect(this.master);
    const w = c.createGain(); w.gain.value = 0.35; p.connect(w); w.connect(this.verbIn);
    return p;
  },
  noise(dur, type, freq, q, vol, t0 = 0) {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), t = c.currentTime + t0;
    s.buffer = this.nb; f.type = type; f.frequency.value = freq; f.Q.value = q;
    s.loop = dur > 0.45;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.dest || this.master); s.start(t, Math.random() * 0.2); s.stop(t + dur + 0.02);
  },
  tone(dur, type, f0, f1, vol, t0 = 0) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain(), t = c.currentTime + t0;
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.dest || this.master); o.start(t); o.stop(t + dur + 0.02);
  },
  playAt(name, vol, x, z) {
    if (!this.ctx || vol <= 0.03) return;
    try { this.dest = this.panTo(x, z); this.play(name, vol); } finally { this.dest = null; }
  },
  play(name, vol = 1) {
    if (!this.ctx || vol <= 0.03) return;
    try {
      switch (name) {
        case 'shot': this.noise(0.1, 'lowpass', 2400, 0.5, 0.32 * vol); this.noise(0.04, 'bandpass', 1300, 0.8, 0.14 * vol); this.tone(0.09, 'sine', 160, 55, 0.24 * vol); break;
        case 'shotgun': this.noise(0.22, 'lowpass', 1100, 0.5, 0.45 * vol); this.tone(0.16, 'sine', 100, 38, 0.32 * vol); break;
        case 'sniper': this.noise(0.26, 'lowpass', 1800, 0.6, 0.38 * vol); this.tone(0.24, 'triangle', 220, 40, 0.2 * vol); break;
        case 'multi': {
          const n = Math.max(2, vol | 0);
          for (let i = 0; i < Math.min(n + 1, 7); i++) this.tone(0.16, 'triangle', 440 * Math.pow(1.26, i) * (1 + n * 0.04), 440 * Math.pow(1.26, i) * 1.02, 0.18, i * 0.06);
          this.tone(0.5, 'triangle', 90, 45, 0.25, 0); this.noise(0.4, 'bandpass', 500 + n * 300, 0.7, 0.22);
          break;
        }
        case 'boost': this.noise(0.28, 'bandpass', 2400, 0.9, 0.25 * vol); this.tone(0.22, 'sine', 300, 900, 0.12 * vol); break;
        case 'clang': this.tone(0.25, 'triangle', 1250, 900, 0.14 * vol); this.tone(0.3, 'sine', 2600, 2300, 0.07 * vol, 0.01); this.noise(0.1, 'bandpass', 2600, 0.8, 0.15 * vol); break;
        case 'heal': [660, 880, 1100].forEach((f, i) => this.tone(0.2, 'sine', f, f * 1.02, 0.18 * vol, i * 0.07)); this.noise(0.3, 'bandpass', 900, 0.6, 0.2 * vol); break;
        case 'step': this.noise(0.05, 'lowpass', 520, 1.4, 0.16 * vol); this.tone(0.04, 'sine', 120, 70, 0.06 * vol); break;
        case 'stalk': // the hidden assassin's step: heavy heel, gritty scrape
          this.tone(0.11, 'sine', 95, 45, 0.55 * vol); this.noise(0.07, 'bandpass', 900, 1.3, 0.25 * vol); this.noise(0.14, 'lowpass', 300, 1, 0.3 * vol);
          this.noise(0.09, 'bandpass', 2200, 0.8, 0.07 * vol, 0.05); break;
        case 'heart': this.tone(0.12, 'sine', 62, 42, 0.5 * vol); this.tone(0.12, 'sine', 58, 40, 0.38 * vol, 0.2); break;
        case 'stab': this.noise(0.16, 'bandpass', 2200, 1.4, 0.35 * vol); this.tone(0.16, 'sine', 150, 40, 0.7 * vol); break;
        case 'hit': this.tone(0.14, 'sine', 130, 45, 0.6 * vol); this.noise(0.08, 'lowpass', 700, 1, 0.3 * vol); break;
        case 'alert': this.tone(0.07, 'triangle', 880, 880, 0.12 * vol); this.tone(0.1, 'triangle', 1320, 1320, 0.1 * vol, 0.08); break;
        case 'ping': this.tone(0.22, 'sine', 1250, 1250, 0.22 * vol); this.tone(0.22, 'sine', 1660, 1660, 0.12 * vol, 0.12); break;
        case 'tick': this.tone(0.07, 'triangle', 660, 660, 0.22 * vol); break;
        case 'go': this.tone(0.32, 'triangle', 700, 1500, 0.24 * vol); break;
        case 'tap': this.tone(0.05, 'sine', 900, 600, 0.06 * vol); break;
        case 'win': [523, 659, 784, 1047].forEach((f, i) => this.tone(0.24, 'triangle', f, f, 0.2 * vol, i * 0.11)); break;
        case 'lose': [392, 330, 262].forEach((f, i) => this.tone(0.34, 'triangle', f, f * 0.97, 0.2 * vol, i * 0.17)); break;
      }
    } catch (e) {}
  },
};

// ================================================================ music
// Generated, adaptive score in D minor. level 0 = sneaking, 1 = suspicious,
// 2 = combat. Everything crossfades on the audio clock.
const Music = {
  started: false, level: 0, step: 0, nextT: 0, timer: 0,
  on() { return store.get('music', '1') === '1'; },
  set(on) { store.set('music', on ? '1' : '0'); if (this.bus) this.bus.gain.setTargetAtTime(on ? 0.42 : 0, Sfx.ctx.currentTime, 0.2); },
  start() {
    const c = Sfx.ctx;
    if (!c || this.started) return;
    this.started = true;
    this.bus = c.createGain(); this.bus.gain.value = this.on() ? 0.42 : 0; this.bus.connect(Sfx.out);
    const verb = c.createGain(); verb.gain.value = 0.35; this.bus.connect(verb); verb.connect(Sfx.verbIn);
    // echo for plucks
    this.echo = c.createDelay(1); this.echo.delayTime.value = 0.375;
    const fb = c.createGain(); fb.gain.value = 0.38; this.echo.connect(fb); fb.connect(this.echo);
    const eo = c.createGain(); eo.gain.value = 0.5; this.echo.connect(eo); eo.connect(this.bus);
    // drone
    this.droneF = c.createBiquadFilter(); this.droneF.type = 'lowpass'; this.droneF.frequency.value = 260; this.droneF.Q.value = 3;
    this.droneG = c.createGain(); this.droneG.gain.value = 0.11;
    for (const [f, d] of [[73.42, 0], [73.42, 7], [110, -5], [36.71, 0]]) { const o = c.createOscillator(); o.type = f < 50 ? 'sine' : 'triangle'; o.frequency.value = f; o.detune.value = d; o.connect(this.droneF); o.start(); }
    const lfo = c.createOscillator(); lfo.frequency.value = 0.07; const lg = c.createGain(); lg.gain.value = 120; lfo.connect(lg); lg.connect(this.droneF.frequency); lfo.start();
    this.droneF.connect(this.droneG); this.droneG.connect(this.bus);
    // tremolo strings for tension
    this.strF = c.createBiquadFilter(); this.strF.type = 'bandpass'; this.strF.frequency.value = 1400; this.strF.Q.value = 0.8;
    this.strG = c.createGain(); this.strG.gain.value = 0;
    const trem = c.createGain(); trem.gain.value = 0.5;
    const tl = c.createOscillator(); tl.frequency.value = 9; const tg = c.createGain(); tg.gain.value = 0.5; tl.connect(tg); tg.connect(trem.gain); tl.start();
    for (const [f, d] of [[587.3, 4], [698.5, -6], [880, 3], [1174.7, -3]]) { const o = c.createOscillator(); o.type = 'triangle'; o.frequency.value = f; o.detune.value = d; o.connect(this.strF); o.start(); }
    this.strF.connect(trem); trem.connect(this.strG); this.strG.connect(this.bus);
    // dread: sub rumble + breathy wind, raised as a hidden assassin gets close
    this.dread = c.createGain(); this.dread.gain.value = 0; this.dread.connect(Sfx.out);
    const sub = c.createOscillator(); sub.type = 'sine'; sub.frequency.value = 41; sub.connect(this.dread); sub.start();
    const sub2 = c.createOscillator(); sub2.type = 'triangle'; sub2.frequency.value = 43.5; const s2g = c.createGain(); s2g.gain.value = 0.5; sub2.connect(s2g); s2g.connect(this.dread); sub2.start();
    this.nextT = c.currentTime + 0.1;
    this.timer = setInterval(() => this.tick(), 30);
  },
  setLevel(l) {
    if (!this.started || l === this.level) return;
    this.level = l;
    const t = Sfx.ctx.currentTime;
    this.strG.gain.setTargetAtTime([0, 0.025, 0.06][l], t, l > 0 ? 0.4 : 1.2);
    this.droneF.frequency.setTargetAtTime([260, 420, 700][l], t, 0.8);
    this.droneG.gain.setTargetAtTime([0.11, 0.12, 0.13][l], t, 0.8);
  },
  note(f, t, dur, type, vol, toEcho) {
    const c = Sfx.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.bus); if (toEcho) g.connect(this.echo);
    o.start(t); o.stop(t + dur + 0.05);
  },
  kick(t, v) {
    const c = Sfx.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.14);
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g); g.connect(this.bus); o.start(t); o.stop(t + 0.25);
  },
  hat(t, v) {
    const c = Sfx.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = 'triangle'; o.frequency.value = 3200;
    g.gain.setValueAtTime(v * 0.35, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);
    o.connect(g); g.connect(this.bus); o.start(t); o.stop(t + 0.04);
  },
  tick() {
    const c = Sfx.ctx;
    if (!c || c.state !== 'running') return;
    const bpm = [70, 96, 138][this.level];
    const eighth = 30 / bpm;
    const PENT = [293.66, 349.23, 392, 440, 523.25, 587.33, 698.46];
    const BASS = [73.42, 73.42, 87.31, 73.42, 98, 73.42, 87.31, 82.41];
    while (this.nextT < c.currentTime + 0.15) {
      const t = this.nextT, st = this.step % 16, L = this.level;
      if (L === 0) {
        if (st === 0) { this.kick(t, 0.5); this.kick(t + 0.2, 0.32); } // slow heartbeat
        if (Math.random() < 0.16) this.note(PENT[(Math.random() * PENT.length) | 0] * (Math.random() < 0.3 ? 0.5 : 1), t, 0.9, 'triangle', 0.05, true);
      } else if (L === 1) {
        if (st % 8 === 0) { this.kick(t, 0.55); this.kick(t + 0.17, 0.35); }
        if (st % 2 === 1) this.hat(t, 0.05);
        if (Math.random() < 0.22) this.note(PENT[(Math.random() * 5) | 0], t, 0.5, 'triangle', 0.05, true);
      } else {
        if (st % 4 === 0) this.kick(t, 0.75);
        if (st % 2 === 1) this.hat(t, 0.08);
        if (st === 4 || st === 12) this.hat(t, 0.14);
        this.note(BASS[st % 8], t, eighth * 0.9, 'sawtooth', 0.09, false);
        if (st % 8 === 6) this.note(BASS[st % 8] * 4, t, 0.2, 'square', 0.025, true);
      }
      this.nextT += eighth; this.step++;
    }
  },
};

// ================================================================ renderer, scene
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const BG = new THREE.Color(0x070b16);
scene.background = BG;
scene.fog = new THREE.Fog(BG, 30, 70);
const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 140);

const hemi = new THREE.HemisphereLight(0xb4c4ff, 0x1a1f33, 1.7);
scene.add(hemi);
const moon = new THREE.DirectionalLight(0xc8d6ff, 1.25);
moon.position.set(-8, 20, 6);
scene.add(moon);
const spot = new THREE.SpotLight(0xffe2ad, 0, 9, 0.6, 0.28, 1);
spot.castShadow = true;
spot.shadow.mapSize.set(1024, 1024);
spot.shadow.camera.near = 0.2;
spot.shadow.camera.far = 14;
spot.shadow.bias = -0.0012;
spot.visible = false;
scene.add(spot, spot.target);
const glow = new THREE.PointLight(0x90a8ff, 0, 3.6, 1.4);
glow.visible = false;
scene.add(glow);
const flashL = new THREE.PointLight(0xffb060, 0, 7, 1.6);
scene.add(flashL);

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ================================================================ textures
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
const blobTex = canvasTex(64, 64, (g) => {
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(0,0,0,.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
});
const bloodTex = canvasTex(128, 128, (g) => {
  g.fillStyle = '#8e0f22';
  const blob = (x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); };
  blob(64, 64, 30);
  for (let i = 0; i < 26; i++) { const a = Math.random() * 6.28, d = rnd(20, 58); blob(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, rnd(2, 9)); }
  g.fillStyle = '#5c0814'; blob(60, 60, 14);
});
const ringTex = canvasTex(128, 128, (g) => {
  g.strokeStyle = '#fff'; g.lineWidth = 10; g.beginPath(); g.arc(64, 64, 52, 0, Math.PI * 2); g.stroke();
});
const beamTex = canvasTex(4, 64, (g) => {
  const gr = g.createLinearGradient(0, 0, 0, 64);
  gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = gr; g.fillRect(0, 0, 4, 64);
});
const glowTex = canvasTex(64, 64, (g) => {
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
});
const medTex = canvasTex(64, 64, (g) => {
  g.fillStyle = '#f4f7ff'; g.fillRect(0, 0, 64, 64);
  g.strokeStyle = '#c9d2e6'; g.lineWidth = 4; g.strokeRect(2, 2, 60, 60);
  g.fillStyle = '#ff2f55'; g.fillRect(25, 12, 14, 40); g.fillRect(12, 25, 40, 14);
});
const crateTex = canvasTex(64, 64, (g) => {
  g.fillStyle = '#a06a3c'; g.fillRect(0, 0, 64, 64);
  g.strokeStyle = '#6e4423'; g.lineWidth = 6; g.strokeRect(3, 3, 58, 58);
  g.lineWidth = 5; g.beginPath(); g.moveTo(6, 58); g.lineTo(58, 6); g.stroke();
  g.strokeStyle = 'rgba(0,0,0,.18)'; g.lineWidth = 1;
  for (let y = 12; y < 64; y += 12) { g.beginPath(); g.moveTo(0, y); g.lineTo(64, y); g.stroke(); }
});

function floorTexture(grid) {
  const P = 48;
  return canvasTex(grid.W * P, grid.H * P, (g) => {
    g.fillStyle = '#2f3750'; g.fillRect(0, 0, grid.W * P, grid.H * P);
    for (let j = 0; j < grid.H; j++) for (let i = 0; i < grid.W; i++) {
      const v = ((i * 7 + j * 13) % 5) * 2;
      g.fillStyle = `rgb(${52 + v},${61 + v},${86 + v})`;
      g.fillRect(i * P + 2, j * P + 2, P - 4, P - 4);
    }
    // speckle
    g.fillStyle = 'rgba(255,255,255,.035)';
    for (let k = 0; k < grid.W * grid.H * 6; k++) g.fillRect(Math.random() * grid.W * P, Math.random() * grid.H * P, 2, 2);
    // ambient occlusion around blocks
    g.save();
    g.shadowColor = 'rgba(3,5,12,.85)'; g.shadowBlur = 22; g.fillStyle = '#05070d';
    for (let j = 0; j < grid.H; j++) for (let i = 0; i < grid.W; i++) if (grid.get(i, j)) g.fillRect(i * P, j * P, P, P);
    g.restore();
  });
}

// ================================================================ world
const MAT = {
  wallSide: new THREE.MeshStandardMaterial({ color: 0x252e47, roughness: 0.85 }),
  wallTop: new THREE.MeshStandardMaterial({ color: 0xd3dbef, roughness: 0.6, emissive: 0x10172a }),
  crateSide: new THREE.MeshStandardMaterial({ map: crateTex, roughness: 0.8 }),
  crateTop: new THREE.MeshStandardMaterial({ color: 0xc4925a, roughness: 0.7, emissive: 0x140b04 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x15171f, roughness: 0.6 }),
  skin: new THREE.MeshStandardMaterial({ color: 0xe9c29b, roughness: 0.65 }),
  metal: new THREE.MeshStandardMaterial({ color: 0xc9d1e0, roughness: 0.25, metalness: 0.8 }),
  red: new THREE.MeshStandardMaterial({ color: 0xff2f55, roughness: 0.5, emissive: 0x3a0510 }),
  lamp: new THREE.MeshBasicMaterial({ color: 0xfff0c0 }),
};
const world = new THREE.Group();
scene.add(world);
let grid = null;

function buildWorld(g) {
  grid = g;
  world.traverse((o) => { if (o.geometry) o.geometry.dispose(); const m = o.material; if (m && !Array.isArray(m) && m.userData && m.userData.own) { if (m.map) m.map.dispose(); m.dispose(); } });
  world.clear();
  const fm = new THREE.MeshStandardMaterial({ map: floorTexture(g), roughness: 0.92 });
  fm.userData.own = true;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(g.W, g.H), fm);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  world.add(floor);
  const out = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), new THREE.MeshStandardMaterial({ color: 0x0b0f1c, roughness: 1 }));
  out.rotation.x = -Math.PI / 2; out.position.y = -0.03;
  world.add(out);
  const walls = [], crates = [];
  for (let j = 0; j < g.H; j++) for (let i = 0; i < g.W; i++) {
    const v = g.get(i, j);
    if (v === 1) walls.push(g.center(i, j)); else if (v === 2) crates.push(g.center(i, j));
  }
  const m4 = new THREE.Matrix4();
  const WH = 1.35, CH = 0.8;
  const wm = new THREE.InstancedMesh(new THREE.BoxGeometry(1, WH, 1), [MAT.wallSide, MAT.wallSide, MAT.wallTop, MAT.wallSide, MAT.wallSide, MAT.wallSide], walls.length);
  walls.forEach(([x, z], k) => { m4.makeTranslation(x, WH / 2, z); wm.setMatrixAt(k, m4); });
  wm.castShadow = true; wm.receiveShadow = true;
  world.add(wm);
  if (crates.length) {
    const cm = new THREE.InstancedMesh(new THREE.BoxGeometry(0.94, CH, 0.94), [MAT.crateSide, MAT.crateSide, MAT.crateTop, MAT.crateSide, MAT.crateSide, MAT.crateSide], crates.length);
    const q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
    crates.forEach(([x, z], k) => { q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd(-0.05, 0.05)); p.set(x, CH / 2, z); m4.compose(p, q, s); cm.setMatrixAt(k, m4); });
    cm.castShadow = true; cm.receiveShadow = true;
    world.add(cm);
  }
}

// ================================================================ characters
const geo = {
  leg: (() => { const g = new THREE.BoxGeometry(0.13, 0.42, 0.15); g.translate(0, -0.21, 0); return g; })(),
  arm: (() => { const g = new THREE.CapsuleGeometry(0.06, 0.28, 3, 8); g.translate(0, -0.18, 0); return g; })(),
  torso: new THREE.CapsuleGeometry(0.21, 0.26, 4, 12),
  head: new THREE.SphereGeometry(0.17, 18, 14),
  blob: new THREE.PlaneGeometry(1.35, 1.35),
  ring: new THREE.RingGeometry(0.44, 0.56, 36),
};
const blobMat = new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false });

function makeTag(text, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = '600 30px Rubik, system-ui, sans-serif';
  const w = Math.min(240, g.measureText(text).width + 28);
  g.fillStyle = 'rgba(8,12,24,.78)';
  g.beginPath(); g.roundRect((256 - w) / 2, 10, w, 44, 22); g.fill();
  g.fillStyle = '#' + new THREE.Color(color).getHexString();
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128, 33, 220);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }));
  s.scale.set(1.9, 0.48, 1);
  s.renderOrder = 10;
  return s;
}
function makeBadge() {
  const mk = (ch, col) => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = col; g.beginPath(); g.arc(32, 32, 28, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.font = '700 40px Rubik, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(ch, 32, 35);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  };
  const tex = [null, mk('?', '#ff9a2e'), mk('!', '#ff2f4f')];
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex[2], depthTest: false, transparent: true }));
  s.scale.set(0.6, 0.6, 1); s.position.y = 2.12; s.renderOrder = 11; s.visible = false;
  s.userData.tex = tex;
  return s;
}

function makeChar(kind, color, wkey = 'rifle', cos = null) {
  const root = new THREE.Group();
  const body = new THREE.Group(); // tilts when dying
  body.scale.setScalar(1.18);
  root.add(body);
  const sk = kind === 'a' ? cosItem('sk', cos && cos.sk) : null;
  const gk = kind === 'g' && cos && cos.gk && cos.gk !== 'def' ? cosItem('gk', cos.gk) : null;
  if (sk) color = sk.body; else if (gk) color = gk.body;
  const skin = sk || gk;
  const baseEm = sk ? sk.em : 0x000000;
  const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: skin && skin.metal ? 0.3 : 0.62, metalness: skin && skin.metal ? 0.65 : 0, emissive: baseEm });
  if (sk && sk.ghost) { bodyMat.transparent = true; bodyMat.opacity = 0.62; bodyMat.depthWrite = false; }
  const accent = sk ? new THREE.MeshStandardMaterial({ color: sk.accent, roughness: 0.5, emissive: sk.accent, emissiveIntensity: sk.ghost || sk.accent === 0x39ffe0 ? 0.6 : 0.15 }) : MAT.red;
  const pants = kind === 'a' ? MAT.dark : new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.45), roughness: 0.7 });
  const lL = new THREE.Mesh(geo.leg, pants); lL.position.set(-0.1, 0.45, 0);
  const lR = new THREE.Mesh(geo.leg, pants); lR.position.set(0.1, 0.45, 0);
  const torso = new THREE.Mesh(geo.torso, bodyMat); torso.position.y = 0.72;
  const head = new THREE.Mesh(geo.head, MAT.skin); head.position.y = 1.1;
  const aL = new THREE.Mesh(geo.arm, bodyMat); aL.position.set(-0.28, 0.92, 0);
  const aR = new THREE.Mesh(geo.arm, bodyMat); aR.position.set(0.28, 0.92, 0);
  body.add(lL, lR, torso, head, aL, aR);
  if (kind === 'a') {
    const hood = new THREE.Mesh(new THREE.SphereGeometry(0.19, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), bodyMat);
    hood.position.y = 1.12; hood.rotation.x = -0.25;
    const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.05, 8, 18), accent);
    scarf.rotation.x = Math.PI / 2; scarf.position.y = 0.95;
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.03, 0.32), accent);
    tail.position.set(0.06, 0.93, -0.25); tail.rotation.x = 0.5;
    const mask = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.06, 0.1), accent);
    mask.position.set(0, 1.12, 0.13);
    const knife = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.035, 0.34), MAT.metal);
    knife.position.set(0, -0.36, 0.14);
    aR.add(knife);
    body.add(hood, scarf, tail, mask);
  } else {
    const w = WEAPONS[wkey] || WEAPONS.rifle;
    const hm = new THREE.MeshStandardMaterial({ color: gk && gk.helmet ? gk.helmet : w.helmet, roughness: 0.45, metalness: w.shield || (gk && gk.metal) ? 0.5 : 0.1 });
    if (wkey === 'rifle') {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.18, 0.1, 18), hm); cap.position.y = 1.24;
      const brim = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.03, 0.14), hm); brim.position.set(0, 1.2, 0.16);
      body.add(cap, brim);
    } else {
      const helm = new THREE.Mesh(new THREE.SphereGeometry(0.2, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), hm);
      helm.position.y = 1.13;
      body.add(helm);
    }
    // gun: length / thickness by type
    const gl = { rifle: 0.6, shotgun: 0.46, sniper: 0.95, shield: 0.26, shieldShotgun: 0.44 }[wkey] || 0.6;
    const gt = { shotgun: 0.12, shieldShotgun: 0.12, sniper: 0.07 }[wkey] || 0.09;
    const gun = new THREE.Mesh(new THREE.BoxGeometry(0.08, gt, gl), MAT.dark);
    gun.position.set(0.08, 0.86, 0.06 + gl / 2);
    body.add(gun);
    if (wkey === 'sniper') {
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.22, 10), MAT.metal);
      scope.rotation.x = Math.PI / 2; scope.position.set(0.08, 0.95, 0.4);
      body.add(scope);
    }
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.06, 10), MAT.lamp);
    lamp.rotation.x = Math.PI / 2; lamp.position.set(0.08, 0.9, 0.08 + gl);
    body.add(lamp);
    aL.rotation.x = -1.15; aR.rotation.x = -1.25; aL.rotation.z = -0.35;
    if (w.shield) {
      // a curved riot shield wrapped round the front, thick enough to read from above,
      // with a bright rim and a floor arc marking the side you can't stab from
      const rim = wkey === 'shieldShotgun' ? 0xff3d5e : 0xffc861;
      const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.56, 0.86, 20, 1, true, -0.85, 1.7), new THREE.MeshStandardMaterial({ color: 0x8ea3c8, roughness: 0.3, metalness: 0.65, emissive: 0x16233d, side: THREE.DoubleSide }));
      plate.position.y = 0.68;
      const inner = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.86, 20, 1, true, -0.85, 1.7), new THREE.MeshStandardMaterial({ color: 0x3c4760, roughness: 0.6, side: THREE.DoubleSide }));
      inner.position.y = 0.68;
      const top = new THREE.Mesh(new THREE.RingGeometry(0.49, 0.6, 20, 1, Math.PI / 2 - 0.85, 1.7), new THREE.MeshBasicMaterial({ color: rim, side: THREE.DoubleSide }));
      top.rotation.x = Math.PI / 2; top.position.y = 1.115;
      const visor = new THREE.Mesh(new THREE.CylinderGeometry(0.565, 0.565, 0.1, 12, 1, true, -0.35, 0.7), new THREE.MeshStandardMaterial({ color: 0x9fd0ff, emissive: 0x1d4a70, roughness: 0.1, side: THREE.DoubleSide }));
      visor.position.y = 0.92;
      const arc = new THREE.Mesh(new THREE.RingGeometry(0.66, 0.86, 28, 1, -Math.PI / 2 - 0.9, 1.8), new THREE.MeshBasicMaterial({ color: rim, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
      arc.rotation.x = -Math.PI / 2; arc.position.y = 0.03;
      // the shield must never block its owner's own flashlight
      plate.castShadow = false;
      body.add(plate, inner, top, visor);
      root.add(arc);
      aL.rotation.x = -1.4; aL.rotation.z = 0.1;
    }
  }
  for (const m of [lL, lR, torso, head, aL, aR]) m.castShadow = true;
  const blob = new THREE.Mesh(geo.blob, blobMat);
  blob.rotation.x = -Math.PI / 2; blob.position.y = 0.012;
  root.add(blob);
  return { root, body, lL, lR, aL, aR, torso, bodyMat, baseEm };
}

// ================================================================ vision cone mesh
const coneMat0 = {
  vertexShader: `attribute float aD; varying float vD; void main(){ vD=aD; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying float vD; void main(){ float f=(1.0-pow(vD,1.6))*0.85+0.15; gl_FragColor=vec4(uColor*f*uOpacity,1.0); }`,
};
class Cone {
  constructor() {
    this.N = 56;
    const n = this.N + 2;
    this.pos = new Float32Array(n * 3);
    this.d = new Float32Array(n);
    const idx = [];
    for (let k = 0; k < this.N; k++) idx.push(0, k + 2, k + 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('aD', new THREE.BufferAttribute(this.d, 1));
    g.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      ...coneMat0,
      uniforms: { uColor: { value: new THREE.Color(0xfff2c0) }, uOpacity: { value: 0.4 } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.geo = g;
  }
  update(x, z, a, half, range) {
    const p = this.pos, N = this.N;
    p[0] = x; p[1] = 0.03; p[2] = z; this.d[0] = 0;
    for (let k = 0; k <= N; k++) {
      const ang = a - half + (2 * half * k) / N;
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const dist = grid.raycast(x, z, dx, dz, range);
      const o = (k + 1) * 3;
      p[o] = x + dx * dist; p[o + 1] = 0.03; p[o + 2] = z + dz * dist;
      this.d[k + 1] = dist / range;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aD.needsUpdate = true;
  }
}

// ================================================================ effects
const fx = { bullets: [], parts: [], decals: [], slashes: [], pings: [], rings: [], waves: [], trail: [], ghosts: [], ripples: [] };
const STREAK_NAMES = { 2: 'DOUBLE KILL', 3: 'TRIPLE KILL', 4: 'QUAD KILL', 5: 'RAMPAGE', 6: 'UNSTOPPABLE' };
const streakName = (n) => STREAK_NAMES[n] || (n > 6 ? 'GODLIKE' : '');
const TIER_COLORS = [0xffffff, 0xffffff, 0xffc861, 0xff8a3d, 0xff3d5e, 0xd04dff, 0x8f6bff];
const tierColor = (n) => TIER_COLORS[Math.min(n, TIER_COLORS.length - 1)];
const bulletGeo = new THREE.BoxGeometry(0.06, 0.06, 0.55);
const bulletMat = new THREE.MeshBasicMaterial({ color: 0xffe28a });
const partGeo = new THREE.BoxGeometry(0.07, 0.07, 0.07);
const partMats = { blood: new THREE.MeshBasicMaterial({ color: 0xb0122c }), spark: new THREE.MeshBasicMaterial({ color: 0xffd27a }),
  shadow: new THREE.MeshBasicMaterial({ color: 0x6b3dff }), ice: new THREE.MeshBasicMaterial({ color: 0x9fefff }), fire: new THREE.MeshBasicMaterial({ color: 0xff6a1f }),
  coin: new THREE.MeshBasicMaterial({ color: 0xffd24a }), bolt: new THREE.MeshBasicMaterial({ color: 0xdfefff }) };
const decalGeo = new THREE.PlaneGeometry(1.3, 1.3);
const slashGeo = new THREE.RingGeometry(0.45, 0.72, 24, 1, -1.1, 2.2);
const pathDots = new THREE.InstancedMesh(new THREE.CircleGeometry(0.06, 10), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false }), 120);
pathDots.count = 0; pathDots.renderOrder = 4; pathDots.frustumCulled = false;
scene.add(pathDots);
// Keep one of every effect material alive in the scene (tiny, far below the floor). Kill effects make and
// throw away their own materials; without these, the phone would have to rebuild the shader for every
// double/triple kill, which froze the game for a moment.
{
  const keep = new THREE.Group(); keep.position.set(0, -500, 0); keep.scale.setScalar(0.001);
  const add = (o) => { o.frustumCulled = false; keep.add(o); };
  const plane = new THREE.PlaneGeometry(1, 1);
  add(new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: ringTex, color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })));
  add(new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: ringTex, color: 0xffffff, transparent: true, depthWrite: false })));
  add(new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending })));
  add(new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })));
  add(new THREE.Mesh(plane, new THREE.MeshStandardMaterial({ map: bloodTex, transparent: true, depthWrite: false, roughness: 0.3, polygonOffset: true, polygonOffsetFactor: -2 })));
  add(new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })));
  add(new THREE.Mesh(partGeo, partMats.blood)); add(new THREE.Mesh(partGeo, partMats.spark));
  scene.add(keep);
}

function spawnBullet(x, z, dx, dz, owner, w) {
  const m = new THREE.Mesh(bulletGeo, bulletMat);
  m.position.set(x, 0.85, z);
  m.rotation.y = Math.atan2(dx, dz);
  if (w.pellets > 1) m.scale.set(0.8, 0.8, 0.5);
  if (w.laser) m.scale.set(0.9, 0.9, 1.8);
  scene.add(m);
  fx.bullets.push({ m, x, z, dx, dz, life: w.life, speed: w.speed, dmg: w.dmg, owner });
}
function burst(x, y, z, n, kind, speed = 3) {
  for (let i = 0; i < n; i++) {
    if (fx.parts.length > 140) break;
    const m = new THREE.Mesh(partGeo, partMats[kind]);
    m.position.set(x, y, z);
    const a = Math.random() * Math.PI * 2, s = rnd(0.3, 1) * speed;
    scene.add(m);
    fx.parts.push({ m, vx: Math.cos(a) * s, vy: rnd(1, 3.5), vz: Math.sin(a) * s, life: rnd(0.35, 0.7) });
  }
}
function decal(x, z, scale = 1) {
  const mat = new THREE.MeshStandardMaterial({ map: bloodTex, transparent: true, depthWrite: false, roughness: 0.3, polygonOffset: true, polygonOffsetFactor: -2 });
  const m = new THREE.Mesh(decalGeo, mat);
  m.rotation.x = -Math.PI / 2; m.rotation.z = Math.random() * 6.28;
  m.position.set(x, 0.014, z);
  m.scale.setScalar(0.05);
  scene.add(m);
  fx.decals.push({ m, t: 0, s: scale });
  if (fx.decals.length > 40) { const d = fx.decals.shift(); scene.remove(d.m); d.m.material.dispose(); }
}
function slash(x, z, a) {
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  const m = new THREE.Mesh(slashGeo, mat);
  m.rotation.x = -Math.PI / 2; m.rotation.z = -a;
  m.position.set(x, 0.75, z);
  scene.add(m);
  fx.slashes.push({ m, t: 0 });
}
function tapRing(x, z, color) {
  const mat = new THREE.MeshBasicMaterial({ map: ringTex, color, transparent: true, depthWrite: false });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  m.rotation.x = -Math.PI / 2; m.position.set(x, 0.04, z);
  scene.add(m);
  fx.rings.push({ m, t: 0 });
}
function shockwave(x, z, color, size) {
  const mat = new THREE.MeshBasicMaterial({ map: ringTex, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  m.rotation.x = -Math.PI / 2; m.position.set(x, 0.06, z);
  scene.add(m);
  fx.waves.push({ m, t: 0, size, life: 0.55 });
}
const trailMats = new Map();
function trailDot(x, y, z, color, size) {
  if (fx.trail.length > 120) return;
  let mat = trailMats.get(color);
  if (!mat) { mat = new THREE.SpriteMaterial({ map: glowTex, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }); trailMats.set(color, mat); }
  const sp = new THREE.Sprite(mat.clone());
  sp.position.set(x, y, z); sp.scale.setScalar(size);
  scene.add(sp);
  fx.trail.push({ m: sp, t: 0, life: 0.45, vy: rnd(0.4, 1.4), s: size });
}
function afterimage(A, color) {
  if (fx.ghosts.length > 8) return;
  A.v.body.updateMatrixWorld(true);
  const g = A.v.body.clone(true);
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending });
  g.traverse((o) => { if (o.isMesh) { o.material = mat; o.castShadow = false; } });
  g.matrixAutoUpdate = false;
  g.matrix.copy(A.v.body.matrixWorld);
  scene.add(g);
  fx.ghosts.push({ m: g, mat, t: 0, life: 0.32 });
}
function screenFlash(color, a) {
  const el = $('flash');
  el.style.transition = 'none'; el.style.background = '#' + new THREE.Color(color).getHexString(); el.style.opacity = a;
  requestAnimationFrame(() => { el.style.transition = 'opacity .35s'; el.style.opacity = 0; });
}
function streakBanner(n, small, who) {
  const el = $('streak');
  el.style.setProperty('--c', '#' + new THREE.Color(tierColor(n)).getHexString());
  el.querySelector('b').textContent = streakName(n);
  el.querySelector('span').textContent = small ? `${who || 'Assassin'} · ${n} kills` : `x${n} · SPEED BOOST`;
  el.classList.toggle('sm', !!small);
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
}
// every kill speeds the assassin up; kills within 2 s chain into a streak
function registerKill(A, g, byLocal) {
  const n = (A.streak = S.t - (A.lastKillT ?? -9) <= 2 ? (A.streak || 1) + 1 : 1);
  A.lastKillT = S.t;
  A.boostT = 1.4 + 0.35 * (n - 1);
  A.boostK = 1.3 + Math.min(0.3, 0.08 * (n - 1));
  A.auraT = 2.4 + 0.4 * n;
  const col = tierColor(n);
  if (n >= 2) {
    shockwave(g.x, g.z, col, 3 + n * 0.9);
    burst(g.x, 0.9, g.z, 6 + n * 5, 'blood', 3 + n * 0.5);
    for (let i = 0; i < 4 + n * 3; i++) trailDot(g.x + rnd(-0.4, 0.4), rnd(0.3, 1.4), g.z + rnd(-0.4, 0.4), col, rnd(0.4, 0.8));
  }
  if (n >= 3) { burst(g.x, 1, g.z, 8 + n * 2, 'spark', 4); setTimeout(() => shockwave(g.x, g.z, 0xffffff, 2 + n * 0.6), 120); }
  if (byLocal) {
    S.slow = n >= 2 ? Math.min(0.75, 0.25 + 0.1 * n) : 0.2;
    S.shake = Math.max(S.shake, 0.22 + 0.06 * n);
    S.fovPunch = Math.min(12, 2 + n * 2.2);
    if (n >= 2) { screenFlash(col, Math.min(0.55, 0.12 + 0.08 * n)); streakBanner(n); Sfx.play('multi', n); }
    else Sfx.play('boost', 0.7);
  } else if (n >= 2) {
    if (S.role !== 'a') { streakBanner(n, true, A.name); feed(`${A.name || 'The assassin'}: ${streakName(n)}!`, 'r'); }
    Sfx.play('multi', n * volAt(g.x, g.z) > 0.2 ? Math.min(n, 3) : 0);
  }
}
const boostOf = (A) => (A && A.boostT > 0 ? A.boostK : 1);
function muzzle(x, z) { flashL.position.set(x, 1, z); flashL.intensity = 6; }

// pings: a beam of light + floor ring, plus an arrow on the screen edge when off-screen
function addPing(x, z, kind, label) {
  const color = kind === 1 ? 0xff3d5e : 0xffc861;
  const g = new THREE.Group();
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.3, 5, 14, 1, true), new THREE.MeshBasicMaterial({ color, map: beamTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
  beam.position.y = 2.5;
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), new THREE.MeshBasicMaterial({ map: ringTex, color, transparent: true, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05;
  g.add(beam, ring);
  g.position.set(x, 0, z);
  scene.add(g);
  const el = document.createElement('div');
  el.className = 'edge' + (kind === 1 ? ' r' : '');
  el.textContent = kind === 1 ? '✕' : '!';
  el.style.display = 'none';
  $('pings').appendChild(el);
  fx.pings.push({ g, ring, el, t: 0, life: 7, x, z, label });
}
function clearFx() {
  for (const k of ['bullets', 'parts', 'slashes', 'rings', 'waves', 'trail', 'ghosts', 'ripples']) { for (const o of fx[k]) scene.remove(o.m); fx[k].length = 0; }
  for (const d of fx.decals) { scene.remove(d.m); d.m.material.dispose(); }
  fx.decals.length = 0;
  for (const p of fx.pings) { scene.remove(p.g); p.el.remove(); }
  fx.pings.length = 0;
  pathDots.count = 0;
}

// ================================================================ actors
class Actor {
  constructor(o) {
    this.id = o.id; this.kind = o.kind; this.name = o.name || ''; this.color = o.color;
    this.ctrl = o.ctrl; this.isBot = !!o.isBot; this.human = !o.isBot;
    this.wkey = WEAPONS[o.weapon] ? o.weapon : 'rifle'; this.w = WEAPONS[this.wkey];
    this.x = o.x; this.z = o.z; this.a = o.a || 0; this.ta = this.a;
    this.vx = 0; this.vz = 0; this.alive = true; this.hp = CFG.hp;
    this.st = 0; this.stT = 0; this.seeT = 0; this.fireT = 0;
    this.path = null; this.pathI = 0; this.aimA = 0; this.aimUntil = 0;
    this.buf = []; this.phase = Math.random() * 6; this.deadT = -1; this.lastSeen = null; this.seenAt = -99;
    this.ai = { mode: 'patrol', wait: rnd(0, 1.5), sweep: 0, base: this.a, noise: null };
    this.lastShot = 0; this.lastPing = 0; this.lastChat = 0;
    this.cos = o.cos ? parseCos(cosStr(o.cos)) : null;
    this.rep = { k: 0, dmg: 0, taken: 0, shots: 0, hits: 0, diedAt: null, best: 0 };
    this.v = makeChar(this.kind, this.color, this.wkey, this.cos);
    scene.add(this.v.root);
    if (this.kind === 'g') {
      this.cone = new Cone();
      scene.add(this.cone.mesh);
      this.badge = makeBadge();
      this.v.root.add(this.badge);
      if (this.w.laser) {
        this.laser = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.035), new THREE.MeshBasicMaterial({ color: 0xff2a3a, transparent: true, opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending }));
        this.laser.rotation.order = 'YXZ'; this.laser.renderOrder = 5;
        scene.add(this.laser);
      }
    }
    if (o.tag) { this.tag = makeTag(this.name, this.color); this.tag.position.y = 2.75; this.v.root.add(this.tag); }
    this.ring = new THREE.Mesh(geo.ring, new THREE.MeshBasicMaterial({ color: this.kind === 'a' ? 0xff3d5e : this.color, transparent: true, opacity: 0.85, depthWrite: false }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.02; this.ring.visible = false;
    this.v.root.add(this.ring);
    this.hitT = 0;
  }
  coneParams() {
    const [deg, rng] = this.w.cone, [ka, kr] = ALERT[this.st];
    return [(Math.min(150, deg * ka) * Math.PI) / 360, Math.min(rng * kr, rng + 3.5)];
  }
  seesExt(x, z, addA, addR) {
    const dx = x - this.x, dz = z - this.z, d = Math.hypot(dx, dz);
    const [h, r] = this.coneParams();
    if (d > r + addR) return false;
    if (d > 0.05 && Math.abs(wrap(Math.atan2(dz, dx) - this.a)) > h + addA) return false;
    return grid.los(this.x, this.z, x, z);
  }
  // can an assassin standing at (x,z) knife this guard right now?
  killableFrom(x, z) {
    if (!this.alive) return false;
    const d = Math.hypot(x - this.x, z - this.z);
    if (d >= CFG.killR) return false;
    if (this.w.shield && this.shieldFront(x, z)) return false;
    if (d < 0.8) return true; // right in his face: the stab lands even if he sees you
    return !this.sees(x, z);
  }
  shieldFront(x, z) { return Math.abs(wrap(Math.atan2(z - this.z, x - this.x) - this.a)) < 0.9; }
  sees(x, z) {
    if (!this.alive || this.kind !== 'g') return false;
    const dx = x - this.x, dz = z - this.z, d = Math.hypot(dx, dz);
    const [h, r] = this.coneParams();
    if (d > r) return false;
    if (d > 0.05 && Math.abs(wrap(Math.atan2(dz, dx) - this.a)) > h) return false;
    return grid.los(this.x, this.z, x, z);
  }
  dispose() {
    scene.remove(this.v.root);
    if (this.cone) { scene.remove(this.cone.mesh); this.cone.geo.dispose(); this.cone.mat.dispose(); }
    if (this.laser) { scene.remove(this.laser); this.laser.geometry.dispose(); }
  }
}

// ================================================================ game state
const S = {
  mode: 'menu', phase: 'attract', view: 'lit',
  t: 0, countT: 0, timeLeft: 0, dur: 0, level: 1, mapIdx: -1,
  actors: new Map(), me: null, role: 's', assassin: null,
  sim: true, matchId: null, soloRole: null, aiSkill: 0.7, aiSpeed: 4.1, boxes: [], lastHeal: null, botHeal: null, lastBotHeal: 0, played: new Set(), res: null, slow: 0, shake: 0,
  seq: { shot: 0, ping: 0, chat: 0, bshot: 0, bchat: 0 }, myShots: [], botShots: [], kills: new Set(),
  lastPing: null, lastChat: null, botChat: null, lastBotShot: 0, lastBotChat: 0,
  stats: { kills: 0, start: 0, end: 0 }, hostPeer: null, lastPr: new Map(), spectate: null,
  pingMode: false, keys: new Set(), deadAt: 0, hostGoneT: 0, hostEpoch: 0, goneHosts: new Set(),
};
const guards = () => [...S.actors.values()].filter((a) => a.kind === 'g');

function clearActors() {
  for (const a of S.actors.values()) a.dispose();
  S.actors.clear();
  S.me = null; S.assassin = null;
  clearFx();
}

function setView(mode) {
  S.view = mode;
  const dark = mode === 'dark';
  hemi.intensity = dark ? 0.16 : 1.7;
  moon.intensity = dark ? 0.04 : 1.25;
  spot.visible = dark;
  glow.visible = dark;
  glow.intensity = dark ? 2.2 : 0;
}

// roles: [{id, role:'a'|'g', name, ctrl:'local'|'remote'}]
function mapDef(key) { return typeof key === 'number' ? MAPS[clamp(key, 0, MAPS.length - 1)] : generateMap(key.gen | 0); }
function mapName(key) { return mapDef(key).name; }
// which guard types appear, by level (new types come in one at a time)
function lineup(n, level, r) {
  const pool = ['rifle'];
  if (level >= 2) pool.push('shotgun');
  if (level >= 3) pool.push('shield');
  if (level >= 4) pool.push('sniper');
  if (level >= 5) pool.push('shieldShotgun');
  const out = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 && pool.length > 1) out.push(pool[pool.length - 1]);
    else out.push(pool.length === 1 || r() < 0.4 ? 'rifle' : pool[1 + ((r() * (pool.length - 1)) | 0)]);
  }
  return out;
}
function setupMatch({ mapKey, seed, roles, bots, myId, level = 5, botWeapons = null }) {
  clearActors();
  const mk = JSON.stringify(mapKey);
  if (mk !== S.mapIdx || !grid) { S.mapIdx = mk; buildWorld(new Grid(mapDef(mapKey))); }
  const r = mulberry(seed);
  const gs = shuffle(grid.spawnG.slice(), r);
  const as = grid.spawnA[(r() * grid.spawnA.length) | 0];
  // more guards than the map's spawn points: add open floor spots far from the assassin
  const need = roles.filter((p) => p.role === 'g').length + bots;
  if (need > gs.length) {
    const open = shuffle(grid.floor.slice(), r).map(([i, j]) => grid.center(i, j)).filter(([x, z]) =>
      grid.spawnA.every(([ax, az]) => Math.hypot(ax - x, az - z) > 9) && grid.circleFree(x, z, 0.6));
    for (const p of open) {
      if (gs.length >= need) break;
      if (gs.every(([gx, gz]) => Math.hypot(gx - p[0], gz - p[1]) > 2.5)) gs.push(p);
    }
  }
  const face = (x, z) => Math.atan2(-z, -x) + rnd(-0.8, 0.8);
  let gi = 0, ci = 0;
  for (const p of roles) {
    if (p.role === 'a') {
      const ctrl = p.ai ? (S.sim ? 'bot' : 'remote') : p.ctrl;
      const a = new Actor({ id: p.id, kind: 'a', name: p.name, color: ASSASSIN_COLOR, cos: p.cos, ctrl, isBot: !!p.ai, x: as[0], z: as[1], a: face(as[0], as[1]), tag: S.mode === 'mp' || !!p.ai });
      S.actors.set(p.id, a); S.assassin = a;
    } else if (p.role === 'g' && gi < gs.length) {
      const [x, z] = gs[gi++];
      const a = new Actor({ id: p.id, kind: 'g', name: p.name, color: GUARD_COLORS[ci++ % GUARD_COLORS.length], cos: p.cos, ctrl: p.ctrl, weapon: p.weapon, x, z, a: face(x, z), tag: true });
      S.actors.set(p.id, a);
    }
  }
  const types = botWeapons && botWeapons.length >= bots ? botWeapons : lineup(bots, level, r);
  for (let b = 0; b < bots && gi < gs.length; b++) {
    const [x, z] = gs[gi++];
    const a = new Actor({ id: 'b' + b, kind: 'g', name: 'Bot ' + (b + 1), color: BOT_COLOR, ctrl: S.sim ? 'bot' : 'remote', isBot: true, weapon: types[b], x, z, a: face(x, z), tag: false });
    S.actors.set(a.id, a);
  }
  S.me = myId ? S.actors.get(myId) || null : null;
  S.role = S.me ? S.me.kind : 's';
  if (S.me) S.me.ring.visible = true;
  S.kills = new Set(); S.myShots = []; S.botShots = []; S.res = null;
  S.seq = { shot: 0, ping: 0, chat: 0, bshot: 0, bchat: 0, heal: 0 };
  S.lastHeal = null; S.botHeal = null; S.lastBotHeal = 0;
  placeBoxes(mulberry(seed ^ 0x5bd1e995));
  if (healRing) healRing.visible = false;
  S.lastPing = null; S.lastChat = null; S.botChat = null; S.lastBotShot = 0; S.lastBotChat = 0;
  ptrs.clear(); hideStick('stick'); hideStick('aimRing');
  S.lastPr = new Map(); S.stats = { kills: 0, start: 0, end: 0 }; S.pingMode = false; S.hostGoneT = 0; S.hostEpoch = 0; S.goneHosts = new Set();
  setView(S.role === 'g' ? 'dark' : 'lit');
  cam.snap = true;
}

function startAttract() {
  S.mode = 'menu'; S.phase = 'attract'; S.sim = true; S.matchId = null; S.soloRole = null;
  setupMatch({ mapKey: 0, seed: (Math.random() * 1e9) | 0, roles: [], bots: 7, myId: null });
  showHud(false);
}

const levelMap = (level) => (level === 1 ? 0 : level === 2 ? 1 : { gen: level });
const INTRO = {
  2: 'New: shotgun guards (red helmets). Deadly up close.',
  3: 'New: shield guards. Only a stab in the back works.',
  4: 'New: snipers. Long narrow sight line — watch the red laser.',
  5: 'New: shield + shotgun. Slow, but brutal up close.',
};
function startSolo(level) {
  S.mode = 'solo'; S.soloRole = 'a'; S.sim = true; S.level = level; S.matchId = 'solo' + rid(4);
  const mapKey = levelMap(level);
  const bots = Math.min(3 + level, 14);
  setupMatch({ mapKey, seed: (Math.random() * 1e9) | 0, roles: [{ id: 'me', role: 'a', name: myName(), ctrl: 'local', cos: myCos() }], bots, myId: 'me', level });
  beginCountdown(2.2);
  levelBanner(`Level ${level}`, mapName(mapKey));
  if (INTRO[level]) setTimeout(() => feed(INTRO[level], 'y'), 400);
}
function startSoloGuard(level) {
  S.mode = 'solo'; S.soloRole = 'g'; S.sim = true; S.level = level; S.matchId = 'solog' + rid(4);
  const mapKey = levelMap(((level - 1) % 6) + 1 + Math.floor((level - 1) / 6) * 6);
  const diff = applyDiff(dSel(), level);
  const mates = clamp(2 + Math.floor(level / 2), 2, 9);
  setupMatch({
    mapKey, seed: (Math.random() * 1e9) | 0, myId: 'me', bots: mates, level: 5,
    roles: [{ id: 'me', role: 'g', name: myName(), ctrl: 'local', weapon: wSel(), cos: myCos() }, { id: 'ai', role: 'a', name: 'Shadow (AI)', ai: true }],
  });
  if (S.assassin) S.assassin.hp = S.assassin.maxHp = diff.hp;
  S.dur = S.timeLeft = 150;
  beginCountdown(2.2);
  levelBanner(`Guard level ${level}`, `${diff.name} AI assassin · survive 2:30 or take him down`);
}
function levelBanner(a, b) {
  const c = $('center');
  c.textContent = '';
  const t = document.createElement('div'); t.textContent = a;
  const u = document.createElement('div'); u.textContent = b; u.style.cssText = 'font:500 16px Rubik,sans-serif;color:#c9d2ee;margin-top:6px';
  c.append(t, u); c.style.opacity = 1;
  clearTimeout(levelBanner.t);
  levelBanner.t = setTimeout(() => (c.style.opacity = 0), 2000);
}

function beginCountdown(sec) {
  S.phase = 'count'; S.countT = sec; S.lastCount = -1;
  showScreen(null); showHud(true);
  const g = S.role === 'g';
  $('hint').textContent = S.role === 'a' ? 'Tap or drag to move. Touch guards from behind.' : g ? (matchMedia('(pointer: coarse)').matches ? 'Left side: move. Right side: aim your light' + (S.mode === 'mp' ? ' (hold to ping).' : '.') : 'WASD to move, mouse to aim. Click to walk somewhere.') : 'Spectating';
  $('hint').style.opacity = 1;
  setTimeout(() => { $('hint').style.opacity = 0; }, 6000);
}

// ================================================================ movement
function steer(act, dt, speed, faceMove = true, keyDir = null) {
  let tx = 0, tz = 0;
  if (keyDir) { tx = keyDir[0]; tz = keyDir[1]; }
  else if (act.path && act.pathI < act.path.length) {
    const [px, pz] = act.path[act.pathI];
    const dx = px - act.x, dz = pz - act.z, d = Math.hypot(dx, dz);
    const last = act.pathI === act.path.length - 1;
    if (d < (last ? 0.05 : 0.3)) {
      act.pathI++;
      if (act.pathI >= act.path.length) act.path = null;
    } else {
      const s = last ? Math.min(1, d / 0.55) : 1;
      tx = (dx / d) * s; tz = (dz / d) * s;
    }
  }
  const k = damp(16, dt);
  act.vx = lerp(act.vx, tx * speed, k);
  act.vz = lerp(act.vz, tz * speed, k);
  const p = { x: act.x + act.vx * dt, z: act.z + act.vz * dt };
  grid.resolve(p, CFG.r);
  if (dt > 0) { act.vx = (p.x - act.x) / dt; act.vz = (p.z - act.z) / dt; }
  act.x = p.x; act.z = p.z;
  const sp = Math.hypot(act.vx, act.vz);
  if (faceMove && sp > 0.35) act.ta = Math.atan2(act.vz, act.vx);
  turn(act, dt);
}
function turn(act, dt) {
  let step = wrap(act.ta - act.a) * damp(act.kind === 'a' ? 18 : 12, dt);
  if (act.kind === 'g') { const m = act.w.turn * (act.isBot ? 0.68 : 1) * dt; step = clamp(step, -m, m); }
  act.a = wrap(act.a + step);
}
function setPath(act, x, z) {
  const p = grid.findPath(act.x, act.z, x, z, CFG.r);
  act.path = p && p.length ? p : null;
  act.pathI = 0;
  return !!act.path;
}

// ================================================================ combat
function listener() { return S.me && S.me.alive ? S.me : { x: cam.x, z: cam.z }; }
function volAt(x, z) { const l = listener(); return clamp(1 - Math.hypot(x - l.x, z - l.z) / 18, 0, 1); }

function fireAt(shooter, target, lead, publish) {
  const d = Math.hypot(target.x - shooter.x, target.z - shooter.z);
  const t = d / shooter.w.speed;
  const tx = target.x + (target.vx || 0) * t * lead, tz = target.z + (target.vz || 0) * t * lead;
  const a = Math.atan2(tz - shooter.z, tx - shooter.x) + (shooter.w.pellets > 1 ? 0 : rnd(-shooter.w.spread, shooter.w.spread));
  const dx = Math.cos(a), dz = Math.sin(a);
  const mx = shooter.x + dx * 0.55, mz = shooter.z + dz * 0.55;
  shotFx(shooter, mx, mz, dx, dz);
  if (publish === 'me') { S.myShots.push([++S.seq.shot, r2(mx), r2(mz), r2(dx), r2(dz)]); if (S.myShots.length > 6) S.myShots.shift(); }
  else if (publish === 'bot') { S.botShots.push([++S.seq.bshot, +shooter.id.slice(1), r2(mx), r2(mz), r2(dx), r2(dz)]); if (S.botShots.length > 8) S.botShots.shift(); }
}
function shotFx(shooter, mx, mz, dx, dz) {
  const w = shooter.w || WEAPONS.rifle;
  const base = Math.atan2(dz, dx);
  for (let i = 0; i < w.pellets; i++) {
    const a = w.pellets > 1 ? base + ((i / (w.pellets - 1)) - 0.5) * 2 * w.spread + rnd(-0.03, 0.03) : base;
    spawnBullet(mx, mz, Math.cos(a), Math.sin(a), shooter.id, w);
  }
  muzzle(mx, mz);
  shooter.recoil = 1;
  if (shooter.rep && S.phase === 'play') shooter.rep.shots += w.pellets;
  Sfx.play(w.pellets > 1 ? 'shotgun' : w.laser ? 'sniper' : 'shot', volAt(mx, mz));
}

function hitAssassin(A, dmg) {
  if (!A.alive) return;
  burst(A.x, 0.8, A.z, 5, 'blood', 2);
  A.hitT = 0.15;
  if (A.ctrl === 'bot') { A.hp -= dmg; A.ai.hurt = 1; if (A.hp <= 0) assassinDie(A); return; }
  if (A.ctrl === 'local') {
    A.hp -= dmg;
    flashVignette(0.75);
    Sfx.play('hit', 0.9);
    try { navigator.vibrate && navigator.vibrate(30); } catch (e) {}
    S.shake = Math.max(S.shake, 0.18);
    if (A.hp <= 0) assassinDie(A);
  }
}
function assassinDie(A) {
  if (!A.alive) return;
  A.alive = false; A.hp = 0; A.deadT = 0; A.fallDir = -1;
  A.path = null;
  if (A.rep) A.rep.diedAt = S.t;
  const killer = S.actors.get(A.lastHitBy);
  if (killer && killer.rep) { killer.rep.k++; killer.rep.finisher = true; }
  decal(A.x, A.z, 1.1);
  burst(A.x, 0.8, A.z, 14, 'blood', 3);
  Sfx.play('hit', volAt(A.x, A.z));
  try { if (Sfx.ctx) { Sfx.scream(Math.max(0.5, volAt(A.x, A.z)), 4, A.x, A.z); Sfx.thud(1, 0.6, A.x, A.z); } } catch (e) {}
  if (A.ctrl === 'local') S.shake = 0.5;
  feed(A === S.me ? 'You were shot down' : `${A.name || 'The assassin'} is down`, 'r');
}

function killGuard(g, byLocal, byAI = false) {
  if (!g.alive) return;
  g.alive = false; g.deadT = 0; g.fallDir = 1; g.path = null;
  S.kills.add(g.id);
  const A = S.assassin;
  const ka = A ? Math.atan2(g.z - A.z, g.x - A.x) : g.a;
  g.kb = [Math.cos(ka) * 0.6, Math.sin(ka) * 0.6];
  const kf = cosItem('kf', A && A.cos && A.cos.kf);
  burst(g.x, 0.9, g.z, kf.part === 'blood' ? 16 : 6, 'blood', 3.2);
  if (kf.part !== 'blood') {
    burst(g.x, 1, g.z, 22, kf.part, kf.part === 'coin' ? 4.5 : 3.6);
    if (kf.ring) shockwave(g.x, g.z, kf.ring, 2.8);
    for (let i = 0; i < 8; i++) trailDot(g.x + rnd(-0.5, 0.5), rnd(0.3, 1.5), g.z + rnd(-0.5, 0.5), kf.ring || 0xffffff, rnd(0.35, 0.7));
    if (kf.flash && byLocal) screenFlash(0xdfefff, 0.3);
  }
  setTimeout(() => decal(g.x + g.kb[0], g.z + g.kb[1], 1), 250);
  Sfx.play('stab', byLocal ? 1 : volAt(g.x, g.z));
  if (Sfx.ctx) {
    const v = byLocal ? 1 : Math.max(volAt(g.x, g.z), S.role === 'g' ? 0.35 : 0);
    try { if (v > 0.05) { Sfx.scream(v, [...g.id].reduce((a, ch) => a + ch.charCodeAt(0), 0), g.x, g.z); Sfx.thud(v, 0.5, g.x, g.z); } } catch (e) {}
  }
  if (byAI && A) slash(A.x, A.z, A.a);
  if (A) registerKill(A, g, byLocal);
  if (g.rep) { g.rep.diedAt = S.t; g.rep.taken += 100; }
  if (A && A.rep) { A.rep.k++; A.rep.dmg += 100; A.rep.best = Math.max(A.rep.best, A.streak || 1); }
  if (A && (A.ctrl === 'local' || A.ctrl === 'bot')) {
    const max = A.maxHp || CFG.hp;
    if (A.alive && A.hp < max) { A.hp = Math.min(max, A.hp + CFG.killHeal); if (A === S.me) $('hpBar').classList.add('gain'), setTimeout(() => $('hpBar').classList.remove('gain'), 400); }
    const d = Math.hypot(g.x - A.x, g.z - A.z) || 1;
    A.lunge = [g.x - ((g.x - A.x) / d) * 0.45, g.z - ((g.z - A.z) / d) * 0.45]; A.lungeT = 0.11;
    A.ta = Math.atan2(g.z - A.z, g.x - A.x);
  }
  if (byLocal) {
    S.stats.kills++;
    if (A) slash(A.x, A.z, A.a);
    try { navigator.vibrate && navigator.vibrate(18); } catch (e) {}
  }
  // what guards learn
  if (g === S.me) { feed('You were taken out — spectating now', 'r'); S.deadAt = S.t; }
  else if (S.role === 'g') { feed(`${g.name} is down`, 'r'); addPing(g.x, g.z, 1); S.lastDownT = S.t; }
  else if (S.role === 'a' && byLocal && !(A && S.t - (A.lastKillT ?? -9) <= 2)) feed(`Took out ${g.name}`, 'y');
  // hearing
  for (const o of S.actors.values()) {
    if (o.kind !== 'g' || !o.alive || o === g) continue;
    if (Math.hypot(o.x - g.x, o.z - g.z) > CFG.hearR) continue;
    if (o.ctrl === 'bot' || o.ctrl === 'local') hear(o, g.x, g.z);
  }
}
// a bot that spots the assassin calls it in: teammates nearby move in, humans get a ping
function radio(b, x, z) {
  const msg = `${b.name}: contact!`;
  if (S.mode === 'mp') S.botChat = [++S.seq.bchat, msg, r2(x), r2(z)];
  if (S.role === 'g' && S.me) { feed(msg, 'r'); addPing(x, z, 1); Sfx.play('ping', 0.5); }
  for (const o of S.actors.values()) {
    if (o === b || o.kind !== 'g' || !o.alive || o.ctrl !== 'bot') continue;
    if (Math.hypot(o.x - x, o.z - z) < CFG.radioR) hear(o, x, z);
  }
}
function hear(o, x, z) {
  if (o.st >= 2) return;
  if (o.ctrl === 'local' && o.st < 1) Sfx.play('alert', 0.6);
  o.st = 1; o.stT = 6; o.ai.noise = [x, z]; o.ai.mode = 'investigate'; o.path = null; o.ai.wait = 0;
}

// ================================================================ bots
function botThink(b, dt) {
  if (!b.alive) return;
  const A = S.assassin;
  const seeing = A && A.alive && S.phase === 'play' && b.sees(A.x, A.z);
  b.fireT -= dt;
  if (seeing) {
    if (b.st < 2) {
      b.seeT = 0;
      if (S.role === 'a') Sfx.play('alert', volAt(b.x, b.z) * 0.8);
      if (S.t - (b.lastCall || -9) > 4) { b.lastCall = S.t; radio(b, A.x, A.z); }
    }
    b.st = 2; b.stT = 3; b.lastSeen = [A.x, A.z]; b.seeT += dt; b.path = null; b.ai.mode = 'chase';
    b.ta = Math.atan2(A.z - b.z, A.x - b.x);
    steer(b, dt, 0, false);
    if (b.seeT > b.w.react + 0.12 && b.fireT <= 0) { fireAt(b, A, 0.5, S.mode === 'mp' ? 'bot' : null); b.fireT = b.w.botFire * rnd(0.9, 1.25); }
    return;
  }
  b.seeT = 0;
  const ai = b.ai;
  if (b.st === 2) {
    b.stT -= dt;
    if (!b.path && b.lastSeen && ai.mode === 'chase') { setPath(b, b.lastSeen[0], b.lastSeen[1]); ai.mode = 'search'; }
    if (b.stT <= 0) { b.st = 1; b.stT = 5; ai.mode = 'look'; ai.base = b.a; ai.sweep = 0; }
    steer(b, dt, CFG.botRun);
    if (!b.path) { ai.sweep += dt; b.ta = ai.base + Math.sin(ai.sweep * 2.2) * 1.3; turn(b, dt); }
    else ai.base = b.a;
    return;
  }
  if (b.st === 1) {
    b.stT -= dt;
    if (ai.mode === 'investigate' && ai.noise) { setPath(b, ai.noise[0], ai.noise[1]); ai.noise = null; ai.mode = 'goto'; }
    if (b.path) { steer(b, dt, CFG.botRun * 0.85); ai.base = b.a; ai.sweep = 0; }
    else { ai.sweep += dt; b.ta = ai.base + Math.sin(ai.sweep * 1.8) * 1.4; steer(b, dt, 0, false); }
    if (b.stT <= 0) { b.st = 0; ai.mode = 'patrol'; ai.wait = 0.5; }
    return;
  }
  // patrol
  if (b.path) { steer(b, dt, CFG.botWalk); ai.base = b.a; ai.sweep = 0; return; }
  ai.wait -= dt;
  ai.sweep += dt;
  b.ta = ai.base + Math.sin(ai.sweep * 1.3) * 0.9;
  steer(b, dt, 0, false);
  if (ai.wait <= 0) {
    for (let tries = 0; tries < 8; tries++) {
      const [i, j] = grid.floor[(Math.random() * grid.floor.length) | 0];
      const [x, z] = grid.center(i, j);
      const d = Math.hypot(x - b.x, z - b.z);
      if (d < 3 || d > 11) continue;
      if (setPath(b, x, z)) break;
    }
    ai.wait = rnd(0.8, 2.2);
  }
}

function lungeMove(A, dt) {
  A.lungeT -= dt;
  const k = damp(32, dt), p = { x: lerp(A.x, A.lunge[0], k), z: lerp(A.z, A.lunge[1], k) };
  grid.resolve(p, CFG.r);
  A.x = p.x; A.z = p.z; A.vx *= 0.5; A.vz *= 0.5;
  turn(A, dt);
}

// ================================================================ shadow regen
// Out of every guard's sight for a few seconds, the assassin slowly heals.
function regenTick(A, dt) {
  if (!A.alive) return;
  const seen = guards().some((g) => g.alive && g.sees(A.x, A.z));
  A.unseenT = seen || A.hitT > 0 ? 0 : (A.unseenT || 0) + dt;
  const max = A.maxHp || CFG.hp;
  A.regen = A.unseenT > CFG.regenDelay && A.hp < max;
  if (A.regen) A.hp = Math.min(max, A.hp + CFG.regenRate * dt);
}

// ================================================================ health boxes
// Stand still on one to heal. Finishing makes a noise nearby guards hear.
const medGeo = new THREE.BoxGeometry(0.46, 0.46, 0.46);
const medMat = new THREE.MeshStandardMaterial({ map: medTex, roughness: 0.4, emissive: 0x2a3550 });
function placeBoxes(r) {
  for (const b of S.boxes) scene.remove(b.g);
  S.boxes = [];
  const n = grid.floor.length > 520 ? 3 : 2;
  const cells = shuffle(grid.floor.slice(), r);
  for (const [i, j] of cells) {
    if (S.boxes.length >= n) break;
    const [x, z] = grid.center(i, j);
    if (!grid.circleFree(x, z, 0.45)) continue;
    if (grid.spawnA.some(([ax, az]) => Math.hypot(ax - x, az - z) < 5)) continue;
    if (grid.spawnG.some(([gx, gz]) => Math.hypot(gx - x, gz - z) < 2)) continue;
    if (S.boxes.some((b) => Math.hypot(b.x - x, b.z - z) < 7)) continue;
    const g = new THREE.Group();
    const box = new THREE.Mesh(medGeo, medMat);
    box.position.y = 0.45; box.castShadow = false;
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x5fe3a1, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
    glow.scale.setScalar(1.6); glow.position.y = 0.45;
    const pad = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.6, 32), new THREE.MeshBasicMaterial({ color: 0x5fe3a1, transparent: true, opacity: 0.6, depthWrite: false }));
    pad.rotation.x = -Math.PI / 2; pad.position.y = 0.03;
    g.add(box, glow, pad);
    g.position.set(x, 0, z);
    scene.add(g);
    S.boxes.push({ idx: S.boxes.length, x, z, g, box, avail: true, respawnAt: 0 });
  }
}
let healRing = null;
function healProgress(A, k) {
  if (!healRing) {
    healRing = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.74, 40, 1, 0, 0.01), new THREE.MeshBasicMaterial({ color: 0x5fe3a1, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    healRing.rotation.x = -Math.PI / 2; healRing.renderOrder = 6;
    scene.add(healRing);
  }
  healRing.visible = k > 0.02;
  if (!healRing.visible) return;
  const steps = Math.round(k * 40);
  if (healRing.userData.steps !== steps) {
    healRing.geometry.dispose();
    healRing.geometry = new THREE.RingGeometry(0.62, 0.74, 40, 1, Math.PI / 2, Math.max(0.01, (steps / 40) * Math.PI * 2));
    healRing.userData.steps = steps;
  }
  healRing.position.set(A.x, 0.05, A.z);
}
function healTick(A, dt) {
  if (!A.alive) return;
  const box = S.boxes.find((b) => b.avail && Math.hypot(b.x - A.x, b.z - A.z) < 0.7);
  const still = Math.hypot(A.vx, A.vz) < 1.3;
  const max = A.maxHp || CFG.hp;
  if (box && still && A.hp < max) {
    A.heal = (A.heal || 0) + dt;
    if (A.ctrl === 'local' && !A.healTold) { A.healTold = true; feed('Healing — stay still. Guards nearby will hear it.', 'y'); }
    if (A.heal >= CFG.healTime) {
      A.heal = 0;
      A.hp = Math.min(max, A.hp + CFG.healAmt);
      useBox(box, A);
      if (S.mode === 'mp') { if (A.ctrl === 'local') S.lastHeal = [++S.seq.heal, box.idx]; else if (A.ctrl === 'bot') S.botHeal = [++S.seq.heal, box.idx]; }
    }
  } else A.heal = Math.max(0, (A.heal || 0) - dt * 2);
  if (A === S.me) healProgress(A, (A.heal || 0) / CFG.healTime);
}
function useBox(box, A) {
  if (!box || !box.avail) return;
  box.avail = false; box.respawnAt = S.t + CFG.healRespawn; box.g.visible = false;
  shockwave(box.x, box.z, 0x5fe3a1, 3);
  for (let i = 0; i < 14; i++) trailDot(box.x + rnd(-0.4, 0.4), rnd(0.2, 1.4), box.z + rnd(-0.4, 0.4), 0x5fe3a1, rnd(0.3, 0.6));
  if (A) A.hitT = 0;
  Sfx.play('heal', A === S.me ? 1 : volAt(box.x, box.z));
  makeNoise(box.x, box.z);
}
function makeNoise(x, z) {
  for (const o of S.actors.values()) {
    if (o.kind !== 'g' || !o.alive || Math.hypot(o.x - x, o.z - z) > CFG.healNoise) continue;
    if (o.ctrl === 'bot') hear(o, x, z);
    else if (o.ctrl === 'local') { hear(o, x, z); addPing(x, z, 0); feed('You heard something nearby…', 'y'); }
  }
}
function boxesTick(dt) {
  for (const b of S.boxes) {
    if (!b.avail && S.t > b.respawnAt) { b.avail = true; b.g.visible = true; shockwave(b.x, b.z, 0x5fe3a1, 1.4); }
    if (b.avail) { b.box.rotation.y += dt * 1.2; b.box.position.y = 0.45 + Math.sin(S.t * 2.4 + b.idx) * 0.06; }
  }
}

// ================================================================ shields
// A shield is solid from the front: touching it knocks the assassin back
// and stuns him briefly, so he has to go around to the side or back.
function shieldBump(A, local) {
  if (A.stunT > 0) return;
  for (const g of S.actors.values()) {
    if (g.kind !== 'g' || !g.alive || !g.w.shield) continue;
    const dx = A.x - g.x, dz = A.z - g.z, d = Math.hypot(dx, dz);
    if (d > 0.82 || !g.shieldFront(A.x, A.z)) continue;
    // push straight out of the shield, along the guard's facing
    const nx = Math.cos(g.a) * 0.7 + (dx / (d || 1)) * 0.3, nz = Math.sin(g.a) * 0.7 + (dz / (d || 1)) * 0.3, l = Math.hypot(nx, nz) || 1;
    A.knock = [(nx / l) * 7.5, (nz / l) * 7.5];
    A.stunT = 0.38; A.path = null; A.vx = A.vz = 0;
    const sx = g.x + Math.cos(g.a) * 0.45, sz = g.z + Math.sin(g.a) * 0.45;
    burst(sx, 0.8, sz, 12, 'spark', 3.5);
    shockwave(sx, sz, 0x9fd0ff, 1.6);
    g.recoil = 1;
    Sfx.play('clang', local ? 1 : volAt(sx, sz));
    if (local) {
      S.shake = Math.max(S.shake, 0.2);
      try { navigator.vibrate && navigator.vibrate(25); } catch (e) {}
      if (!(A.bumpTold > S.t - 4)) { A.bumpTold = S.t; feed('Shield! Hit him from the side or back', 'y'); }
    }
    if (g.ctrl === 'bot') hear(g, A.x, A.z);
    return;
  }
}
function knockMove(A, dt) {
  A.stunT -= dt;
  const k = Math.exp(-dt * 9);
  A.knock[0] *= k; A.knock[1] *= k;
  const p = { x: A.x + A.knock[0] * dt, z: A.z + A.knock[1] * dt };
  grid.resolve(p, CFG.r);
  A.vx = (p.x - A.x) / Math.max(dt, 1e-4); A.vz = (p.z - A.z) / Math.max(dt, 1e-4);
  A.x = p.x; A.z = p.z;
}

// ================================================================ AI assassin
// Sees what a player assassin sees. Keeps a danger map of every cell a guard
// could see soon, paths around it to a point behind a guard, strikes when
// close, and runs to the nearest safe cell when spotted.
const DANGER = { arr: null };
function computeDanger() {
  const W = grid.W, n = W * grid.H;
  if (!DANGER.arr || DANGER.arr.length !== n) DANGER.arr = new Float32Array(n);
  const d = DANGER.arr;
  d.fill(0);
  const gs = guards().filter((g) => g.alive);
  for (const [i, j] of grid.floor) {
    const [x, z] = grid.center(i, j);
    let v = 0;
    for (const g of gs) {
      const dist = Math.hypot(x - g.x, z - g.z);
      if (dist > 16) continue;
      if (g.seesExt(x, z, 0.42, 1.2)) v += 1;
      else if (dist < 1.3 && g.w.shield) v += 0.3;
    }
    d[j * W + i] = v;
  }
}
const dangerAt = (x, z) => { const [i, j] = grid.cellOf(x, z); return DANGER.arr ? DANGER.arr[j * grid.W + i] || 0 : 0; };
function pathLen(A, p) { let l = 0, x = A.x, z = A.z; for (const [a, b] of p) { l += Math.hypot(a - x, b - z); x = a; z = b; } return l; }
function pathRisk(A, p) {
  let risk = 0, x = A.x, z = A.z;
  for (const [a, b] of p) {
    const d = Math.hypot(a - x, b - z), n = Math.max(1, Math.ceil(d / 0.5));
    for (let k = 1; k <= n; k++) risk += dangerAt(x + ((a - x) * k) / n, z + ((b - z) * k) / n);
    x = a; z = b;
  }
  return risk;
}
function assassinThink(A, dt) {
  if (!A.alive) return;
  const ai = A.ai;
  ai.danT = (ai.danT || 0) - dt;
  if (ai.danT <= 0) { ai.danT = 0.2; computeDanger(); }
  shieldBump(A, false);
  if (A.lungeT > 0) { lungeMove(A, dt); return; }
  if (A.stunT > 0) { knockMove(A, dt); return; }
  for (const g of guards()) if (g.killableFrom(A.x, A.z)) killGuard(g, false, true);
  healTick(A, dt);
  regenTick(A, dt);
  if (A.ai.mode === 'heal' && A.heal > 0 && !A.path) { steer(A, dt, 0); return; }
  const seenBy = guards().filter((g) => g.alive && g.sees(A.x, A.z));
  ai.think = (ai.think || 0) - dt;
  if (seenBy.length || ai.hurt) {
    ai.hurt = 0;
    if (ai.mode !== 'flee' || ai.think <= 0) { ai.mode = 'flee'; ai.think = 0.45; aiFlee(A, seenBy); }
  } else if (ai.think <= 0) {
    ai.think = 0.3 - S.aiSkill * 0.1;
    aiHunt(A, dt);
  }
  steer(A, dt, S.aiSpeed * boostOf(A));
}
function aiHunt(A) {
  const ai = A.ai, d = DANGER.arr, W = grid.W;
  const cost = (i, j) => d[j * W + i] * 18, avoid = (i, j) => d[j * W + i] > 0;
  if (A.hp < (A.maxHp || CFG.hp) * 0.55) {
    const boxes = S.boxes.filter((b) => b.avail).sort((a, b) => Math.hypot(a.x - A.x, a.z - A.z) - Math.hypot(b.x - A.x, b.z - A.z));
    for (const b of boxes.slice(0, 2)) {
      if (dangerAt(b.x, b.z) > 0) continue;
      const p = grid.findPath(A.x, A.z, b.x, b.z, CFG.r, { cost, avoid });
      if (p && p.length && pathRisk(A, p) < 1) { ai.mode = 'heal'; A.path = p; A.pathI = 0; return; }
    }
  }
  const alive = guards().filter((g) => g.alive).sort((a, b) => Math.hypot(a.x - A.x, a.z - A.z) - Math.hypot(b.x - A.x, b.z - A.z));
  let best = null;
  for (const g of alive.slice(0, 3)) {
    const dist = Math.hypot(g.x - A.x, g.z - A.z);
    const back = Math.abs(wrap(Math.atan2(A.z - g.z, A.x - g.x) - g.a));
    // close and behind: lunge
    if (dist < 2.6 && back > (g.w.shield ? 1.3 : 1.5) && !g.seesExt(A.x, A.z, 0.2, 0.6) && grid.clearLine(A.x, A.z, g.x, g.z, 0.22)) {
      best = { g, path: [[g.x, g.z]], score: -1 };
      break;
    }
    let bx = g.x - Math.cos(g.a) * 0.85, bz = g.z - Math.sin(g.a) * 0.85;
    if (!grid.circleFree(bx, bz, 0.3)) { bx = g.x - Math.cos(g.a) * 0.55; bz = g.z - Math.sin(g.a) * 0.55; }
    if (!grid.circleFree(bx, bz, 0.25)) continue;
    const p = grid.findPath(A.x, A.z, bx, bz, CFG.r, { cost, avoid });
    if (!p || !p.length) continue;
    const score = pathLen(A, p) + pathRisk(A, p) * (6 + S.aiSkill * 10) + (g.w.shield ? 2 : 0) + g.st * 3 + dangerAt(bx, bz) * 25;
    if (!best || score < best.score) best = { g, path: p, score };
  }
  if (!best) { aiWait(A); return; }
  const risky = best.score > 0 && pathRisk(A, best.path) > 0.5;
  if (risky && (ai.patience = (ai.patience || 0) + 0.3) < 2.2 - S.aiSkill) { aiWait(A); return; }
  ai.patience = 0;
  ai.mode = 'hunt';
  A.path = best.path; A.pathI = 0;
}
function aiWait(A) {
  // stay put if safe, otherwise slip to a safe cell nearby
  if (dangerAt(A.x, A.z) === 0) { A.path = null; return; }
  aiFlee(A, guards().filter((g) => g.alive && g.seesExt(A.x, A.z, 0.42, 1.2)));
}
function aiFlee(A, seers) {
  const W = grid.W, d = DANGER.arr;
  const [si, sj] = grid.cellOf(A.x, A.z);
  const dist = new Map([[sj * W + si, 0]]);
  const q = [[si, sj]];
  let best = null, bs = Infinity;
  while (q.length) {
    const [i, j] = q.shift();
    const k = j * W + i, st = dist.get(k);
    const [x, z] = grid.center(i, j);
    const near = seers.reduce((m, g) => Math.min(m, Math.hypot(g.x - x, g.z - z)), 99);
    const seen = seers.some((g) => g.seesExt(x, z, 0.3, 1));
    const score = (seen ? 60 : 0) + (d ? d[k] * 20 : 0) + st * 0.7 - Math.min(near, 8) * 1.3;
    if (score < bs) { bs = score; best = [x, z]; }
    if (st >= 11) continue;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di, nj = j + dj, nk = nj * W + ni;
      if (grid.blocked(ni, nj) || dist.has(nk)) continue;
      dist.set(nk, st + 1); q.push([ni, nj]);
    }
  }
  if (best) setPath(A, best[0], best[1]);
}

// ================================================================ local player
function keyDir() {
  const k = S.keys;
  let x = 0, z = 0;
  if (k.has('KeyA') || k.has('ArrowLeft')) x -= 1;
  if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
  if (k.has('KeyW') || k.has('ArrowUp')) z -= 1;
  if (k.has('KeyS') || k.has('ArrowDown')) z += 1;
  if (!x && !z) return null;
  const l = Math.hypot(x, z);
  return [x / l, z / l];
}

function localThink(me, dt) {
  if (!me.alive) return;
  const kd = keyDir() || me.stick || null;
  if (kd) me.path = null;
  if (me.kind === 'a') {
    if (me.lungeT > 0) lungeMove(me, dt);
    else if (me.stunT > 0) knockMove(me, dt);
    else steer(me, dt, CFG.aSpeed * boostOf(me), true, kd);
    // backstab
    shieldBump(me, true);
    healTick(me, dt);
    regenTick(me, dt);
    if (!(me.stunT > 0)) for (const g of S.actors.values()) if (g.kind === 'g' && g.killableFrom(me.x, me.z)) killGuard(g, true);
  } else {
    const aiming = me.aimLock || now() < me.aimUntil;
    if (aiming) me.ta = me.aimA;
    steer(me, dt, me.w.move, !aiming, kd);
    // detection & auto fire
    me.fireT -= dt;
    const A = S.assassin;
    const seeing = A && A.alive && me.sees(A.x, A.z);
    if (seeing) {
      if (me.st < 2) { Sfx.play('alert', 0.9); me.seeT = 0; }
      me.st = 2; me.stT = 3.2; me.seeT += dt; me.lastSeen = [A.x, A.z]; me.seenAt = S.t;
      if (me.seeT > me.w.react && me.fireT <= 0) { fireAt(me, A, 0.6, S.mode === 'mp' ? 'me' : null); me.fireT = me.w.fire; }
    } else {
      me.seeT = 0;
      if (me.st > 0) { me.stT -= dt; if (me.stT <= 0) { me.st--; me.stT = 4; } }
    }
  }
}

// remote interpolation
const DELAY = 120;
function pushSample(act, x, z, a) {
  act.buf.push({ t: now(), x, z, a });
  if (act.buf.length > 24) act.buf.shift();
}
function interp(act, dt) {
  const b = act.buf;
  if (!b.length) return;
  const rt = now() - DELAY;
  let x, z, a;
  if (rt <= b[0].t) { ({ x, z, a } = b[0]); }
  else if (rt >= b[b.length - 1].t) {
    const l = b[b.length - 1], p = b[b.length - 2];
    const over = Math.min(rt - l.t, 100);
    if (p && l.t > p.t) { const k = over / (l.t - p.t); x = l.x + (l.x - p.x) * k; z = l.z + (l.z - p.z) * k; } else { x = l.x; z = l.z; }
    a = l.a;
  } else {
    let i = b.length - 2;
    while (i > 0 && b[i].t > rt) i--;
    const p = b[i], q = b[i + 1], k = (rt - p.t) / Math.max(1, q.t - p.t);
    x = lerp(p.x, q.x, k); z = lerp(p.z, q.z, k); a = p.a + wrap(q.a - p.a) * k;
  }
  if (dt > 0) {
    act.vx = lerp(act.vx, (x - act.x) / dt, 0.3);
    act.vz = lerp(act.vz, (z - act.z) / dt, 0.3);
  }
  // smooth out jitter without adding lag
  act.x = lerp(act.x, x, 0.6); act.z = lerp(act.z, z, 0.6);
  act.a = wrap(act.a + wrap(a - act.a) * 0.6);
}

// ================================================================ main update
function update(dt) {
  S.t += dt;
  if (S.phase === 'count') {
    S.countT -= dt;
    const c = Math.ceil(S.countT);
    if (c !== S.lastCount) { S.lastCount = c; $('count').textContent = c > 0 ? c : 'GO'; Sfx.play(c > 0 ? 'tick' : 'go', 0.8); }
    if (S.countT <= 0) {
      S.phase = 'play'; S.stats.start = S.t;
      setTimeout(() => { if (S.phase !== 'count') $('count').textContent = ''; }, 600);
    }
  }
  const sdt = S.slow > 0 ? dt * 0.3 : dt;
  S.slow -= dt;
  const playing = S.phase === 'play';

  if (S.mode === 'mp') netRead();

  for (const a of S.actors.values()) {
    if (a.ctrl === 'local') { if (playing) localThink(a, sdt); }
    else if (a.ctrl === 'bot') {
      if (a.kind === 'a') { if (playing) assassinThink(a, sdt); }
      else if (playing || S.phase === 'attract' || S.phase === 'over') botThink(a, sdt);
    }
    else interp(a, sdt);
  }

  if (playing && S.sim && (S.mode === 'mp' || S.soloRole === 'g')) S.timeLeft -= dt;
  if (playing && S.sim) checkEnd();

  boxesTick(dt);
  updateFx(sdt);
  musicTick(dt);
  if (S.mode === 'mp') netWrite();
}

function checkEnd() {
  if (S.res) return;
  const A = S.assassin;
  const alive = guards().filter((g) => g.alive).length;
  let res = null;
  if (!A) res = { w: 'g', why: 'The assassin left the match' };
  else if (!A.alive) res = { w: 'g', why: 'The assassin was shot down' };
  else if (alive === 0) res = { w: 'a', why: 'Every guard was taken out' };
  else if ((S.mode === 'mp' || S.soloRole === 'g') && S.timeLeft <= 0) res = { w: 'g', why: 'The guards held out until time ran out' };
  if (res) endMatch(res);
}

function endMatch(res) {
  if (S.res && S.phase === 'over') return;
  S.res = res; S.phase = 'over'; S.stats.end = S.t;
  try { awardMatch(res); } catch (e) { console.error(e); }
  for (const a of S.actors.values()) a.path = null;
  const won = (S.role === 'a' && res.w === 'a') || (S.role === 'g' && res.w === 'g');
  setTimeout(() => Sfx.play(won ? 'win' : S.role === 's' ? 'win' : 'lose', 0.8), 300);
  setTimeout(showResult, 1600);
}

function updateFx(dt) {
  // bullets
  const A = S.assassin;
  for (let i = fx.bullets.length - 1; i >= 0; i--) {
    const b = fx.bullets[i];
    const step = b.speed * dt;
    const wall = grid.raycast(b.x, b.z, b.dx, b.dz, step);
    let dead = false;
    if (A && A.alive) {
      // segment vs circle
      const ex = A.x - b.x, ez = A.z - b.z, proj = clamp(ex * b.dx + ez * b.dz, 0, Math.min(step, wall));
      const cx = b.x + b.dx * proj - A.x, cz = b.z + b.dz * proj - A.z;
      if (cx * cx + cz * cz < 0.36 * 0.36) {
        const o = S.actors.get(b.owner);
        if (o && o.rep) { o.rep.hits++; o.rep.dmg += b.dmg; }
        if (A.rep) A.rep.taken += b.dmg;
        A.lastHitBy = b.owner;
        hitAssassin(A, b.dmg); dead = true;
      }
    }
    if (!dead && wall < step) { burst(b.x + b.dx * wall, 0.85, b.z + b.dz * wall, 4, 'spark', 2); dead = true; }
    b.x += b.dx * step; b.z += b.dz * step; b.life -= dt;
    b.m.position.set(b.x, 0.85, b.z);
    if (dead || b.life <= 0) { scene.remove(b.m); fx.bullets.splice(i, 1); }
  }
  for (let i = fx.parts.length - 1; i >= 0; i--) {
    const p = fx.parts[i];
    p.vy -= 12 * dt;
    p.m.position.x += p.vx * dt; p.m.position.y += p.vy * dt; p.m.position.z += p.vz * dt;
    if (p.m.position.y < 0.04) { p.m.position.y = 0.04; p.vx *= 0.6; p.vz *= 0.6; p.vy = 0; }
    p.life -= dt;
    if (p.life <= 0) { scene.remove(p.m); fx.parts.splice(i, 1); }
  }
  for (const d of fx.decals) { if (d.t < 1) { d.t = Math.min(1, d.t + dt * 1.6); d.m.scale.setScalar(d.s * (1 - (1 - d.t) ** 3)); } }
  for (let i = fx.slashes.length - 1; i >= 0; i--) {
    const s = fx.slashes[i]; s.t += dt;
    s.m.material.opacity = 0.9 * (1 - s.t / 0.22); s.m.scale.setScalar(1 + s.t * 2);
    if (s.t > 0.22) { scene.remove(s.m); s.m.material.dispose(); fx.slashes.splice(i, 1); }
  }
  for (let i = fx.rings.length - 1; i >= 0; i--) {
    const r = fx.rings[i]; r.t += dt;
    r.m.scale.setScalar(0.4 + r.t * 2.2); r.m.material.opacity = 1 - r.t / 0.45;
    if (r.t > 0.45) { scene.remove(r.m); r.m.material.dispose(); r.m.geometry.dispose(); fx.rings.splice(i, 1); }
  }
  for (let i = fx.pings.length - 1; i >= 0; i--) {
    const p = fx.pings[i]; p.t += dt;
    const pulse = 1 + Math.sin(p.t * 6) * 0.12;
    p.ring.scale.setScalar(pulse);
    const fade = clamp((p.life - p.t) / 1.2, 0, 1);
    p.g.children.forEach((c) => (c.material.opacity = fade));
    if (p.t > p.life) { scene.remove(p.g); p.el.remove(); fx.pings.splice(i, 1); }
  }
  for (let i = fx.waves.length - 1; i >= 0; i--) {
    const w = fx.waves[i]; w.t += dt;
    const k = w.t / w.life, e = 1 - (1 - k) ** 3;
    w.m.scale.setScalar(0.3 + e * w.size); w.m.material.opacity = 1 - k;
    if (w.t > w.life) { scene.remove(w.m); w.m.material.dispose(); w.m.geometry.dispose(); fx.waves.splice(i, 1); }
  }
  for (let i = fx.trail.length - 1; i >= 0; i--) {
    const p = fx.trail[i]; p.t += dt;
    p.m.position.y += p.vy * dt; p.m.material.opacity = 1 - p.t / p.life; p.m.scale.setScalar(p.s * (1 - (p.t / p.life) * 0.6));
    if (p.t > p.life) { scene.remove(p.m); p.m.material.dispose(); fx.trail.splice(i, 1); }
  }
  for (let i = fx.ripples.length - 1; i >= 0; i--) {
    const r = fx.ripples[i]; r.t += dt;
    r.m.scale.setScalar(1 + r.t * 9); r.m.material.opacity = (0.25 + 0.55 * r.k) * (1 - r.t / 0.9);
    if (r.t > 0.9) { scene.remove(r.m); r.m.material.dispose(); fx.ripples.splice(i, 1); }
  }
  for (let i = fx.ghosts.length - 1; i >= 0; i--) {
    const g = fx.ghosts[i]; g.t += dt;
    g.mat.opacity = 0.5 * (1 - g.t / g.life);
    if (g.t > g.life) { scene.remove(g.m); g.mat.dispose(); fx.ghosts.splice(i, 1); }
  }
  flashL.intensity = Math.max(0, flashL.intensity - dt * 60);
}

// ================================================================ visuals per frame
function updateVisuals(dt) {
  const dark = S.view === 'dark';
  const me = S.me;
  for (const a of S.actors.values()) {
    const v = a.v;
    v.root.position.set(a.x, 0, a.z);
    v.root.rotation.y = Math.PI / 2 - a.a;
    const sp = Math.hypot(a.vx, a.vz);
    if (a.alive) {
      const prevStep = Math.floor(a.phase / Math.PI);
      a.phase += sp * dt * 4.4;
      if (sp > 0.6 && Math.floor(a.phase / Math.PI) !== prevStep && S.phase === 'play') footstep(a, sp);
      const k = Math.min(1, sp / 2.2);
      const sw = Math.sin(a.phase) * 0.75 * k;
      v.lL.rotation.x = sw; v.lR.rotation.x = -sw;
      if (a.kind === 'a') { v.aL.rotation.x = -sw * 0.8; v.aR.rotation.x = sw * 0.8 - 0.3; }
      v.body.position.y = Math.abs(Math.sin(a.phase)) * 0.05 * k + Math.sin(S.t * 2 + a.phase) * 0.008;
      v.body.rotation.x = k * 0.12;
      if (a.recoil) { a.recoil = Math.max(0, a.recoil - dt * 8); v.body.position.z = -a.recoil * 0.06; }
    } else if (a.deadT >= 0) {
      a.deadT += dt;
      const t = Math.min(1, a.deadT / 0.38);
      const e = 1 - (1 - t) ** 3;
      v.body.rotation.x = (a.fallDir || 1) * e * 1.45;
      v.body.position.y = e * 0.1;
      if (a.kb && t < 1) { a.x += a.kb[0] * dt * 2.6; a.z += a.kb[1] * dt * 2.6; }
      v.lL.rotation.x = v.lR.rotation.x = 0;
    }
    // kill streak aura: trail after any kill; from a double kill on, glow, ring and afterimages
    if (a.kind === 'a') {
      a.boostT = Math.max(0, (a.boostT || 0) - dt);
      a.auraT = Math.max(0, (a.auraT || 0) - dt);
      const tier = a.auraT > 0 && a.alive ? a.streak || 1 : 0;
      const trc = a.cos ? cosItem('tr', a.cos.tr).color : null;
      const col = trc === 'rainbow' ? new THREE.Color().setHSL(Math.round(((S.t * 0.6) % 1) * 12) / 12, 1, 0.6).getHex() : trc || tierColor(tier);
      if (!a.aura) {
        a.aura = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.82, 40), new THREE.MeshBasicMaterial({ map: ringTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
        a.aura.rotation.x = -Math.PI / 2; a.aura.position.y = 0.05; a.v.root.add(a.aura);
      }
      a.aura.visible = tier >= 2 && v.root.visible;
      if (a.aura.visible) {
        a.aura.material.color.setHex(col);
        a.aura.material.opacity = Math.min(1, a.auraT) * (0.7 + Math.sin(S.t * 14) * 0.3);
        a.aura.scale.setScalar(1 + tier * 0.12 + Math.sin(S.t * 9) * 0.06);
        a.aura.rotation.z += dt * (2 + tier);
      }
      if (v.root.visible && a.alive && a.boostT > 0) {
        a.trailT = (a.trailT || 0) - dt;
        if (a.trailT <= 0) {
          a.trailT = Math.max(0.018, 0.06 - tier * 0.008);
          const n = tier >= 3 ? 2 : 1;
          for (let i = 0; i < n; i++) trailDot(a.x + rnd(-0.2, 0.2), rnd(0.2, tier >= 3 ? 1.3 : 0.7), a.z + rnd(-0.2, 0.2), tier >= 2 || trc ? col : 0xb9a6ff, rnd(0.25, 0.35) + tier * 0.07);
        }
        if (tier >= 2) { a.ghostT = (a.ghostT || 0) - dt; if (a.ghostT <= 0 && Math.hypot(a.vx, a.vz) > 1) { a.ghostT = Math.max(0.07, 0.11 - tier * 0.01); afterimage(a, col); } }
      }
      a.glow = tier >= 2 ? col : 0;
    }
    if (a.hitT > 0) { a.hitT -= dt; v.bodyMat.emissive.setHex(0xff2030); }
    else if (a.glow) { v.bodyMat.emissive.setHex(a.glow); v.bodyMat.emissive.multiplyScalar(0.28 + 0.12 * Math.sin(S.t * 12)); }
    else v.bodyMat.emissive.setHex(v.baseEm);

    // visibility rules
    let visible = true;
    if (dark && a.kind === 'a' && a !== me) visible = me && me.alive ? me.sees(a.x, a.z) || Math.hypot(a.x - me.x, a.z - me.z) < 0.7 : true;
    v.root.visible = visible;
    a.visibleToMe = visible;
    if (a.tag) a.tag.visible = a.alive && (!dark || a.kind === 'g');
    if (a.ring && a !== me) a.ring.visible = dark && a.kind === 'g' && a.alive;
    if (a.ring && a === me) a.ring.visible = a.alive;

    if (a.kind === 'g') {
      const showCone = a.alive && S.phase !== 'count' && (dark ? a === me : true);
      a.cone.mesh.visible = showCone;
      if (showCone) {
        const [h, r] = a.coneParams();
        a.cone.update(a.x + Math.cos(a.a) * 0.15, a.z + Math.sin(a.a) * 0.15, a.a, h, r);
        const col = a.st === 2 ? 0xff3048 : a.st === 1 ? 0xffa040 : 0xfff0c0;
        a.cone.mat.uniforms.uColor.value.setHex(col);
        a.cone.mat.uniforms.uOpacity.value = dark ? 0.16 : a.st ? 0.5 : 0.38;
      }
      if (a.laser) {
        const show = a.alive && S.phase !== 'count' && (dark ? a === me : true);
        a.laser.visible = show;
        if (show) {
          const [, r] = a.coneParams();
          const cx = Math.cos(a.a), cz = Math.sin(a.a), sx = a.x + cx * 0.75, sz = a.z + cz * 0.75;
          const L = Math.max(0.05, grid.raycast(sx, sz, cx, cz, r + 1.5));
          a.laser.scale.x = L;
          a.laser.position.set(sx + (cx * L) / 2, 0.9, sz + (cz * L) / 2);
          a.laser.rotation.set(-Math.PI / 2, -a.a, 0);
        }
      }
      a.badge.visible = a.alive && a.st > 0 && !dark;
      if (a.badge.visible) a.badge.material.map = a.badge.userData.tex[a.st];
    }
  }
  // the guard's own flashlight
  if (dark && me && me.kind === 'g' && me.alive) {
    const [h, r] = me.coneParams();
    const cx = Math.cos(me.a), cz = Math.sin(me.a);
    spot.position.set(me.x + cx * 0.7, 1.05, me.z + cz * 0.7);
    spot.target.position.set(me.x + cx * r, 0, me.z + cz * r);
    spot.angle = h; spot.distance = r * 1.25;
    spot.intensity = lerp(spot.intensity, me.st === 2 ? 34 : 26, damp(6, dt));
    spot.color.setHex(me.st === 2 ? 0xffc2b0 : me.st === 1 ? 0xffd9a0 : 0xffe9c2);
    glow.position.set(me.x, 1.6, me.z);
  }
  if (dark && me && !me.alive && S.t - S.deadAt > 1.4) setView('lit');
  // path preview
  if (me && me.alive && me.path && S.phase === 'play') {
    const pts = [[me.x, me.z], ...me.path.slice(me.pathI)];
    let n = 0;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2), s = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
    let next = 0.4, cum = 0;
    for (let i = 0; i < pts.length - 1 && n < 120; i++) {
      const [x1, z1] = pts[i], [x2, z2] = pts[i + 1];
      const d = Math.hypot(x2 - x1, z2 - z1);
      while (next < cum + d && n < 120) { const t = (next - cum) / d; p.set(x1 + (x2 - x1) * t, 0.04, z1 + (z2 - z1) * t); m4.compose(p, q, s); pathDots.setMatrixAt(n++, m4); next += 0.38; }
      cum += d;
    }
    pathDots.count = n;
    pathDots.instanceMatrix.needsUpdate = true;
    pathDots.material.color.setHex(me.kind === 'a' ? 0xff6b86 : 0x8fc4ff);
  } else pathDots.count = 0;
}

// guards hear the assassin's steps only up close; the assassin hears guards
const STALK_R = 6.5;
function footstep(a, sp) {
  const l = listener(), d = Math.hypot(a.x - l.x, a.z - l.z);
  const guardHearing = S.role === 'g' && S.me && S.me.alive && a.kind === 'a';
  if (guardHearing && d < STALK_R) {
    const k = 1 - d / STALK_R;
    if (Sfx.ctx) Sfx.playAt('stalk', (0.35 + k * 1.1) * (sp > 3.5 ? 1.2 : 1), a.x, a.z);
    return;
  }
  if (!Sfx.ctx) return;
  let v = 0;
  if (a === S.me) v = a.kind === 'a' ? 0.22 : 0.18;
  else if (a.kind === 'a') v = 0.3 * volAt(a.x, a.z);
  else v = clamp(1 - d / 9, 0, 1) * 0.7;
  if (v > 0.04) { if (a === S.me) Sfx.play('step', v); else Sfx.playAt('step', v, a.x, a.z); }
}
const stepGeo = new THREE.RingGeometry(0.1, 0.16, 20);
function stepRipple(x, z, k) {
  const mat = new THREE.MeshBasicMaterial({ color: 0xdde6ff, transparent: true, opacity: 0.25 + 0.55 * k, depthWrite: false, blending: THREE.AdditiveBlending });
  const m = new THREE.Mesh(stepGeo, mat);
  m.rotation.x = -Math.PI / 2; m.position.set(x, 0.05, z);
  scene.add(m);
  fx.ripples.push({ m, t: 0, k });
}
let heartT = 0;
function musicTick(dt) {
  if (!Music.started) return;
  let lvl = 0;
  const me = S.me;
  if (S.phase === 'play' || S.phase === 'count') {
    const gs = guards().filter((g) => g.alive);
    if (S.role === 'g' && me && me.alive) lvl = me.st === 2 || S.t - (S.lastDownT || -99) < 4 ? 2 : me.st === 1 ? 1 : 0;
    else lvl = gs.some((g) => g.st === 2) ? 2 : gs.some((g) => g.st === 1) || (me && me.kind === 'a' && me.hp < 40) ? 1 : 0;
  }
  Music.setLevel(lvl);
  // how close is an assassin this guard can't see?
  let near = 0;
  const A = S.assassin;
  if (S.role === 'g' && me && me.alive && A && A.alive && !A.visibleToMe && S.phase === 'play') near = clamp(1 - Math.hypot(A.x - me.x, A.z - me.z) / 7, 0, 1);
  Music.near = lerp(Music.near || 0, near, damp(3, dt));
  const t = Sfx.ctx.currentTime;
  const inMatch = (S.phase === 'play' || S.phase === 'count') && S.mode !== 'menu';
  Music.dread.gain.setTargetAtTime(inMatch && (Music.on() || Sfx.sfxOn()) ? Music.near * 0.55 : 0, t, 0.1);
  Music.bus.gain.setTargetAtTime(inMatch && Music.on() ? 0.42 * (1 - Music.near * 0.7) : 0, t, inMatch ? 0.15 : 0.05);
  if (me && me.kind === 'a' && me.alive && S.phase === 'play' && me.hp < 35) {
    heartT -= dt;
    if (heartT <= 0) { heartT = me.hp < 20 ? 0.55 : 0.8; Sfx.play('heart', 0.9); }
  }
}


// pause all sound when the game is in the background or closed, resume when it comes back
document.addEventListener('visibilitychange', () => {
  const c = Sfx.ctx; if (!c) return;
  if (document.hidden) { if (c.state === 'running') c.suspend().catch(() => {}); }
  else if (c.state === 'suspended') c.resume().catch(() => {});
});
addEventListener('pagehide', () => { try { if (Sfx.ctx) Sfx.ctx.suspend(); } catch (e) {} });
// ================================================================ camera
const cam = { x: 0, z: 0, snap: true, ext: null, extKey: '' };
function camHeight() {
  const asp = camera.aspect;
  return clamp(Math.max(17, 9.6 / (0.8 * Math.min(asp, 1.2))), 17, 27);
}
// ground extents of the view around the look-at point, for a camera at height h
function viewExtents(h) {
  const key = h.toFixed(2) + ':' + camera.aspect.toFixed(3) + ':' + camera.fov.toFixed(1);
  if (cam.extKey === key) return cam.ext;
  const c = camera.clone();
  c.position.set(0, h, h * 0.5); c.lookAt(0, 0, 0); c.updateMatrixWorld();
  const hit = (x, y) => { const r = new THREE.Raycaster(); r.setFromCamera(new THREE.Vector2(x, y), c); const p = new THREE.Vector3(); r.ray.intersectPlane(plane, p); return p; };
  cam.ext = { far: hit(0, 1).z, near: hit(0, -1).z, half: Math.abs(hit(1, 0).x) };
  cam.extKey = key;
  return cam.ext;
}
function focusActor() {
  if (S.me && S.me.alive) return S.me;
  if (S.me && !S.me.alive && S.t - S.deadAt < 1.4) return S.me;
  if (S.assassin && (S.assassin.alive || S.role === 's' || S.role === 'g')) return S.assassin;
  return S.me || [...S.actors.values()][0];
}
function updateCamera(dt) {
  const h = camHeight();
  let tx = 0, tz = 0;
  if (S.phase === 'attract' || !grid) {
    const t = S.t * 0.06;
    tx = Math.sin(t) * 4; tz = Math.cos(t * 0.7) * 6;
  } else {
    const f = focusActor();
    if (f) {
      tx = f.x; tz = f.z;
      if (f === S.me && f.kind === 'g') { tx += Math.cos(f.a) * 2.2; tz += Math.sin(f.a) * 2.2; }
      else { tx += (f.vx || 0) * 0.25; tz += (f.vz || 0) * 0.25; }
    }
  }
  if (grid && S.phase !== 'attract') {
    const e = viewExtents(h), mx = grid.W / 2 + 0.6, mz = grid.H / 2 + 0.6;
    tx = e.half < mx ? clamp(tx, -mx + e.half, mx - e.half) : 0;
    const lo = -mz - e.far - 2.2, hi = mz - e.near + 1.8;
    tz = lo < hi ? clamp(tz, lo, hi) : (lo + hi) / 2;
  }
  S.fovPunch = Math.max(0, (S.fovPunch || 0) - dt * 14);
  const fov = 40 - S.fovPunch;
  if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
  const k = cam.snap ? 1 : damp(5, dt);
  cam.snap = false;
  cam.x = lerp(cam.x, tx, k); cam.z = lerp(cam.z, tz, k);
  S.shake = Math.max(0, S.shake - dt);
  const sh = S.shake * S.shake * 3;
  camera.position.set(cam.x + rnd(-sh, sh), h, cam.z + h * 0.5 + rnd(-sh, sh));
  camera.lookAt(cam.x, 0, cam.z);
  if (S.view === 'lit') { scene.fog.near = h * 1.6; scene.fog.far = h * 3.2; }
  else { scene.fog.near = h * 1.4; scene.fog.far = h * 2.6; }
}

// ================================================================ HUD
function showHud(on) { $('hud').hidden = !on; }
function showScreen(id) { for (const s of ['menu', 'room', 'result', 'help', 'feedback', 'support', 'news', 'friends', 'shop', 'profile']) $(s).hidden = s !== id; }
// The Claude app's viewer takes vertical swipes for itself, so menus scroll
// themselves: touch-action is off and a drag moves scrollTop, with momentum.
function dragScroll(el) {
  let id = null, y0 = 0, s0 = 0, last = 0, lastT = 0, v = 0, raf = 0, moved = false;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    id = e.pointerId; y0 = last = e.clientY; s0 = el.scrollTop; v = 0; lastT = now(); moved = false;
    cancelAnimationFrame(raf);
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const dy = e.clientY - y0;
    if (!moved && Math.abs(dy) > 8) moved = true;
    if (!moved) return;
    el.scrollTop = s0 - dy;
    const t = now();
    v = lerp(v, (e.clientY - last) / Math.max(1, t - lastT), 0.6);
    last = e.clientY; lastT = t;
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    if (!moved) return;
    let vel = -v * 16;
    const step = () => { el.scrollTop += vel; vel *= 0.94; if (Math.abs(vel) > 0.4) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  // a drag is not a tap on whatever it started over
  el.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
}
for (const id of ['menu', 'room', 'result', 'help', 'feedback', 'support', 'news', 'friends', 'shop', 'profile']) dragScroll($(id));
let helpFrom = 'menu';
$('helpBtn').onclick = () => { helpFrom = 'menu'; showScreen('help'); $('help').scrollTop = 0; };
$('helpClose').onclick = $('helpClose2').onclick = () => showScreen(helpFrom);
// ---- Creator settings: fill these in to switch the features on ----
// feedbackKey: Web3Forms access key (free, from web3forms.com); feedback arrives by email.
// supportUrl: a tip page such as https://ko-fi.com/yourname. supportQr: an image path such as icons/duitnow.png
const CREATOR = { feedbackKey: 'dd901b0a-e055-4fab-b06c-90870cdf2006', supportUrl: '', supportQr: 'icons/tip-qr.jpg' };
// Google Play does not allow outside payment links in the app, so hide tipping there.
const inPlayApp = (() => { try { if (document.referrer.startsWith('android-app://')) sessionStorage.setItem('twa', '1'); return sessionStorage.getItem('twa') === '1'; } catch { return false; } })();
if (inPlayApp) $('supBtn').hidden = true;
$('supBtn').onclick = () => {
  const okUrl = /^https:\/\//.test(CREATOR.supportUrl);
  $('supLink').hidden = !okUrl; if (okUrl) $('supLink').href = CREATOR.supportUrl;
  $('supQrWrap').hidden = !CREATOR.supportQr; if (CREATOR.supportQr) $('supQr').src = CREATOR.supportQr;
  $('supNone').hidden = okUrl || !!CREATOR.supportQr;
  showScreen('support'); $('support').scrollTop = 0;
};
$('supClose').onclick = () => showScreen('menu');
// ---- What's new: add an entry at the top for every update; it pops up once for returning players ----
const CHANGELOG = [
  { v: '1.5', date: '20 Dec 2026', items: [
    'Coins! Earn them from kills, damage, survival and wins. Online matches pay 1.5×.',
    'Shop: assassin skins, guard skins, kill effects (Ice Shatter, Inferno, Jackpot, Lightning…) and trails. Looks only, no pay-to-win.',
    'Match report after every game: kills, damage, accuracy, time alive and an MVP.',
    'Profile with your win rate as assassin and guard, K/D, best streak and more.',
    'Accounts are coming soon, so you can keep your coins and skins on any device.',
  ] },
  { v: '1.4.2', date: '20 Dec 2026', items: [
    'Removed the background hiss: smoother music, no more static.',
    'Music stops when you exit a match, and all sound pauses when you leave the app.',
  ] },
  { v: '1.4.1', date: '20 Dec 2026', items: [
    'Fixed the freeze and sound crackle during double and triple kills.',
  ] },
  { v: '1.4', date: '20 Dec 2026', items: [
    'More guards: rooms allow up to 11 AI guards, Quick Play fills up to 10, and higher solo levels bring up to 14.',
    'Friends: tap Add friend after an online match, see when friends are online, and invite or join them.',
    'Cleaner sound: softer gunshots and screams, no more harsh crackle on phone speakers.',
    'Terms and conditions, a one-time agreement before playing online, and a filter for rude names and chat.',
  ] },
  { v: '1.3', date: '20 Dec 2026', items: [
    'New app icon.',
    'Feedback button: send ideas and bug reports straight to the creator.',
    'Support creator button: tip with Touch \u2019n Go or any Malaysian banking app.',
    'Online matches keep going when the host leaves: another player takes over.',
    'Lost connection? The game reconnects by itself.',
    'This What\u2019s new page, shown after every update.',
  ] },
  { v: '1.2', date: '20 Dec 2026', items: [
    'Quick Play: pick Assassin, Guard or Any and get matched. AI fills empty spots.',
    'Guard limit per map and balanced weapons (no team full of shield + shotgun).',
    'Install Blindside as an app from your browser.',
  ] },
];
function renderNews() {
  const box = $('newsList'); box.textContent = '';
  CHANGELOG.forEach((e, i) => {
    const card = document.createElement('div'); card.className = 'card nv' + (i ? ' old' : '');
    const h = document.createElement('h3'); h.textContent = 'Version ' + e.v + (i ? '' : ' \u2014 latest');
    const d = document.createElement('div'); d.className = 'dt'; d.textContent = e.date;
    const ul = document.createElement('ul');
    for (const it of e.items) { const li = document.createElement('li'); li.textContent = it; ul.appendChild(li); }
    card.append(h, d, ul); box.appendChild(card);
  });
}
function openNews() { renderNews(); showScreen('news'); $('news').scrollTop = 0; try { localStorage.setItem('blindside:seenV', CHANGELOG[0].v); } catch {} }
$('newsVer').textContent = 'v' + CHANGELOG[0].v;
$('newsBtn').onclick = openNews;
$('newsClose').onclick = $('newsOk').onclick = () => showScreen('menu');
(() => {
  let seen = null, returning = false;
  try {
    seen = localStorage.getItem('blindside:seenV');
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('blindside:') && k !== 'blindside:seenV') returning = true; }
    if (!seen && !returning) localStorage.setItem('blindside:seenV', CHANGELOG[0].v); // brand-new player: nothing to announce
  } catch { return; }
  if (returning && seen !== CHANGELOG[0].v) setTimeout(() => { if (!$('menu').hidden) openNews(); }, 600);
})();

let fbKind = 'Idea', fbOpened = 0;
for (const b of $('fbKind').querySelectorAll('button')) b.onclick = () => {
  fbKind = b.dataset.k; for (const o of $('fbKind').querySelectorAll('button')) o.classList.toggle('on', o === b);
};
$('fbMsg').oninput = () => { $('fbCount').textContent = $('fbMsg').value.length + ' / 1000'; };
$('fbBtn').onclick = () => { fbOpened = now(); $('fbStatus').textContent = ''; showScreen('feedback'); $('feedback').scrollTop = 0; };
$('fbClose').onclick = () => showScreen('menu');
// Spam checks before anything is sent. Web3Forms filters spam on its side too.
function spamReason(msg) {
  const t = msg.trim();
  if (t.length < 10) return 'Please write a bit more (at least 10 characters).';
  if ((t.match(/https?:\/\/|www\./gi) || []).length > 1) return 'Please leave out links.';
  if (/(.)\1{9,}/.test(t)) return 'That looks like spam.';
  if (/\b(viagra|casino|crypto|bitcoin|loan|porn|xxx|seo|backlink|forex)\b/i.test(t)) return 'That looks like spam.';
  const letters = t.replace(/[^\p{L}]/gu, '');
  if (letters.length < 5) return 'Please write a few words.';
  return '';
}
$('fbSend').onclick = async () => {
  const st = $('fbStatus'), msg = $('fbMsg').value, contact = $('fbContact').value.trim().slice(0, 80);
  if ($('fbTrap').value) { st.textContent = 'Thanks!'; return; } // a bot filled the hidden field
  if (now() - fbOpened < 4000) { st.textContent = 'Please take a moment to write your message.'; return; }
  const why = spamReason(msg); if (why) { st.textContent = why; return; }
  const day = new Date().toISOString().slice(0, 10);
  let log; try { log = JSON.parse(localStorage.getItem('blindside:fb') || '{}'); } catch { log = {}; }
  if (log.day !== day) log = { day, n: 0, last: 0 };
  if (Date.now() - log.last < 60000) { st.textContent = 'Please wait a minute before sending again.'; return; }
  if (log.n >= 5) { st.textContent = 'That is the limit for today. Thank you for all the feedback!'; return; }
  if (!CREATOR.feedbackKey) { st.textContent = 'Feedback is not set up yet. Check back soon!'; return; }
  st.textContent = 'Sending…'; $('fbSend').disabled = true;
  try {
    const r = await fetch('https://api.web3forms.com/submit', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ access_key: CREATOR.feedbackKey, subject: 'Blindside feedback: ' + fbKind, from_name: 'Blindside player',
        kind: fbKind, message: msg.trim().slice(0, 1000), contact: contact || '(none)', botcheck: '' }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error();
    log.n++; log.last = Date.now(); try { localStorage.setItem('blindside:fb', JSON.stringify(log)); } catch {}
    $('fbMsg').value = ''; $('fbContact').value = ''; $('fbMsg').oninput();
    st.textContent = 'Sent. Thank you!';
  } catch { st.textContent = 'Could not send. Check your connection and try again.'; }
  $('fbSend').disabled = false;
};

function feed(text, cls = '') {
  const el = document.createElement('div');
  el.className = 'msg ' + cls;
  el.textContent = text;
  const f = $('feed');
  f.appendChild(el);
  while (f.children.length > 5) f.firstChild.remove();
  setTimeout(() => { el.style.transition = 'opacity .5s'; el.style.opacity = 0; setTimeout(() => el.remove(), 500); }, 5000);
}
function flashVignette(v) { const el = $('vignette'); el.style.opacity = v; clearTimeout(flashVignette.t); flashVignette.t = setTimeout(() => (el.style.opacity = 0), 160); }

let hudKey = '';
function updateHud() {
  if ($('hud').hidden) return;
  const me = S.me;
  const rc = $('roleChip');
  const roleTxt = S.role === 'a' ? 'ASSASSIN' : S.role === 'g' ? (me && me.alive ? 'GUARD' : 'GUARD · DOWN') : 'SPECTATING';
  const timerTxt = S.mode === 'mp' || S.soloRole === 'g' ? fmtTime(S.timeLeft) : `Level ${S.level}`;
  const gl = guards();
  const leftKey = gl.map((g) => (g.alive ? 1 : 0)).join('');
  const showHp = S.role === 'a' && me;
  const showComms = S.mode === 'mp' && S.role === 'g' && me && me.alive && S.phase !== 'over';
  const key = [roleTxt, timerTxt, leftKey, showHp, showComms, S.pingMode].join('|');
  if (key !== hudKey) {
    hudKey = key;
    rc.textContent = roleTxt; rc.className = 'chip ' + (S.role === 'a' ? 'a' : 'g');
    $('timer').textContent = timerTxt;
    const left = $('left'); left.textContent = '';
    for (const g of gl.slice(0, 12)) { const d = document.createElement('i'); d.className = 'gi' + (g.alive ? '' : ' dead'); left.appendChild(d); }
    $('hpWrap').hidden = !showHp;
    $('comms').hidden = !showComms;
    if (!showComms) $('chatRow').hidden = true;
    $('pingBtn').classList.toggle('on', S.pingMode);
  }
  if (showHp) { $('hpBar').style.width = clamp((me.hp / (me.maxHp || CFG.hp)) * 100, 0, 100) + '%'; $('hpBar').classList.toggle('regen', !!me.regen); }
  // ping edge arrows
  const w = innerWidth, h = innerHeight, v = new THREE.Vector3();
  for (const p of fx.pings) {
    v.set(p.x, 0.5, p.z).project(camera);
    const sx = (v.x * 0.5 + 0.5) * w, sy = (-v.y * 0.5 + 0.5) * h;
    const inside = sx > 20 && sx < w - 20 && sy > 70 && sy < h - 90 && v.z < 1;
    if (inside) { p.el.style.display = 'none'; continue; }
    const cx = w / 2, cy = h / 2, dx = sx - cx, dy = sy - cy;
    const k = Math.min((w / 2 - 26) / Math.abs(dx || 1e-3), (h / 2 - 90) / Math.abs(dy || 1e-3));
    p.el.style.display = 'grid';
    p.el.style.left = cx + dx * k + 'px';
    p.el.style.top = cy + dy * k + 'px';
  }
}

function showResult() {
  const r = S.res;
  if (!r) return;
  if (S.mode === 'mp' && R.quick) { clearTimeout(showResult.t); showResult.t = setTimeout(() => { if (!$('result').hidden && R.room) backToRoom(); }, 15000); }
  let title;
  if (!r.w) title = 'MATCH ENDED';
  else if (S.role === 's') title = r.w === 'a' ? 'ASSASSIN WINS' : 'GUARDS WIN';
  else title = (S.role === r.w) ? 'YOU WIN' : 'YOU LOSE';
  $('resTitle').textContent = title;
  $('resTitle').style.color = title === 'YOU WIN' ? 'var(--amber)' : title === 'YOU LOSE' ? 'var(--red)' : '#fff';
  $('resWhy').textContent = r.why;
  $('stK').textContent = S.role === 'a' ? S.stats.kills : [...S.kills].length;
  $('stT').textContent = fmtTime(Math.max(0, (S.stats.end || S.t) - S.stats.start));
  $('stK').nextElementSibling.textContent = S.role === 'a' ? 'Your kills' : 'Guards lost';
  if (S.mode === 'solo') {
    const win = r.w === S.soloRole;
    const start = S.soloRole === 'g' ? startSoloGuard : startSolo;
    if (win) saveLevel(S.soloRole, S.level + 1);
    $('resMain').textContent = win ? `Next level (${S.level + 1})` : 'Try again';
    $('resMain').onclick = () => start(win ? S.level + 1 : S.level);
    $('resAlt').textContent = 'Menu';
    $('resAlt').onclick = toMenu;
  } else {
    $('resMain').textContent = 'Back to room';
    $('resMain').onclick = backToRoom;
    $('resAlt').textContent = 'Leave room';
    $('resAlt').onclick = leaveRoom;
  }
  showHud(false);
  renderAward(); renderReport();
  renderResultFriends();
  showScreen('result');
}


// ================================================================ friends
// Each browser keeps a random player id. Friends are saved on this device.
// In the lobby every player shares { fu: id, fn: name, fr: room code, fq: quick }
// so friends can see each other online and join; invites only come from friends.
const MY_UID = (() => {
  let u = null; try { u = localStorage.getItem('blindside:uid'); } catch {}
  if (!u || !/^[a-z0-9]{10}$/.test(u)) { u = rid(10).toLowerCase().replace(/[^a-z0-9]/g, '0').padEnd(10, '0').slice(0, 10); try { localStorage.setItem('blindside:uid', u); } catch {} }
  return u;
})();
const validUid = (u) => typeof u === 'string' && /^[a-z0-9]{10}$/.test(u);
function loadFriends() { try { const a = JSON.parse(localStorage.getItem('blindside:friends') || '[]'); return Array.isArray(a) ? a.filter((f) => f && validUid(f.u)).slice(0, 50) : []; } catch { return []; } }
function saveFriends(a) { try { localStorage.setItem('blindside:friends', JSON.stringify(a.slice(0, 50))); } catch {} }
const isFriend = (u) => loadFriends().some((f) => f.u === u);
function addFriend(u, n) { if (!validUid(u) || u === MY_UID || isFriend(u)) return; const a = loadFriends(); a.unshift({ u, n: sanitizeName(n) }); saveFriends(a); }
function removeFriend(u) { saveFriends(loadFriends().filter((f) => f.u !== u)); }
let invOut = null; // { to, rm, q, t }
let lastAd = '';
function friendAd() {
  if (!R.api) return;
  const ad = { fu: MY_UID, fn: myName(), fr: R.code || null, fq: R.code && R.quick ? 1 : null,
    inv: invOut && Date.now() - invOut.t < 120000 && invOut.rm === R.code ? invOut : null };
  const k = JSON.stringify(ad); if (k === lastAd) return; lastAd = k;
  try { R.api.presence(ad); } catch {}
}
function lobbyByUid() {
  const m = new Map();
  try { for (const p of R.api ? R.api.peers() : []) { const pr = p.presence; if (pr && validUid(pr.fu)) m.set(pr.fu, pr); } } catch {}
  return m;
}
function joinFriendRoom(code, quick) {
  if (!/^[A-Z0-9]{4}$/.test(String(code))) return;
  if (S.mode === 'mp' && S.phase !== 'over') return;
  $('invBar').hidden = true;
  if (R.room) { if (R.code === code) { showScreen('room'); return; } leaveRoom(); }
  enterRoom(code, quick === 1);
}
async function inviteFriend(u) {
  if (!R.api) return;
  if (!R.room) await enterRoom(newCode());
  if (!R.room) return;
  invOut = { to: u, rm: R.code, q: R.quick ? 1 : 0, t: Date.now() };
  friendAd();
  renderFriends();
}
function frRow(name, status, on, buttons) {
  const row = document.createElement('div'); row.className = 'fr';
  const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = name;
  if (status) { const st = document.createElement('span'); st.className = 'st' + (on ? ' on' : ''); st.textContent = status; nm.appendChild(st); }
  row.appendChild(nm);
  for (const [label, cls, fn] of buttons) { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.onclick = fn; row.appendChild(b); }
  return row;
}
function renderFriends() {
  const box = $('frList'); box.textContent = '';
  const fr = loadFriends(), live = lobbyByUid();
  $('frEmpty').hidden = fr.length > 0;
  fr.sort((a, b) => (live.has(b.u) ? 1 : 0) - (live.has(a.u) ? 1 : 0));
  for (const f of fr) {
    const p = live.get(f.u);
    if (p && p.fn && sanitizeName(p.fn) !== f.n) { f.n = sanitizeName(p.fn); saveFriends(fr); }
    const inRoom = p && /^[A-Z0-9]{4}$/.test(String(p.fr));
    const status = !p ? 'Offline' : inRoom ? (p.fr === R.code ? 'In your room' : 'In a room') : 'Online';
    const btns = [];
    if (inRoom && p.fr !== R.code) btns.push(['Join', 'primary', () => joinFriendRoom(p.fr, p.fq)]);
    if (p && (!inRoom || p.fr !== R.code)) {
      const sent = invOut && invOut.to === f.u && Date.now() - invOut.t < 120000 && invOut.rm === R.code;
      btns.push([sent ? 'Invited' : 'Invite', 'blue', () => inviteFriend(f.u)]);
    }
    btns.push(['Remove', 'ghost', () => { removeFriend(f.u); renderFriends(); }]);
    box.appendChild(frRow(f.n, status, !!p, btns));
  }
}
let frFrom = 'menu';
function openFriends(from) { frFrom = from; renderFriends(); showScreen('friends'); $('friends').scrollTop = 0; }
$('frBtn').onclick = () => openFriends('menu');
$('roomInvBtn').onclick = () => openFriends('room');
$('frClose').onclick = () => { if (frFrom === 'room' && R.room) showScreen('room'); else toMenu(); };
function renderResultFriends() {
  const box = $('resFrList'); box.textContent = '';
  let others = [];
  if (S.mode === 'mp' && R.room) { try { others = R.room.peers().filter((p) => p.presence && validUid(p.presence.u) && p.presence.u !== MY_UID); } catch {} }
  $('resFr').hidden = !others.length;
  for (const p of others.slice(0, 12)) {
    const u = p.presence.u, n = sanitizeName(p.presence.n);
    const btns = isFriend(u) ? [['Friends ✓', 'ghost', () => {}]] : [['Add friend', 'primary', () => { addFriend(u, n); renderResultFriends(); }]];
    box.appendChild(frRow(n, '', false, btns));
  }
}
const seenInv = new Set();
function checkInvites() {
  if (!R.api || !$('invBar').hidden) return;
  for (const [u, pr] of lobbyByUid()) {
    const iv = pr.inv;
    if (!iv || iv.to !== MY_UID || !isFriend(u) || !/^[A-Z0-9]{4}$/.test(String(iv.rm)) || iv.rm === R.code) continue;
    const key = u + iv.rm + iv.t; if (seenInv.has(key)) continue;
    if (S.mode === 'mp' && S.phase !== 'over') return; // wait until the match ends
    seenInv.add(key);
    $('invTxt').textContent = `${sanitizeName(pr.fn)} invited you to play`;
    $('invJoin').onclick = () => joinFriendRoom(iv.rm, iv.q);
    $('invNo').onclick = () => { $('invBar').hidden = true; };
    $('invBar').hidden = false;
    clearTimeout(checkInvites.t); checkInvites.t = setTimeout(() => { $('invBar').hidden = true; }, 30000);
    Sfx.play('ping', 0.6);
    return;
  }
}
setInterval(() => { checkInvites(); friendAd(); if (!$('friends').hidden) renderFriends(); }, 3000);

function hushAudio() { // cut music and dread at once (musicTick keeps them off outside a match)
  if (!Music.started || !Sfx.ctx) return;
  const t = Sfx.ctx.currentTime;
  for (const g of [Music.bus.gain, Music.dread.gain]) { g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + 0.08); }
  Music.near = 0;
}

// ================================================================ coins, stats, shop, match report
function awardMatch(res) {
  const me = S.me, key = S.matchId || 'solo' + S.t;
  S.award = null;
  if (!me || (S.role !== 'a' && S.role !== 'g') || S.awardKey === key) return;
  S.awardKey = key;
  const won = res && res.w === S.role, online = S.mode === 'mp', r = me.rep || {};
  const dur = Math.max(0, (S.stats.end || S.t) - (S.stats.start || 0));
  const lines = [];
  if (res && res.w) lines.push(['Match played', 10]);
  if (S.role === 'a') {
    if (r.k) lines.push([`${r.k} kill${r.k > 1 ? 's' : ''}`, r.k * 15]);
    if ((r.best || 0) >= 2) lines.push([`Best streak x${r.best}`, (r.best - 1) * 10]);
  } else {
    if (r.dmg) lines.push([`${r.dmg} damage`, Math.floor(r.dmg / 10)]);
    if (r.finisher) lines.push(['Final shot', 30]);
    if (me.alive && res && res.w) lines.push(['Survived', 10]);
  }
  if (won) lines.push(['Victory', 40]);
  let total = lines.reduce((a, l) => a + l[1], 0);
  if (online && total) { const extra = Math.round(total * 0.5); lines.push(['Online bonus ×1.5', extra]); total += extra; }
  total = Math.min(400, total);
  const st = PROFILE.stats;
  st.matches++; if (won) st.wins++;
  st[S.role].p++; if (won) st[S.role].w++;
  st.kills += r.k || 0; if (!me.alive) st.deaths++;
  st.dmg += r.dmg || 0; st.best = Math.max(st.best, r.best || 0); st.time += Math.round(dur); if (online) st.online++;
  PROFILE.coins += total;
  saveProfile();
  S.award = { lines, total, balance: PROFILE.coins };
}
function renderAward() {
  const a = S.award; $('coinBox').hidden = !a;
  if (!a) return;
  $('coinTot').textContent = a.total; $('coinBal').textContent = a.balance.toLocaleString();
  const box = $('coinLines'); box.textContent = '';
  for (const [t, v] of a.lines) { const d = document.createElement('div'); const l = document.createElement('span'); l.textContent = t; const r = document.createElement('span'); r.textContent = '+' + v; d.append(l, r); box.appendChild(d); }
}
const fmtSec = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function renderReport() {
  const box = $('repTable'); box.textContent = '';
  const acts = [...S.actors.values()].filter((a) => a.rep);
  $('repBox').hidden = !acts.length || S.mode === 'menu';
  if (!acts.length) return;
  const end = S.stats.end || S.t, start = S.stats.start || 0;
  const score = (a) => a.rep.k * 100 + a.rep.dmg + (a.alive ? 60 : 0) + (a.rep.finisher ? 150 : 0);
  const winSide = S.res && S.res.w;
  const pool = acts.filter((a) => !winSide || a.kind === winSide);
  const mvp = pool.length ? pool.reduce((b, a) => (score(a) > score(b) ? a : b)) : null;
  acts.sort((a, b) => (a.kind === b.kind ? (b.human - a.human) || score(b) - score(a) : a.kind === 'a' ? -1 : 1));
  const cell = (t, cls) => { const d = document.createElement('div'); d.className = cls || ''; d.textContent = t; box.appendChild(d); return d; };
  for (const h of ['Player', 'K', 'DMG', 'ACC', 'ALIVE']) cell(h, 'h' + (h === 'Player' ? '' : ' r'));
  for (const a of acts.slice(0, 16)) {
    const dead = !a.alive, cls = (a === S.me ? ' me' : '') + (dead ? ' dead' : '');
    const n = cell('', 'n' + cls);
    const dot = document.createElement('i'); dot.style.background = a.kind === 'a' ? 'var(--red)' : a.isBot ? '#7f8c5a' : 'var(--blue)';
    const nm = document.createElement('span'); nm.textContent = (a === S.me ? 'You' : a.name || (a.kind === 'a' ? 'Assassin' : 'Guard'));
    n.append(dot, nm);
    if (a === mvp) { const m = document.createElement('span'); m.className = 'mvp'; m.textContent = 'MVP'; n.appendChild(m); }
    cell(a.rep.k, 'r' + cls); cell(a.rep.dmg, 'r' + cls);
    cell(a.kind === 'g' && a.rep.shots ? Math.round((a.rep.hits / a.rep.shots) * 100) + '%' : '—', 'r' + cls);
    cell(dead && a.rep.diedAt != null ? fmtSec(Math.max(0, a.rep.diedAt - start)) : '✓', 'r' + cls);
  }
}
function refreshCoins() { $('coinN').textContent = PROFILE.coins.toLocaleString(); $('shopCoins').textContent = PROFILE.coins.toLocaleString(); }
profileListeners.push(refreshCoins);
refreshCoins();
// shop
let shopTab = 'sk';
const hex = (c) => '#' + new THREE.Color(c).getHexString();
function swatch(slot, it) {
  const d = document.createElement('div'); d.className = 'sw';
  if (slot === 'sk') { d.style.background = `radial-gradient(circle at 35% 30%, ${hex(it.body)}, ${hex(new THREE.Color(it.body).multiplyScalar(0.55))})`; if (it.ghost) d.style.opacity = 0.7; const b = document.createElement('i'); b.style.background = hex(it.accent); d.appendChild(b); }
  else if (slot === 'gk') { const c = it.body || 0x4da3ff; d.style.background = `radial-gradient(circle at 35% 30%, ${hex(c)}, ${hex(new THREE.Color(c).multiplyScalar(0.5))})`; if (it.helmet) { const b = document.createElement('i'); b.style.cssText = `top:12%;height:22%;background:${hex(it.helmet)}`; d.appendChild(b); } if (!it.body) d.style.background = 'conic-gradient(#4da3ff,#3fd0b0,#ffa14a,#c58bff,#ff7aa8,#4da3ff)'; }
  else if (slot === 'kf') { const c = it.ring || 0xb0122c; d.style.background = `radial-gradient(circle, ${hex(c)} 0 18%, transparent 19% 34%, ${hex(c)} 35% 42%, transparent 43%), #0c1224`; d.style.boxShadow = `0 0 18px ${hex(c)}`; }
  else { d.style.background = it.color === 'rainbow' ? 'conic-gradient(red,orange,yellow,lime,cyan,blue,magenta,red)' : it.color ? `linear-gradient(90deg, transparent, ${hex(it.color)})` : 'linear-gradient(90deg,#fff,#ffc861,#ff8a3d,#ff3d5e,#d04dff)'; }
  return d;
}
function renderShop() {
  for (const b of $('shopTabs').querySelectorAll('button')) b.classList.toggle('on', b.dataset.t === shopTab);
  const g = $('shopGrid'); g.textContent = '';
  for (const [id, it] of Object.entries(COSMETICS[shopTab])) {
    const owned = PROFILE.owned[shopTab].includes(id), eq = PROFILE.eq[shopTab] === id;
    const c = document.createElement('div'); c.className = 'si' + (eq ? ' eq' : '');
    const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = it.name;
    const pr = document.createElement('div'); pr.className = 'pr'; pr.textContent = owned ? 'Owned' : `🪙 ${it.price.toLocaleString()}`;
    const b = document.createElement('button');
    if (eq) { b.textContent = 'Equipped'; b.className = 'ghost'; b.disabled = true; }
    else if (owned) { b.textContent = 'Equip'; b.className = 'blue'; b.onclick = () => { PROFILE.eq[shopTab] = id; saveProfile(); renderShop(); Sfx.play('tap', 1); }; }
    else {
      const can = PROFILE.coins >= it.price;
      b.textContent = can ? 'Buy' : 'Need more coins'; b.className = can ? 'primary' : 'ghost'; b.disabled = !can;
      b.onclick = () => {
        if (PROFILE.coins < it.price || PROFILE.owned[shopTab].includes(id)) return;
        PROFILE.coins -= it.price; PROFILE.owned[shopTab].push(id); PROFILE.eq[shopTab] = id; saveProfile();
        Sfx.init(); Sfx.play('heal', 1); renderShop();
      };
    }
    c.append(swatch(shopTab, it), nm, pr, b); g.appendChild(c);
  }
  refreshCoins();
}
for (const b of $('shopTabs').querySelectorAll('button')) b.onclick = () => { shopTab = b.dataset.t; renderShop(); };
$('shopBtn').onclick = $('coinPill').onclick = () => { renderShop(); showScreen('shop'); $('shop').scrollTop = 0; };
$('shopClose').onclick = () => toMenu();
// profile
function renderStats() {
  const st = PROFILE.stats, g = $('statGrid'); g.textContent = '';
  const kd = st.deaths ? (st.kills / st.deaths).toFixed(2) : st.kills ? st.kills.toFixed(2) : '—';
  for (const [v, l] of [[st.matches, 'Matches'], [winRate(st.wins, st.matches), 'Win rate'], [st.online, 'Online'],
    [winRate(st.a.w, st.a.p), `Assassin (${st.a.p})`], [winRate(st.g.w, st.g.p), `Guard (${st.g.p})`], [st.best ? 'x' + st.best : '—', 'Best streak'],
    [st.kills, 'Kills'], [kd, 'K/D'], [st.dmg.toLocaleString(), 'Damage'], [st.time >= 3600 ? Math.floor(st.time / 3600) + 'h ' + Math.floor((st.time % 3600) / 60) + 'm' : Math.floor(st.time / 60) + 'm', 'Played'], [PROFILE.coins.toLocaleString(), 'Coins'], [COS_KEYS.reduce((n, k) => n + PROFILE.owned[k].length - 1, 0), 'Items']]) {
    const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = v; const s2 = document.createElement('span'); s2.textContent = l; d.append(b, s2); g.appendChild(d);
  }
}
$('profBtn').onclick = () => { renderStats(); renderAccount(); showScreen('profile'); $('profile').scrollTop = 0; };
$('profClose').onclick = () => toMenu();

// ================================================================ accounts (website build only)
// Firebase email/password or Google sign-in; the profile is kept in Firestore at users/{uid}.
// The page only gets window.BS_FIREBASE on the website, so everywhere else this stays off.
const ACC = { fb: null, auth: null, db: null, user: null, pushT: 0, pushing: false, dirty: false, loaded: false };
window.BS_ACCOUNT = !!window.BS_FIREBASE;
const acctMsg = (t) => { $('acctMsg').textContent = t || ''; };
const authErr = (e) => {
  const c = (e && e.code) || '';
  return ({ 'auth/invalid-email': 'That email address looks wrong.', 'auth/missing-password': 'Enter a password.', 'auth/weak-password': 'Use at least 6 characters.',
    'auth/email-already-in-use': 'That email already has an account. Sign in instead.', 'auth/invalid-credential': 'Wrong email or password.', 'auth/wrong-password': 'Wrong email or password.',
    'auth/user-not-found': 'No account with that email. Create one first.', 'auth/too-many-requests': 'Too many tries. Wait a few minutes.',
    'auth/popup-closed-by-user': 'Sign-in window closed.', 'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups and try again.',
    'auth/network-request-failed': 'No connection. Check your internet.', 'auth/unauthorized-domain': 'This site is not allowed to sign in yet.' })[c] || 'Something went wrong. Try again.';
};
async function accInit() {
  if (!window.BS_FIREBASE || ACC.fb) return;
  try {
    const fb = (ACC.fb = await import('./lib/firebase.js'));
    const app = fb.initializeApp(window.BS_FIREBASE);
    ACC.auth = fb.initializeAuth(app, { persistence: [fb.indexedDBLocalPersistence, fb.browserLocalPersistence], popupRedirectResolver: fb.browserPopupRedirectResolver });
    ACC.db = fb.getFirestore(app);
    fb.onAuthStateChanged(ACC.auth, (u) => accUser(u));
  } catch (e) { console.error(e); window.BS_ACCOUNT = false; renderAccount(); }
}
async function accUser(u) {
  const was = ACC.user; ACC.user = u; ACC.loaded = false;
  if (!u) {
    if (was) { PROFILE = DEFAULT_PROFILE(); saveProfile(false); } // signed out: this device becomes a guest again
    renderAccount(); return;
  }
  renderAccount(); if (!$('acctMsg').textContent) acctMsg('Loading your save…');
  try {
    const ref = ACC.fb.doc(ACC.db, 'users', u.uid);
    const snap = await ACC.fb.getDoc(ref);
    if (snap.exists()) {
      const cloud = cleanProfile(snap.data());
      if (!PROFILE.uid && (PROFILE.stats.matches || PROFILE.coins > DEFAULT_PROFILE().coins)) { // never merge another account's cached save
        // first sign-in on this device: add the guest progress to the account once
        cloud.coins += Math.min(2000, Math.max(0, PROFILE.coins - DEFAULT_PROFILE().coins)); // the database accepts at most +2000 per save
        for (const k of COS_KEYS) cloud.owned[k] = [...new Set([...cloud.owned[k], ...PROFILE.owned[k]])];
        for (const k of ['matches', 'wins', 'kills', 'deaths', 'dmg', 'time', 'online']) cloud.stats[k] += PROFILE.stats[k];
        for (const r of ['a', 'g']) { cloud.stats[r].p += PROFILE.stats[r].p; cloud.stats[r].w += PROFILE.stats[r].w; }
        cloud.stats.best = Math.max(cloud.stats.best, PROFILE.stats.best);
        ACC.dirty = true;
      }
      PROFILE = cloud;
    } else { ACC.dirty = true; PROFILE.coins = Math.min(PROFILE.coins, 5000); } // new account: upload this device's progress
    PROFILE.uid = u.uid;
    ACC.loaded = true;
    saveProfile(false);
    if ($('acctMsg').textContent === 'Loading your save…') acctMsg('');
    renderAccount();
    if (ACC.dirty) accPush(true);
  } catch (e) { console.error(e); acctMsg('Could not load your online save. Your progress is kept on this device.'); }
}
function accPush(now = false) {
  if (!ACC.user || !ACC.loaded) return;
  ACC.dirty = true;
  const wait = Math.max(0, ACC.pushT + 6500 - Date.now()); // the database allows one save per 5 s
  clearTimeout(accPush.t);
  accPush.t = setTimeout(async () => {
    if (ACC.pushing || !ACC.user) return;
    ACC.pushing = true; ACC.dirty = false; ACC.pushT = Date.now();
    const p = PROFILE;
    try {
      await ACC.fb.setDoc(ACC.fb.doc(ACC.db, 'users', ACC.user.uid), {
        v: 1, name: myName(), coins: p.coins, owned: p.owned, eq: p.eq, stats: p.stats, updated: p.updated || Date.now(), ts: ACC.fb.serverTimestamp(),
      });
      $('syncNote').textContent = 'Saved online ✓';
      ACC.fails = 0;
    } catch (e) { console.error(e); ACC.dirty = true; ACC.fails = (ACC.fails || 0) + 1; $('syncNote').textContent = 'Not saved online yet — will retry.'; }
    ACC.pushing = false;
    if (ACC.dirty && ACC.fails < 4) accPush();
  }, now ? Math.min(wait, 500) : wait);
}
profileListeners.push(() => { if (ACC.user && ACC.loaded) accPush(); });
function renderAccount() {
  const on = !!window.BS_ACCOUNT, u = ACC.user;
  $('acctIn').hidden = !u; $('acctOut').hidden = !!u;
  for (const id of ['gBtn', 'emIn', 'pwIn', 'siBtn', 'suBtn', 'fpBtn']) $(id).disabled = !on;
  $('acctNote').textContent = on ? 'Sign in to save your coins, skins and stats online and use them on any device.' : 'Online accounts are coming soon. Your coins, skins and stats are saved on this device for now.';
  if (u) { $('acctEmail').textContent = u.email || 'your Google account'; if (!$('syncNote').textContent) $('syncNote').textContent = ACC.loaded ? 'Your progress saves online automatically.' : 'Loading…'; }
}
const busy = (b) => { for (const id of ['gBtn', 'siBtn', 'suBtn', 'fpBtn', 'soBtn']) $(id).disabled = b; };
async function authRun(fn, okMsg) {
  if (!ACC.fb) { acctMsg('Connecting…'); await accInit(); if (!ACC.fb) { acctMsg('Online accounts are not available right now.'); return; } }
  busy(true); acctMsg('');
  try { await fn(); if (okMsg) acctMsg(okMsg); } catch (e) { acctMsg(authErr(e)); }
  busy(false); renderAccount();
}
$('gBtn').onclick = () => authRun(() => ACC.fb.signInWithPopup(ACC.auth, new ACC.fb.GoogleAuthProvider()));
$('siBtn').onclick = () => authRun(() => ACC.fb.signInWithEmailAndPassword(ACC.auth, $('emIn').value.trim(), $('pwIn').value));
$('suBtn').onclick = () => authRun(async () => {
  if (!agreedTerms()) { try { localStorage.setItem('blindside:terms', '1'); } catch {} }
  const c = await ACC.fb.createUserWithEmailAndPassword(ACC.auth, $('emIn').value.trim(), $('pwIn').value);
  try { await ACC.fb.sendEmailVerification(c.user); } catch {}
}, 'Account created. Check your email to verify it.');
$('fpBtn').onclick = () => authRun(async () => {
  const em = $('emIn').value.trim(); if (!em) throw { code: 'auth/invalid-email' };
  await ACC.fb.sendPasswordResetEmail(ACC.auth, em);
}, 'If that email has an account, a reset link is on its way.');
$('soBtn').onclick = () => authRun(async () => { if (ACC.dirty) { clearTimeout(accPush.t); } await ACC.fb.signOut(ACC.auth); }, 'Signed out.');
if (window.BS_FIREBASE) setTimeout(accInit, 1200);


function toMenu() { hushAudio(); startAttract(); showScreen('menu'); refreshMenu(); renderRoomList(); }

// ================================================================ input
const ray = new THREE.Raycaster();
const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
function screenToWorld(cx, cy) {
  const v = new THREE.Vector2((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1);
  ray.setFromCamera(v, camera);
  const p = new THREE.Vector3();
  return ray.ray.intersectPlane(plane, p) ? p : null;
}
// Assassin (and mouse): tap to walk, hold-drag to follow the finger.
// Guard on touch: twin-stick. Left half = move joystick (a quick tap walks there),
// right half = aim (drag points the light; a tap turns to face that spot;
// long-press pings). The aim stays locked, so you can back up while watching ahead.
const ptrs = new Map();
let lastPath = 0;
const canControl = () => S.phase === 'play' && S.me && S.me.alive;
const STICK_R = 60;
function showStick(id, x, y, kx, ky) {
  const el = $(id);
  el.hidden = false; el.style.left = x + 'px'; el.style.top = y + 'px';
  el.firstChild.style.transform = `translate(${kx}px,${ky}px)`;
}
function hideStick(id) { $(id).hidden = true; }
function aimScreen(me, dx, dy) {
  // screen right is world +x, screen up is world -z (the camera looks down from the south)
  me.aimA = Math.atan2(dy, dx);
  me.aimLock = true;
}

canvas.addEventListener('pointerdown', (e) => {
  Sfx.init();
  if (!canControl()) return;
  const me = S.me;
  const touchGuard = me.kind === 'g' && e.pointerType !== 'mouse';
  const side = touchGuard ? (e.clientX < innerWidth / 2 ? 'L' : 'R') : 'X';
  if (!touchGuard && ptrs.size) return;
  for (const p of ptrs.values()) if (p.side === side) return;
  try { canvas.setPointerCapture(e.pointerId); } catch (er) {}
  const p = { side, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, t: now(), drag: false, lp: false, mouse: e.pointerType === 'mouse', lpTimer: 0 };
  ptrs.set(e.pointerId, p);
  if (me.kind === 'g' && S.mode === 'mp' && side !== 'L') {
    p.lpTimer = setTimeout(() => {
      if (p.drag || !ptrs.has(e.pointerId)) return;
      p.lp = true;
      const w = screenToWorld(p.x, p.y);
      if (w) doPing(w.x, w.z, 0);
    }, 480);
  }
  if (side === 'L') showStick('stick', p.sx, p.sy, 0, 0);
});

canvas.addEventListener('pointermove', (e) => {
  if (!canControl()) return;
  const me = S.me;
  const p = ptrs.get(e.pointerId);
  if (!p) {
    if (e.pointerType === 'mouse' && me.kind === 'g') { const w = screenToWorld(e.clientX, e.clientY); if (w) { me.aimA = Math.atan2(w.z - me.z, w.x - me.x); me.aimLock = true; } }
    return;
  }
  p.x = e.clientX; p.y = e.clientY;
  const dx = p.x - p.sx, dy = p.y - p.sy, d = Math.hypot(dx, dy);
  if (!p.drag && d > 10) { p.drag = true; clearTimeout(p.lpTimer); }
  if (!p.drag) return;
  if (p.side === 'L') {
    const k = Math.min(1, d / STICK_R);
    me.stick = [(dx / d) * k, (dy / d) * k];
    me.path = null;
    showStick('stick', p.sx, p.sy, (dx / d) * Math.min(d, STICK_R), (dy / d) * Math.min(d, STICK_R));
  } else if (p.side === 'R') {
    aimScreen(me, dx, dy);
    showStick('aimRing', p.sx, p.sy, (dx / d) * Math.min(d, 40), (dy / d) * Math.min(d, 40));
  } else {
    const w = screenToWorld(p.x, p.y);
    if (!w) return;
    if (me.kind === 'a') { if (now() - lastPath > 90) { lastPath = now(); setPath(me, w.x, w.z); } }
    else { me.aimA = Math.atan2(w.z - me.z, w.x - me.x); me.aimLock = true; }
  }
});

function endPtr(e) {
  const p = ptrs.get(e.pointerId);
  if (!p) return;
  ptrs.delete(e.pointerId);
  clearTimeout(p.lpTimer);
  if (p.side === 'L') { hideStick('stick'); if (S.me) S.me.stick = null; }
  if (p.side === 'R') hideStick('aimRing');
  const wasTap = !p.drag && !p.lp && now() - p.t < 450;
  if (!canControl()) return;
  const me = S.me;
  const w = screenToWorld(e.clientX, e.clientY);
  if (!w) return;
  if (wasTap && S.pingMode) { doPing(w.x, w.z, 0); S.pingMode = false; return; }
  if (wasTap && p.side === 'R') { me.aimA = Math.atan2(w.z - me.z, w.x - me.x); me.aimLock = true; tapRing(w.x, w.z, 0xffc861); return; }
  if (wasTap) {
    if (setPath(me, w.x, w.z)) {
      tapRing(me.path[me.path.length - 1][0], me.path[me.path.length - 1][1], me.kind === 'a' ? 0xff5c7a : 0x8fc4ff);
      Sfx.play('tap', 1);
    }
  } else if (p.drag && p.side === 'X' && me.kind === 'a') setPath(me, w.x, w.z);
}
canvas.addEventListener('pointerup', endPtr);
canvas.addEventListener('pointercancel', endPtr);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  S.keys.add(e.code);
  if (e.code === 'Enter' && S.role === 'g' && !$('comms').hidden) { e.preventDefault(); openChat(); }
});
addEventListener('keyup', (e) => S.keys.delete(e.code));
addEventListener('blur', () => S.keys.clear());

// ================================================================ guard comms
function doPing(x, z, kind) {
  if (!(S.mode === 'mp' && S.me && S.me.alive && S.me.kind === 'g')) return;
  S.lastPing = [++S.seq.ping, r2(x), r2(z), kind];
  addPing(x, z, kind);
  Sfx.play('ping', 0.8);
  feed(kind === 1 ? 'You marked the assassin' : 'You pinged a spot', 'y');
}
function sendChat(text, pingKind) {
  const me = S.me;
  if (!(S.mode === 'mp' && me && me.alive && me.kind === 'g')) return;
  text = cleanText(String(text).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim().slice(0, 60));
  if (!text) return;
  S.lastChat = [++S.seq.chat, text];
  feed('You: ' + text);
  if (pingKind === 'seen') {
    if (me.lastSeen && S.t - me.seenAt < 5) doPing(me.lastSeen[0], me.lastSeen[1], 1);
    else doPing(me.x, me.z, 0);
  } else if (pingKind === 'me') doPing(me.x, me.z, 0);
}
document.querySelectorAll('#comms [data-q]').forEach((b) => {
  b.addEventListener('click', () => {
    const q = b.dataset.q;
    sendChat(q, q === 'Seen him!' ? 'seen' : q === 'Over here' || q === 'Help!' ? 'me' : null);
  });
});
$('pingBtn').addEventListener('click', () => { S.pingMode = !S.pingMode; hudKey = ''; if (S.pingMode) feed('Tap the map to ping', 'y'); });
function openChat() { $('chatRow').hidden = false; $('chatIn').focus(); }
$('chatBtn').addEventListener('click', () => { if ($('chatRow').hidden) openChat(); else $('chatRow').hidden = true; });
function submitChat() { sendChat($('chatIn').value); $('chatIn').value = ''; $('chatRow').hidden = true; $('chatIn').blur(); }
$('chatSend').addEventListener('click', submitChat);
$('chatIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitChat(); } if (e.key === 'Escape') { $('chatRow').hidden = true; $('chatIn').blur(); } });

// ================================================================ saved choices
const WDESC = {
  rifle: 'All-round: medium cone, steady fire.',
  shotgun: 'Wide, short cone. A blast up close nearly kills.',
  sniper: 'Very long, narrow sight line. Big damage, slow to turn.',
  shield: 'Can only be stabbed from behind. Slower.',
  shieldShotgun: 'Shield plus a close-range blast. Slowest.',
};
const DIFFS = [
  { key: 'easy', name: 'Easy', skill: 0.12, speed: 4.1, hp: 100 },
  { key: 'normal', name: 'Normal', skill: 0.5, speed: 4.55, hp: 100 },
  { key: 'hard', name: 'Hard', skill: 0.82, speed: 4.9, hp: 120 },
  { key: 'hell', name: 'Hell', skill: 1, speed: 5.3, hp: 170 },
];
const store = {
  get(k, d) { try { const v = localStorage.getItem('blindside:' + k); return v === null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('blindside:' + k, String(v)); } catch (e) {} },
};
const wSel = () => (WEAPONS[store.get('weapon', 'rifle')] ? store.get('weapon', 'rifle') : 'rifle');
const dSel = () => clamp(+store.get('diff', 1) | 0, 0, 3);
const getLevel = (role) => clamp(+store.get(role === 'g' ? 'lvG' : 'lvA', 1) | 0, 1, 999);
function saveLevel(role, lv) { if (lv > getLevel(role)) store.set(role === 'g' ? 'lvG' : 'lvA', lv); refreshMenu(); }
function applyDiff(i, level = 1) {
  const d = DIFFS[clamp(i | 0, 0, 3)];
  S.aiSkill = clamp(d.skill + (level - 1) * 0.03, 0, 1);
  S.aiSpeed = d.speed + Math.min(0.3, (level - 1) * 0.03);
  return d;
}
function chips(box, items, cur, onPick) {
  box.textContent = '';
  for (const [k, label] of items) {
    const b = document.createElement('button');
    b.textContent = label; b.className = k === cur ? 'on' : '';
    b.addEventListener('click', () => onPick(k));
    box.appendChild(b);
  }
}
function refreshMenu() {
  $('lvA').textContent = getLevel('a') > 1 ? `Continue · Level ${getLevel('a')}` : 'Level 1';
  $('lvG').textContent = getLevel('g') > 1 ? `Continue · Level ${getLevel('g')}` : 'Level 1';
  const wl = WEAPON_KEYS.map((k) => [k, WEAPONS[k].name]);
  const pickW = (k) => { store.set('weapon', k); refreshMenu(); if (R.room) { R.room.presence({ w: k }).catch(() => {}); R.dirty = true; } };
  chips($('wpMenu'), wl, wSel(), pickW);
  chips($('wpRoom'), wl, wSel(), pickW);
  $('wpDescMenu').textContent = $('wpDescRoom').textContent = WDESC[wSel()];
  chips($('dfMenu'), DIFFS.map((d, i) => [i, d.name]), dSel(), (i) => { store.set('diff', i); refreshMenu(); });
  chips($('qpRole'), [['a', 'Assassin'], ['g', 'Guard'], ['x', 'Any']], store.get('qpRole', 'x'), (k) => { store.set('qpRole', k); refreshMenu(); });
  chips($('sndMenu'), [['m', 'Music ' + (Music.on() ? 'on' : 'off')], ['s', 'Sound ' + (Sfx.sfxOn() ? 'on' : 'off')]], (Music.on() ? 'm' : '') + (Sfx.sfxOn() ? 's' : ''), (k) => {
    Sfx.init();
    if (k === 'm') Music.set(!Music.on()); else Sfx.setSfx(!Sfx.sfxOn());
    refreshMenu(); $('musicBtn').textContent = Music.on() ? 'Music on' : 'Music off';
  });
  [...$('sndMenu').children].forEach((b, i) => b.classList.toggle('on', i === 0 ? Music.on() : Sfx.sfxOn()));
  $('musicBtn').textContent = Music.on() ? 'Music on' : 'Music off';
}

// ================================================================ multiplayer
const MAP_OPTS = [...MAPS.map((m) => m.name), 'Random'];
const R = { api: null, room: null, code: null, joinT: 0, myPeer: null, settings: { map: 0, bots: 6, dur: 180, randA: false, diff: 1 }, role: 'g', dirty: true, lastRender: 0, lobbyAd: '', unsub: null };

function myName() {
  const v = cleanText(($('nameIn').value || '').trim().slice(0, 14));
  return v || 'Player';
}
// rude words are masked in names and chat (English, Malay, Chinese); also catches s p a c e d or l33t spellings
const BAD = ['fuck','fck','shit','bitch','cunt','pussy','nigger','nigga','faggot','porn','whore','slut','bastard','asshole','retard','babi','pukimak','puki','lancau','pantat','kimak','sial','bangsat','keparat','kontol','\u64cd\u4f60','\u5e72\u4f60','\u50bb\u903c','\u50bb\u6bd4','\u5988\u7684','\u4ed6\u5988','\u9e21\u5df4','\u8d31','\u72d7\u5c4e','\u5c4c'];
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };
function cleanText(t) {
  const flat = String(t).toLowerCase().replace(/[01345 7@$!]/g, (c) => LEET[c] ?? c);
  const squash = flat.replace(/[^a-z\u4e00-\u9fff]/g, '');
  if (BAD.some((w) => squash.includes(w))) {
    let out = String(t);
    for (const w of BAD) out = out.replace(new RegExp(w.split('').map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^a-z\u4e00-\u9fff]*'), 'gi'), (m) => '*'.repeat(Math.min(m.length, 6)));
    if (BAD.some((w) => out.toLowerCase().replace(/[01345 7@$!]/g, (c) => LEET[c] ?? c).replace(/[^a-z\u4e00-\u9fff]/g, '').includes(w))) return '***';
    return out;
  }
  return t;
}
function sanitizeName(n) { return cleanText(String(n || 'Player').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').slice(0, 14)) || 'Player'; }

async function bootNet() {
  R.api = await getRoomApi();
  if (!R.api) { $('netState').textContent = 'Multiplayer is not available here. Solo still works.'; return; }
  $('createBtn').disabled = false; $('joinBtn').disabled = false; $('qpBtn').disabled = false;
  $('netState').textContent = 'Online. Create a room and share the code, or join one below.';
  R.api.onPeers(() => { if (!$('menu').hidden) renderRoomList(); checkInvites(); if (!$('friends').hidden) renderFriends(); });
  friendAd();
  if (typeof R.api.onConnection === 'function') {
    let first = true;
    R.api.onConnection((up) => {
      if (first && up) { first = false; return; }
      first = false;
      $('createBtn').disabled = $('joinBtn').disabled = $('qpBtn').disabled = !up;
      $('netState').textContent = up ? 'Back online. Create a room and share the code, or join one below.' : 'Connection lost. Reconnecting… (solo still works)';
      if (S.mode === 'mp') feed(up ? 'Reconnected' : 'Connection lost. Reconnecting…', up ? '' : 'r');
    });
  }
  // say goodbye on close so the others notice at once instead of after a timeout
  addEventListener('pagehide', (e) => {
    if (e.persisted) return;
    try { if (R.room && R.room !== R.api) R.room.leave(); } catch (err) {}
    try { if (R.api && typeof R.api.leave === 'function') R.api.leave(); } catch (err) {}
  });
  renderRoomList();
}

function renderRoomList() {
  const box = $('rooms');
  if (!R.api) return;
  let list = [];
  try { list = R.api.peers().filter((p) => p.presence && p.presence.qp !== 1 && typeof p.presence.rm === 'string' && /^[A-Z0-9]{4}$/.test(p.presence.rm)); } catch (e) {}
  try { const q = R.api.peers().filter((p) => p.presence && p.presence.qp === 1); $('qpCount').textContent = q.length ? `${q.reduce((n, p) => n + (+p.presence.rc || 1), 0)} players in Quick Play right now` : ''; } catch (e) {}
  box.textContent = '';
  if (!list.length) return;
  const lbl = document.createElement('p'); lbl.className = 'lbl'; lbl.textContent = 'Open rooms'; box.appendChild(lbl);
  for (const p of list.slice(0, 8)) {
    const b = document.createElement('button');
    const left = document.createElement('span');
    const code = document.createElement('b'); code.textContent = p.presence.rm;
    left.append(code, document.createTextNode('  ' + sanitizeName(p.presence.rn)));
    const right = document.createElement('span');
    right.textContent = `${clamp(+p.presence.rc || 1, 1, 9)} in · ${p.presence.rs === 'playing' ? 'playing' : 'open'}`;
    right.style.color = 'var(--mute)'; right.style.fontSize = '13px';
    b.append(left, right);
    b.addEventListener('click', () => enterRoom(p.presence.rm));
    box.appendChild(b);
  }
}

function newCode() { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 4; i++) s += a[(Math.random() * a.length) | 0]; return s; }

// Quick Play: join an open quick room that still needs your role, or open
// one. The host starts when the room is full or the wait runs out; AI fills
// every empty spot.
const QP_WAIT = window.BS_QP_WAIT || 25;
function findQuick(pref) {
  let rooms = [];
  try { rooms = R.api.peers().filter((p) => !p.sameTab && p.presence && p.presence.qp === 1 && p.presence.rs === 'open' && /^[A-Z0-9]{4}$/.test(p.presence.rm)); } catch (e) {}
  const ok = rooms.filter((p) => {
    const pr = p.presence, cap = clamp(+pr.qc || 6, 1, 12), n = clamp(+pr.rc || 1, 1, 12);
    if (n >= cap + 1) return false;
    if (pref === 'a' && pr.qa) return false;
    if (pref === 'g' && (+pr.qg || 0) >= cap) return false;
    return true;
  });
  ok.sort((a, b) => (+b.presence.rc || 0) - (+a.presence.rc || 0));
  return ok.length ? ok[0].presence.rm : null;
}
async function quickPlay() {
  if (!R.api) return;
  Sfx.init(); saveName();
  const pref = store.get('qpRole', 'x');
  $('netState').textContent = 'Looking for a match…';
  const code = findQuick(pref);
  await enterRoom(code || newCode(), true);
}
function qpTick() {
  if (!R.room || !R.quick) return;
  const list = roomPeers();
  const host = roomHost(list);
  const matchOn = !!(host && host.presence.m);
  if (!host || !host.sameTab) return;
  if (matchOn) { R.qpStart = Date.now(); return; }
  const left = Math.max(0, QP_WAIT - (Date.now() - R.qpStart) / 1000);
  const cap = guardCap(R.qpMap);
  const full = list.length >= cap + 1;
  const sec = Math.ceil(left);
  if (sec !== R.qpSec) { R.qpSec = sec; R.room.presence({ qpl: sec, qp: 1 }); R.dirty = true; }
  if (left <= 0 || full) startRoomMatch();
}


// ---- Terms: players agree once before their first online match ----
const TERMS_URL = 'https://blindsidegame.github.io/terms.html';
const agreedTerms = () => { try { return localStorage.getItem('blindside:terms') === '1'; } catch { return true; } };
function askTerms(then) {
  $('tosBox').hidden = false;
  $('tosOk').onclick = () => { try { localStorage.setItem('blindside:terms', '1'); } catch {} $('tosBox').hidden = true; then(); };
  $('tosNo').onclick = () => { $('tosBox').hidden = true; };
}

async function enterRoom(code, quick = false) {
  if (!R.api) return;
  if (!agreedTerms()) { askTerms(() => enterRoom(code, quick)); return; }
  code = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  if (code.length !== 4) { $('netState').textContent = 'Room codes have 4 letters or numbers.'; return; }
  Sfx.init();
  saveName();
  $('netState').textContent = 'Joining…';
  try {
    R.room = await R.api.join('blindside-' + code.toLowerCase());
  } catch (e) { $('netState').textContent = 'Could not join that room. Try again.'; return; }
  R.code = code; R.joinT = Date.now();
  R.quick = !!quick;
  R.role = quick ? store.get('qpRole', 'x') : 'g';
  if (quick) { R.qpStart = Date.now(); R.qpSec = -1; R.qpMap = [0, 1, 2][(Math.random() * 3) | 0]; }
  R.room.presence({ n: myName(), r: R.role, j: R.joinT, w: wSel(), qp: quick ? 1 : null, u: MY_UID, cs: cosStr(myCos()) });
  friendAd();
  R.unsub = R.room.onPeers(() => { R.dirty = true; });
  $('roomCode').textContent = code;
  $('netState').textContent = 'Online.';
  showScreen('room');
  R.dirty = true;
}

function roomPeers() {
  if (!R.room) return [];
  return R.room.peers().filter((p) => p.presence && typeof p.presence.n === 'string' && p.kind === 'viewer');
}
function roomHost(list) {
  const s = list.slice().sort((a, b) => (+a.presence.j || 9e15) - (+b.presence.j || 9e15) || (a.peer < b.peer ? -1 : 1));
  return s[0] || null;
}
function amHost() { const h = roomHost(roomPeers()); return !!(h && h.sameTab); }

function renderRoom() {
  const list = roomPeers();
  const host = roomHost(list);
  const me = list.find((p) => p.sameTab);
  if (me) R.myPeer = me.peer;
  const isHost = !!(host && host.sameTab);
  const hs = isHost ? R.settings : (host && host.presence.hs) || R.settings;
  const pl = $('plist'); pl.textContent = '';
  let gi = 0;
  for (const p of list) {
    const row = document.createElement('div'); row.className = 'pl';
    const role = p.presence.r === 'a' ? 'a' : p.presence.r === 'x' ? 'x' : 'g';
    const dot = document.createElement('i'); dot.className = 'dot';
    dot.style.background = role === 'a' ? 'var(--red)' : '#' + new THREE.Color(GUARD_COLORS[gi++ % GUARD_COLORS.length]).getHexString();
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = sanitizeName(p.presence.n);
    const tags = document.createElement('span'); tags.className = 'tagme';
    tags.textContent = [p === host ? 'host' : '', p.sameTab ? 'you' : '', p.guest ? 'guest' : ''].filter(Boolean).join(' · ');
    const pill = document.createElement('span'); pill.className = 'pill ' + role; pill.textContent = hs.randA && !R.quick ? 'Random' : role === 'a' ? 'Assassin' : role === 'x' ? 'Any' : 'Guard';
    row.append(dot, nm, tags, pill);
    pl.appendChild(row);
  }
  $('pickA').classList.toggle('ghost', R.role !== 'a');
  $('pickG').classList.toggle('ghost', R.role !== 'g');
  $('pickX').classList.toggle('ghost', R.role !== 'x');
  $('pickX').hidden = !R.quick;
  $('hostSet').hidden = !!R.quick;
  $('qpBox').hidden = !R.quick;
  $('codeCard').hidden = !!R.quick;
  if (R.quick) {
    const left = host && host.presence.qpl;
    const cap = guardCap(isHost ? R.qpMap : 0);
    $('qpTitle').textContent = host && host.presence.m ? 'Match in progress' : 'Finding players…';
    $('qpLeft').textContent = typeof left === 'number' ? `${left}s` : '';
    $('qpNote').textContent = `${list.length} in the room · AI fills any empty spots when the timer ends`;
  }
  $('mapName').textContent = MAP_OPTS[clamp(hs.map | 0, 0, MAP_OPTS.length - 1)];
  $('dfN').textContent = DIFFS[clamp(hs.diff ?? 1, 0, 3)].name;
  $('wpRoomWrap').hidden = R.role !== 'g';
  $('botN').textContent = clamp(hs.bots | 0, 0, MAX_BOTS);
  $('durN').textContent = fmtTime(clamp(hs.dur | 0, 60, 600));
  $('shuffleBtn').textContent = hs.randA ? 'Assassin: random player' : 'Assassin: players pick (AI if none)';
  for (const id of ['mapPrev', 'mapNext', 'botDn', 'botUp', 'durDn', 'durUp', 'shuffleBtn', 'dfDn', 'dfUp']) $(id).disabled = !isHost;
  const err = R.quick ? '' : startProblem(list, hs);
  $('startBtn').hidden = !isHost;
  $('startBtn').disabled = !!err;
  $('startBtn').textContent = R.quick ? 'Start now (AI fills the rest)' : 'Start match';
  const playing = !!(host && host.presence.m);
  const aiNote = !hs.randA && !list.some((p) => p.presence.r === 'a') ? 'Nobody is assassin — an AI assassin will hunt you.' : 'Ready when you are.';
  $('roomMsg').textContent = R.quick ? (playing ? 'You will join the next round.' : 'Pick your role while you wait.') : isHost ? (err || aiNote) : playing ? 'Match in progress — you will join the next one.' : `Waiting for ${sanitizeName(host && host.presence.n)} to start…`;
  // advertise in the lobby
  if (isHost) {
    const ad = { rm: R.code, rn: myName(), rc: list.length, rs: S.mode === 'mp' && S.phase !== 'over' && S.matchId ? 'playing' : 'open' };
    if (R.quick) Object.assign(ad, { qp: 1, qa: list.some((p) => p.presence.r === 'a') ? 1 : 0, qg: list.filter((p) => p.presence.r === 'g').length, qc: guardCap(R.qpMap) });
    else Object.assign(ad, { qp: null, qa: null, qg: null, qc: null });
    const key = JSON.stringify(ad);
    if (key !== R.lobbyAd) { R.lobbyAd = key; R.api.presence(ad); }
  } else if (R.lobbyAd) { R.lobbyAd = ''; R.api.presence({ rm: null, rn: null, rc: null, rs: null, qp: null, qa: null, qg: null, qc: null }); }
}

function startProblem(list, hs) {
  const nA = list.filter((p) => p.presence.r === 'a').length;
  const humans = list.length;
  if (hs.randA) {
    if (humans < 2) return 'Random needs at least 2 players. Switch to "players choose".';
    return '';
  }
  if (nA > 1) return 'Only one assassin — someone switch to guard, or set random.';
  if (nA === 1 && humans - 1 + (hs.bots | 0) < 1) return 'Need at least one guard (a friend or an AI guard).';
  return '';
}

function hostSettings(change) {
  if (!amHost()) return;
  change(R.settings);
  R.settings.map = (R.settings.map + MAP_OPTS.length) % MAP_OPTS.length;
  R.settings.diff = clamp(R.settings.diff, 0, 3);
  R.settings.bots = clamp(R.settings.bots, 0, MAX_BOTS);
  R.settings.dur = clamp(R.settings.dur, 60, 600);
  R.room.presence({ hs: { ...R.settings } });
  R.dirty = true;
}
$('mapPrev').onclick = () => hostSettings((s) => s.map--);
$('mapNext').onclick = () => hostSettings((s) => s.map++);
$('botDn').onclick = () => hostSettings((s) => s.bots--);
$('botUp').onclick = () => hostSettings((s) => s.bots++);
$('durDn').onclick = () => hostSettings((s) => (s.dur -= 30));
$('durUp').onclick = () => hostSettings((s) => (s.dur += 30));
$('shuffleBtn').onclick = () => hostSettings((s) => (s.randA = !s.randA));
$('dfDn').onclick = () => hostSettings((s) => s.diff--);
$('dfUp').onclick = () => hostSettings((s) => s.diff++);
function pickRole(r) { R.role = r; if (R.quick) store.set('qpRole', r); R.room && R.room.presence({ r }); R.dirty = true; refreshMenu(); }
$('pickA').onclick = () => pickRole('a');
$('pickG').onclick = () => pickRole('g');
$('pickX').onclick = () => pickRole('x');
$('qpBtn').onclick = quickPlay;
// Who plays what. Join order decides ties; guards are capped per map; weapons
// follow the per-match limits; AI fills the assassin slot and the guard squad.
function buildMatchDef(list, hs, quick) {
  const humans = list.slice().sort((a, b) => (+a.presence.j || 9e15) - (+b.presence.j || 9e15) || (a.peer < b.peer ? -1 : 1));
  const map = hs.map >= MAPS.length ? { gen: 100 + ((Math.random() * 9000) | 0) } : hs.map;
  const cap = guardCap(map);
  let aIdx = -1;
  if (hs.randA && humans.length >= 2) aIdx = (Math.random() * humans.length) | 0;
  else aIdx = humans.findIndex((p) => p.presence.r === 'a');
  if (aIdx < 0 && quick && humans.length >= 2) aIdx = humans.findIndex((p) => p.presence.r === 'x');
  const roles = [], prefs = [];
  humans.forEach((p, i) => {
    const name = sanitizeName(p.presence.n);
    if (i === aIdx) roles.push([p.peer, 'a', name, '', 0, cosStr(parseCos(p.presence.cs))]);
    else if (prefs.length < cap) { roles.push([p.peer, 'g', name, '', 0, cosStr(parseCos(p.presence.cs))]); prefs.push(WEAPONS[p.presence.w] ? p.presence.w : 'rifle'); }
  });
  const used = {};
  const ws = assignWeapons(prefs, used);
  let wi = 0;
  for (const r of roles) if (r[1] === 'g') r[3] = ws[wi++];
  const aiA = aIdx < 0;
  if (aiA) roles.push(['ai', 'a', 'Shadow (AI)', '', 1]);
  const humanGuards = prefs.length;
  const want = quick ? (aiA ? Math.min(cap, 8) : Math.min(cap, 10)) : clamp(hs.bots | 0, 0, MAX_BOTS) + humanGuards;
  const bots = Math.max(0, Math.min(cap, want) - humanGuards);
  const seed = (Math.random() * 1e9) | 0;
  const bw = balancedBots(bots, used, mulberry(seed ^ 0x9e3779b9));
  return { id: rid(6), map, bots, bw, dur: hs.dur, diff: hs.diff, seed, roles, quick: quick ? 1 : 0 };
}
function startRoomMatch() {
  const list = roomPeers();
  if (!amHost() || (!R.quick && startProblem(list, R.settings))) return;
  const hs = R.quick ? { ...R.settings, map: R.qpMap, bots: 0, dur: 180, diff: 1, randA: false } : R.settings;
  R.room.presence({ m: buildMatchDef(list, hs, R.quick), hs: { ...R.settings } });
}
$('startBtn').onclick = startRoomMatch;
$('leaveBtn').onclick = leaveRoom;

function leaveRoom() {
  if (R.unsub) { R.unsub(); R.unsub = null; }
  if (R.room) { try { R.room.leave(); } catch (e) {} R.room = null; }
  if (R.api && R.lobbyAd) { R.lobbyAd = ''; R.api.presence({ rm: null, rn: null, rc: null, rs: null, qp: null, qa: null, qg: null, qc: null }); }
  R.quick = false;
  R.code = null;
  friendAd();
  toMenu();
}
function backToRoom() {
  if (amHost()) R.room.presence({ m: null });
  R.qpStart = Date.now();
  S.mode = 'menu'; S.matchId = null;
  startAttract();
  showScreen('room');
  R.dirty = true;
}

function startFromDef(m, host) {
  S.played.add(m.id);
  S.mode = 'mp'; S.matchId = m.id; S.hostPeer = host.peer; S.sim = host.sameTab;
  const roles = (Array.isArray(m.roles) ? m.roles : []).slice(0, 10).map(([peer, r, n, w, ai, cs]) => ({ id: String(peer), role: r === 'a' ? 'a' : 'g', name: sanitizeName(n), weapon: WEAPONS[w] ? w : 'rifle', ai: ai === 1, ctrl: peer === R.myPeer ? 'local' : 'remote', cos: ai === 1 ? null : parseCos(cs) }));
  const mapKey = m.map && typeof m.map === 'object' ? { gen: clamp(m.map.gen | 0, 1, 99999) } : clamp(m.map | 0, 0, MAPS.length - 1);
  S.soloRole = null;
  const diff = applyDiff(m.diff ?? 1, 1);
  const botWeapons = Array.isArray(m.bw) ? m.bw.slice(0, 8).map((w) => (WEAPONS[w] ? w : 'rifle')) : null;
  setupMatch({ mapKey, seed: m.seed | 0, roles, bots: clamp(m.bots | 0, 0, 14), myId: R.myPeer, botWeapons });
  if (S.assassin && S.assassin.isBot) S.assassin.hp = S.assassin.maxHp = diff.hp;
  S.dur = clamp(m.dur | 0, 60, 600); S.timeLeft = S.dur;
  beginCountdown(3);
  feed(S.role === 'a' ? 'You are the assassin. Clear every guard.' : S.role === 'g' ? (S.assassin && S.assassin.isBot ? `An AI assassin (${diff.name}) is hunting you. Stay together.` : 'You are a guard. Stay together and talk.') : 'Match in progress — spectating', S.role === 'a' ? 'r' : '');
  R.dirty = true;
}

// read everyone's state
function netRead() {
  if (!R.room) return;
  const list = R.room.peers();
  const host = roomHost(list.filter((p) => p.presence && typeof p.presence.n === 'string'));
  const t = now();
  for (const p of list) {
    if (p.sameTab) continue;
    const pr = p.presence;
    if (!pr || pr === S.lastPr.get(p.peer)) continue;
    S.lastPr.set(p.peer, pr);
    const g = pr.g;
    if (g && g.m === S.matchId && Array.isArray(g.p)) ingestPlayer(p, g);
    if (pr.b && pr.b.m === S.matchId && S.phase !== 'over' && p.peer !== S.hostPeer && newerHost(p, pr.b)) adoptHost(p, pr.b.hv | 0);
    if (!S.sim && host && p.peer === S.hostPeer && pr.b && pr.b.m === S.matchId) ingestHost(pr.b);
  }
  // host-side bookkeeping: players who left
  if (S.sim && S.phase !== 'over') {
    const here = new Set(list.map((p) => p.peer));
    for (const a of S.actors.values()) {
      if (a.ctrl !== 'remote' || a.isBot) continue;
      if (here.has(a.id)) { a.goneT = 0; continue; }
      if (!a.goneT) a.goneT = t;
      if (t - a.goneT > 3000 && a.alive) {
        a.alive = false; a.v.root.visible = false; a.deadT = -1;
        if (a.kind === 'a') { S.assassin = null; feed(`${a.name} left`, 'r'); } else { S.kills.add(a.id); feed(`${a.name} left`); }
      }
    }
  }
  if (!S.sim && S.phase !== 'over' && S.matchId) {
    const hostHere = list.some((p) => p.peer === S.hostPeer);
    // wall-clock, so a slow frame rate does not stretch the wait
    if (hostHere) S.hostGoneT = 0; else if (!S.hostGoneT) S.hostGoneT = t;
    if (S.hostGoneT && t - S.hostGoneT > 2500) migrateHost(list);
  }
}

// ---------------------------------------------------------------- host migration
// The host runs the bots, the AI assassin, the clock and the result. When it
// disappears, the player in the match who joined the room earliest takes over.
// Every client picks the same one from the same peer list; if views differ,
// the higher host epoch (then the earlier join) wins once the new host speaks.
function joinOrder(a, b) { return (+a.presence.j || 9e15) - (+b.presence.j || 9e15) || (a.peer < b.peer ? -1 : 1); }
function migrateHost(list) {
  S.goneHosts.add(S.hostPeer);
  const cands = list.filter((p) => p.presence && !S.goneHosts.has(p.peer) && p.presence.g && p.presence.g.m === S.matchId).sort(joinOrder);
  const next = cands[0];
  if (!next) { endMatch({ w: null, why: 'The host left and nobody could take over' }); return; }
  S.hostEpoch++;
  adoptHost(next, S.hostEpoch);
}
function newerHost(p, b) {
  if (S.goneHosts.has(p.peer)) return false;
  const hv = b.hv | 0;
  if (hv > S.hostEpoch) return true;
  if (hv < S.hostEpoch) return false;
  // same epoch, two hosts: the one who joined earlier keeps it
  const cur = R.room && R.room.peers().find((q) => q.peer === S.hostPeer);
  return !cur || !cur.presence || joinOrder(p, cur) < 0;
}
function adoptHost(p, epoch) {
  const wasSim = S.sim;
  S.hostPeer = p.peer; S.hostEpoch = epoch; S.hostGoneT = 0;
  S.sim = !!p.sameTab;
  if (S.sim && !wasSim) {
    for (const a of S.actors.values()) if (a.isBot && a.alive) { a.ctrl = 'bot'; a.path = null; a.buf.length = 0; }
    S.seq.bshot = Math.max(S.seq.bshot, S.lastBotShot);
    S.seq.bchat = Math.max(S.seq.bchat, S.lastBotChat);
    S.seq.heal = Math.max(S.seq.heal, S.lastBotHeal);
    S.botShots = []; S.botChat = null; S.botHeal = null;
    feed('The host left. You are hosting now.', 'y');
  } else if (!S.sim && wasSim) {
    for (const a of S.actors.values()) if (a.isBot) { a.ctrl = 'remote'; a.path = null; a.buf.length = 0; }
    if (R.room) R.room.presence({ b: null }).catch(() => {});
  } else if (!S.sim) feed(`The host left. ${sanitizeName(p.presence && p.presence.n)} is hosting now.`, 'y');
  R.dirty = true;
}
function ingestPlayer(p, g) {
  const act = S.actors.get(p.peer);
  if (!act) return;
  pushSample(act, +g.p[0] || 0, +g.p[1] || 0, +g.p[2] || 0);
  act.st = clamp(g.st | 0, 0, 2);
  if (act.kind === 'a') {
    act.hp = +g.hp;
    if (g.al === 0 && act.alive) assassinDie(act);
    if (Array.isArray(g.k)) for (const id of g.k.slice(0, 16)) { const v = S.actors.get(String(id)); if (v && v.kind === 'g' && v.alive) killGuard(v, false); }
    if (Array.isArray(g.hu) && g.hu[0] > (act.lastHeal || 0)) { act.lastHeal = g.hu[0]; useBox(S.boxes[g.hu[1] | 0], act); }
  } else if (g.al === 0 && act.alive) killGuard(act, false);
  if (Array.isArray(g.sh)) for (const s of g.sh) {
    if (!Array.isArray(s) || !(s[0] > act.lastShot)) continue;
    act.lastShot = s[0];
    const dx = +s[3], dz = +s[4], l = Math.hypot(dx, dz) || 1;
    shotFx(act, +s[1], +s[2], dx / l, dz / l);
  }
  if (S.role === 'g' && act.kind === 'g') {
    if (Array.isArray(g.pg) && g.pg[0] > act.lastPing) {
      act.lastPing = g.pg[0];
      addPing(+g.pg[1], +g.pg[2], g.pg[3] === 1 ? 1 : 0);
      Sfx.play('ping', 0.6);
      feed(`${act.name} pinged`, g.pg[3] === 1 ? 'r' : 'y');
    }
    if (Array.isArray(g.ch) && g.ch[0] > act.lastChat) {
      act.lastChat = g.ch[0];
      feed(`${act.name}: ${cleanText(String(g.ch[1]).slice(0, 60))}`);
    }
  } else if (act.kind === 'g') {
    if (Array.isArray(g.pg)) act.lastPing = Math.max(act.lastPing, g.pg[0] | 0);
    if (Array.isArray(g.ch)) act.lastChat = Math.max(act.lastChat, g.ch[0] | 0);
  }
}
function ingestHost(b) {
  if (Array.isArray(b.a)) b.a.forEach((s, i) => {
    const act = S.actors.get('b' + i);
    if (!act || !Array.isArray(s)) return;
    pushSample(act, +s[0] || 0, +s[1] || 0, +s[2] || 0);
    act.st = clamp(s[3] | 0, 0, 2);
    if (s[4] === 0 && act.alive) killGuard(act, false);
  });
  if (Array.isArray(b.sh)) for (const s of b.sh) {
    if (!Array.isArray(s) || !(s[0] > S.lastBotShot)) continue;
    S.lastBotShot = s[0];
    const act = S.actors.get('b' + (s[1] | 0));
    const dx = +s[4], dz = +s[5], l = Math.hypot(dx, dz) || 1;
    if (act) shotFx(act, +s[2], +s[3], dx / l, dz / l);
  }
  if (typeof b.tl === 'number') S.timeLeft = b.tl;
  const A = S.assassin;
  if (A && A.isBot && Array.isArray(b.as)) {
    pushSample(A, +b.as[0] || 0, +b.as[1] || 0, +b.as[2] || 0);
    if (A.hp > +b.as[3]) A.hitT = 0.12;
    A.hp = +b.as[3];
    if (b.as[4] === 0 && A.alive) assassinDie(A);
  }
  if (Array.isArray(b.hu) && b.hu[0] > S.lastBotHeal) { S.lastBotHeal = b.hu[0]; useBox(S.boxes[b.hu[1] | 0], A); }
  if (Array.isArray(b.k)) for (const id of b.k.slice(0, 16)) { const v = S.actors.get(String(id)); if (v && v.kind === 'g' && v.alive) killGuard(v, false, !!(A && A.isBot)); }
  if (Array.isArray(b.ch) && b.ch[0] > S.lastBotChat) {
    S.lastBotChat = b.ch[0];
    if (S.role === 'g') { feed(String(b.ch[1]).slice(0, 60), 'r'); if (isFinite(+b.ch[2])) addPing(+b.ch[2], +b.ch[3], 1); }
  }
  if (b.res && !S.res) endMatch({ w: b.res.w === 'a' ? 'a' : b.res.w === 'g' ? 'g' : null, why: String(b.res.why || '').slice(0, 80) });
}

let lastSend = 0;
function netWrite() {
  if (!R.room || !S.matchId) return;
  const t = now();
  if (t - lastSend < 50) return;
  lastSend = t;
  const me = S.me;
  const patch = {};
  if (me) {
    patch.g = {
      m: S.matchId, p: [r2(me.x), r2(me.z), r2(me.a)], hp: Math.max(0, me.hp | 0), al: me.alive ? 1 : 0, st: me.st,
      sh: S.myShots, k: me.kind === 'a' ? [...S.kills].slice(0, 16) : [], pg: S.lastPing, ch: S.lastChat, hu: me.kind === 'a' ? S.lastHeal : null,
    };
  }
  if (S.sim) {
    const bots = guards().filter((g) => g.isBot).sort((a, b) => +a.id.slice(1) - +b.id.slice(1));
    patch.b = {
      m: S.matchId, a: bots.map((b) => [r2(b.x), r2(b.z), r2(b.a), b.st, b.alive ? 1 : 0]),
      sh: S.botShots, tl: Math.round(S.timeLeft * 10) / 10, ch: S.botChat, res: S.res,
      k: [...S.kills].slice(0, 16), hu: S.botHeal, hv: S.hostEpoch,
    };
    const A = S.assassin;
    if (A && A.isBot) patch.b.as = [r2(A.x), r2(A.z), r2(A.a), Math.max(0, A.hp | 0), A.alive ? 1 : 0];
  }
  if (patch.g || patch.b) R.room.presence(patch).catch(() => {});
}

// watch for the host starting a match (and keep the room screen fresh)
function roomTick() {
  if (!R.room) return;
  qpTick();
  const list = roomPeers();
  const me = list.find((p) => p.sameTab);
  if (me) R.myPeer = me.peer;
  const host = roomHost(list);
  if (host && host.presence.m && typeof host.presence.m.id === 'string' && !S.played.has(host.presence.m.id) && (S.mode !== 'mp' || S.phase === 'over')) {
    startFromDef(host.presence.m, host);
  }
  if (!$('room').hidden && (R.dirty && now() - R.lastRender > 150)) { R.dirty = false; R.lastRender = now(); renderRoom(); }
  if (S.mode === 'mp' && R.dirty && now() - R.lastRender > 1500) { R.dirty = false; R.lastRender = now(); renderRoom(); }
}

// ================================================================ menu wiring
function saveName() { try { localStorage.setItem('blindside:name', myName()); } catch (e) {} if (R.room) R.room.presence({ n: myName() }); friendAd(); }
try { $('nameIn').value = localStorage.getItem('blindside:name') || ''; } catch (e) {}
if (!$('nameIn').value) $('nameIn').value = 'Player' + ((Math.random() * 90 + 10) | 0);
$('nameIn').addEventListener('change', saveName);
$('soloBtn').onclick = () => { Sfx.init(); saveName(); startSolo(getLevel('a')); };
$('soloGBtn').onclick = () => { Sfx.init(); saveName(); startSoloGuard(getLevel('g')); };
$('createBtn').onclick = () => enterRoom(newCode());
$('joinBtn').onclick = () => enterRoom($('codeIn').value);
$('codeIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') enterRoom($('codeIn').value); });
$('musicBtn').onclick = () => { Sfx.init(); Music.set(!Music.on()); refreshMenu(); };
$('quitBtn').onclick = () => {
  if (S.mode === 'mp') {
    if (S.sim && S.phase !== 'over') endMatch({ w: null, why: 'The host ended the match' });
    else if (S.me && S.me.alive && S.phase !== 'over') S.me.alive = false;
    lastSend = 0; netWrite();
    setTimeout(backToRoom, 300);
  } else toMenu();
};

// ================================================================ loop
let last = now();
function frame() {
  const t = now();
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  roomTick();
  update(dt);
  updateVisuals(dt);
  updateCamera(dt);
  updateHud();
  renderer.render(scene, camera);
}
renderer.setAnimationLoop(frame);

// test hook (local only)
if (location.protocol === 'file:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) window.__game = { Sfx, Music, S, R, startSolo, startSoloGuard, enterRoom, frame, setPath, THREE, camera, screenToWorld, grid: () => grid, endMatch, MY_UID, leaveRoom, cleanText };

// ================================================================ install as an app (website build only)
let installEvt = null;
const standalone = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true;
function refreshInstall() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  const canSW = 'serviceWorker' in navigator && document.querySelector('link[rel="manifest"]');
  $('installBtn').hidden = !(canSW && !standalone() && (installEvt || ios));
}
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; refreshInstall(); });
addEventListener('appinstalled', () => { installEvt = null; refreshInstall(); feed('Installed! Open Blindside from your home screen.', 'y'); });
$('installBtn').onclick = async () => {
  if (installEvt) { installEvt.prompt(); try { await installEvt.userChoice; } catch (e) {} installEvt = null; refreshInstall(); return; }
  $('installTip').hidden = !$('installTip').hidden;
};
if ('serviceWorker' in navigator && document.querySelector('link[rel="manifest"]') && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
refreshInstall();

startAttract();
showScreen('menu');
refreshMenu();
bootNet();
