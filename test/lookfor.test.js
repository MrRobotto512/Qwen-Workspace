'use strict';

const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/renderer/lookfor.js');

const merge = "const htmlPath = path.join(__dirname, 'NemoChunk.html');\nconst a = html.indexOf('// MODULES:BEGIN');\nconst b = html.indexOf('// MODULES:END');";

test('the line that only looks like the marker is named, with the difference', () => {
  assert.deepStrictEqual(L.scripts('node merge.js && node -e "x"'), ['merge.js']);
  const w = L.wants(merge);
  assert.deepStrictEqual(w, { texts: ['// MODULES:BEGIN', '// MODULES:END'], files: ['NemoChunk.html'] });
  const near = L.near(w.texts, [{ path: 'NemoChunk.html', text: 'x\n// ===== MODULES:BEGIN\n// MODULES:END\n' }]);
  assert.strictEqual(near.length, 1);
  assert.match(L.hint(near, 'merge.js'), /merge\.js looks for exactly `\/\/ MODULES:BEGIN`[^]*Line 2 comes close[^]*right before "MODULES:BEGIN" it needs "\/\/ ", and the line has "=== " there/);
  const inline = L.wants("node -e \"const s=require('fs').readFileSync('NemoChunk.html','utf8');console.log('B',s.indexOf('// MODULES:BEGIN'))\"");
  assert.deepStrictEqual(inline, { texts: ['// MODULES:BEGIN'], files: ['NemoChunk.html'] });
});

test('nothing is said when the text is there, nowhere, or everywhere', () => {
  const t = ['// MODULES:BEGIN'];
  assert.deepStrictEqual(L.near(t, [{ path: 'a', text: '// MODULES:BEGIN' }]), []);
  assert.deepStrictEqual(L.near(t, [{ path: 'a', text: 'nothing' }]), []);
  assert.deepStrictEqual(L.near(t, [{ path: 'a', text: '= MODULES:BEGIN\n'.repeat(9) }]), []);
  assert.strictEqual(L.hint([], 'x'), '');
  assert.ok(L.missed(1, '') && L.missed(0, 'B -1 E 5515') && !L.missed(0, 'B 12 E 5515'));
});
