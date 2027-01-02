'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const S = require('../src/monitorshare.js');

const key = 'ab'.repeat(32);
const start = async (deps) => {
  const s = http.createServer(S.createHandler({ devices: () => [], name: () => 'Robot', snapshot: async () => ({ v: 1, phase: 'writing' }), allow: () => {}, ask: async () => false, ...deps }));
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const call = async (method, path, k = key) => { const r = await fetch(`http://127.0.0.1:${s.address().port}${path}`, { method, headers: k ? { 'X-QWS-Device': k } : {} }); return [r.status, await r.json()]; };
  return { call, close: () => s.close() };
};

test('a device is allowed once by the user, and then only looks', async () => {
  const devices = [];
  let answer;
  const asked = [];
  const s = await start({ devices: () => devices, allow: (d) => devices.push(d), ask: (w) => { asked.push(w); return new Promise((r) => { answer = r; }); } });
  assert.deepStrictEqual(await s.call('GET', '/monitor'), [401, { error: 'pair' }]);
  const first = (await s.call('POST', '/pair?name=Switch%3Cb%3E'))[1];
  assert.deepStrictEqual(first, { state: 'waiting', pin: S.pinOf(key), pc: 'Robot' });
  assert.deepStrictEqual((await s.call('POST', '/pair'))[1].state, 'waiting');
  assert.strictEqual((await s.call('POST', '/pair', 'cd'.repeat(32)))[1].state, 'busy', 'one question at a time');
  assert.deepStrictEqual(asked, [{ name: 'Switchb', pin: S.pinOf(key) }], 'asked once, plain name');
  answer(true);
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual((await s.call('POST', '/pair'))[1].state, 'allowed');
  assert.deepStrictEqual(await s.call('GET', '/monitor'), [200, { v: 1, phase: 'writing' }]);
  assert.ok(!JSON.stringify(devices).includes(key), 'the key itself is not kept');
  assert.strictEqual((await s.call('GET', '/monitor', 'cd'.repeat(32)))[0], 401);
  for (const [m, p] of [['POST', '/monitor'], ['GET', '/qw/conversations'], ['DELETE', '/pair']]) assert.strictEqual((await s.call(m, p))[0], 404);
  s.close();
});

test('a refusal is not asked again at once, and a missing key gets nothing', async () => {
  let asks = 0;
  const s = await start({ ask: async () => { asks++; return false; } });
  await s.call('POST', '/pair');
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual((await s.call('POST', '/pair'))[1].state, 'refused');
  assert.strictEqual((await s.call('POST', '/pair', 'cd'.repeat(32)))[1].state, 'busy');
  assert.strictEqual(asks, 1);
  assert.strictEqual((await s.call('GET', '/monitor', ''))[0], 400);
  s.close();
});

test('only near addresses', () => {
  for (const a of ['192.168.1.20', '::ffff:10.0.0.3', '172.20.1.1', '127.0.0.1', '100.88.1.2', 'fe80::1', 'fd12::3']) assert.ok(S.isNear(a), a);
  for (const a of ['8.8.8.8', '172.40.0.1', '100.20.0.1', '::ffff:93.184.216.34', '2001:db8::1', '', undefined]) assert.ok(!S.isNear(a), String(a));
});
