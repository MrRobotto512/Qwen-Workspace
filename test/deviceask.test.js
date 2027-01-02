'use strict';
const test = require('node:test');
const assert = require('node:assert');
const D = require('../src/renderer/deviceask.js');

const diff = (a, b) => `-${a}\n+${b}`;
test('what is asked, and what stays on the PC', () => {
  const run = (opts) => D.describe({ id: 'x', opts }, 'approval', diff);
  assert.deepStrictEqual(run({ kind: 'command', question: 'Run this command?', command: 'npm test' }), { id: 'x', kind: 'approval', title: 'Run this command?', text: 'npm test' });
  assert.match(run({ kind: 'command', question: 'Run this command?', command: 'rm -rf x', dangerous: true }).onPC, /Decide on the PC/);
  assert.match(run({ kind: 'browser', question: 'Upload?', args: '{}', danger: true }).onPC, /Decide on the PC/);
  assert.match(run({ kind: 'command', question: 'Run?', command: 'x'.repeat(D.LONG + 1) }).onPC, /too long/);
  assert.strictEqual(run({ kind: 'edit', question: 'Edit a', original: 'a', modified: 'b' }).text, '-a\n+b');
  assert.match(run({ kind: 'mcp', question: 'Run?', args: '{"code":"1"}' }).text, /"code": "1"/);
});
test('an answer has to fit the question', () => {
  const risky = D.describe({ id: 'x', opts: { kind: 'command', command: 'rm', dangerous: true } }, 'approval', diff);
  assert.ok(D.check(risky, true).error);
  assert.deepStrictEqual(D.check(risky, false), { value: false }, 'no is always possible');
  const plain = D.describe({ id: 'x', opts: { kind: 'command', command: 'ls' } }, 'approval', diff);
  assert.deepStrictEqual(D.check(plain, true), { value: true });
  for (const v of ['yes', 1, null, [], undefined]) assert.ok(D.check(plain, v).error);
  const q = D.describe({ id: 'y', questions: [{ question: 'Color?', options: ['red', 'blue'] }, { question: 'Name?', options: [] }] }, 'question');
  assert.deepStrictEqual(D.check(q, [' red ', 'Bob']), { value: ['red', 'Bob'] });
  assert.deepStrictEqual(D.check(q, null), { value: null });
  for (const v of [['red'], ['red', ''], 'red', true, [1, 2]]) assert.ok(D.check(q, v).error);
});
