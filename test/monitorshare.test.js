'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const S = require('../src/monitorshare.js');
const L = require('../src/devicelink.js');
const { Device } = require('./linkclient.js');

// Time goes on by itself: strangers may finish one hello every two seconds.
const start = async (deps, clock = { t: 0, step: 3000 }) => {
  const key = L.newKey();
  const s = http.createServer(S.createHandler({ privateKey: () => key, devices: () => [], name: () => 'Robot', snapshot: async () => ({ v: 2, phase: 'writing' }), picture: async () => null, answer: async () => ({ ok: true }), message: async (m) => ({ ok: true, got: m }), control: async (m) => ({ ok: true, got: m }), addresses: () => ({ home: [], away: '' }), chat: async () => ({ title: 'T', entries: [{ w: 'user', t: 'hi' }] }), update: { offer: async () => ({ version: '9.9.9' }), chunk: (at) => (at === 0 ? Buffer.from('NRO') : null) }, allow: () => {}, ask: async () => false, ...deps }, () => (clock.t += clock.step)));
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
  assert.deepStrictEqual(await d.say({ do: 'monitor' }), { v: 2, phase: 'writing', mayAnswer: false, mayChat: false, mayWrite: false, mayControl: false, mayScreen: false, mayFiles: false, at: { home: [], away: '' } });
  assert.strictEqual((await d.say({ do: 'picture', name: 'a.png' })).toString(), 'JPEG');
  assert.ok((await d.say({ do: 'picture', name: '../x' })).error);
  assert.deepStrictEqual([await d.say({ do: 'update' }), (await d.say({ do: 'update', at: 0 })).toString(), (await d.say({ do: 'update', at: 9 })).error], [{ version: '9.9.9' }, 'NRO', 'begin the update anew']);
  assert.deepStrictEqual(await d.say({ do: 'answer', id: '1', value: true }), { error: 'This device may only look' });
  assert.ok((await d.say({ do: 'chat' })).error, 'the chat is another permission');
  assert.ok((await d.say({ do: 'message', id: 'c', mid: '1', text: 'hi' })).error, 'so is writing');
  devices[0].chat = true;
  assert.ok((await d.say({ do: 'control', op: 'stop', id: 'c' })).error, 'and steering');
  devices[0].control = true;
  assert.strictEqual((await d.say({ do: 'control', op: 'stop', id: 'c' })).got.op, 'stop');
  devices[0].write = true;
  assert.deepStrictEqual((await d.say({ do: 'message', id: 'c', mid: '1', text: 'hi' })).got, { id: 'c', mid: '1', text: 'hi', device: 'Switchb' });
  const chat = await d.say({ do: 'chat' });
  assert.strictEqual(chat.entries[0].t, 'hi');
  assert.deepStrictEqual(await d.say({ do: 'chat', rev: chat.rev }), { rev: chat.rev, same: true });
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
  assert.deepStrictEqual(await d.say({ do: 'answer', id: 'q1', value: true, shown: { title: 'x' } }), { ok: true });
  assert.deepStrictEqual(got, [{ id: 'q1', value: true, shown: { title: 'x' }, device: 'Switch', risky: false }]);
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
  const clock = { t: 0, step: 3000 };
  const s = await start({ ask: async () => { asks++; return false; } }, clock);
  const d = new Device(s.base);
  const one = JSON.parse((await d.post('/v2/hello', JSON.stringify({ pub: '00'.repeat(32) })))[1]);
  assert.strictEqual((await d.post('/v2/hello', JSON.stringify({ sid: one.sid, rand: 'ab'.repeat(32) })))[0], 400);
  assert.strictEqual((await d.post('/v2/hello', JSON.stringify({ sid: 'ffffffffffffffff', rand: 'ab'.repeat(32) })))[0], 409);
  await d.hello();
  const other = await new Device(s.base).hello();
  clock.step = 10;
  await d.say({ do: 'pair' });
  await soon();
  assert.strictEqual((await d.say({ do: 'pair' })).state, 'refused');
  assert.strictEqual((await other.say({ do: 'pair' })).state, 'busy');
  assert.strictEqual(asks, 1);
  clock.t += 15_000; // the pause is over: the next refusal makes a longer one
  await other.say({ do: 'pair' });
  await soon();
  clock.t += 15_000;
  clock.step = 3000;
  const third = await new Device(s.base).hello();
  clock.step = 10;
  assert.strictEqual((await third.say({ do: 'pair' })).state, 'busy');
  assert.strictEqual(asks, 2);
  s.close();
});

test('only near addresses', () => {
  for (const a of ['192.168.1.20', '::ffff:10.0.0.3', '172.20.1.1', '127.0.0.1', '100.88.1.2', 'fe80::1', 'fd12::3']) assert.ok(S.isNear(a), a);
  for (const a of ['8.8.8.8', '172.40.0.1', '100.20.0.1', '::ffff:93.184.216.34', '2001:db8::1', '', undefined]) assert.ok(!S.isNear(a), String(a));
});

test('nobody can try digits until they match, nor push out an allowed device', async () => {
  const clock = { t: 0, step: 3000 };
  const key = L.newKey();
  const s = await start({ devices: () => [{ id: L.idOf(L.rawPublic(key)), name: 'Switch' }] }, clock);
  const mine = await new Device(s.base, key).hello();
  clock.step = 1;
  let done = 0;
  for (let i = 0; i < 60; i++) await new Device(s.base).hello().then(() => done++, () => {});
  assert.ok(done <= 1, `${done} finished in no time`);
  for (let i = 0; i < 60; i++) await mine.post('/v2/hello', JSON.stringify({ pub: 'ab'.repeat(32) }));
  assert.strictEqual((await mine.say({ do: 'monitor' })).phase, 'writing', 'the allowed one is still there');
  await new Device(s.base, key).hello(); // and it may begin anew at any time
  s.close();
});

test('a half character or a control character does not spoil the reply', async () => {
  const key = L.newKey();
  const s = await start({ devices: () => [{ id: L.idOf(L.rawPublic(key)), name: 'Switch' }], snapshot: async () => ({ phase: 'x', a: '😀'.slice(0, 1), b: 'a\u0000b\nc' }) });
  const r = await (await new Device(s.base, key).hello()).say({ do: 'monitor' });
  assert.deepStrictEqual([r.a, r.b], ['\ufffd', 'ab\nc']);
  s.close();
});

test('who may not answer learns only that there is a question', async () => {
  const key = L.newKey();
  const device = { id: L.idOf(L.rawPublic(key)), name: 'Switch' };
  const s = await start({ devices: () => [device], snapshot: async () => ({ phase: 'waiting', ask: { id: 'q', kind: 'approval', title: 'Edit .env', text: '@@ +TOKEN=abc', warn: 'Careful' } }) });
  const d = await new Device(s.base, key).hello();
  assert.deepStrictEqual((await d.say({ do: 'monitor' })).ask, { id: 'q' });
  device.answer = true;
  assert.match((await d.say({ do: 'monitor' })).ask.onPC, /Decide on the PC/);
  device.risky = true;
  const ask = (await d.say({ do: 'monitor' })).ask;
  assert.ok(ask.warn && !ask.onPC);
  s.close();
});
