'use strict';
// A device in JavaScript, for the tests: the same talk as switch/source/main.c.
const crypto = require('node:crypto');
const L = require('../src/devicelink.js');
class Device {
  constructor(base, key = L.newKey()) { this.base = base; this.key = key; this.pub = L.rawPublic(key); this.n = 0; }
  async post(path, body) { const r = await fetch(this.base + path, { method: 'POST', body }); return [r.status, Buffer.from(await r.arrayBuffer())]; }
  async hello() {
    const one = JSON.parse((await this.post('/v2/hello', JSON.stringify({ pub: this.pub.toString('hex') })))[1]);
    const rand = crypto.randomBytes(32);
    const two = JSON.parse((await this.post('/v2/hello', JSON.stringify({ sid: one.sid, rand: rand.toString('hex') })))[1]);
    const theirs = Buffer.from(two.rand, 'hex');
    if (L.sha(theirs).toString('hex') !== one.commit) throw new Error('the promise was not kept');
    const qws = Buffer.from(one.pub, 'hex');
    Object.assign(this, { sid: Buffer.from(one.sid, 'hex'), n: 0, qws, ...L.derive(this.key, qws, this.pub, qws, rand, theirs) });
    return this;
  }
  packet(msg) { const c = ++this.n; const head = Buffer.alloc(16); this.sid.copy(head); head.writeBigUInt64BE(BigInt(c), 8); return [c, Buffer.concat([head, L.seal(this.toQws, c, this.sid, Buffer.from(JSON.stringify(msg)))])]; }
  async say(msg) {
    const [c, packet] = this.packet(msg);
    this.lastPacket = packet;
    const [status, body] = await this.post('/v2/msg', packet);
    if (status !== 200) return { status };
    const plain = L.open(this.toDevice, c, this.sid, body);
    return plain[0] === 0x50 ? plain.subarray(1) : JSON.parse(plain.subarray(1).toString('utf8'));
  }
}
module.exports = { Device };
