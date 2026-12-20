// Ways to reach other players, all behind the same small API
// (presence / peers / onPeers / join / leave / connected).
// Order of preference:
//  1. claude.ai (the page runs inside an artifact frame): the platform's `room`.
//     Public MQTT brokers are usually blocked there anyway.
//  2. everywhere else: public MQTT brokers, all at once (see MqttHub)
//  3. claude room as a late fallback if no broker answers
//  4. local development: a BroadcastChannel stand-in between tabs
export async function getRoomApi() {
  const local = location.protocol === 'file:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  let framed = false;
  try { framed = window.top !== window; } catch (e) { framed = true; }
  // Only an embedded page can be a claude.ai artifact, so a standalone site
  // does not wait for it.
  if (framed) {
    for (let i = 0; i < 25 && !hasClaude(); i++) await sleep(100);
    if (hasClaude()) {
      const room = await claudeRoom(20000);
      if (room) return room;
    }
  }
  if (window.mqtt && !window.BS_NO_MQTT) {
    const room = await connectMqtt();
    if (room) return room;
  }
  if (!framed && hasClaude()) {
    const room = await claudeRoom(8000);
    if (room) return room;
  }
  return local ? new MockRoom('lobby', rid(16)) : null;
}
function hasClaude() { return !!(window.claude && typeof window.claude.use === 'function'); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function claudeRoom(timeout) {
  try { return await Promise.race([window.claude.use('room'), sleep(timeout).then(() => null)]); } catch (e) { return null; }
}

// ---------------------------------------------------------------- MQTT
// Every player connects to all brokers in the list and publishes to every one
// that is up; messages are de-duplicated by a per-sender sequence number. So
// two players meet as long as they share any one working broker, and a broker
// that dies mid-match costs nothing while another is still up.
const BROKERS = window.BS_BROKERS || [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081',
];
const PREFIX = 'blindside-game/v1';

function connectMqtt() {
  return new Promise((resolve) => {
    const hub = new MqttHub();
    let done = false;
    const finish = (ok) => {
      if (done) return; done = true;
      if (ok) resolve(hub.room('lobby'));
      else { hub.close(); resolve(null); }
    };
    hub.onFirstConnect = () => finish(true);
    hub.start(BROKERS);
    setTimeout(() => finish(hub.connected()), 9000);
  });
}

class MqttHub {
  constructor() {
    this.peer = rid(16);
    this.rooms = new Map();
    this.clients = [];
    this.seq = 0;
    this.last = new Map(); // peer -> highest sequence seen
    this.connSubs = new Set();
    this.wasUp = false;
  }
  start(urls) {
    for (const url of urls) {
      let client;
      try {
        client = window.mqtt.connect(url, { clientId: 'bs_' + rid(12), clean: true, connectTimeout: 8000, reconnectPeriod: 4000, keepalive: 20 });
      } catch (e) { continue; }
      this.clients.push(client);
      client.on('connect', () => {
        for (const r of this.rooms.values()) r._subscribe(client);
        for (const r of this.rooms.values()) r._send(true);
        this._state();
        if (this.onFirstConnect) { const f = this.onFirstConnect; this.onFirstConnect = null; f(); }
      });
      client.on('offline', () => this._state());
      client.on('close', () => this._state());
      client.on('error', () => {});
      client.on('message', (topic, buf) => this._message(topic, buf));
    }
  }
  _message(topic, buf) {
    // topic: PREFIX/<room>/p/<peer>
    const parts = topic.split('/');
    const room = this.rooms.get(parts[parts.length - 3]);
    const peer = parts[parts.length - 1];
    if (!room || peer === this.peer) return;
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    // the same message usually arrives once per broker: keep the first copy
    const key = room.name + '/' + peer;
    if (typeof msg.s === 'number') {
      const prev = this.last.get(key);
      // a much lower number means the sender reloaded the page
      if (prev !== undefined && msg.s <= prev && prev - msg.s < 5000) return;
      this.last.set(key, msg.s);
    }
    room._msg(peer, msg);
  }
  publish(topic, body) {
    const data = JSON.stringify({ ...body, s: ++this.seq });
    for (const c of this.clients) if (c.connected) { try { c.publish(topic, data, { qos: 0 }); } catch (e) {} }
  }
  connected() { return this.clients.some((c) => c.connected); }
  _state() {
    const up = this.connected();
    if (up === this.wasUp) return;
    this.wasUp = up;
    for (const f of this.connSubs) f(up);
  }
  room(name) {
    if (this.rooms.has(name)) return this.rooms.get(name);
    const r = new MqttRoom(this, name);
    this.rooms.set(name, r);
    return r;
  }
  close() { for (const c of this.clients) { try { c.end(true); } catch (e) {} } this.clients = []; }
}

class MqttRoom {
  constructor(hub, name) {
    this.hub = hub; this.name = name; this.peer = hub.peer;
    this.base = `${PREFIX}/${name}/p`;
    this.mine = {}; this.dirty = {}; this.others = new Map(); this.subs = new Set();
    this.snap = Object.freeze([]);
    for (const c of hub.clients) if (c.connected) this._subscribe(c);
    this._send(true);
    this.hb = setInterval(() => this._send(true), 1000);
    this.pr = setInterval(() => {
      const t = Date.now(); let ch = false;
      for (const [k, v] of this.others) if (t - v.seen > 4500) { this.others.delete(k); ch = true; }
      if (ch) this._rebuild();
    }, 700);
    this._rebuild();
  }
  _subscribe(client) { try { client.subscribe(this.base + '/+', { qos: 0 }); } catch (e) {} }
  _msg(peer, m) {
    if (typeof peer !== 'string' || peer.length > 40) return;
    if (m.bye) { if (this.others.delete(peer)) this._rebuild(); return; }
    const prev = this.others.get(peer);
    let pres;
    if (m.full && typeof m.full === 'object') pres = m.full;
    else if (m.pr && typeof m.pr === 'object') {
      if (!prev) return; // wait for the next full state
      pres = { ...prev.presence };
      for (const k in m.pr) { if (m.pr[k] === null) delete pres[k]; else pres[k] = m.pr[k]; }
    } else return;
    const same = prev && JSON.stringify(prev.presence) === JSON.stringify(pres);
    this.others.set(peer, { presence: same ? prev.presence : Object.freeze(pres), updatedAt: same ? prev.updatedAt : Date.now(), seen: Date.now() });
    if (!same || !prev) this._rebuild();
  }
  _send(full) {
    if (!this.hub.connected()) return;
    if (!full && !Object.keys(this.dirty).length) return;
    const body = full ? { full: this.mine } : { pr: this.dirty };
    this.dirty = {};
    this.hub.publish(`${this.base}/${this.peer}`, body);
  }
  _rebuild() {
    const list = [{ peer: this.peer, by: null, isMe: true, sameTab: true, kind: 'viewer', guest: false, presence: this._mineFrozen || (this._mineFrozen = Object.freeze({ ...this.mine })), updatedAt: Date.now() }];
    for (const [k, v] of this.others) list.push({ peer: k, by: null, isMe: false, sameTab: false, kind: 'viewer', guest: false, presence: v.presence, updatedAt: v.updatedAt });
    this.snap = Object.freeze(list);
    if (!this._notify) {
      this._notify = true;
      requestAnimationFrame(() => { this._notify = false; for (const f of this.subs) f({ peers: this.snap, joined: [], left: [], updated: [] }); });
    }
  }
  presence(patch) {
    for (const k in patch) { if (patch[k] === null) delete this.mine[k]; else this.mine[k] = patch[k]; this.dirty[k] = patch[k]; }
    this._mineFrozen = null;
    this._rebuild();
    if (!this._pending) { this._pending = true; setTimeout(() => { this._pending = false; this._send(false); }, 45); }
    return Promise.resolve();
  }
  peers() { return this.snap; }
  onPeers(fn) { this.subs.add(fn); setTimeout(() => fn({ peers: this.snap, joined: this.snap, left: [], updated: [] })); return () => this.subs.delete(fn); }
  connected() { return this.hub.connected(); }
  onConnection(fn) { this.hub.connSubs.add(fn); setTimeout(() => fn(this.connected())); return () => this.hub.connSubs.delete(fn); }
  emit() { return Promise.resolve(); }
  on() { return () => {}; }
  join(name) { return Promise.resolve(this.hub.room(name)); }
  leave() {
    this.hub.publish(`${this.base}/${this.peer}`, { bye: 1 });
    for (const c of this.hub.clients) { try { c.unsubscribe(this.base + '/+'); } catch (e) {} }
    clearInterval(this.hb); clearInterval(this.pr); this.subs.clear(); this.others.clear();
    this.hub.rooms.delete(this.name);
    return Promise.resolve();
  }
}

export function rid(n = 8) {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < n; i++) s += a[(Math.random() * a.length) | 0];
  return s;
}

