'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../src/pictures.js');
const R = require('../src/renderer/pictures.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qw-pics-'));
const pic = (s) => Buffer.from(s).toString('base64');

test('pictures of a conversation: in order, once, the newest forty, gone with it', () => {
  const s = P.store(tmp());
  assert.deepStrictEqual(s.list('a1'), []);
  assert.strictEqual(s.add('a1', { mime: 'image/png', data: pic('one'), label: 'Test' }).length, 1);
  assert.strictEqual(s.add('a1', { mime: 'image/png', data: pic('one'), label: 'Test' }), null, 'the same again');
  const two = s.add('a1', { mime: 'image/svg+xml', data: pic('<svg/>'), label: 'logo.svg', file: 'logo.svg' });
  assert.deepStrictEqual(two.map((x) => x.label), ['Test', 'logo.svg']);
  assert.strictEqual(s.read('a1', two[1].name), `data:image/svg+xml;base64,${pic('<svg/>')}`);
  assert.strictEqual(s.read('a1', '../../etc/passwd'), null);
  assert.strictEqual(s.add('a1', { mime: 'text/html', data: pic('x') }), null);
  assert.throws(() => s.add('../x', { mime: 'image/png', data: pic('x') }));
  for (let i = 0; i < 45; i++) s.add('a1', { mime: 'image/png', data: pic(`n${i}`), label: 'Test' });
  assert.strictEqual(s.list('a1').length, P.KEEP);
  assert.ok(s.list('a1').every((x) => s.read('a1', x.name)));
  s.remove('a1');
  assert.deepStrictEqual(s.list('a1'), []);
});

test('only images written since then, not those of node_modules or the app', async () => {
  const d = tmp();
  for (const f of ['old.png', 'new.png', 'art/scene.SVG', 'notes.txt', 'node_modules/x.png', '.qwen/y.png']) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), f); }
  fs.utimesSync(path.join(d, 'old.png'), 1, 1);
  const got = await P.changed(d, Date.now() - 5000, new Set(['node_modules']));
  assert.deepStrictEqual(got.map((x) => [x.file, x.mime]).sort(), [['art/scene.SVG', 'image/svg+xml'], ['new.png', 'image/png']]);
});

test('before and after, and what a picture is called', () => {
  const l = ['Test of a', 'logo.svg', 'Test of a', 'other'].map((label) => ({ label }));
  assert.deepStrictEqual([R.beforeOf(l, 2), R.beforeOf(l, 3), R.beforeOf(l, 1)], [0, 2, 0]);
  assert.strictEqual(R.labelOf('test_app', { command: 'page.html' }), 'Test of page.html');
  assert.strictEqual(R.labelOf('mcp__blender__look'), 'blender: look');
});
