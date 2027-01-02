'use strict';

// The monitor on another screen (v0.82), made for a Nintendo Switch on the same network: the
// figures, the plan and the pictures of the task and, where the user allows it for that device,
// answers to what QWS asks. Off by default. Each device is allowed once here, after comparing six
// digits on both screens; only its public key is kept. Everything but the search is encrypted
// (devicelink.js). Devices find QWS with a small broadcast (UDP, same port).
//
// Unlike Remote sessions (remote.js) it starts nothing: no conversation can be read, no message
// sent, and an answer counts only for the question it was given for, while that is open.

const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const { createLink } = require('./devicelink');
const brief = (d) => require('./peers').brief(d); // it needs this file too

const PORT = 8932;
const SELF = crypto.randomBytes(8).toString('hex'); // a PC on cable and Wi-Fi answers from two addresses: this tells that it is one
const ASK = 'QWS-MONITOR?';
// Same network only: private, link-local and Tailscale addresses.
function isNear(address) {
  const a = String(address || '').replace(/^::ffff:/, '').toLowerCase();
  return /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(a) || a === '::1' || /^f[cd][0-9a-f]{2}:|^fe80:/.test(a);
}
// Where a device finds this PC: at home, and over Tailscale from anywhere. Virtual networks of
// Docker, WSL and the like are left out by their names.
function ownAddresses(nets) {
  const all = Object.entries(nets || {}).flatMap(([name, l]) => (l || []).filter((a) => (a.family === 'IPv4' || a.family === 4) && !a.internal).map((a) => ({ name, ip: a.address })));
  const tail = all.find((a) => /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.ip));
  const home = all.filter((a) => a !== tail && isNear(a.ip) && !/^169\./.test(a.ip) && !/docker|veth|vethernet|wsl|virtualbox|vmware|hyper-v|^br-/i.test(a.name)).map((a) => a.ip);
  return { home: home.slice(0, 3), away: tail?.ip || '' };
}
const cleanName = (s) => String(s || '').replace(/[^\p{L}\p{N} ._'()-]/gu, '').trim().slice(0, 40) || 'A device';
// Texts as every JSON reader takes them: no half characters, no control characters.
const clean = (_k, v) => (typeof v === 'string' ? v.toWellFormed().replace(/[\0-\x08\x0b-\x1f\x7f]/g, '') : v);
const readAll = (req, limit) => new Promise((resolve, reject) => {
  const parts = [];
  let n = 0;
  req.on('data', (d) => { n += d.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else parts.push(d); });
  req.on('end', () => resolve(Buffer.concat(parts)));
  req.on('error', reject);
});

// deps: { privateKey(), devices(): [{ id, name, answer }], allow({ id, name, answer }), ask({ name, pin }): Promise<'look'|'answer'|false>,
//         chat(): Promise<{ id, title, entries }>, message({ id, mid, text, device }): Promise<object>,
//         files({ op, path, … }): Promise<object|Buffer> (devicefiles.js),
//         screen({ op, … }, name): Promise<object|Buffer> (screenshare.js),
//         control({ op, id, name, github, device }): Promise<object>, addresses(): { home, away }, update: { offer(), chunk(at) } (switchapp.js), snapshot(): Promise<object>, picture(name): Promise<Buffer|null>, answer({ id, value, device }): Promise<object>, name(): string }
function createHandler(deps, now = Date.now) {
  const link = createLink({ privateKey: deps.privateKey, known: (id) => deps.devices().some((d) => d.id === id), now });
  let pending = null; // { id, pin }: one question to the user at a time
  const refused = new Map(); // id → until when it is not asked again
  let quietUntil = 0;
  let noes = 0; // refusals in a row: each makes the pause longer
  const pair = (s, name) => {
    const pc = deps.name();
    if ((refused.get(s.id) || 0) > now()) return { state: 'refused', pc };
    if (pending) return pending.pin === s.pin && pending.id === s.id ? { state: 'waiting', pin: pending.pin, pc } : { state: 'busy', pc }; // the digits belong to one session
    if (quietUntil > now()) return { state: 'busy', pc }; // no stream of questions
    const who = { id: s.id, name: cleanName(name) };
    pending = { id: s.id, pin: s.pin };
    deps.ask({ name: who.name, pin: s.pin }).catch(() => false).then((may) => {
      pending = null;
      if (may === 'look' || may === 'answer') { noes = 0; return deps.allow({ ...who, answer: may === 'answer' }); }
      refused.set(s.id, now() + 60_000);
      quietUntil = now() + [10_000, 60_000, 600_000][Math.min(noes++, 2)];
      if (refused.size > 50) refused.clear();
    });
    return { state: 'waiting', pin: s.pin, pc };
  };
  const act = async (s, msg) => {
    const device = deps.devices().find((d) => d.id === s.id);
    if (msg.do === 'pair') return device ? { state: 'allowed', pc: deps.name() } : pair(s, msg.name);
    if (!device) return { error: 'pair' };
    if (msg.do === 'monitor') {
      const all = await deps.snapshot();
      // A risky step: with a warning where this device may allow it, else for the PC.
      if (all.ask?.warn && !device.risky) all.ask = { ...all.ask, onPC: 'This could delete, overwrite or start something. Decide on the PC, or let this device allow risky steps in QWS (Settings, Remote sessions).' };
      // Who may not answer learns only that there is a question.
      if (all.ask && !device.answer) all.ask = { id: all.ask.id };
      if (!device.chat) delete all.title; // what the chat is about
      return { ...all, mayAnswer: !!device.answer, mayChat: !!device.chat, mayWrite: !!device.write, mayControl: !!device.control, mayScreen: !!device.screen, mayFiles: !!device.files, at: deps.addresses() };
    }
    // This PC and the user's others (peers.js): the figures, and what they work on where the chat may be seen.
    if (msg.do === 'pcs') {
      const own = brief(await deps.snapshot());
      return { pcs: [{ name: deps.name(), here: true, on: true, ...own }, ...(deps.pcs?.() || [])].map((p) => (device.chat ? p : { ...p, title: '', ...(p.here ? {} : { project: '' }) })) };
    }
    if (msg.do === 'picture') return (await deps.picture(String(msg.name || ''))) || { error: 'This picture is gone' };
    if (msg.do === 'message') return device.write ? deps.message({ id: String(msg.id || ''), mid: String(msg.mid || '').slice(0, 40), text: String(msg.text || ''), device: device.name }) : { error: 'This device may not write' };
    if (msg.do === 'control') return device.control ? deps.control({ op: String(msg.op || ''), id: String(msg.id || ''), name: String(msg.name || '').slice(0, 200), github: String(msg.github || ''), device: device.name }) : { error: 'This device may not steer QWS' };
    if (msg.do === 'files') return device.files ? deps.files({ op: String(msg.op || ''), path: String(msg.path || ''), q: String(msg.q || '').slice(0, 200), rev: String(msg.rev || ''), in: String(msg.in || '') }) : { error: 'This PC may not see the files', right: true };
    if (msg.do === 'screen') return device.screen ? deps.screen({ op: String(msg.op || ''), id: String(msg.id || ''), x: msg.x, y: msg.y, w: msg.w, h: msg.h, px: msg.px, fresh: !!msg.fresh, events: msg.events }, `${device.name} (${device.id.slice(0, 4)})`) : { error: 'This device may not see the screen' };
    if (msg.do === 'chat') {
      if (!device.chat) return { error: 'This device may not show the chat' };
      const chat = await deps.chat(!!msg.full);
      if (chat.error) return chat;
      const rev = crypto.createHash('sha1').update(JSON.stringify(chat)).digest('hex').slice(0, 16);
      return msg.rev === rev ? { rev, same: true } : { rev, ...chat };
    }
    if (msg.do === 'update') return msg.at === undefined ? deps.update.offer() : deps.update.chunk(msg.at) || { error: 'begin the update anew' };
    if (msg.do === 'answer') return device.answer ? deps.answer({ id: String(msg.id || ''), value: msg.value, shown: msg.shown, device: device.name, risky: !!device.risky }) : { error: 'This device may only look' };
    return { error: 'Unknown request' };
  };
  return async (req, res) => {
    const send = (code, body, type = 'application/json; charset=utf-8') => { const t = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)); res.writeHead(code, { 'Content-Type': type, 'Content-Length': t.length, Connection: 'close' }); res.end(t); };
    try {
      if (!isNear(req.socket.remoteAddress)) return send(403, { error: 'Only devices on this network' });
      if (req.method !== 'POST' || !/^\/v2\/(hello|msg)$/.test(req.url)) return send(404, { error: 'Not found. A device that shows this needs the newest QWS Monitor app.' });
      const body = await readAll(req, req.url === '/v2/msg' ? 256 * 1024 : 16 * 1024);
      if (req.url === '/v2/hello') {
        const r = link.hello(JSON.parse(body.toString('utf8')));
        return r ? send(200, r) : send(409, { error: 'begin anew' });
      }
      const got = link.receive(body);
      if (!got) return send(409, { error: 'begin anew' });
      const out = await act(got.session, JSON.parse(got.plain.toString('utf8')));
      // One byte says what follows: J for JSON, P for a picture (JPEG).
      return send(200, got.reply(Buffer.isBuffer(out) ? Buffer.concat([Buffer.from('P'), out]) : Buffer.from(`J${JSON.stringify(out, clean)}`)), 'application/octet-stream');
    } catch {
      return send(400, { error: 'Not understood' });
    }
  };
}

