'use strict';

// A script that looks for an exact text which the file has only almost (v0.81). A field report:
// merge.js looks for "// MODULES:BEGIN"; the model had written "// ======== MODULES:BEGIN",
// printed that line some twenty times and never saw that the "//" does not stand right before
// the word. Comparing the two is a program's work. Pure: no DOM.

(() => {
const SCRIPT = /\b(?:node|python3?|py|deno\s+run|bun)\s+(?!-)["']?([\w./\\-]+\.(?:js|cjs|mjs|py))\b/gi;
const SEARCH = /\.(?:indexOf|lastIndexOf|includes|split|search|find|index|startsWith)\(\s*(?:'([^'\\\n]{6,120})'|"([^"\\\n]{6,120})"|`([^`\\$\n]{6,120})`)/g;
const FILE = /['"`]([\w./\\ -]+\.\w{1,8})['"`]/g;

const scripts = (command) => [...new Set([...String(command || '').matchAll(SCRIPT)].map((m) => m[1].replace(/\\/g, '/').replace(/^\.\//, '')))].slice(0, 3);
// Did the command say that it did not find something?
const missed = (code, output) => code !== 0 || /(?:^|[\s:=,[(])(?:-1|false)\b|\bnot found\b|\bno match/im.test(String(output || ''));

// The texts a piece of code looks for, and the files it names.
function wants(code) {
  const text = String(code || '').replace(/\\"/g, '"'); // a program inside a quoted command
  return {
    texts: [...new Set([...text.matchAll(SEARCH)].map((m) => m[1] ?? m[2] ?? m[3]))].slice(0, 20),
    files: [...new Set([...text.matchAll(FILE)].map((m) => m[1].replace(/\\/g, '/').replace(/^\.\//, '')))].slice(0, 6)
  };
}

// `files`: [{ path, text }]. Each text that is in none of them, with the line that comes close.
function near(texts, files) {
  const out = [];
  for (const want of texts) {
    if (files.some((f) => f.text.includes(want))) continue;
    const core = want.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (core.length < 5) continue;
    for (const f of files) {
      const hits = f.text.split(/\r?\n/).map((line, i) => ({ line, n: i + 1 })).filter((x) => x.line.toLowerCase().includes(core.toLowerCase()));
      if (!hits.length || hits.length > 3) continue;
      const { line, n } = hits[0];
      const at = line.toLowerCase().indexOf(core.toLowerCase());
      const before = want.slice(0, want.indexOf(core));
      const why = line.slice(at, at + core.length) !== core ? 'upper and lower case differ'
        : before && !line.slice(0, at).endsWith(before) ? `right before "${core}" it needs "${before}", and the line has "${line.slice(Math.max(0, at - Math.max(4, before.length)), at)}" there`
          : `what follows "${core}" differs`;
      out.push({ want, path: f.path, n, line: line.trim().slice(0, 160), why });
      break;
    }
  }
  return out.slice(0, 4);
}

function hint(list, who) {
  if (!list.length) return '';
  return `[QWS compared the texts: ${list.map((x) => `${who || 'the command'} looks for exactly \`${x.want}\`, which is not in ${x.path}. Line ${x.n} comes close: \`${x.line}\`, but ${x.why}.`).join(' ')} Change ${list.length > 1 ? 'those lines' : 'that line'} with edit_file so that the exact text is there, or look for the text the file has.]`;
}

const LookForExports = { scripts, missed, wants, near, hint };
if (typeof module !== 'undefined' && module.exports) module.exports = LookForExports;
if (typeof window !== 'undefined') window.LookFor = LookForExports;
})();
