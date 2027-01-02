'use strict';

// How much of a tool result the model gets, and how old results stop crowding a small context
// window (from Hermes Agent's tools/tool_output_truncate.py and agent/context_compressor_prune.py):
//  - a long result keeps its start AND its end — a test run's failures and a build's error are
//    at the end, which cutting to the first 24,000 characters threw away;
//  - the full text of a long command's output is saved to a file the model can page through;
//  - before the conversation is summarized, old tool results outside the recent part are cut
//    to one line each, repeats of a later identical result are dropped, and old file contents
//    inside write/edit calls shrink — no model call, nothing the recent work needs.
// Pure: no DOM.

(() => {
// The result budget in characters for a context window of `tokens`: about 15% of the window
// (a 28K window gets ~17K characters), never under 6,000 or over 24,000.
function budgetFor(tokens) {
  const t = Number(tokens) || 32768;
  return Math.max(6000, Math.min(24000, Math.round(t * 4 * 0.15)));
}

// The start (40%) and the end (60%) of a long text, cut at line breaks where possible.
function headTail(text, max, headShare = 0.4) {
  const s = String(text ?? '');
  if (s.length <= max) return { text: s, cut: 0 };
  const room = Math.max(200, max - 120);
  let headEnd = Math.floor(room * headShare);
  let tailStart = s.length - (room - headEnd);
  const nl = s.lastIndexOf('\n', headEnd);
  if (nl > headEnd * 0.7) headEnd = nl;
  const nl2 = s.indexOf('\n', tailStart);
  if (nl2 >= 0 && nl2 < tailStart + (room - headEnd) * 0.3) tailStart = nl2 + 1;
  const middle = s.slice(headEnd, tailStart);
  const lines = (middle.match(/\n/g) || []).length;
  return { text: `${s.slice(0, headEnd)}\n[… ${middle.length.toLocaleString('en-US')} characters${lines ? ` (${lines} lines)` : ''} cut from the middle …]\n${s.slice(tailStart)}`, cut: middle.length };
}

// The line added when the whole output was saved to a file.
const savedNote = (file, lines) => `[The full output (${lines} lines) is saved in ${file}: read_file it with start_line to see the part that was cut.]`;

// ---------- pruning old results ----------
// Share of the window at which old results are pruned. It was 0.6 until v0.81: a field test had Qwen
// read eight modules it needed side by side (46K tokens, in a 65K window), lose them at 60%, and
// read them again, four times over, without one edit.
const PRUNE_AT = 0.78;
const KEEP_RESULT = 600; // results this short are kept as they are

// Prune in big, rare chunks (v0.64, from Strata's message-boundary cache): the model server
// keeps the prompt it last read and re-reads only from the first changed byte. Shortening a
// few old results every step once past PRUNE_AT moved that point back into the middle of the
// conversation on every step — a re-read of ~a third of the window each time. Now a prune
// keeps only the newest PRUNE_TAIL of the window whole and shortens everything before it at
// once, and the next prune waits until the conversation has grown PRUNE_STEP of the window
// since then, so most steps change nothing behind the newest message.
const PRUNE_TAIL = 0.3;
const PRUNE_STEP = 0.15;
// A prune makes the model server read the prompt again, all of it with Qwen3.5 and newer, which
// cannot go back to a point in the middle. A field report (v0.78): one old result shortened per
// step, 150 to 3,800 tokens saved and 20,000 read again, 23 seconds each time. So a prune has
// to be worth it: at least this share of the window, unless the window is nearly full.
const PRUNE_MIN = 0.12;
const worthIt = (savedChars, window, { nearlyFull = false } = {}) => nearlyFull || savedChars / 3.5 >= Number(window) * PRUNE_MIN;
// Whether to prune now: past PRUNE_AT, and (after a first prune) grown PRUNE_STEP of the window
// since the size the last prune left. `mark` is { tokens, window } from that prune (or a number
// of tokens, or 0 before any prune). A mark from another window, or above the current size
// (history rewound), no longer applies. At `compactAt` a prune is always tried first: compaction
// rewrites the whole history anyway, and a prune is free.
function shouldPrune(tokens, window, mark = 0, compactAt = 0.85) {
  const w = Number(window) || 0;
  if (!w || tokens < w * PRUNE_AT) return false;
  if (tokens >= w * compactAt) return true;
  const m = typeof mark === 'object' && mark ? (Number(mark.window) === w ? Number(mark.tokens) : 0) : Number(mark) || 0;
  if (!(m > 0) || tokens < m) return true;
  return tokens >= m + w * PRUNE_STEP;
}

function argsOf(call) {
  try {
    return JSON.parse(call?.function?.arguments || '{}');
  } catch {
    return {};
  }
}

// "run_command `npm test`", "read_file app.js", "search_code “foo”".
function callLabel(call) {
  const a = argsOf(call);
  const name = call?.function?.name || 'tool';
  const what = a.command || a.path || a.query || a.url || a.names?.join?.(', ') || '';
  return `${name}${what ? ` ${String(what).replace(/\s+/g, ' ').slice(0, 80)}` : ''}`;
}

// What a file defines, with line numbers, so that only the part needed is read again.
const DEFINES = /^\s{0,4}(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?\s+([\w$]+)|class\s+([\w$]+)|(?:const|let|var)\s+([\w$]+)\s*=|def\s+(\w+)|(?:pub\s+)?(?:fn|struct|enum|impl)\s+(\w+)|([\w$.]+\[["'][^"']+["']\])\s*=|(#{1,3}\s+\S.{0,50}))/;
function outline(lines, first) {
  const out = [];
  lines.forEach((l, i) => {
    const m = DEFINES.exec(l);
    const name = m && m.slice(1).find(Boolean);
    if (name) out.push(`${name.trim()} ${first + i}`);
  });
  if (out.length <= 30) return out.join(', ');
  const step = out.length / 30;
  return `${Array.from({ length: 30 }, (_, i) => out[Math.floor(i * step)]).join(', ')} and ${out.length - 30} more`;
}
// One line in place of an old result: what ran, how it went, how big it was.
function summarizeResult(call, content) {
  const t = String(content || '');
  const lines = t.split('\n');
  const read = call?.function?.name === 'read_file' && /^.{1,300} \((\d+) lines\)(?:, showing lines (\d+)-(\d+))?:$/.exec(lines[0]);
  if (read) {
    const has = outline(lines.slice(1), Number(read[2]) || 1);
    return `[Earlier result of ${callLabel(call)}: ${read[2] ? `lines ${read[2]}-${read[3]} of ${read[1]}` : `${read[1]} lines`}, shortened to save room.${has ? ` It has (name and line): ${has}.` : ''} Read again only the lines you need, with start_line and end_line.]`;
  }
  const first = lines.find((l) => l.trim()) || '';
  const exit = /^Exit code: (-?\d+)/m.exec(t);
  const errs = (t.match(/\b(error|failed|exception|traceback)\b/gi) || []).length;
  const bits = [exit ? `exit ${exit[1]}` : first.trim().slice(0, 120), `${lines.length} lines`];
  if (errs && !exit) bits.push(`${errs} error mention${errs === 1 ? '' : 's'}`);
  return `[Earlier result of ${callLabel(call)}: ${bits.filter(Boolean).join(' · ')} — shortened to save room. Run it again if you need it.]`;
}

const BIG_ARG = 400;
// An old write/edit call with its file content shortened, still valid JSON.
function shrinkCallArgs(call) {
  const name = call?.function?.name;
  if (!['write_file', 'edit_file'].includes(name)) return null;
  const a = argsOf(call);
  let changed = false;
  for (const k of ['content', 'new_text', 'old_text']) {
    if (typeof a[k] === 'string' && a[k].length > BIG_ARG) {
      a[k] = `[${a[k].split('\n').length} lines — shortened; the file has the current version]`;
      changed = true;
    }
  }
  return changed ? JSON.stringify(a) : null;
}

// Prune messages before `keepFrom` (the recent part stays whole). Returns { messages, pruned,
// saved } — `saved` in characters. The first message and every user message stay; ids, roles and
// the order of tool calls and results never change.
// `reads`: what was read of files goes after `keepFrom` too (there are notes on it).
function pruneHistory(messages, keepFrom, { reads = false } = {}) {
  const out = messages.slice();
  const calls = new Map(); // tool_call_id -> call
  for (const m of out) for (const tc of m.tool_calls || []) calls.set(tc.id, tc);
  const laterSame = new Set();
  // A result repeated later, word for word, is dropped in favour of the later one.
  const seen = new Set();
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (m.role !== 'tool' || String(m.content || '').length <= KEEP_RESULT) continue;
    if (seen.has(m.content) && i < keepFrom) laterSame.add(i);
    seen.add(m.content);
  }
  let pruned = 0;
  let saved = 0;
  for (let i = 1; i < (reads ? out.length : Math.min(keepFrom, out.length)); i++) {
    const m = out[i];
    if (i >= keepFrom && !(m.role === 'tool' && calls.get(m.tool_call_id)?.function?.name === 'read_file')) continue;
    if (m.role === 'tool' && String(m.content || '').length > KEEP_RESULT && !/^\[Earlier result of /.test(m.content)) {
      const call = calls.get(m.tool_call_id);
      const text = laterSame.has(i) ? `[Same as a later result of ${callLabel(call)} — see below.]` : summarizeResult(call, m.content);
      saved += m.content.length - text.length;
      out[i] = { ...m, content: text };
      if (out[i].images) delete out[i].images;
      pruned++;
    } else if (m.role === 'assistant' && m.tool_calls?.length) {
      let touched = false;
      const tcs = m.tool_calls.map((tc) => {
        const args = shrinkCallArgs(tc);
        if (!args) return tc;
        touched = true;
        saved += tc.function.arguments.length - args.length;
        return { ...tc, function: { ...tc.function, arguments: args } };
      });
      if (touched) {
        out[i] = { ...m, tool_calls: tcs };
        pruned++;
      }
    }
  }
  return { messages: out, pruned, saved };
}

// ---------- notes before old files go ----------
// A field test (v0.81): eight modules and the page they belong to just did not fit side by side.
// Qwen read them all, lost the first ones to make room, read those again, and never began. So
// before several files it read go, the model writes down what it needs from them.
const NOTES_FROM = 3; // whole or part files about to go
const filesGoing = (messages, keepFrom) => {
  const calls = new Map();
  for (const m of messages) for (const tc of m.tool_calls || []) calls.set(tc.id, tc);
  const out = new Set();
  messages.slice(0, keepFrom).forEach((m) => {
    if (m.role !== 'tool' || String(m.content || '').length <= KEEP_RESULT || /^\[(?:Earlier result of|Same as a later)/.test(m.content)) return;
    const call = calls.get(m.tool_call_id);
    if (call?.function?.name === 'read_file') out.add(argsOf(call).path || '?');
  });
  return [...out];
};
// The files still in the conversation as text: the newest read of each part, { path, head, text }.
function filesInView(messages) {
  const calls = new Map();
  for (const m of messages) for (const tc of m.tool_calls || []) calls.set(tc.id, tc);
  const out = new Map();
  for (const m of messages) {
    const call = m.role === 'tool' && calls.get(m.tool_call_id);
    const t = String(m.content || '');
    if (call?.function?.name !== 'read_file' || !/^.{1,300} \(\d+ lines\)(?:, showing lines \d+-\d+)?:\n/.test(t)) continue;
    const head = t.slice(0, t.indexOf('\n') - 1);
    out.delete(head);
    const at = /showing lines (\d+)-(\d+)$/.exec(head);
    out.set(head, { path: argsOf(call).path || '', head, total: Number(/\((\d+) lines\)/.exec(head)[1]), from: at ? Number(at[1]) : 1, to: at ? Number(at[2]) : Number(/\((\d+) lines\)/.exec(head)[1]), text: t.slice(t.indexOf('\n') + 1) });
  }
  return [...out.values()];
}
// A request of its own, without tools: asked within the conversation, the model called a tool
// or thought for minutes instead. `room`: characters for all files together.
function notesRequest({ task, before, done, files, room }) {
  const share = Math.max(2000, Math.floor(room / Math.max(1, files.length)));
  const spare = files.reduce((n, f) => n + Math.max(0, share - f.text.length), 0);
  const big = files.filter((f) => f.text.length > share).length;
  const max = share + (big ? Math.floor(spare / big) : 0);
  const text = files.map((f) => `<file name="${f.head}">\n${headTail(f.text, max, 0.6).text}\n</file>`).join('\n');
  return [
    { role: 'system', content: 'You write working notes for a coding agent whose memory is too small to keep these files in view. The agent will have only your notes and can look up single lines. Be exact: copy names, signatures, parameter order, units and marker texts as they stand in the files. Write no code except signatures. No introduction.' },
    { role: 'user', content: `${text}\n\n<task>\n${String(task || '').slice(0, 8000)}\n</task>${done ? `\n\n<done_so_far>\n${done}\n</done_so_far>` : ''}${before ? `\n\n<earlier_notes>\n${before}\n</earlier_notes>` : ''}\n\nWrite the notes the agent needs to finish the task, in at most 900 words:\n1. INTERFACES: what the files expect from each other: every helper they call that is missing or shared, with its exact signature and what the callers pass and use of the result; the shape of what the modules return; how they are registered, with all registered names.\n2. WHERE: in the files to change, the functions and markers that matter, with line numbers.\n3. NEXT: the changes in order, one per line: file, place, what to do. The files are shown as they are now, with all changes made so far: leave out what is done. If the task asks for no change, write under FINDINGS instead what the files say about it.` }
  ];
}
const notesMessage = (notes) => `<system-reminder>
The text of the files you read was taken out to make room. These are working notes on them, made from their full text:

${notes}

Work from these notes: go on with the first point under NEXT. When a detail is missing, find it with search_code, or read only those lines with start_line and end_line. Whole files are not read again until they change.
</system-reminder>`;
// Characters to look up between two changes once there are notes: a page of 450 lines and a module.
const LOOKUP_ROOM = 36_000;
// Whether the user's words ask for something to be made or changed, rather than explained. In
// doubt false: then lookups are not limited.
// Only where a request begins: "explain how the build works" holds such a word as well.
const DO = /(?:^|[.!?:;\n]\s*|\n\s*(?:\d+[.)]|[-*•])\s*|\b(?:please|then|and|also|now|to|you|let's|lets|just|first)\s+)(?:add|finish|build|implement|replace|create|write|change|update|make|refactor|remove|delete|rename|move|fix|repair|convert|merge|port|integrate|set up|clean up|optimi[sz]e|improve)\b/i;
const ONLY_ASKS = /\b(?:don'?t|do not|without)\s+(?:\w+\s+){0,2}(?:change|changing|edit|editing|modify|modifying|touch|touching|write|writing|start)\b|\bonly (?:explain|review|plan|tell|list|describe)|\bjust (?:explain|review|plan|tell|list|describe)|\bI(?:'ll| will| want to| can)? (?:fix|change|do|write|add|make)\b[^.]{0,30}\bmyself\b/i;
const QUESTION = /^(?:(?:please|hi|hey|hello|ok|okay)[\s,]+|(?:can|could|would) you\s+(?:please\s+)?)*(?:explain|review|describe|summari[sz]e|list|compare|analy[sz]e|audit|tell me|give me|show me|find out|look (?:through|at|into|for)|go through|walk me|check|what|why|how|where|which|who|when|is|are|does|do)\b/i;
// A question that also says "then fix it" asks for a change.
const THEN_DO = /\b(?:and|then)\s+(?:please\s+)?(?:fix|change|repair|update|replace|remove|add|implement|correct)\s+(?:it|them|this|that|those|these|the|what|any|all|every)\b/i;
function asksForChange(text) {
  const t = String(text || '').trim();
  if (!DO.test(t) || ONLY_ASKS.test(t)) return false;
  return !QUESTION.test(t) || THEN_DO.test(t);
}
// Looking up many things one by one (a field test: 45 searches, REGISTRY["jogger"], then
// REGISTRY["cyclist"], ... until the steps ran out). `asked`: the queries since the last change.
// Returns what those before have in common with this one when there were too many, else ''.
const ONE_BY_ONE = 6;
function oneByOne(asked, query) {
  const q = String(query || '').trim();
  const start = q.slice(0, 8);
  if (q.length < 10 || !/[\p{L}\p{N}]{3}/u.test(start)) return '';
  const alike = asked.filter((x) => x !== q && x.startsWith(start));
  if (new Set(alike).size < ONE_BY_ONE) return '';
  let n = q.length;
  for (const x of alike) while (!x.startsWith(q.slice(0, n))) n--;
  const common = q.slice(0, n);
  // "function " or "document." is no family of names.
  return /(?:^|\s|\.)$/.test(common) || /^(?:function|const|class|import|export|return|async|private|public|static|window|document|addEventListener)\W*$/i.test(common) ? '' : common;
}
const oneByOneRefusal = (common, next) => `Not run: you are looking up one thing after another that begin with \`${common}\`, a step for each. Search once for \`${common}\` to see all of them, or read the file they are in. If you know the names already, you do not need to look them up at all.${next || ''}`;

// For a task that may ask for no change at all: said once, nothing is refused.
const lookupHint = `\n[QWS: since your notes you have looked up about ${Math.round(LOOKUP_ROOM / 3500)}K tokens. If that is enough, answer the user or make the first change now.]`;
const lookupRefusal = (next) => `Not run: since your notes you have looked up about ${Math.round(LOOKUP_ROOM / 3500)}K tokens and changed nothing. That is enough to begin. Your next call must change a file: make the first change under NEXT in your notes with edit_file or write_file, even if a detail is open; test_app will show what is wrong. After each change you can look up again.${next}`;
// Whether lines from..to lie within what the notes were made from: [[from, to], ...].
function covers(ranges, from, to) {
  let at = from;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) if (a <= at && b >= at) at = b + 1;
  return at > to;
}
// Reading a whole file again that the notes cover: this many lines or fewer are fine.
const NOTED_LINES = 130;
const notedRefusal = ({ path, lines }, text) => `Not run: your notes cover ${path} (${lines} lines), and it has not changed since. Read at most ${NOTED_LINES} lines at a time, or use search_code.${(() => { const o = outline(String(text || '').split(/\r?\n/), 1); return o ? ` It has (name and line): ${o}.` : ''; })()}`;

const ToolBudgetExports = { ONE_BY_ONE, oneByOne, oneByOneRefusal, NOTES_FROM, filesGoing, filesInView, notesRequest, notesMessage, NOTED_LINES, notedRefusal, LOOKUP_ROOM, lookupRefusal, lookupHint, asksForChange, covers, PRUNE_MIN, worthIt, budgetFor, headTail, savedNote, PRUNE_AT, PRUNE_TAIL, PRUNE_STEP, shouldPrune, KEEP_RESULT, callLabel, summarizeResult, shrinkCallArgs, pruneHistory };
if (typeof module !== 'undefined' && module.exports) module.exports = ToolBudgetExports;
if (typeof window !== 'undefined') window.ToolBudget = ToolBudgetExports;
})();
