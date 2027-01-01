'use strict';

// The same lines read again and again (v0.78). A field report: merging modules into one page,
// Qwen read lines 63-175, 175-262 and 262-453 of it six times over with PowerShell. The bounds
// differed a little each time, so no guard saw a repeat; the file did not fit beside the rest of
// the conversation, old results were shortened, and it read them once more. Here every read of a
// file, by read_file or a command that only reads, is counted per line. A file that changed
// starts anew; a change to another file takes one off, since work went on in between. Pure: no DOM.

(() => {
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

const RereadsExports = { WARN, commandRead, note, worked, notice };
if (typeof module !== 'undefined' && module.exports) module.exports = RereadsExports;
if (typeof window !== 'undefined') window.Rereads = RereadsExports;
})();
