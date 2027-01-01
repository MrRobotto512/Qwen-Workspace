'use strict';

// The same lines read again and again (v0.78). A field report: merging modules into one page,
// Qwen read lines 63-175, 175-262 and 262-453 of it six times over with PowerShell. The bounds
// differed a little each time, so no guard saw a repeat; the file did not fit beside the rest of
// the conversation, old results were shortened, and it read them once more. Here every read of a
// file, by read_file or a command that only reads, is counted per block of lines. Any write
// starts the count anew, and so does a file that changed in another way. Pure: no DOM.

(() => {
const BLOCK = 20; // lines
const WARN = 3; // the third read of the same lines with nothing changed in between
const PATH = /^[\w .@+()-]+(?:[\\/][\w .@+()-]+)*\.\w{1,8}$/;

// What a command reads: { path, start, end } (1-based, end null for the rest), or null.
function commandRead(command) {
  const t = String(command || '');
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
  if (!f || f.print !== print) f = watch.files[path] = { print, blocks: {} };
  const from = Math.floor((Math.max(1, start || 1) - 1) / BLOCK);
  const to = Math.floor((Math.min(lines, end || lines) - 1) / BLOCK);
  let least = Infinity;
  for (let b = from; b <= to; b++) {
    f.blocks[b] = (f.blocks[b] || 0) + 1;
    // The first and last block may belong to the neighbouring range: judged by the inner ones.
    if (to - from < 2 || (b > from && b < to)) least = Math.min(least, f.blocks[b]);
  }
  return Number.isFinite(least) ? least : 0;
}
const clear = (watch) => { watch.files = {}; };

// What the model is told. `tokens`: about how much the whole file takes; `window`: the model's.
function notice({ path, start, end, lines, times, tokens, window }) {
  const part = (start || 1) > 1 || (end && end < lines) ? `lines ${start || 1}-${Math.min(end || lines, lines)} of ${path}` : path;
  const big = window > 0 && tokens > window * 0.2;
  return `\n[QWS: this is read number ${times} of ${part} with nothing changed in between.${big ? ` The whole file is about ${Math.round(tokens / 1000)}K tokens of your ${Math.round(window / 1000)}K window, so you cannot keep all of it in view, and reading it all again will not change that.` : ''} Act on one place now: pick the next single change, make it with edit_file using text from this result, then go on to the next one.${big ? ' To put several files together, write a small script that does it (read the parts, insert them at a marker line, write the file) and run that instead of copying them yourself.' : ''}]`;
}

const RereadsExports = { BLOCK, WARN, commandRead, note, clear, notice };
if (typeof module !== 'undefined' && module.exports) module.exports = RereadsExports;
if (typeof window !== 'undefined') window.Rereads = RereadsExports;
})();
