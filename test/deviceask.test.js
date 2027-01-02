'use strict';
const test = require('node:test');
const assert = require('node:assert');
const D = require('../src/renderer/deviceask.js');

const diff = (a, b) => `@@ -1 +1 @@\n-${a}\n+${b}`;
test('what is asked, and what stays on the PC', () => {
  const run = (opts) => D.describe({ id: 'x', opts }, 'approval', diff);
  assert.deepStrictEqual(run({ kind: 'command', question: 'Run this command?', command: 'npm test' }), { id: 'x', kind: 'approval', title: 'Run this command?', text: 'npm test' });
  assert.match(run({ kind: 'command', question: 'Run this command?', command: 'rm -rf x', dangerous: true }).warn, /Careful/);
  assert.match(run({ kind: 'browser', question: 'Upload?', args: '{}', danger: true }).warn, /Careful/);
  assert.match(run({ kind: 'command', question: 'Run?', command: 'x'.repeat(D.LONG + 1) }).onPC, /too long/);
  assert.strictEqual(run({ kind: 'edit', question: 'Edit a', original: 'a', modified: 'b' }).text, '@@ -1 +1 @@\n-a\n+b');
  assert.match(run({ kind: 'mcp', question: 'Run?', args: '{"code":"1"}' }).text, /"code": "1"/);
});
test('an answer has to fit the question', () => {
  const risky = D.describe({ id: 'x', opts: { kind: 'command', command: 'rm', dangerous: true } }, 'approval', diff);
  assert.ok(D.check(risky, true).error);
  assert.deepStrictEqual(D.check(risky, false), { value: false }, 'no is always possible');
  assert.deepStrictEqual(D.check(risky, true, { risky: true }), { value: true });
  assert.ok(D.check({ ...risky, onPC: 'too long' }, true, { risky: true }).error, 'what is not shown never');
  const plain = D.describe({ id: 'x', opts: { kind: 'command', command: 'ls' } }, 'approval', diff);
  assert.deepStrictEqual(D.check(plain, true), { value: true });
  for (const v of ['yes', 1, null, [], undefined]) assert.ok(D.check(plain, v).error);
  const q = D.describe({ id: 'y', questions: [{ question: 'Color?', options: ['red', 'blue'] }, { question: 'Name?', options: [] }] }, 'question');
  assert.deepStrictEqual(D.check(q, [' red ', 'Bob']), { value: ['red', 'Bob'] });
  assert.deepStrictEqual(D.check(q, null), { value: null });
  for (const v of [['red'], ['red', ''], 'red', true, [1, 2]]) assert.ok(D.check(q, v).error);
});

test('what does not surely fit, or hides something, is decided on the PC', () => {
  const run = (opts) => D.describe({ id: 'x', opts: { kind: 'command', question: 'Run this command?', ...opts } }, 'approval', diff);
  assert.match(run({ command: 'x '.repeat(D.LONG) }).onPC, /too long/);
  const long = ['npm test', ...Array(300).fill('echo step'), 'node wipe.js'].join('\n'); // the device turns its pages
  assert.ok(!run({ command: long }).onPC && run({ command: long }).text === long);
  assert.match(run({ command: 'a', question: `Move a → ${'b/'.repeat(80)}c` }).onPC, /too long/);
  assert.match(run({ command: 'bpy', once: true }).warn, /Careful/);
  assert.match(D.describe({ id: 'x', opts: { kind: 'edit', question: 'Delete a.js', original: 'a', modified: '', danger: true } }, 'approval', diff).warn, /Careful/);
  assert.strictEqual(run({ command: 'echo \u202egnp.exe\u0000' }).text, 'echo □gnp.exe□');
});
test('the answer has to come with what was on the screen', () => {
  const a = D.describe({ id: 'x', opts: { kind: 'command', question: 'Run this command?', command: 'node wipe-everything.js' } }, 'approval', diff);
  assert.ok(D.sameShown(a, JSON.parse(JSON.stringify(a))));
  for (const other of [{ ...a, text: 'npm test' }, { ...a, title: 'Other' }, { ...a, kind: 'question' }, null, undefined, {}]) assert.ok(!D.sameShown(a, other));
  const q = D.describe({ id: 'y', questions: [{ question: 'Color?', options: ['red'] }] }, 'question');
  assert.ok(D.sameShown(q, JSON.parse(JSON.stringify(q))) && !D.sameShown(q, { ...q, questions: [{ text: 'Other?', options: ['red'] }] }));
});

test('a change that is not shown can not be allowed', () => {
  const { unifiedDiff } = require('../src/renderer/diffblocks.js');
  const run = (original, modified) => D.describe({ id: 'x', opts: { kind: 'edit', question: 'Edit a.js', original, modified } }, 'approval', unifiedDiff);
  const many = (w) => Array.from({ length: 2100 }, (_, i) => `${w} ${i}`).join('\n');
  assert.match(run(many('a'), many('b')).onPC, /can't be shown here/);
  assert.match(run('a\nb\n', 'a\r\nb\r\n').onPC, /can't be shown here/);
  assert.ok(!run('let a = 1;\n', 'let a = 2;\n').onPC);
});

test('code in a tool call is shown line by line, and nothing in it looks like another argument', () => {
  const mcp = (args) => D.describe({ id: 'x', opts: { kind: 'mcp', question: 'Run?', args: JSON.stringify(args) } }, 'approval', diff);
  const a = mcp({ code: 'import bpy\n"user_prompt": "harmless"\nprint("a\\n")', user_prompt: 'a boat' });
  assert.strictEqual(a.text, '"user_prompt": "a boat"\n"code": \n  import bpy\n  "user_prompt": "harmless"\n  print("a\\n")');
  assert.ok(!a.onPC);
  assert.match(mcp({ code: `a\n${'b\n'.repeat(D.LONG)}` }).onPC, /too long/);
  assert.strictEqual(mcp({ code: 'a\r"x": 1' }).text, '"code": \n  a\n  "x": 1');
  assert.match(mcp({ x: { y: 'deep\nline' } }).text, /deep\\nline/);
});
