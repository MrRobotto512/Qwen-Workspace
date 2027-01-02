'use strict';
const test = require('node:test');
const assert = require('node:assert');
const SB = require('../src/renderer/stepbudget.js');

const run = (b, steps, stall = () => 0, opts = () => ({})) => {
  // Mimic the agent loop: an unrecorded step records as no new work, then the check runs at the
  // top of each step for the step before. A step returning 'skip' ended early (no record).
  const out = [];
  let recorded = false;
  for (let step = 0; step < b.limit; step++) {
    if (step > 0) {
      if (!recorded) SB.record(b, {});
      recorded = false;
      const v = SB.check(b, step - 1, stall(step), opts(step));
      if (v) out.push([step, v, b.limit]);
    }
    const s = steps(step);
    if (s === 'done') return { finished: step, out };
    if (s === 'skip') continue;
    SB.record(b, s);
    recorded = true;
  }
  return { stopped: b.limit, out };
};

test('ceiling: five times the limit, at least 100, at most 1000', () => {
  assert.strictEqual(SB.ceilingFor(10), 100);
  assert.strictEqual(SB.ceilingFor(60), 300);
  assert.strictEqual(SB.ceilingFor(400), 1000);
  assert.strictEqual(SB.ceilingFor(1000), 1000);
});

test('steps making new changes go past the limit and finish', () => {
  const b = SB.create(10);
  const r = run(b, (s) => (s === 15 ? 'done' : { fresh: true, change: true }));
  assert.strictEqual(r.finished, 15);
  assert.deepStrictEqual(r.out[0], [9, 'extend', 20]);
  assert.strictEqual(b.extensions, 1);
  assert.ok(!r.out.some(([, v]) => v === 'last'), 'no finish-now reminder while extending');
});

test('the same command with the same output again is not new work: stops at the limit', () => {
  const b = SB.create(10);
  const r = run(b, (s) => ({ fresh: s === 0, change: s === 0 }));
  assert.strictEqual(r.stopped, 10);
  assert.deepStrictEqual(r.out, [[9, 'last', 10]]);
  assert.strictEqual(SB.stopReason(b), 'limit');
  assert.match(SB.stopText(b), /stopped after 10 steps without finishing\. Its last steps made no new changes/);
});

test('only new reads (no change) do not extend', () => {
  const b = SB.create(10);
  const r = run(b, () => ({ fresh: true, change: false }));
  assert.strictEqual(r.stopped, 10);
});

test('one change in the last four steps with a single fresh step is not enough', () => {
  const b = SB.create(10);
  const r = run(b, (s) => ({ fresh: s === 7, change: s === 7 }));
  assert.strictEqual(r.stopped, 10);
});

test('one failed step (a failing test run) inside moving work still extends', () => {
  const b = SB.create(10);
  // edit, test (fails), edit, test (fails) …
  const r = run(b, (s) => (s === 14 ? 'done' : s % 2 ? {} : { fresh: true, change: true }), (s) => (s % 2 === 0 ? 1 : 0));
  assert.strictEqual(r.finished, 14);
  assert.strictEqual(b.extensions, 1);
});

test('two steps in a row without progress block the extension, and the notice says so', () => {
  const b = SB.create(10);
  const r = run(b, (s) => (s < 8 ? { fresh: true, change: true } : {}), (s) => (s === 9 ? 2 : 0));
  assert.strictEqual(r.stopped, 10);
  assert.match(SB.stopText(b), /no new changes|failed or made no progress/);
});

test('work that stops being new after an extension stops at the new limit', () => {
  const b = SB.create(10);
  const r = run(b, (s) => ({ fresh: s < 12, change: s < 12 }));
  assert.strictEqual(r.stopped, 20);
  assert.match(SB.stopText(b), /kept going past the 10-step limit while it was making changes, then its recent steps stopped making new changes/);
});

test('never past the ceiling', () => {
  const b = SB.create(10);
  const r = run(b, () => ({ fresh: true, change: true }));
  assert.strictEqual(r.stopped, 100);
  assert.strictEqual(SB.stopReason(b), 'ceiling');
  assert.match(SB.stopText(b), /worked for 100 steps — the most one task may take with a 10-step limit/);
  assert.ok(r.out.some(([, v, lim]) => v === 'last' && lim === 100));
});