let server = null;
let finder = null;
let problem = '';
function stop() {
  server?.close();
  server?.closeAllConnections?.();
  try { finder?.close(); } catch { /* not open */ }
  server = finder = null;
}
// Runs while it is switched on in the settings.
function sync(settings, deps, { port = PORT, log = () => {} } = {}) {
  const on = !!settings?.monitorShare?.enabled;
  if (!on) { problem = ''; return stop(); }
  if (server) return;
  problem = '';
  const s = http.createServer({ requestTimeout: 10_000, headersTimeout: 5000 }, createHandler(deps));
  s.maxConnections = 20;
  s.on('error', (e) => { problem = e.code === 'EADDRINUSE' ? `Port ${port} is used by another program (or another QWS window).` : e.message; log(`monitor sharing: ${e.message}`); if (server === s) stop(); });
  s.listen(port);
  server = s;
  const u = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  u.on('error', (e) => { log(`monitor sharing, finder: ${e.message}`); try { u.close(); } catch { /* closed */ } if (finder === u) finder = null; });
  u.on('message', (msg, from) => {
    if (msg.length > 64 || !msg.toString('latin1').startsWith(ASK) || !isNear(from.address)) return;
    u.send(JSON.stringify({ qws: 1, v: 2, id: SELF, name: deps.name(), port }), from.port, from.address, () => {});
  });
  u.bind(port);
  finder = u;
}
const state = () => ({ running: !!server, port: PORT, problem });

module.exports = { PORT, ASK, SELF, isNear, ownAddresses, cleanName, createHandler, sync, stop, state };
