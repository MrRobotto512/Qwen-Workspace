'use strict';

// The monitor on another screen (v0.82), made for a Nintendo Switch on the same network. Unlike
// Remote sessions (remote.js) it can only look: one address gives the figures of the monitor, no
// conversation, no file, and nothing can be sent in. Off by default. A device brings its own
// random key; the user allows it once here, after comparing four digits on both screens, and only
// a fingerprint of the key is kept. Devices find QWS with a small broadcast (UDP, same port).

const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');

const PORT = 8932;
const SELF = crypto.randomBytes(8).toString('hex'); // a PC on cable and Wi-Fi answers from two addresses: this tells that it is one
const ASK = 'QWS-MONITOR?';
const KEY = /^[0-9a-f]{64}$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const idOf = (key) => sha(`device:${key}`);
// The four digits both screens show.
const pinOf = (key) => String(parseInt(sha(`pin:${key}`).slice(0, 8), 16) % 10000).padStart(4, '0');
// Same network only: private, link-local and Tailscale addresses.
function isNear(address) {
  const a = String(address || '').replace(/^::ffff:/, '').toLowerCase();
  return /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(a) || a === '::1' || /^f[cd][0-9a-f]{2}:|^fe80:/.test(a);
}
const cleanName = (s) => String(s || '').replace(/[^\p{L}\p{N} ._'()-]/gu, '').trim().slice(0, 40) || 'A device';

// deps: { devices(): [{ id, name }], allow({ id, name }), ask({ name, pin }): Promise<boolean>, snapshot(): Promise<object>, name(): string }
function createHandler(deps, now = Date.now) {
  let pending = null; // { id, pin }
  const refused = new Map(); // id → until when it is not asked again
  let quietUntil = 0;
  return async (req, res) => {
    const send = (code, body) => { const t = JSON.stringify(body); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(t), Connection: 'close' }); res.end(t); };
    try {
      if (!isNear(req.socket.remoteAddress)) return send(403, { error: 'Only devices on this network' });
      const key = String(req.headers['x-qws-device'] || '');
      if (!KEY.test(key)) return send(400, { error: 'No device key' });
      const id = idOf(key);
      const known = deps.devices().some((d) => d.id === id);
      const { pathname, searchParams } = new URL(req.url, 'http://local');
      if (req.method === 'GET' && pathname === '/monitor') return known ? send(200, await deps.snapshot()) : send(401, { error: 'pair' });
      if (req.method === 'POST' && pathname === '/pair') {
        if (known) return send(200, { state: 'allowed', pc: deps.name() });
        if ((refused.get(id) || 0) > now()) return send(200, { state: 'refused', pc: deps.name() });
        if (pending) return send(200, pending.id === id ? { state: 'waiting', pin: pending.pin, pc: deps.name() } : { state: 'busy', pc: deps.name() });
        if (quietUntil > now()) return send(200, { state: 'busy', pc: deps.name() }); // no stream of questions
        const name = cleanName(searchParams.get('name'));
        pending = { id, pin: pinOf(key) };
        deps.ask({ name, pin: pending.pin }).catch(() => false).then((yes) => {
          pending = null;
          if (yes) return deps.allow({ id, name });
          refused.set(id, now() + 60_000);
          quietUntil = now() + 10_000;
          if (refused.size > 50) refused.clear();
        });
        return send(200, { state: 'waiting', pin: pinOf(key), pc: deps.name() });
      }
      return send(404, { error: 'Not found' });
    } catch (e) {
      return send(500, { error: String(e.message || e).slice(0, 200) });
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
    u.send(JSON.stringify({ qws: 1, id: SELF, name: deps.name(), port }), from.port, from.address, () => {});
  });
  u.bind(port);
  finder = u;
}
const state = () => ({ running: !!server, port: PORT, problem });

module.exports = { PORT, ASK, idOf, pinOf, isNear, cleanName, createHandler, sync, stop, state };
