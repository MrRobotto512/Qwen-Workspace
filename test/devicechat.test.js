'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/renderer/devicechat.js');

test('markdown becomes plain text', () => {
  assert.strictEqual(C.plain('## Done\n\n**Two** things in `a.js`:\n- one\n* [two](https://x.y)\n\n```js\nlet a = 1;\n```\n\n\n\nend'), 'Done\n\nTwo things in a.js:\n• one\n• two\n\nlet a = 1;\n\nend');
  assert.strictEqual(C.plain('<think>secret plan</think>Hi'), 'Hi');
  assert.strictEqual(C.plain('<think>still'), '');
});
test('who said what, steps in one line, the newest when it is too much', () => {
  const stepText = (call) => call.function.name;
  const display = [{ t: 'user', text: 'Build it', attached: ['x'] }, { t: 'assistant', content: '', reasoning: 'hidden thoughts', steps: [{ call: { function: { name: 'Edit a.js' } }, status: 'ok', metaHtml: '<b>+1</b> <i>−2</i>', body: 'file text' }, { call: { function: { name: 'Run x' } }, status: 'running' }] }, { t: 'notice', text: 'Making room' }, { t: 'error', text: 'Stopped' }, { t: 'assistant', content: '' }];
  const e = C.entries(display, { stepText, live: () => 'half a sent' });
  assert.deepStrictEqual(e.map((x) => [x.w, x.t, x.s]), [['user', 'Build it', undefined], ['qwen', 'half a sent', undefined], ['step', 'Edit a.js', 1], ['step', 'Run x', 0], ['note', 'Making room', undefined], ['error', 'Stopped', undefined], ['qwen', 'half a sent', undefined]]);
  assert.strictEqual(e[2].m, '+1 −2');
  assert.ok(!/hidden thoughts|file text/.test(JSON.stringify(e)));
  const many = C.entries(Array.from({ length: 100 }, (_, i) => ({ t: 'user', text: `${i} ${'x'.repeat(1000)}` })), { stepText });
  assert.ok(many.length < 30 && many.at(-1).t.startsWith('99 '));
});
