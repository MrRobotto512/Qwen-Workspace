'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const S = require('../src/screenshare.js');

const left = { x: -1920, y: 0, width: 1920, height: 1080 };
test('touches become real pixels, buttons, keys and letters', () => {
  const t = (...e) => S.translate(e, left);
  assert.deepStrictEqual(t({ t: 'click', x: 0, y: 0 }), ['m -1920 0', 'b 2 0', 'b 4 0']);
  assert.deepStrictEqual(t({ t: 'click', b: 'r', x: 1, y: 1 }), ['m -1 1079', 'b 8 0', 'b 16 0'], 'never beyond the screen');
  assert.deepStrictEqual(t({ t: 'move', x: 7, y: -3 }), ['m -1 0']);
  assert.deepStrictEqual(t({ t: 'wheel', x: 0, y: 0, dy: -99999, dx: 30 }), ['m -1920 0', 'b 2048 -1200', 'b 4096 30']);
  assert.deepStrictEqual(t({ t: 'key', k: 'c', mods: ['ctrl', 'ctrl', 'evil'] }), ['k 17 0', 'k 67 0', 'k 67 2', 'k 17 2']);
  assert.deepStrictEqual(t({ t: 'key', k: 'left' }), ['k 37 1', 'k 37 3']);
  assert.deepStrictEqual(t({ t: 'text', s: 'é\n' }), ['u 233 0', 'u 233 2', 'k 13 0', 'k 13 2']);
  assert.deepStrictEqual(t({ t: 'text', s: '😀' }).length, 4, 'both halves');
  for (const bad of [{ t: 'key', k: '; k 91 0' }, { t: 'nonsense' }, null, { t: 'text', s: '\x1b' }]) assert.deepStrictEqual(t(bad), []);
  assert.ok(S.translate(Array(500).fill({ t: 'move', x: 0, y: 0 }), left).length <= 60);
  for (const l of t({ t: 'click', x: '1; k 91 0', y: {} }, { t: 'wheel', dy: '5; k 1 1' })) assert.match(l, /^[mbku] -?\d+ -?\d+$/, 'only numbers reach the helper');
});

