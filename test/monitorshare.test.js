'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const S = require('../src/monitorshare.js');
const L = require('../src/devicelink.js');
const { Device } = require('./linkclient.js');

const start = async (deps) => {
  const key = L.newKey();
  const s = http.createServer(S.createHandler({ privateKey: () => key, devices: () => [], name: () => 'Robot', snapshot: async () => ({ v: 2, phase: 'writing' }), picture: async () => null, answer: async () => ({ ok: true }), allow: () => {}, ask: async () => false, ...deps }));
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${s.address().port}`, close: () => s.close() };
};
const soon = () => new Promise((r) => setTimeout(r, 20));

test('a device is allowed once by the user, with the same digits on both sides, and then looks', async () => {
  const devices = [];
  const asked = [];
  let answer;
  const s = await start({ devices: () => devices, allow: (d) => devices.push(d), ask: (w) => { asked.push(w); return new Promise((r) => { answer = r; }); }, picture: async (n) => (n === 'a.png' ? Buffer.from('JPEG') : null) });
  const d = await new Device(s.base).hello();
  assert.deepStrictEqual(await d.say({ do: 'monitor' }), { error: 'pair' });
  assert.deepStrictEqual(await d.say({ do: 'pair', name: 'Switch<b>' }), { state: 'waiting', pin: d.pin, pc: 'Robot' });
  assert.match(d.pin, /^\d{6}$/);
  assert.strictEqual((await (await new Device(s.base).hello()).say({ do: 'pair' })).state, 'busy', 'one question at a time');
  assert.deepStrictEqual(asked, [{ name: 'Switchb', pin: d.pin }]);
  answer('look');
  await soon();
  assert.strictEqual((await d.say({ do: 'pair' })).state, 'allowed');
  assert.deepStrictEqual(await d.say({ do: 'monitor' }), { v: 2, phase: 'writing', mayAnswer: false });
  assert.strictEqual((await d.say({ do: 'picture', name: 'a.png' })).toString(), 'JPEG');
  assert.ok((await d.say({ do: 'picture', name: '../x' })).error);
  assert.deepStrictEqual(await d.say({ do: 'answer', id: '1', value: true }), { error: 'This device may only look' });
  // The same device in a new session is known; another is not.
  assert.strictEqual((await (await new Device(s.base, d.key).hello()).say({ do: 'monitor' })).phase, 'writing');
  assert.strictEqual((await (await new Device(s.base).hello()).say({ do: 'monitor' })).error, 'pair');
  s.close();
});

test('answers only from a device that may, and nothing can be sent twice, changed or made up', async () => {
  const got = [];
  const key = L.newKey();
  const s = await start({ devices: () => [{ id: L.idOf(L.rawPublic(key)), name: 'Switch', answer: true }], answer: async (a) => { got.push(a); return { ok: true }; } });
  const d = await new Device(s.base, key).hello();
  assert.deepStrictEqual(await d.say({ do: 'answer', id: 'q1', value: true }), { ok: true });
  assert.deepStrictEqual(got, [{ id: 'q1', value: true, device: 'Switch' }]);
  assert.strictEqual((await d.post('/v2/msg', d.lastPacket))[0], 400, 'the same packet again');
  const [, p] = d.packet({ do: 'answer', id: 'q2', value: true });
  p[20] ^= 1;
  assert.strictEqual((await d.post('/v2/msg', p))[0], 400, 'a changed packet');
  // Who knows only the public keys gets nowhere.
  const thief = await new Device(s.base).hello();
  thief.sid = d.sid;
  thief.n = 50;
  assert.strictEqual((await thief.say({ do: 'answer', id: 'q3', value: true })).status, 400);
  assert.strictEqual(got.length, 1);
  assert.strictEqual((await d.say({ do: 'monitor' })).phase, 'writing', 'the session goes on');
  for (const [m, path] of [['GET', '/monitor'], ['POST', '/pair'], ['GET', '/v2/msg'], ['POST', '/qw/conversations']]) assert.strictEqual((await fetch(s.base + path, { method: m })).status, 404);
  s.close();
});

test('a worthless key, a second step without the first, a refusal', async () => {
  let asks = 0;
  const s = await start({ ask: async () => { asks++; return false; } });
  const d = new Device(s.base);
  const one = JSON.parse((await d.post('/v2/hello', JSON.stringify({ pub: '00'.repeat(32) })))[1]);
  assert.strictEqual((await d.post('/v2/hello', JSON.stringify({ sid: one.sid, rand: 'ab'.repeat(32) })))[0], 400);
  assert.strictEqual((await d.post('/v2/hello', JSON.stringify({ sid: 'ffffffffffffffff', rand: 'ab'.repeat(32) })))[0], 409);
  await d.hello();
  await d.say({ do: 'pair' });
  await soon();
  assert.strictEqual((await d.say({ do: 'pair' })).state, 'refused');
  assert.strictEqual((await (await new Device(s.base).hello()).say({ do: 'pair' })).state, 'busy');
  assert.strictEqual(asks, 1);
  s.close();
});

test('only near addresses', () => {
  for (const a of ['192.168.1.20', '::ffff:10.0.0.3', '172.20.1.1', '127.0.0.1', '100.88.1.2', 'fe80::1', 'fd12::3']) assert.ok(S.isNear(a), a);
  for (const a of ['8.8.8.8', '172.40.0.1', '100.20.0.1', '::ffff:93.184.216.34', '2001:db8::1', '', undefined]) assert.ok(!S.isNear(a), String(a));
});
