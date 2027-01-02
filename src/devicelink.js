'use strict';

// A private line to a small device on the same network (v0.83), for the monitor on a Switch now
// that it can also show pictures and answer questions. Both sides have a lasting X25519 key pair;
// a session takes fresh random numbers from both, and everything after that is AES-256-GCM with a
// counter that only goes up: nobody else on the network can read it, change it or send it again.
//
// Hello, in two steps, so that nobody in between can choose a number that makes the digits match:
//   1. device → { pub }                   QWS → { sid, pub, commit }   commit = SHA-256(rand of QWS)
//   2. device → { sid, rand }             QWS → { rand }
// Keys: HKDF-SHA256(X25519, salt = device rand + QWS rand, info = "qws-monitor 2" + both public keys).
// The six digits on both screens come from the same four values.
// A message is: sid (8 bytes), counter (8 bytes, big-endian), ciphertext, tag (16 bytes).

const crypto = require('crypto');

const SPKI = Buffer.from('302a300506032b656e032100', 'hex'); // the fixed start of an X25519 public key in DER
const HEX32 = /^[0-9a-f]{64}$/;
const sha = (...parts) => { const h = crypto.createHash('sha256'); for (const p of parts) h.update(p); return h.digest(); };
const rawPublic = (key) => crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32);
const publicFrom = (raw) => crypto.createPublicKey({ key: Buffer.concat([SPKI, raw]), type: 'spki', format: 'der' });
const newKey = () => crypto.generateKeyPairSync('x25519').privateKey;
const idOf = (pub) => sha('device 2:', pub).toString('hex');

function derive(privateKey, otherRaw, devicePub, qwsPub, deviceRand, qwsRand) {
  const shared = crypto.diffieHellman({ privateKey, publicKey: publicFrom(otherRaw) });
  const k = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.concat([deviceRand, qwsRand]), Buffer.concat([Buffer.from('qws-monitor 2'), devicePub, qwsPub]), 64));
  const pin = String(sha('digits', devicePub, qwsPub, deviceRand, qwsRand).readUInt32BE(0) % 1_000_000).padStart(6, '0');
  return { toQws: k.subarray(0, 32), toDevice: k.subarray(32), pin };
}
const nonce = (counter) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(BigInt(counter), 4); return b; };
function seal(key, counter, sid, plain) {
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce(counter));
  c.setAAD(sid);
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}
function open(key, counter, sid, sealed) {
  if (sealed.length < 16) throw new Error('short');
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(counter), { authTagLength: 16 });
  d.setAAD(sid);
  d.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
}

const IDLE = 10 * 60_000;
// The digits are six: whoever may shake hands as often as they like finds a match in minutes. So
// for keys that are not allowed yet there is one finished hello every SLOW ms, for all together.
const SLOW = 2000;
// QWS's side of all sessions. `privateKey()`: its lasting key. `known(id)`: is this device allowed?
function createLink({ privateKey, known = () => false, now = Date.now, max = 40 }) {
  let lastNew = -Infinity;
  const sessions = new Map(); // sid → { id, pub, qwsRand, keys, pin, last, seen }
  const tidy = () => {
    for (const [k, s] of sessions) if (now() - s.seen > (s.keys ? IDLE : 30_000)) sessions.delete(k);
    // Strangers go first: they can't push out a device that is allowed.
    for (const [k, s] of sessions) { if (sessions.size <= max) break; if (!s.keys || !known(s.id)) sessions.delete(k); }
    while (sessions.size > max) sessions.delete(sessions.keys().next().value);
  };
  return {
    hello(msg) {
      tidy();
      if (HEX32.test(msg?.pub || '')) {
        const sid = crypto.randomBytes(8).toString('hex');
        const qwsRand = crypto.randomBytes(32);
        const pub = Buffer.from(msg.pub, 'hex');
        sessions.set(sid, { id: idOf(pub), pub, qwsRand, keys: null, last: 0n, seen: now() });
        return { sid, pub: rawPublic(privateKey()).toString('hex'), commit: sha(qwsRand).toString('hex') };
      }
      const s = sessions.get(String(msg?.sid));
      if (!s || s.keys || !HEX32.test(msg?.rand || '')) return null;
      if (!known(s.id)) {
        if (now() - lastNew < SLOW) { sessions.delete(String(msg.sid)); return null; }
        lastNew = now();
      }
      const key = privateKey();
      const d = derive(key, s.pub, s.pub, rawPublic(key), Buffer.from(msg.rand, 'hex'), s.qwsRand); // throws on a worthless key
      // Of strangers only the newest two finished sessions stay: nobody collects many numbers to compare.
      if (!known(s.id)) { const old = [...sessions].filter(([, x]) => x.keys && !known(x.id)); for (const [k] of old.slice(0, Math.max(0, old.length - 1))) sessions.delete(k); }
      s.keys = d;
      s.pin = d.pin;
      s.seen = now();
      return { rand: s.qwsRand.toString('hex') };
    },
    // { session, plain, reply(buffer) } of a genuine new message, null for an unknown session;
    // throws when it was changed, made up or sent before.
    receive(buf) {
      if (buf.length < 32) throw new Error('short');
      const sid = buf.subarray(0, 8);
      const s = sessions.get(sid.toString('hex'));
      if (!s?.keys) return null;
      const counter = buf.readBigUInt64BE(8);
      if (counter <= s.last) throw new Error('seen before');
      const plain = open(s.keys.toQws, counter, sid, buf.subarray(16));
      s.last = counter;
      s.seen = now();
      return { session: s, plain, reply: (data) => seal(s.keys.toDevice, counter, sid, data) };
    },
    forget(id) { for (const [k, s] of sessions) if (s.id === id) sessions.delete(k); }
  };
}

module.exports = { createLink, derive, seal, open, newKey, rawPublic, idOf, sha };
