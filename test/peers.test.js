'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const L = require('../src/devicelink.js');
const M = require('../src/monitorshare.js');
const P = require('../src/peers.js');
const V = require('../src/renderer/peerview.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(30)) if (await f()) return; throw new Error(`not: ${what}`); };
async function host(name, { port = 0, key = L.newKey(), devices = [], may = 'answer' } = {}) {
  const h = { key, devices, got: [], asked: [], polls: 0, snap: { phase: 'idle', label: 'Idle', project: 'Harbor', title: 'A secret plan', gpus: [{ name: 'RTX 4070', util: 92, temp: 61 }], cpu: { pct: 38, temp: 66, cores: [1] } } };
  h.handler = M.createHandler({
    privateKey: () => h.key, devices: () => h.devices, name: () => name, addresses: () => ({ home: ['127.0.0.1'], away: '' }),
    allow: (d) => h.devices.push({ ...d, chat: d.answer, write: d.answer, risky: d.answer, control: d.answer }),
    ask: async (w) => { h.asked.push(w); await until(() => h.decide !== undefined, 'decided'); return h.decide && may; },
    snapshot: async () => { h.polls++; return { pc: name, ...h.snap }; }, chat: async (full) => ({ id: 'c', title: 'T', entries: [], full }), pcs: () => [{ name: 'Third', on: true, title: 'x' }],
    message: async (m) => { h.got.push(m); return { ok: true }; }, control: async (m) => { h.got.push(m); return { ok: true, chats: [] }; }, answer: async (m) => { h.got.push(m); return { ok: true }; }, picture: async () => Buffer.from('JPEG')
  });
  h.server = http.createServer((q, a) => h.handler(q, a));
  await new Promise((r) => h.server.listen(port, '127.0.0.1', r));
  h.port = h.server.address().port;
  h.stop = () => { h.server.close(); h.server.closeAllConnections(); };
  return h;
}
const mine = (o = {}) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-peers-')); const key = L.newKey(); return { d, key, file: path.join(d, 'pcs.json'), make: () => P.createPeers({ key: () => key, file: path.join(d, 'pcs.json'), name: () => 'Robot', port: 9, ...o }) }; };

test('paired once with the same digits, known by its key, and nothing for a stranger at its address', async () => {
  const alien = await host('Alien'), me = mine(), p = me.make();
  await p.pair('127.0.0.1', alien.port);
  await until(() => p.pairState().state === 'waiting', 'waiting');
  assert.strictEqual(p.pairState().pin, alien.asked[0].pin, 'the same digits');
  assert.strictEqual(alien.asked[0].name, 'Robot');
  alien.decide = true;
  await until(() => p.pairState().state === 'confirm', 'confirm');
  assert.deepStrictEqual(p.list(), [], 'kept before the user confirmed');
  p.confirm();
  await until(() => p.list()[0]?.state === 'live', 'live');
  const a = p.list()[0];
  assert.deepStrictEqual([a.name, a.project, a.gpus[0].util, a.may.control], ['Alien', 'Harbor', 92, true]);
  assert.ok(!fs.readFileSync(me.file, 'utf8').includes(me.key.export({ type: 'pkcs8', format: 'der' }).toString('base64')), 'the key is in the file');
  assert.deepStrictEqual(await p.say(a.id, { do: 'message', id: 'c', mid: '1', text: 'hi' }), { ok: true });
  assert.strictEqual((await p.say(a.id, { do: 'chat', full: true })).full, true);
  assert.strictEqual(Buffer.from((await p.say(a.id, { do: 'picture', name: 'x' })).picture, 'base64').toString(), 'JPEG');
  for (const bad of ['pair', 'screen', 'update', 'x']) assert.ok((await p.say(a.id, { do: bad })).error, bad);
  assert.ok((await p.say('ff', { do: 'monitor' })).error);
  p.stop();

  // Somebody else answers at that address: not a word to them, and it is "not there".
  alien.stop();
  const other = await host('Alien', { port: alien.port });
  const q = me.make();
  const id = q.list()[0].id;
  assert.ok((await q.say(id, { do: 'message', id: 'c', mid: '2', text: 'for Alien' })).lost);
  await q.look(id);
  assert.deepStrictEqual([q.list()[0].state, other.got.length, other.polls, other.asked.length], ['lost', 0, 0, 0]);
  other.stop();
  // It is back, with its own key; then it forgets this PC.
  const back = await host('Alien', { port: alien.port, key: alien.key, devices: alien.devices });
  await until(async () => { await q.look(id); return q.list()[0].state === 'live'; }, 'back');
  back.devices.length = 0;
  await q.look(id);
  assert.strictEqual(q.list()[0].state, 'unpaired');
  q.forget(id);
  assert.deepStrictEqual(q.list(), []);
  q.stop();
  back.stop();
});
test('a no, and a PC that knows this one without anybody having compared', async () => {
  const h = await host('Alien'), me = mine(), p = me.make();
  h.decide = false;
  await p.pair('127.0.0.1', h.port);
  await until(() => p.pairState().state === 'refused', 'refused');
  assert.deepStrictEqual(p.list(), []);
  h.devices.push({ id: L.idOf(L.rawPublic(me.key)), name: 'x', answer: true });
  await p.pair('127.0.0.1', h.port);
  await until(() => p.pairState().state === 'known', 'known');
  assert.deepStrictEqual(p.list(), []);
  p.stop();
  h.stop();
});
test('the list of all PCs for a device: figures for all, titles only where the chat may be seen', async () => {
  const key = L.newKey(), pub = L.rawPublic(key), h = await host('Alien', { devices: [{ id: L.idOf(pub), name: 'Phone', chat: false }] });
  let s = await P.connect(key, '127.0.0.1', h.port);
  let r = await s.say({ do: 'pcs' });
  assert.deepStrictEqual(r.pcs.map((x) => [x.name, x.title, !!x.here]), [['Alien', '', true], ['Third', '', false]]);
  assert.strictEqual((await s.say({ do: 'monitor' })).title, undefined);
  h.devices[0].chat = true;
  r = await s.say({ do: 'pcs' });
  assert.strictEqual(r.pcs[0].title, 'A secret plan');
  assert.strictEqual(r.pcs[0].cpu.cores, undefined, 'short');
  h.stop();
});
test('the settings from before: codes go, addresses stay, and nobody is let back in', () => {
  const old = (o) => ({ devices: [{ id: 'd', name: 'Alien', url: 'http://100.76.1.2:8931', token: 'QW-SECRET' }, { url: 'nonsense' }], remoteAccess: { enabled: true, token: 'QW-MINE' }, model: 'm', ...o });
  let s = old();
  assert.ok(P.migrate(s));
  assert.deepStrictEqual(s, { model: 'm', monitorShare: { enabled: true, devices: [] }, pairAgain: [{ name: 'Alien', host: '100.76.1.2' }] });
  assert.ok(!P.migrate(s) && !/QW-/.test(JSON.stringify(s)));
  s = old({ monitorShare: { enabled: false, devices: [{ id: 'phone', screen: true }] } });
  P.migrate(s);
  assert.deepStrictEqual([s.monitorShare.enabled, s.shareNote], [false, true], 'a phone that was shut out is let in again');
  s = old({ remoteAccess: { enabled: false } });
  P.migrate(s);
  assert.strictEqual(s.monitorShare, undefined);
});
test('a PC that is off does not hold up the others, and a message after a pause gets through once', async () => {
  const alien = await host('Alien'), me = mine(), dead = http.createServer(() => {}), own = L.idOf(L.rawPublic(me.key));
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  alien.devices.push({ id: own, name: 'Robot', answer: true, chat: true, write: true, control: true });
  const pub = L.rawPublic(alien.key).toString('hex');
  fs.writeFileSync(me.file, JSON.stringify({ peers: [{ pub: 'ab'.repeat(32), name: 'Dead', ip: '127.0.0.1', port: dead.address().port }, { pub, name: 'Alien', ip: '127.0.0.1', port: alien.port }] }));
  const p = me.make();
  p.start();
  await until(() => p.list()[1].state === 'live', 'the other one', 3000);
  assert.deepStrictEqual(await p.say(pub, { do: 'message', text: 'one' }), { ok: true });
  // It forgets its sessions, as after a long pause or a new start.
  const h = await host('Alien', { key: alien.key, devices: alien.devices });
  alien.handler = h.handler;
  assert.deepStrictEqual(await Promise.all(['two', 'three'].map((text) => p.say(pub, { do: 'message', text }))), [{ ok: true }, { ok: true }]);
  assert.deepStrictEqual([...alien.got, ...h.got].map((m) => m.text).sort(), ['one', 'three', 'two'], 'not once each');
  p.stop();
  for (const s of [alien, h]) s.stop();
  dead.close();
  dead.closeAllConnections();
});
test('thoughts are not for other PCs', () => {
  const C = require('../src/renderer/devicechat.js'), t = (x) => C.shape([{ w: 'qwen', t: x }], (v) => v, true)[0]?.t;
  assert.strictEqual(t('<think>secret plan</think>**Hi** `a`'), '**Hi** `a`');
  const live = (x) => C.shape([{ w: 'qwen', t: x, live: true }], (v) => v, true)[0]?.t;
  assert.strictEqual(live('cut off secret</think>Hi'), 'Hi');
  // Mentioned only: for another PC, and for a phone; also in the user's own words.
  const said = 'Qwen ends its thoughts with </think>. It begins them with <think>, then comes more.';
  for (const full of [true, false]) for (const w of ['qwen', 'user']) assert.strictEqual(C.shape([{ w, t: said }], (v) => v, full)[0].t, said, `${w} ${full}`);
  assert.strictEqual(C.shape([{ w: 'qwen', t: '<think>secret</think>\nHi' }], (v) => v)[0].t, 'Hi', 'on a phone');
  assert.strictEqual(t('<think>still at it'), undefined);
});
test('what the list says', () => {
  const now = 1e12, p = (o) => V.lineOf({ state: 'live', project: 'Harbor', title: 'Fog', ...o }, now);
  assert.strictEqual(p({ busy: true, label: 'Writing' }), 'Harbor · Fog · Writing');
  assert.strictEqual(p({ waiting: true, label: 'Waiting' }), 'Harbor · Fog');
  assert.strictEqual(p({ title: '' }), 'Harbor · nothing running');
  assert.strictEqual(V.lineOf({ state: 'lost', seen: now - 3 * 3_600_000 }, now), 'Last seen 3 hours ago');
  assert.match(p({ old: true }), /older than 0\.90/);
  assert.deepStrictEqual(['live', 'lost'].map((state) => V.dotOf({ state })), ['ready', 'error']);
});
