'use strict';

// The step limit that grows while the work is moving (v0.67). The limit in Settings used to be
// a hard wall: a field report showed Qwen stopped at 10 steps, "It may be stuck in a loop",
// halfway through a plan, right after two edits to different parts of a README. A model making
// new changes is not stuck. Now, two steps before the limit, the recent steps are looked at:
// when they made new changes (not the same edit again, not only re-reads), the limit moves out
// by another round, up to a hard ceiling. A model that is going in circles still stops at the
// limit: the stall counter, the loop guard and the repeat guards already keep its repeats from
// counting as new work.
// Pure: no DOM.

(() => {
const WINDOW = 4; // recent steps looked at
const MIN_FRESH = 2; // of them, how many must have done new work
// Fixing takes looking: edit, search, search, test (fails), edit misses, read. A field test was
// stopped there, one edit before its page ran. So changes further back count as well.
const LOOK = 16; // steps
const MIN_CHANGES = 3; // of them, how many made a new change...
const LATELY = 8; // ...one of them within so many
const CEILING_FACTOR = 5; // the most a task may take: the limit times this...
const CEILING_MIN = 100; // ...and never less than this...
const CEILING_MAX = 1000; // ...nor more than the most Settings allows
const PAID_FACTOR = 2; // on a model billed per token, the limit times this...
const PAID_MIN = 30; // ...and at least this (never above the free ceiling)

function ceilingFor(base) {
  const b = Math.max(1, Math.floor(Number(base) || 0));
  return Math.min(CEILING_MAX, Math.max(b, CEILING_MIN, b * CEILING_FACTOR));
}

// The ceiling on a paid (cloud) model: lower, since every extra step is billed.
function paidCeilingFor(base) {
  const b = Math.max(1, Math.floor(Number(base) || 0));
  return Math.min(ceilingFor(b), Math.max(b, PAID_MIN, b * PAID_FACTOR));
}

function create(base) {
  const b = Math.max(1, Math.floor(Number(base) || 0));
  return { base: b, limit: b, ceiling: ceilingFor(b), cap: ceilingFor(b), paid: false, capHeld: false, extensions: 0, recent: [] };
}

// Record one finished step: `fresh` when it did work not done before this task (a first-time
// call that changed something, ran something or found something), `change` when that work
// changed the project or the plan (an edit, a write, a command, a plan item done).
function record(budget, { fresh = false, change = false } = {}) {
  budget.recent.push({ fresh: !!fresh, change: !!fresh && !!change });
  if (budget.recent.length > LOOK) budget.recent.splice(0, budget.recent.length - LOOK);
}

function moving(budget) {
  const last = budget.recent.slice(-WINDOW);
  if (last.filter((r) => r.fresh).length >= MIN_FRESH && last.some((r) => r.change)) return true;
  return last.some((r) => r.fresh) && budget.recent.filter((r) => r.change).length >= MIN_CHANGES && budget.recent.slice(-LATELY).some((r) => r.change);
}

// Called once a step `step` (0-based) has finished — the agent loop calls it at the top of the
// next step, so a step that ended early (a nudge, a retry) is not missed. Returns 'extend' when
// the limit was just moved out, 'last' when the next step is the last one (time to tell the
// model to finish), else null. Answers once per limit. `stall` is the count of steps in a row
// with no progress at all.
// One failed step (a failing test run, an edit that missed) inside moving work does not count:
// edit, test (fails), edit, test (fails) is how fixing goes. Two in a row do.
// `paid`: the next step runs on a model billed per token — the ceiling is lower, and a monthly
// budget that is used up (`capReached`) stops the extensions.
function check(budget, step, stall, { paid = false, capReached = false } = {}) {
  if (step < budget.limit - 2 || budget.checkedAt === budget.limit) return null;
  budget.checkedAt = budget.limit;
  budget.paid = !!paid;
  budget.cap = paid ? paidCeilingFor(budget.base) : budget.ceiling;
  budget.capHeld = !!(paid && capReached);
  const isMoving = moving(budget);
  // Why the limit did not grow, kept for the stop notice (the last step can change `recent`).
  budget.held = budget.capHeld && isMoving ? 'budget' : budget.limit >= budget.cap && isMoving ? 'ceiling' : isMoving ? 'stalled' : 'limit';
  if ((Number(stall) || 0) < 2 && isMoving && budget.limit < budget.cap && !budget.capHeld) {
    budget.held = null;
    budget.limit = Math.min(budget.cap, budget.limit + Math.max(10, budget.base));
    budget.extensions += 1;
    return 'extend';
  }
  return 'last';
}

// Why the task stopped, for the notice: the ceiling (or the monthly budget, on a paid model),
// work still moving at a limit that could not grow, or a limit the work did not earn past.
function stopReason(budget) {
  return budget.held || 'limit';
}

function stopText(budget, steps) {
  const n = steps ?? budget.limit;
  const reason = stopReason(budget);
  if (reason === 'budget') return `Qwen stopped after ${n} steps while still making changes: this month's cloud budget is used up, so the ${budget.base}-step limit was not raised.`;
  if (reason === 'ceiling') return budget.paid
    ? `Qwen worked for ${n} steps on a paid cloud model — the most one task may take there with a ${budget.base}-step limit — and isn't finished yet.`
    : `Qwen worked for ${n} steps — the most one task may take with a ${budget.base}-step limit — and isn't finished yet.`;
  if (reason === 'stalled') return `Qwen stopped after ${n} steps: its last steps failed or made no progress, so the ${budget.base}-step limit was not raised.`;
  if (budget.extensions) return `Qwen stopped after ${n} steps: it kept going past the ${budget.base}-step limit while it was making changes, then its recent steps stopped making new changes.`;
  return `Qwen stopped after ${n} steps without finishing. Its last steps made no new changes — it may be stuck in a loop.`;
}

function extendText(budget) {
  return `Still making changes — Qwen keeps going past the ${budget.base}-step limit (up to ${budget.cap} steps while it makes progress${budget.paid ? ', on a paid model' : ''}).`;
}

// Is this a stop at the step limit? For triage and history (any of the texts above).
const STOP_TEXT = /stopped after \d+ steps|worked for \d+ steps/;

// Qwen ended its turn with steps of its plan open.
function openPlanText(todos) {
  const open = (todos || []).filter((t) => t.status !== 'completed');
  const list = open.slice(0, 8).map((t) => `- ${t.content}`).join('\n');
  return `The task is not finished: your plan has open steps, and nobody else does them.\n${list}\nIf some of these are done, mark them completed with todo_write. Then begin the first open one now, with a tool call. End your turn only when every step is completed, or when you need a decision: then ask with ask_user.`;
}

const StepBudgetExports = { openPlanText, WINDOW, MIN_FRESH, CEILING_FACTOR, CEILING_MIN, CEILING_MAX, PAID_FACTOR, PAID_MIN, STOP_TEXT, ceilingFor, paidCeilingFor, create, record, moving, check, stopReason, stopText, extendText };
if (typeof module !== 'undefined' && module.exports) module.exports = StepBudgetExports;
if (typeof window !== 'undefined') window.StepBudget = StepBudgetExports;
})();
