'use strict';
const test = require('node:test');
const assert = require('node:assert');
const E = require('../src/renderer/escalation.js');
const rem = (t) => ({ role: 'user', content: `<system-reminder>\n${t}\n</system-reminder>` });

test('an architect turn that cannot run leaves no architect instructions behind', () => {
  const h = [{ role: 'user', content: 'build it' }, { role: 'assistant', content: 'plan' }, { role: 'tool', content: 'ok' }, rem(E.architectReminder(['a.html']))];
  E.releaseHelperTurn(h, { architect: true });
  assert.strictEqual(h.length, 4);
  assert.ok(!h.some((m) => m.content.includes('You are the architect')));
  assert.ok(h.at(-1).content.includes(E.EXECUTE_PLAN));
});

test('a planning turn that cannot run: the everyday model plans, or runs the plan there is', () => {
  const h = [{ role: 'user', content: 'build it' }, rem(`${E.PLAN_FIRST_REMINDER}\n- The user named a.py`)];
  E.releaseHelperTurn(h);
  assert.deepStrictEqual(h.map((m) => m.content), ['build it', `<system-reminder>\n${E.PLAN_YOURSELF}\n</system-reminder>`]);
  for (const t of [E.planRetryReminder([1], [{ step: 1, why: 'is vague' }]), E.planMissingReminder()]) {
    const g = [{ role: 'tool', content: 'ok' }, rem(t)];
    E.releaseHelperTurn(g, { hasPlan: true });
    assert.strictEqual(g.length, 2);
    assert.ok(g[1].content.includes(E.EXECUTE_PLAN));
  }
});

test('messages from the user and other reminders stay, in order', () => {
  const quote = { role: 'user', content: 'You are the architect for this task. (my own words)' };
  const h = [{ role: 'tool', content: 'ok' }, rem('Something else.'), rem(E.architectReminder(['a'])), quote, { role: 'user', content: [{ type: 'text' }] }];
  E.releaseHelperTurn(h, { architect: true });
  assert.strictEqual(h.length, 5);
  assert.ok(h[1].content.includes('Something else.') && h[2] === quote && Array.isArray(h[3].content));
});
