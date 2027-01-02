'use strict';

// Working on another PC of the user's (v0.90): QWS as the other end of the line that a phone uses
// (devicelink.js, monitorshare.js). A PC is known by its public key, never by its address, and is
// paired once by comparing six digits; what this PC may do there is ticked there, per device.
// This replaces the remote sessions with a pairing code (v0.17), which was a password in the
// settings for everything at once.

const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const L = require('./devicelink');
const { PORT, ASK, isNear, ownAddresses } = require('./monitorshare');

const HEX32 = /^[0-9a-f]{64}$/;
const MAX = 8 * 1024 * 1024;
const LOOK_MS = 5000; // how often the others are looked at while QWS is in front; else
const CALM_MS = 20_000;
const SLOW_MS = 60_000; // a PC that is not there is looked for less and less often
const MOST = 12;
// What the view may send. Pairing and the screen are not among it.
const DO = new Set(['monitor', 'chat', 'picture', 'message', 'answer', 'control', 'files']);

function post(ip, port, url, body, ms) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: ip, port, path: url, method: 'POST', headers: { 'Content-Length': body.length }, agent: false }, (res) => {
      const parts = [];
      let n = 0;
      res.on('data', (d) => { n += d.length; if (n > MAX) req.destroy(new Error('too much')); else parts.push(d); });
      res.on('end', () => resolve([res.statusCode, Buffer.concat(parts)]));
      res.on('error', reject);
    });
    const t = setTimeout(() => req.destroy(new Error('no answer')), ms); // for all of it, however slowly it comes
    req.on('error', reject);
    req.on('close', () => clearTimeout(t));
    req.end(body);
  });
}
// One session, with whoever is at this address: { pub, pin, say(msg, ms) }. Messages go one at a
// time; after any fault the session is over and nothing is sent again.
async function connect(key, ip, port) {
  const mine = L.rawPublic(key);
  const json = async (o) => { const [s, b] = await post(ip, port, '/v2/hello', Buffer.from(JSON.stringify(o)), 6000); if (s !== 200) throw new Error(`HTTP ${s}`); return JSON.parse(b.toString('utf8')); };
  const one = await json({ pub: mine.toString('hex') });
  if (!HEX32.test(one.pub) || !HEX32.test(one.commit) || !/^[0-9a-f]{16}$/.test(one.sid)) throw new Error('not understood');
  const rand = crypto.randomBytes(32), two = await json({ sid: one.sid, rand: rand.toString('hex') });
  if (!HEX32.test(two.rand)) throw new Error('not understood');
  const theirs = Buffer.from(two.rand, 'hex');
  if (L.sha(theirs).toString('hex') !== one.commit) throw new Error('it chose its number after seeing ours');
  const pub = Buffer.from(one.pub, 'hex'), sid = Buffer.from(one.sid, 'hex');
  const k = L.derive(key, pub, mine, pub, rand, theirs); // throws on a worthless key
  let n = 0, over = false, turn = Promise.resolve();
  const send = async (msg, ms) => {
    if (over) throw Object.assign(new Error('over'), { unheard: true });
    try {
      const c = ++n, head = Buffer.alloc(16);
      sid.copy(head);
      head.writeBigUInt64BE(BigInt(c), 8);
      const [status, body] = await post(ip, port, '/v2/msg', Buffer.concat([head, L.seal(k.toQws, c, sid, Buffer.from(JSON.stringify(msg)))]), ms);
      if (status !== 200) throw Object.assign(new Error(`HTTP ${status}`), { unheard: status === 409 }); // 409: it knows no such session, and read nothing
      const plain = L.open(k.toDevice, c, sid, body);
      return plain[0] === 0x50 ? { picture: plain.subarray(1).toString('base64') } : JSON.parse(plain.subarray(1).toString('utf8'));
    } catch (e) { over = true; throw e; }
  };
  return { pub: one.pub, pin: k.pin, over: () => over, say: (msg, ms = 12_000) => { const p = turn.then(() => send(msg, ms)); turn = p.catch(() => {}); return p; } };
}
// QWS on this network: [{ ip, port, name }]. `own`: this PC's finder id, left out.
function find({ port = PORT, ms = 1300, nets = {}, extra = [], own = '' } = {}) {
  return new Promise((resolve) => {
    const got = new Map();
    const s = dgram.createSocket('udp4');
    const done = () => { try { s.close(); } catch { /* closed */ } resolve([...got.values()]); };
    s.on('error', done);
    s.on('message', (m, from) => {
      let j;
      try { j = JSON.parse(m.toString('utf8')); } catch { return; }
      if (j?.qws !== 1 || !(j.port > 0 && j.port < 65536) || !isNear(from.address) || (own && j.id === own) || got.has(String(j.id)) || got.size >= 20) return;
      got.set(String(j.id), { ip: from.address, port: j.port, name: cleanName(j.name || from.address) });
    });
    s.bind(0, () => {
      s.setBroadcast(true);
      const to = new Set(['255.255.255.255', ...extra]);
      for (const l of Object.values(nets)) for (const a of l || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) { const ip = a.address.split('.'), mask = a.netmask.split('.'); to.add(ip.map((x, i) => (Number(x) | (~Number(mask[i]) & 255))).join('.')); }
      for (const a of to) s.send(ASK, port, a, () => {});
      setTimeout(done, ms);
    });
  });
}
const cleanName = (s) => String(s || '').replace(/[^\p{L}\p{N} ._'()-]/gu, '').trim().slice(0, 40) || 'A PC';
const isIp = (ip) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(String(ip)) && String(ip).split('.').every((n) => Number(n) < 256);

// The figures of one PC, short: for the list of all, here and on a phone or a Switch. No chat.
function brief(d) {
  const n = (x) => Math.round(Number(x) || 0), t = (x, l) => String(x || '').toWellFormed().slice(0, l);
  return { busy: !!d.busy, label: t(d.label, 60), model: t(d.model, 60), steps: n(d.steps), seconds: n(d.seconds), project: t(d.project, 60), title: t(d.title, 90), waiting: !!d.ask, gpus: (Array.isArray(d.gpus) ? d.gpus : []).slice(0, 4).map((g) => ({ name: t(g?.name, 24), util: n(g?.util), temp: n(g?.temp) })), cpu: d.cpu ? { pct: n(d.cpu.pct), temp: n(d.cpu.temp) } : null };
}

// deps: key(): this PC's private key; file: where the PCs are kept; name(): this PC's name; nets(): the
// network cards; changed(list): something is new for the list; front(): is QWS looked at?
function createPeers({ key, file, name, nets = () => ({}), changed = () => {}, front = () => true, own = '', port = PORT, extra = [] }) {
  let peers = [];
  try { peers = (JSON.parse(fs.readFileSync(file, 'utf8')).peers || []).filter((p) => HEX32.test(p?.pub)).map((p) => ({ pub: p.pub, name: cleanName(p.name), ip: isIp(p.ip) ? p.ip : '', home: isIp(p.home) ? p.home : '', away: isIp(p.away) ? p.away : '', port: Number(p.port) || PORT, seen: Number(p.seen) || 0 })); } catch { /* none yet */ }
  const live = new Map(); // pub → { eyes, hands: sessions, state, data, at, ms, tried }
  let stopped = false, pairing = null;
  const save = () => { fs.writeFileSync(`${file}.new`, JSON.stringify({ peers }), { mode: 0o600 }); fs.renameSync(`${file}.new`, file); };
  const of = (pub) => peers.find((p) => p.pub === pub);
  const now = (p) => { let l = live.get(p.pub); if (!l) live.set(p.pub, (l = { eyes: null, hands: null, state: 'finding', data: null, ms: 0 })); return l; };
  const list = () => peers.map((p) => { const l = now(p); return { id: p.pub, name: p.name, ip: p.ip, state: l.state, seen: p.seen, ms: l.ms, away: !!p.ip && p.ip === p.away, old: !!l.data && !l.data.project && l.data.project !== '', ...(l.data ? brief(l.data) : {}), may: l.data ? { answer: !!l.data.mayAnswer, chat: !!l.data.mayChat, write: !!l.data.mayWrite, control: !!l.data.mayControl } : {} }; });
  const tell = () => changed(list());

  // A session with this very PC, wherever it is: where it was last, at home, over Tailscale; then by calling out.
  async function reach(p, far = true) {
    for (const ip of new Set([p.ip, p.home, p.away])) {
      if (!ip) continue;
      const s = await connect(key(), ip, p.port).catch(() => null);
      if (s?.pub === p.pub) { p.ip = ip; return s; }
    }
    if (!far) return null;
    // By calling out: those of its name; now and then all, it may have another name by now.
    const all = (p.calls = (p.calls || 0) + 1) % 6 === 0;
    for (const f of await find({ port, nets: nets(), extra, own })) {
      if (!all && f.name !== p.name) continue;
      const s = await connect(key(), f.ip, f.port).catch(() => null);
      if (s?.pub === p.pub) { p.ip = f.ip; p.port = f.port; return s; }
    }
    return null;
  }
  // `which`: 'eyes' for what is asked all the time, 'hands' for what the user does, so that one never waits for the other.
  async function session(p, which, far = true, wide = false) {
    const l = now(p);
    if (l[which] && !l[which].over()) return l[which];
    wide ||= far && !l[`${which}Coming`];
    l[`${which}Coming`] ||= reach(p, far).finally(() => { l[`${which}Coming`] = null; });
    l[which] = await l[`${which}Coming`];
    if (!l[which] && far && !wide) return session(p, which, true, true); // it joined a search that did not call out
    return l[which];
  }
  async function look(p, far = true) {
    const l = now(p), t = Date.now();
    if (l.looking) return l.looking;
    return (l.looking = (async () => {
      let d = null;
      try { const s = await session(p, 'eyes', far); d = s ? await s.say({ do: 'monitor' }, 8000) : null; } catch { l.eyes = null; }
      if (!of(p.pub)) return null;
      const was = l.state;
      if (d?.phase) {
        l.state = 'live'; l.data = d; l.ms = Date.now() - t;
        const before = JSON.stringify([p.name, p.home, p.away, p.ip, p.port]);
        p.name = cleanName(d.pc || p.name);
        if (isIp(d.at?.home?.[0])) p.home = d.at.home[0];
        p.away = isIp(d.at?.away) ? d.at.away : '';
        const late = Date.now() - p.seen > 600_000;
        p.seen = Date.now();
        if (late || JSON.stringify([p.name, p.home, p.away, p.ip, p.port]) !== before) save();
      } else { l.state = d?.error === 'pair' ? 'unpaired' : 'lost'; l.data = null; if (was === 'live') save(); }
      tell();
      return d;
    })().finally(() => { l.looking = null; }));
  }
  // Each PC has a beat of its own: one that is off does not hold up the others.
  const beats = new Map(); // pub → { t, misses }
  function beat(p) {
    if (stopped || beats.has(p.pub)) return;
    const b = { t: null, misses: 0 };
    beats.set(p.pub, b);
    const go = async () => {
      const d = await look(p, b.misses % 3 === 0).catch(() => null); // one that failed is no reason to stop
      if (stopped || beats.get(p.pub) !== b) return;
      b.misses = d?.phase || d?.error ? 0 : b.misses + 1;
      const every = front() ? LOOK_MS : CALM_MS;
      b.t = setTimeout(go, b.misses ? Math.min(SLOW_MS, Math.max(every, LOOK_MS * 2 ** Math.min(4, b.misses - 1))) : every);
      b.t.unref?.();
    };
    b.t = setTimeout(go, 50);
    b.t.unref?.();
  }
  function rest(pub) { clearTimeout(beats.get(pub)?.t); beats.delete(pub); }
  function start() { for (const p of peers) beat(p); }
  // One message of the user's or of the view, to this very PC. Never sent twice by itself.
  async function say(pub, msg) {
    const p = of(pub);
    if (!p || !DO.has(msg?.do)) return { error: 'This PC is not in the list.' };
    if (msg.do === 'monitor') return (await look(p)) || { lost: true };
    const act = ['message', 'answer', 'control'].includes(msg.do) && msg.op !== 'menu', which = act ? 'hands' : 'eyes';
    for (let again = false; ; again = true) {
      const s = await session(p, which).catch(() => null);
      if (!s) return { lost: true, sent: false };
      // Only what was surely not heard is said again, on a new session, once.
      try { return await s.say(msg, act ? 45_000 : 12_000); } catch (e) { if (now(p)[which] === s) now(p)[which] = null; if (!e.unheard || again) return { lost: true, sent: act && !e.unheard }; }
    }
  }

  // ---------- pairing: the same digits on both screens, allowed there, confirmed here ----------
  function pairStop() { pairing = null; }
  async function pair(ip, toPort, heard = '') {
    const mine = (pairing = { state: 'asking', name: cleanName(heard || ip), ip, port: toPort });
    const on = () => pairing === mine;
    (async () => {
      let s = null, lost = 0;
      while (on()) {
        try {
          s ||= await connect(key(), ip, toPort);
          if (own && s.pub === L.rawPublic(key()).toString('hex')) { mine.state = 'self'; return; }
          const r = await s.say({ do: 'pair', name: name() });
          lost = 0;
          if (r.pc) mine.name = cleanName(r.pc);
          if (r.state === 'waiting') { mine.compared = s.pin; Object.assign(mine, { state: 'waiting', pin: s.pin, pub: s.pub }); } // always our own digits
          else if (r.state === 'allowed') {
            if (of(s.pub)) { keep(s, mine); mine.state = 'kept'; return; }
            if (peers.length >= MOST) { mine.state = 'full'; return; }
            if (mine.compared !== s.pin) { mine.state = 'known'; return; } // it knows this PC, but nobody has compared anything now
            Object.assign(mine, { state: 'confirm', pin: s.pin, pub: s.pub, session: s });
            return;
          } else mine.state = r.state === 'busy' ? 'busy' : r.state === 'refused' ? 'refused' : 'asking';
          if (mine.state === 'refused') return;
        } catch { s = null; if (++lost >= 4) { mine.state = 'none'; return; } await new Promise((r) => setTimeout(r, 1500)); }
        await new Promise((r) => setTimeout(r, 900));
      }
    })();
    return pairState();
  }
  const pairState = () => (pairing ? { state: pairing.state, name: pairing.name, pin: pairing.pin || '', pub: pairing.state === 'kept' ? pairing.pub : undefined } : { state: 'off' });
  function keep(s, at) {
    const old = of(s.pub), p = old || { pub: s.pub, home: '', away: '', seen: 0 };
    Object.assign(p, { name: at.name, ip: at.ip, port: at.port, seen: Date.now() });
    at.pub = s.pub;
    if (!old) peers = [...peers, p];
    save();
    now(p).state = 'finding';
    tell();
    rest(p.pub);
    beat(p);
  }
  function confirm() {
    if (pairing?.state !== 'confirm') return pairState();
    keep(pairing.session, pairing);
    pairing.state = 'kept';
    return pairState();
  }
  function forget(pub) { rest(pub); peers = peers.filter((p) => p.pub !== pub); live.delete(pub); save(); tell(); }
  return {
    list, say, pair, pairState, pairStop, confirm, forget, start,
    find: () => find({ port, nets: nets(), extra, own }),
    look: (pub) => { const p = of(pub); return p ? look(p) : null; },
    // For a device of this PC: the figures of the others, as they were seen last.
    briefs: () => peers.map((p) => { const l = now(p); return { name: p.name, on: l.state === 'live', seen: p.seen, ...(l.data ? brief(l.data) : {}) }; }),
    stop() { stopped = true; for (const pub of [...beats.keys()]) rest(pub); pairing = null; }
  };
}

// The settings of a version before v0.90: remote sessions with a pairing code are PCs paired with
// six digits now. The codes, which were passwords for everything, go; the addresses stay, to pair
// them again. Where other PCs were let in, the sharing is switched on in its place, but not when
// that would let devices back in that were shut out with it: then the user is told. True: changed.
function migrate(s) {
  if (!s.devices && !s.remoteAccess) return false;
  const share = s.monitorShare || {}, known = Array.isArray(share.devices) ? share.devices : [];
  if (s.remoteAccess?.enabled && !share.enabled) { if (known.length) s.shareNote = true; else s.monitorShare = { ...share, enabled: true, devices: known }; }
  s.pairAgain = (Array.isArray(s.devices) ? s.devices : []).map((d) => { try { return { name: String(d.name || '').slice(0, 40), host: new URL(d.url).hostname }; } catch { return null; } }).filter(Boolean).slice(0, MOST);
  delete s.devices;
  delete s.remoteAccess;
  return true;
}

module.exports = { migrate, createPeers, connect, find, brief, isIp, cleanName, ownAddresses, DO };