class MockRoom {
  constructor(name, peer) {
    this.name = name;
    this.peer = peer;
    this.mine = {};
    this.others = new Map();
    this.subs = new Set();
    this.snap = Object.freeze([]);
    this.ch = new BroadcastChannel('mockroom:' + name);
    this.ch.onmessage = (e) => this._msg(e.data);
    this._sendT = 0;
    this._rebuild();
    this.hb = setInterval(() => this._send(), 800);
    this.pr = setInterval(() => {
      const now = Date.now();
      let ch = false;
      for (const [k, v] of this.others) if (now - v.seen > 2500) { this.others.delete(k); ch = true; }
      if (ch) this._rebuild();
    }, 500);
    this._send();
  }
  _msg(d) {
    if (d.t === 'bye') { this.others.delete(d.peer); this._rebuild(); return; }
    if (d.t !== 'p') return;
    const prev = this.others.get(d.peer);
    const same = prev && JSON.stringify(prev.presence) === JSON.stringify(d.presence);
    this.others.set(d.peer, {
      presence: same ? prev.presence : Object.freeze(d.presence),
      updatedAt: same ? prev.updatedAt : Date.now(),
      seen: Date.now(),
    });
    if (!same || !prev) this._rebuild();
  }
  _send() {
    try { this.ch.postMessage({ t: 'p', peer: this.peer, presence: this.mine }); } catch (e) {}
  }
  _rebuild() {
    const list = [{ peer: this.peer, by: null, isMe: true, sameTab: true, kind: 'viewer', guest: false, presence: this._mineFrozen || (this._mineFrozen = Object.freeze({ ...this.mine })), updatedAt: Date.now() }];
    for (const [k, v] of this.others) list.push({ peer: k, by: null, isMe: false, sameTab: false, kind: 'viewer', guest: false, presence: v.presence, updatedAt: v.updatedAt });
    this.snap = Object.freeze(list);
    for (const f of this.subs) f({ peers: this.snap, joined: [], left: [], updated: [] });
  }
  presence(patch) {
    for (const k in patch) { if (patch[k] === null) delete this.mine[k]; else this.mine[k] = patch[k]; }
    this._mineFrozen = null;
    if (!this._pending) {
      this._pending = true;
      setTimeout(() => { this._pending = false; this._send(); this._rebuild(); }, 33);
    }
    return Promise.resolve();
  }
  peers() { return this.snap; }
  onPeers(fn) { this.subs.add(fn); setTimeout(() => fn({ peers: this.snap, joined: this.snap, left: [], updated: [] })); return () => this.subs.delete(fn); }
  connected() { return true; }
  onConnection(fn) { setTimeout(() => fn(true)); return () => {}; }
  emit() { return Promise.resolve(); }
  on() { return () => {}; }
  join(name) { return Promise.resolve(new MockRoom(name, this.peer)); }
  leave() {
    try { this.ch.postMessage({ t: 'bye', peer: this.peer }); } catch (e) {}
    clearInterval(this.hb); clearInterval(this.pr); this.ch.close(); this.subs.clear();
    return Promise.resolve();
  }
}
