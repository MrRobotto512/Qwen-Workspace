'use strict';

// The same lines read again and again (v0.78). A field report: merging modules into one page,
// Qwen read lines 63-175, 175-262 and 262-453 of it six times over with PowerShell. The bounds
// differed a little each time, so no guard saw a repeat; the file did not fit beside the rest of
// the conversation, old results were shortened, and it read them once more. Here every read of a
// file, by read_file or a command that only reads, is counted per line. A file that changed
// starts anew; a change to another file takes one off, since work went on in between. Pure: no DOM.

(() => {
const REFUSE = 5; // the fifth is not run: being told did not help (43 reads in a field report)
const EDGE = 8; // lines at either end of a long range, which may belong to the one beside it
const WARN = 3; // the third read of the same lines with nothing changed in between
const PATH = /^(?:[A-Za-z]:[\\/]+|\/)?[\w .@+()-]+(?:[\\/][\w .@+()-]+)*\.\w{1,8}$/;

// What a command reads: { path, start, end } (1-based, end null for the rest), or null.
function commandRead(command) {
  const t = String(command || '');
  // A search or a count does not show the lines, and where a tail begins is not known here.
  if (/\b(?:findstr|Select-String|sls|grep|Measure-Object|Where-Object|ForEach-Object)\b|\|\s*[?%]|\.(?:Count|Length|Substring|IndexOf|Split|Contains)\b(?![^]*ReadAll[^]*\bfor\b)(?!;)|-(?:Tail|Last)\b/i.test(t) && !/\bfor\s*\(/.test(t)) return null;
  const named = /ReadAll(?:Text|Lines)\(\s*['"]([^'"]+)['"]/i.exec(t)
    || /\b(?:Get-Content|gc|cat|type|more)\s+(?:-(?:Path|LiteralPath|Raw)\s+)*\\?["']?([^\s"'|;)\\]+(?:[\\/][^\s"'|;)]+)*)/i.exec(t)
    || /\bsed\s+-n\s+["']?\d+,\d+p["']?\s+["']?([^\s"'|;]+)/i.exec(t);
  const path = named?.[1].replace(/\\+/g, '/').replace(/^\.\//, '');
  // Cut by something else than Select-Object -Skip/-First: which lines show is not known here.
  const pipes = t.replace(/'[^']*'/g, "''").split('|').slice(1);
  if (pipes.some((x) => !/^\s*(?:Select-Object|select)\b/i.test(x) || /-(?:Index|Last|Unique|Property|Expand\w*)\b/i.test(x))) return null;
  if (!path || !PATH.test(path)) return null;
  const loop = /\$\w+\s*=\s*(\d+)\s*;\s*\$\w+\s*-l([te])\s*(\d+)/i.exec(t);
  if (loop) return { path, start: Number(loop[1]) + 1, end: Number(loop[3]) + (loop[2].toLowerCase() === 'e' ? 1 : 0) };
  const range = /\[\s*(\d+)\s*\.\.\s*(\d+)\s*\]/.exec(t);
  if (range) return { path, start: Number(range[1]) + 1, end: Number(range[2]) + 1 };
  const sed = /\bsed\s+-n\s+["']?(\d+),(\d+)p/.exec(t);
  if (sed) return { path, start: Number(sed[1]), end: Number(sed[2]) };
  const skip = Number(/-Skip\s+(\d+)/i.exec(t)?.[1]) || 0;
  const first = Number(/-(?:First|TotalCount|Head)\s+(\d+)/i.exec(t)?.[1]) || 0;
  return { path, start: skip + 1, end: first ? skip + first : null };
}

// The same through a small program: node -e "...readFileSync('a.js')...for(let i=0;i<126;i++)console.log(L[i])"
// (a field test: two dozen of them, all modules three times over). Only for counting, never for approvals.
const NODE = /^\s*node\s+(?:-e|--eval|-p)\s/i;
const WRITES = /write|append|unlink|\brm\b|rmSync|rename|copyFile|mkdir|child_process|exec|spawn|fetch|http|\beval\b|&&|\|\||[^=]>\s*[\w"']+\.\w+\s*$/i;
const scriptLooks = (command) => NODE.test(command) && /readFileSync|readdirSync/.test(command) && /console\.log|\s-p\s/.test(command) && !WRITES.test(command.replace(/=>/g, ''));
function scriptRead(command) {
  const t = String(command || '');
  if (!scriptLooks(t) || /readdirSync|indexOf|includes|match|\.test\(|filter|search/.test(t)) return null;
  const files = [...new Set([...t.matchAll(/readFileSync\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1].replace(/\\+/g, '/').replace(/^\.\//, '')))];
  if (files.length !== 1 || !PATH.test(files[0])) return null;
  const loop = /\b(?:let|var)\s+(\w+)\s*=\s*(\d+)\s*;\s*\1\s*<(=?)\s*(\d+)/.exec(t);
  if (loop) return { path: files[0], start: Number(loop[2]) + 1, end: Number(loop[4]) + (loop[3] ? 1 : 0) };
  const cut = /split\([^)]*\)\s*\.slice\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/.exec(t);
  if (cut) return { path: files[0], start: Number(cut[1]) + 1, end: cut[2] ? Number(cut[2]) : null };
  return /\.(?:slice|substring|substr|length)\b/.test(t) ? null : { path: files[0], start: 1, end: null };
}

// Count one read. `watch`: an object kept for the task, { files: {} }. `print`: a fingerprint of
// the file now. Returns how often the least-read of these lines has been read since a change.
function note(watch, { path, start, end, lines, print }) {
  let f = watch.files[path];
  if (!f || f.print !== print) f = watch.files[path] = { print, seen: [] };
  const from = Math.max(1, start || 1);
  const to = Math.min(lines, end || lines);
  const edge = to - from >= 5 * EDGE ? EDGE : 0;
  let least = Infinity;
  for (let n = from; n <= to; n++) {
    f.seen[n] = (f.seen[n] || 0) + 1;
    if (n >= from + edge && n <= to - edge) least = Math.min(least, f.seen[n]);
  }
  return Number.isFinite(least) ? least : 0;
}
// The model may need the text again: old results were shortened (every file), an edit missed or a
// write was refused for want of a read (that one). `most`: the count that is left at the most.
function ease(watch, path, most = WARN - 1) {
  for (const [p, f] of Object.entries(watch.files)) if (!path || p === path) f.seen = f.seen.map((n) => Math.min(n, most));
}
// How often they would have been read after one more, without counting it.
const next = (watch, read) => {
  const f = watch.files[read.path];
  return note({ files: { [read.path]: f ? { print: f.print, seen: f.seen.slice() } : undefined } }, read);
};
// Another file was changed: not the circle this is about, unless it goes on all the same.
function worked(watch, changedPath) {
  for (const [path, f] of Object.entries(watch.files)) if (path !== changedPath) f.seen = f.seen.map((n) => Math.max(0, n - 1));
}

// What the model is told. `tokens`: about how much the whole file takes; `window`: the model's.
function notice({ path, start, end, lines, times, tokens, window }) {
  const part = (start || 1) > 1 || (end && end < lines) ? `lines ${start || 1}-${Math.min(end || lines, lines)} of ${path}` : path;
  const big = window > 0 && tokens > window * 0.2;
  return `\n[QWS: this is read number ${times} of ${part} and it has not changed.${big ? ` The whole file is about ${Math.round(tokens / 1000)}K tokens of your ${Math.round(window / 1000)}K window, so you cannot keep all of it in view, and reading it all again will not change that.` : ''} Act on one place now: pick the next single change, make it with edit_file using text from this result, then go on to the next one.${big ? ' To put several files together, write a small script that does it (read the parts, insert them at a marker line, write the file) and run that instead of copying them yourself.' : ''}]`;
}

function refusal({ path, start, end, lines, times }) {
  return `Not run: you have read lines ${start || 1}-${Math.min(end || lines, lines)} of ${path} ${times - 1} times and the file has not changed. Reading is closed for these lines until you change a file. Your next call must change something: edit_file with text from the result you already have, write_file, or a script run with run_command. If a script failed, fix the script from its error message. If you do not know how to go on, say what is unclear in plain text.`;
}

// Results that hold no text of the file.
const STUB = /^(?:Not run: (?:you have r(?:ead|un)|this command has failed)|You already ran this exact call|Cancelled|Error|\[Earlier result of|\[Same as a later result)/;

// Take earlier copies of the same read out of a conversation: a row of identical turns is the
// strongest hint to make one more. Only turns that did nothing but read `path`; the last copy of
// each call stays, and with it its result. Returns the new messages, or null when none go.
function collapse(messages, readPathOf) {
  const sig = (m) => (m.role === 'assistant' && m.tool_calls?.length && !String(m.content || '').trim() && m.tool_calls.every((tc) => readPathOf(tc)) ? m.tool_calls.map((tc) => `${tc.function.name} ${tc.function.arguments}`).join('\n') : null);
  const last = new Map();
  const ran = new Map(); // tool_call_id -> its result was a real one
  for (const m of messages) if (m.role === 'tool') ran.set(m.tool_call_id, !STUB.test(String(m.content || '')));
  const real = (m) => m.tool_calls.every((tc) => ran.get(tc.id) !== false);
  messages.forEach((m, i) => { const k = sig(m); if (k && (real(m) || !last.has(k))) last.set(k, i); });
  const gone = new Set();
  messages.forEach((m, i) => { const k = sig(m); if (k && last.get(k) !== i) for (const tc of m.tool_calls) gone.add(tc.id); });
  if (!gone.size) return null;
  return messages.filter((m) => !(m.role === 'tool' && gone.has(m.tool_call_id)) && !(m.role === 'assistant' && m.tool_calls?.length && m.tool_calls.every((tc) => gone.has(tc.id))));
}
const unstickText = (path) => `You were reading ${path} in circles, so the repeated reads were taken out of this conversation. What you read is still above, once. Decide now what the next change is, make it with one tool call, and check it afterwards by running it, not by reading the file again.`;

const RereadsExports = { scriptLooks, scriptRead, ease, REFUSE, next, refusal, collapse, unstickText, WARN, commandRead, note, worked, notice };
if (typeof module !== 'undefined' && module.exports) module.exports = RereadsExports;
if (typeof window !== 'undefined') window.Rereads = RereadsExports;
})();