const image = (w, h, body = 'x') => ({ isEmpty: () => false, getSize: () => ({ width: w, height: h }), crop: (r) => image(r.width, r.height, `${body}|crop ${r.x},${r.y}`), resize: ({ width }) => image(width, Math.round(h * width / w), body), toJPEG: () => Buffer.from(`${w}x${h} ${body}`) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function pc(over = {}) {
  const wrote = [], signs = [], children = [];
  const start = () => {
    if (over.noHelper) return null;
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), killed: false, kill() { this.killed = true; }, stdin: Object.assign(new EventEmitter(), { write: (t) => { wrote.push(t.trim()); if (!over.slow) setImmediate(() => child.stdout.emit('data', Buffer.from(`${over.state || 'ok'}\r\n`))); }, end() {} }) });
    children.push(child);
    return child;
  };
  const state = { body: 'desk', captures: 0 };
  const s = S.createScreen({ displays: () => (over.one ? [{ id: '2', rect: left, main: true }] : [{ id: '1', label: 'Left', rect: left }, { id: '2', label: 'Main', rect: { x: 0, y: 0, width: 2560, height: 1440 }, main: true }]), capture: async () => { state.captures++; if (over.wait) await wait(over.wait); return new Map([['1', image(1920, 1080, 'left')], ['2', over.locked ? null : image(2560, 1440, state.body)]]); }, start, sign: over.sign || (async (n) => { signs.push(n.join('+')); return !over.noSign; }), hide: () => signs.push(null) });
  return { s, wrote, signs, children, state };
}
test('the picture: the screen asked for, the part asked for, and not twice', async () => {
  const { s, signs, state } = pc();
  assert.deepStrictEqual((await s.act({ op: 'list' }, 'P')).screens.map((x) => [x.id, x.w, x.main]), [['1', 1920, false], ['2', 2560, true]]);
  assert.strictEqual(String(await s.act({ op: 'shot', w: 1, h: 1, px: 800 }, 'P')), '800x450 desk');
  assert.deepStrictEqual(await s.act({ op: 'shot', w: 1, h: 1, px: 800 }, 'P'), { same: true });
  assert.ok(Buffer.isBuffer(await s.act({ op: 'shot', w: 1, h: 1, px: 800, fresh: true }, 'P')));
  for (let i = 0; i < 4; i++) { assert.ok(Buffer.isBuffer(await s.act({ op: 'shot', w: 1, h: 1, px: 800, fresh: true }, 'another'))); await s.act({ op: 'shot', w: 1, h: 1, px: 800 }, 'P'); }
  assert.deepStrictEqual(signs, ['P', 'P+another'], 'two devices, one sign that stays');
  state.body = 'desk2';
  assert.match(String(await s.act({ op: 'shot', w: 1, h: 1, px: 800 }, 'P')), /desk2/);
  assert.strictEqual(String(await s.act({ op: 'shot', id: '1', x: 0.5, y: 0.5, w: 0.25, h: 0.25, px: 4000 }, 'P')), '480x270 left|crop 960,540');
  assert.ok(Buffer.isBuffer(await s.act({ op: 'shot', x: 'a', y: -4, w: 99, h: NaN, px: {} }, 'P')), 'odd numbers do no harm');
  s.stop();
  assert.strictEqual(signs.at(-1), null);
  const l = pc({ locked: true });
  assert.match((await l.s.act({ op: 'shot' }, 'P')).error, /locked or off/);
  l.s.stop();
});
test('no sign, no picture and no mouse; also not the second time', async () => {
  for (const o of [{ noSign: true }, { sign: () => { throw new Error('no window'); } }]) {
    const { s, state, wrote } = pc(o);
    for (let i = 0; i < 3; i++) { assert.ok((await s.act({ op: 'shot' }, 'P')).stopped); assert.ok((await s.act({ op: 'input', events: [{ t: 'click', x: 0, y: 0 }] }, 'P')).stopped); }
    assert.deepStrictEqual([state.captures, wrote.length], [0, 0]);
  }
});
test('Stop ends what is under way, at once', async () => {
  const { s, children, wrote } = pc({ wait: 40, slow: true });
  const shots = [s.act({ op: 'shot', fresh: true }, 'P'), s.act({ op: 'shot', fresh: true }, 'P')], typing = s.act({ op: 'input', events: [{ t: 'text', s: 'a long text' }, { t: 'down', x: 0, y: 0 }] }, 'P');
  await wait(15);
  s.stop();
  assert.ok((await typing).stopped && children[0].killed, 'it goes on typing');
  for (const x of await Promise.all(shots)) assert.ok(x.stopped, 'a picture after Stop');
  assert.match(wrote.at(-1), /^b 4 0;k 17 2;k 18 2;k 16 2;k 91 3$/, 'something stays pressed');
  const h = pc({ sign: () => new Promise(() => {}) }), hanging = h.s.act({ op: 'shot' }, 'P');
  await wait(5);
  h.s.stop();
  assert.ok((await hanging).stopped, 'it waits for a sign that never answers');
  const b = pc();
  await b.s.act({ op: 'shot' }, 'P');
  b.s.close();
  assert.ok((await b.s.act({ op: 'shot' }, 'P')).stopped, 'QWS is closed, and it goes on');
  b.s.reopen();
  assert.ok(Buffer.isBuffer(await b.s.act({ op: 'shot' }, 'P')));
  b.s.stop();
});
test('the mouse: what Windows refuses is told, a screen that is gone is not another one', async () => {
  const a = pc();
  assert.deepStrictEqual(await a.s.act({ op: 'input', id: '2', events: [{ t: 'click', x: 0, y: 0 }] }, 'P'), { ok: true });
  for (const op of ['input', 'shot']) assert.ok((await a.s.act({ op, id: '9', events: [{ t: 'click', x: 0, y: 0 }] }, 'P')).gone, op);
  assert.strictEqual(a.wrote.length, 1);
  a.s.stop();
  for (const [o, why] of [[{ state: 'locked' }, /administrator prompt or the lock screen/], [{ state: 'admin' }, /runs as administrator/]]) { const x = pc(o); assert.match((await x.s.act({ op: 'input', events: [{ t: 'key', k: 'a' }] }, 'P')).note, why); x.s.stop(); }
  const n = pc({ noHelper: true });
  assert.match((await n.s.act({ op: 'input', events: [] }, 'P')).error, /Windows only/);
  n.s.stop();
  for (const k of ['constructor', '__proto__', 'toString']) assert.deepStrictEqual(S.translate([{ t: 'key', k, mods: [k] }, { t: 'click', b: k }], left), ['b 2 0', 'b 4 0']);
});
test('an old helper that ends does not answer for the new one', async () => {
  const a = pc();
  await a.s.act({ op: 'input', events: [{ t: 'move', x: 0, y: 0 }] }, 'P');
  a.s.stop();
  const next = a.s.act({ op: 'input', events: [{ t: 'click', x: 0, y: 0 }] }, 'P');
  await wait(0);
  a.children[0].emit('close');
  assert.deepStrictEqual(await next, { ok: true });
  a.s.stop();
});
