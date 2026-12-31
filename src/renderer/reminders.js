'use strict';

// The reminder that goes out with the conversation's newest message: the plan, how to do the
// current step, the files the user named. Until v0.73 it was added to the newest message of each
// request and gone from that message in the next one. Every request then differed from the one
// before it inside its last message, and that is expensive: the Qwen3.5-Qwen4 models keep a
// running state that cannot be wound back to any place, only to points llama.cpp saved near the
// end of the last prompt (4 tokens, and one batch, before it). A reminder longer than a batch
// (512 tokens when a model does not fit the cards) covered both, and the whole conversation was
// read again at every step. Measured with a tiny Qwen4 on llama.cpp's server: 5,205 5,505 5,805
// 6,105 tokens a step, against about the new ones only when nothing already sent changes.
// So a reminder is now stored with the message it went out with and stays there. Only what
// changed since is sent again, and everything once in a while, for small models that lose track.
// Pure: no DOM.

(() => {
const REPEAT_AFTER = 14; // messages without a reminder before all of it is repeated (about 7 steps)
// Parts that change at almost every step: they ride along, but are no reason for a reminder.
const QUIET = new Set(['editor', 'changes']);
const GONE = {
  step: 'The earlier "Current step" instructions no longer apply: go by the plan list and the user\'s latest message.',
  approach: 'The planner\'s earlier approach no longer applies.'
};

// What the conversation still says of each part (the latest wins). Read from the messages
// themselves, so shortening, summarizing or rewinding the history needs no bookkeeping.
function said(history) {
  const out = {};
  let at = -1;
  history.forEach((m, i) => {
    if (!m.reminder) return;
    Object.assign(out, m.reminder);
    at = i;
  });
  return { parts: out, at };
}

const isUserWords = (m) => m.role === 'user' && !(typeof m.content === 'string' && m.content.startsWith('<system-reminder>'));

// Give the newest message its reminder, once. `parts`: { name: text } as things are now. True
// when something was added.
function stamp(history, parts) {
  const last = history[history.length - 1];
  if (!last || last.role === 'assistant' || last.reminder) return false;
  const { parts: before, at } = said(history);
  // What was said and no longer holds is taken back, once: the old words stay in the history.
  const gone = Object.keys(before).filter((k) => GONE[k] && !parts[k] && before[k] !== GONE[k]).map((k) => [k, GONE[k]]);
  const now = [...Object.entries(parts).filter(([, text]) => text), ...gone];
  if (!now.length) return false;
  const repeat = at >= 0 && history.length - 1 - at >= REPEAT_AFTER;
  const changed = now.filter(([k, text]) => repeat || before[k] !== text);
  if (!changed.some(([k]) => !QUIET.has(k)) && !(changed.length && isUserWords(last))) return false;
  last.reminder = Object.fromEntries(changed);
  return true;
}

// A message as the model gets it: its content with its reminder, and no field of ours.
function withReminder(m) {
  if (!m.reminder) return m;
  const { reminder, ...rest } = m;
  return { ...rest, content: `${m.content ?? ''}\n\n<system-reminder>\n${Object.values(reminder).join('\n')}\n</system-reminder>` };
}
const length = (m) => (m.reminder ? Object.values(m.reminder).join('\n').length + 40 : 0);

// When old messages are rewritten anyway (shortened results), their reminders go: what is no
// longer said anywhere is sent again with the next message.
// Take the newest message's reminder off, to give it a complete one after a rewrite.
function unstamp(history) {
  const i = history.length - 1;
  if (i < 0 || !history[i].reminder) return;
  history[i] = { ...history[i] };
  delete history[i].reminder;
}
function dropBefore(history, index) {
  for (let i = 0; i < Math.min(index, history.length); i++) {
    if (!history[i].reminder) continue;
    history[i] = { ...history[i] };
    delete history[i].reminder;
  }
}

const RemindersExports = { REPEAT_AFTER, said, stamp, withReminder, length, dropBefore, unstamp };
if (typeof module !== 'undefined' && module.exports) module.exports = RemindersExports;
if (typeof window !== 'undefined') window.Reminders = RemindersExports;
})();
