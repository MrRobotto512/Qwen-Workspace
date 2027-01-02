'use strict';

// What QWS is asking right now, for a device that shows the monitor (v0.83), and its answer. The
// answer counts only for the question with the same number, while that is open. What can't be
// shown there in full stays on the PC; risky steps too, unless the user allows them for the device.

(() => {
const LONG = 20_000; // the device shows it page by page, and allows nothing before its end was on screen
let n = 0;
const newId = () => `${Date.now().toString(36)}-${++n}`;
// Without half or control characters; marks that reorder or hide text are made visible.
const plain = (s) => String(s ?? '').toWellFormed().replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\0-\x09\x0b-\x1f\x7f-\x9f\u00ad\u061c\u115f\u1160\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\uffa0\ufeff]/g, '□');
// A tool's arguments. Code in them is shown as code, line by line, indented so that none of it
// looks like another argument.
function pretty(args) {
  let o;
  try { o = JSON.parse(args || '{}'); } catch { return String(args || ''); }
  if (!o || typeof o !== 'object' || Array.isArray(o) || !Object.values(o).some((v) => typeof v === 'string' && v.includes('\n'))) return JSON.stringify(o, null, 1);
  const many = (v) => typeof v === 'string' && v.includes('\n');
  return Object.entries(o).sort((a, b) => many(a[1]) - many(b[1])).map(([k, v]) => `${JSON.stringify(k)}: ${many(v) ? `\n${v.split('\n').map((l) => `  ${l}`).join('\n')}` : JSON.stringify(v)}`).join('\n');
}

// `p`: a pending question or approval card, as app.js keeps it. `diff`: unifiedDiff.
function describe(p, kind, diff) {
  if (kind === 'question') {
    const questions = p.questions.slice(0, 4).map((q) => ({ text: plain(q.question).slice(0, 400).toWellFormed(), options: (q.options || []).slice(0, 6).map((o) => plain(o).slice(0, 120).toWellFormed()) }));
    return { id: p.id, kind, title: questions.length > 1 ? `Qwen has ${questions.length} questions` : 'Qwen has a question', questions };
  }
  const o = p.opts;
  const text = plain(o.kind === 'edit' ? String(diff(o.original || '', o.modified || '') || '').trim() : o.kind === 'mcp' || o.kind === 'browser' ? pretty(o.args) : String(o.command || ''));
  const title = plain(o.question || 'Allow this?');
  const risky = !!(o.dangerous || o.danger || o.psOffer || o.once);
  const unseen = o.kind === 'edit' && !/^@@/m.test(text); // "too large for a preview", "no changes" (line ends)
  const why = unseen ? 'This change can\'t be shown here. Decide on the PC.' : text.length > LONG || title.length > 120 || title.includes('\n') ? 'This is too long to show here in full. Decide on the PC.' : '';
  const warn = risky && !why ? 'Careful: this could delete, overwrite or start something, or QWS can\'t tell what it does.' : '';
  return { id: p.id, kind: 'approval', title: title.slice(0, 300).toWellFormed(), text: text.length > LONG ? `${text.slice(0, LONG).toWellFormed()}…` : text, ...(why ? { onPC: why } : {}), ...(warn ? { warn } : {}) };
}
// Did the device show this very thing? What it had on screen comes back with the answer.
const sameShown = (ask, shown) => !!shown && ask.kind === shown.kind && ask.title === shown.title && (ask.text ?? null) === (shown.text ?? null) && JSON.stringify((ask.questions || []).map((q) => [q.text, q.options])) === JSON.stringify((Array.isArray(shown.questions) ? shown.questions : []).map((q) => [q?.text, q?.options]));
// The values for the open question, or an error. Approval: true or false. Question: one text each.
// `risky`: may this device also allow what carries a warning?
function check(ask, value, { risky = false } = {}) {
  if (ask.warn && value !== false && !risky) return { error: 'This device may not allow risky steps' };
  if (ask.onPC && value !== false) return { error: ask.onPC }; // saying no is always possible
  if (ask.kind === 'approval') return typeof value === 'boolean' ? { value } : { error: 'yes or no' };
  if (value === null) return { value: null }; // skipped
  if (!Array.isArray(value) || value.length !== ask.questions.length || value.some((v) => typeof v !== 'string' || !v.trim())) return { error: 'one answer for each question' };
  return { value: value.map((v) => v.trim().slice(0, 1000)) };
}
const DeviceAskExports = { sameShown, LONG, newId, describe, check };
if (typeof module !== 'undefined' && module.exports) { module.exports = DeviceAskExports; return; }

// The first open one of the conversation on screen or its subtasks.
function open() {
  const c = state.conv;
  for (const k of c ? [c, ...(c.subagents || [])] : []) {
    if (k.pendingApproval?.opts) return { p: k.pendingApproval, ask: describe(k.pendingApproval, 'approval', unifiedDiff) };
    if (k.pendingQuestion?.questions) return { p: k.pendingQuestion, ask: describe(k.pendingQuestion, 'question') };
  }
  return null;
}
function answer({ id, value, shown, device, risky }) {
  const now = open();
  if (!now || now.ask.id !== id) return { error: 'This was answered already' };
  if (!sameShown(now.ask, shown)) return { error: 'The device showed something else. Look again.' };
  const r = check(now.ask, value, { risky: risky === true });
  if (r.error) return r;
  now.p.finish(r.value);
  toast({ key: 'device-answer', icon: 'server', timeout: 8000, text: `Answered on ${device}: ${now.ask.title}${typeof r.value === 'boolean' ? (r.value ? ' — allowed' : ' — rejected') : ''}` });
  return { ok: true };
}
window.DeviceAsk = { ...DeviceAskExports, open: () => open()?.ask || null, answer };
})();
