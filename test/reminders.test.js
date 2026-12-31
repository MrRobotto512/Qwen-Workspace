'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('../src/renderer/reminders.js');

const sent = (h) => h.map(R.withReminder);
const parts = (o = {}) => ({ plan: 'Plan: 1', step: 'Step 1 details', editor: 'a.js', ...o });
const reply = (h, n) => h.push({ role: 'assistant', content: `r${n}` }, { role: 'tool', tool_call_id: `t${n}`, content: `result ${n}` });

test('nothing already sent changes from one request to the next', () => {
  const h = [{ role: 'user', content: 'build it' }];
  let before = null;
  for (let i = 0; i < 40; i++) {
    R.stamp(h, parts({ plan: `Plan: ${Math.floor(i / 5)}`, editor: `file${i}.js`, changes: `+${i}` }));
    const now = sent(h);
    if (before) assert.deepStrictEqual(now.slice(0, before.length), before, `step ${i}`);
    before = now;
    reply(h, i);
  }
});

test('only what changed is sent again; the open file alone is no reason', () => {
  const h = [{ role: 'user', content: 'go' }];
  assert.ok(R.stamp(h, parts()));
  assert.ok(!R.stamp(h, parts({ plan: 'other' })), 'a message is given its reminder once: a retry sends the same');
  reply(h, 1);
  assert.ok(!R.stamp(h, parts({ editor: 'b.js' })));
  reply(h, 2);
  assert.ok(R.stamp(h, parts({ step: 'Step 2 details', editor: 'b.js' })));
  assert.deepStrictEqual(h.at(-1).reminder, { step: 'Step 2 details', editor: 'b.js' });
  h.push({ role: 'assistant', content: 'done' }, { role: 'user', content: 'and this file?' });
  assert.ok(R.stamp(h, parts({ step: 'Step 2 details', editor: 'c.js' })), 'the user speaks: the open file matters');
  h.push({ role: 'assistant', content: 'x' });
  assert.ok(!R.stamp(h, parts({ plan: 'new' })), 'never on the model\'s own message');
  assert.ok(!R.stamp([], parts()) && !R.stamp([{ role: 'user', content: 'x' }], {}));
});

test('all of it comes back after a while, and after the history lost it', () => {
  const h = [{ role: 'user', content: 'go' }];
  R.stamp(h, parts());
  let n = 0;
  do reply(h, ++n); while (!R.stamp(h, parts()));
  assert.strictEqual(h.length - 1, 2 * Math.ceil(R.REPEAT_AFTER / 2));
  assert.deepStrictEqual(h.at(-1).reminder, parts());
  const cut = [{ role: 'user', content: 'summary' }, { role: 'assistant', content: 'a' }, { role: 'tool', content: 'b' }];
  assert.ok(R.stamp(cut, parts()), 'after compaction');
  const kept = h[0];
  R.dropBefore(h, h.length);
  assert.ok(kept.reminder && !h[0].reminder, 'the old message object is left alone');
  reply(h, 99);
  assert.ok(R.stamp(h, parts()));
});

test('our field never reaches a model server', () => {
  const m = { role: 'tool', tool_call_id: 't', content: 'ok', reminder: { plan: 'P', step: 'S' } };
  assert.deepStrictEqual(R.withReminder(m), { role: 'tool', tool_call_id: 't', content: 'ok\n\n<system-reminder>\nP\nS\n</system-reminder>' });
  assert.ok(R.length(m) > 3 && R.length({ content: 'x' }) === 0);
});

test('instructions that no longer apply are taken back, once', () => {
  const h = [{ role: 'user', content: 'go' }];
  R.stamp(h, parts({ approach: 'A' }));
  reply(h, 1);
  assert.ok(R.stamp(h, { plan: 'Plan: all done' }));
  assert.match(h.at(-1).reminder.step, /no longer apply/);
  assert.match(h.at(-1).reminder.approach, /no longer applies/);
  reply(h, 2);
  assert.ok(!R.stamp(h, { plan: 'Plan: all done' }));
  h.push({ role: 'assistant', content: 'x' }, { role: 'user', content: 'next thing' });
  assert.ok(R.stamp(h, { plan: 'Plan: new', step: 'Step 9 details' }));
  assert.strictEqual(h.at(-1).reminder.step, 'Step 9 details');
});

test('a rewrite of the history gives the newest message a complete reminder', () => {
  const h = [{ role: 'user', content: 'go' }];
  R.stamp(h, parts());
  reply(h, 1);
  R.stamp(h, parts());
  R.dropBefore(h, h.length - 1);
  R.unstamp(h);
  assert.ok(R.stamp(h, parts()));
  assert.deepStrictEqual(h.at(-1).reminder, parts());
});