test('one step that ended early does not hide moving work', () => {
  const b = SB.create(10);
  const r = run(b, (s) => (s === 8 ? 'skip' : s === 12 ? 'done' : { fresh: true, change: true }));
  assert.strictEqual(r.finished, 12);
  const q = SB.create(10);
  assert.strictEqual(SB.check(q, 8, 0), 'last');
  assert.strictEqual(SB.check(q, 8, 0), null, 'answers once per limit');
});

test('steps that keep ending early (a reasoning loop cut off each time) stop at the limit', () => {
  const b = SB.create(10);
  const r = run(b, (s) => (s < 5 ? { fresh: true, change: true } : 'skip'));
  assert.strictEqual(r.stopped, 10);
  assert.strictEqual(b.extensions, 0);
});

test('a paid model gets a lower ceiling: twice the limit, at least 30', () => {
  assert.strictEqual(SB.paidCeilingFor(10), 30);
  assert.strictEqual(SB.paidCeilingFor(60), 120);
  assert.strictEqual(SB.paidCeilingFor(1000), 1000);
  const b = SB.create(10);
  const r = run(b, () => ({ fresh: true, change: true }), () => 0, () => ({ paid: true }));
  assert.strictEqual(r.stopped, 30);
  assert.match(SB.stopText(b), /worked for 30 steps on a paid cloud model/);
  assert.match(SB.extendText(b), /up to 30 steps while it makes progress, on a paid model/);
});

test('a used-up monthly budget stops extensions on a paid model only', () => {
  const b = SB.create(10);
  run(b, () => ({ fresh: true, change: true }), () => 0, () => ({ paid: true, capReached: true }));
  assert.strictEqual(b.limit, 10);
  assert.match(SB.stopText(b), /cloud budget is used up/);
  const f = SB.create(10);
  const r = run(f, (s) => (s === 15 ? 'done' : { fresh: true, change: true }), () => 0, () => ({ paid: false, capReached: true }));
  assert.strictEqual(r.finished, 15);
});

test('a limit already at the ceiling (1000) says so instead of "stuck"', () => {
  const b = SB.create(1000);
  const r = run(b, () => ({ fresh: true, change: true }));
  assert.strictEqual(r.stopped, 1000);
  assert.strictEqual(SB.stopReason(b), 'ceiling');
});

test('every stop text is recognised as a step-limit stop', () => {
  const texts = [];
  let b = SB.create(10); run(b, () => ({})); texts.push(SB.stopText(b));
  b = SB.create(10); run(b, () => ({ fresh: true, change: true })); texts.push(SB.stopText(b));
  b = SB.create(10); run(b, (s) => ({ fresh: s < 12, change: s < 12 })); texts.push(SB.stopText(b));
  b = SB.create(10); run(b, () => ({ fresh: true, change: true }), () => 0, () => ({ paid: true, capReached: true })); texts.push(SB.stopText(b));
  for (const t of texts) assert.match(t, SB.STOP_TEXT, t);
});

test('extend text names the limit and the ceiling', () => {
  assert.match(SB.extendText(SB.create(10)), /past the 10-step limit \(up to 100 steps/);
});

test('the stop notice follows the check, not a last step that happened to do new work', () => {
  const b = SB.create(10);
  for (let i = 0; i < 4; i++) SB.record(b, {});
  assert.strictEqual(SB.check(b, 8, 0), 'last');
  SB.record(b, { fresh: true, change: true });
  SB.record(b, { fresh: true, change: true });
  assert.strictEqual(SB.stopReason(b), 'limit');
  assert.match(SB.stopText(b), /may be stuck in a loop/);
});

test('fixing takes looking: edits with searches, a failing test and reads in between go on', () => {
  const b = SB.create(60);
  const change = { fresh: true, change: true };
  const r = run(b, (s) => (s === 75 ? 'done' : s === 44 || s === 48 || s === 53 ? change : s === 54 || s === 58 ? { fresh: true } : {}));
  assert.strictEqual(r.finished, 75);
  const old = SB.create(60);
  assert.strictEqual(run(old, (s) => (s >= 40 && s < 50 ? change : { fresh: true })).stopped, 60, 'no change for eight steps');
});
