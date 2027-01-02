'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/renderer/devicechat.js');

test('markdown becomes plain text', () => {
  assert.strictEqual(C.plain('## Done\n\n**Two** things in `a.js`:\n- one\n* [two](https://x.y)\n\n```js\nlet a = 1;\n```\n\n\n\nend'), 'Done\n\nTwo things in a.js:\n• one\n• two\n\nlet a = 1;\n\nend');
  const qwen = (t) => C.shape([{ w: 'qwen', t }], (x) => x)[0]?.t; // thoughts are Qwen's only
  assert.strictEqual(qwen('<think>secret plan</think>Hi'), 'Hi');
  assert.strictEqual(qwen('<think>still'), undefined);
});
const safe = (t) => t;
const stepText = (call) => call.function.name;
test('who said what, steps in one line, the newest when it is too much', () => {
  const display = [{ t: 'user', text: 'Build it', attached: ['x'] }, { t: 'assistant', content: '', reasoning: 'hidden thoughts', steps: [{ call: { function: { name: 'Edit a.js' } }, status: 'ok', metaHtml: '<b>+1</b> <i>−2</i>', body: 'file text' }, { call: { function: { name: 'Run x' } }, status: 'running' }] }, { t: 'notice', text: 'Making room' }, { t: 'error', text: 'Stopped' }, { t: 'assistant', content: '' }];
  const e = C.shape(C.raw(display, { stepText, live: () => 'half a sent' }), safe);
  assert.deepStrictEqual(e.map((x) => [x.w, x.t, x.s]), [['user', 'Build it', undefined], ['qwen', 'half a', undefined], ['step', 'Edit a.js', 1], ['step', 'Run x', 0], ['note', 'Making room', undefined], ['error', 'Stopped', undefined], ['qwen', 'half a', undefined]]);
  assert.strictEqual(e[2].m, '+1 −2');
  assert.ok(!/hidden thoughts|file text/.test(JSON.stringify(e)));
  const many = C.shape(C.raw(Array.from({ length: 100 }, (_, i) => ({ t: 'user', text: `${i} ${'x '.repeat(500)}` })), { stepText }), safe);
  assert.ok(many.length < 30 && many.at(-1).t.startsWith('99 '));
});
test('the newest answer is there to its end; a running one shows its end', () => {
  const long = Array.from({ length: 1200 }, (_, i) => `word${i}`).join(' ');
  const e = C.shape(C.raw([{ t: 'assistant', content: long }, { t: 'assistant', content: long }], { stepText }), safe);
  assert.ok(e[0].t.length < 2500 && e[1].t.endsWith('word1199'));
  const run = C.shape(C.raw([{ t: 'assistant', content: '' }], { stepText, live: () => `${long} ${long} end x` }), safe);
  assert.ok(run[0].t.startsWith('…') && run[0].t.endsWith('word1199 end'));
});
test('secrets go before anything is shortened', () => {
  const R = require('../src/redact.js');
  const vault = R.createVault();
  const key = `sk-or-v1-${'0123456789abcdef'.repeat(4)}`;
  const hide = (t) => R.redactText(t, vault, [key, 'my__secret__value99']).text;
  const pem = `-----BEGIN RSA PRIVATE KEY-----\n${'QUJDREVG\n'.repeat(3000)}`;
  const display = [{ t: 'user', text: `here: ${pem}-----END RSA PRIVATE KEY-----` }, { t: 'assistant', content: 'use my__secret__value99', steps: [{ call: { function: { name: `Run ${'a'.repeat(130)} ${key}` } }, status: 'ok' }] }];
  const t = JSON.stringify(C.shape(C.raw(display, { stepText }), hide));
  assert.ok(!/QUJD|0123456789abcdef|my__secret|value99/.test(t), t.slice(0, 400));
});
test('a model that is stuck does not freeze the window', () => {
  for (const s of ['\n'.repeat(50000), '__a '.repeat(20000), '['.repeat(50000), '**'.repeat(20000), '| '.repeat(20000), '`'.repeat(50000), ' \n'.repeat(20000), '![ '.repeat(15000)]) {
    const t0 = Date.now();
    C.plain(s);
    assert.ok(Date.now() - t0 < 300, `${JSON.stringify(s.slice(0, 4))}: ${Date.now() - t0} ms`);
  }
});
