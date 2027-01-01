'use strict';

// Who depends on this (v0.77; the idea is ECC's GateGuard, github.com/affaan-m/ecc, MIT, which
// makes the model look it up before an edit). QWS looks itself, so it costs the model no step:
//  - the first read of a code file says which files use it;
//  - an edit that removes a function, or changes its parameters, says where it is still called,
//    in the same file too (a one-file game has all its callers there).
// By name and pattern, not by parsing: it says "called at", never that something is broken.
// Pure: no DOM, no files.

(() => {
const CODE = /\.(?:m?jsx?|cjs|tsx?|html?|py|pyw)$/i;
const PY = /\.pyw?$/i;
const isCode = (p) => CODE.test(String(p));
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A pattern that finds the lines which may bring a file in; usedBy() decides. Null for a page
// (it is opened, not used) and for names that say nothing.
const stemOf = (path) => {
  const parts = String(path).split('/');
  const stem = parts.pop().replace(/\.[^.]+$/, '');
  return (stem === 'index' || stem === '__init__') && parts.length ? parts.pop() : stem;
};
function importPattern(path) {
  if (/\.html?$/i.test(path)) return null;
  const name = stemOf(path);
  if (name.length < 2) return null;
  return PY.test(path)
    ? `^\\s*(from\\s+[\\w.]*\\b${esc(name)}\\b[\\w.]*\\s+import|from\\s+[\\w.]+\\s+import\\s+.*\\b${esc(name)}\\b|import\\s+.*\\b${esc(name)}\\b)`
    : `(from|import|require|src=|importScripts|Worker)[^\\n]*['"/]${esc(name)}(/index)?(\\.[cm]?[jt]sx?)?(\\?[^'"]*)?['"]`;
}
// Does this line really mean `path`? A project can have several utils.js.
function brings(path, h) {
  const bare = (p) => p.replace(/\.[cm]?[jt]sx?$|\.pyw?$/i, '').replace(/\/(?:index|__init__)$/, '');
  const target = bare(path);
  if (PY.test(path)) {
    const m = /^\s*(?:from\s+([\w.]+)\s+import\s+(.*)|import\s+(.*))/.exec(h.text);
    if (!m) return false;
    const names = m[1] ? [m[1], ...m[2].split(',').map((x) => `${m[1].replace(/\.$/, '')}.${x.trim().split(/\s/)[0]}`)] : m[3].split(',').map((x) => x.trim().split(/\s/)[0]);
    return names.some((n) => { const q = n.replace(/^\.+/, '').replace(/\./g, '/'); return q && (target === q || target.endsWith(`/${q}`)); });
  }
  const dir = h.path.split('/').slice(0, -1);
  return [...h.text.matchAll(/['"]([^'"]+)['"]/g)].some(([, spec]) => {
    const page = /\.html?$/i.test(h.path);
    const clean = spec.replace(/[?#].*$/, '');
    if (!/^\.{0,2}\//.test(clean) && !page && !/Worker|importScripts/.test(h.text)) return false; // a package
    const at = clean.startsWith('/') ? [] : [...dir];
    for (const part of clean.split('/')) {
      if (part === '..') at.pop();
      else if (part && part !== '.') at.push(part);
    }
    return bare(at.join('/')) === target;
  });
}
// "Used by src/a.js:3, src/b.js:12 (+2 more)", one line per file; '' when nobody does.
function usedBy(path, hits) {
  const files = new Map();
  for (const h of hits || []) if (h.path !== path && isCode(h.path) && !files.has(h.path) && brings(path, h)) files.set(h.path, h.line);
  if (!files.size) return '';
  const list = [...files].slice(0, 5).map(([p, l]) => `${p}:${l}`).join(', ');
  return `\n[${path} is used by ${list}${files.size > 5 ? ` (+${files.size - 5} more)` : ''}. Keep what they call working, or change them too.]`;
}

// name -> its parameters, for the functions a file defines at any level.
const DEFS = {
  js: [/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*=>/g, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\s*\(([^()]*)\)/g],
  py: [/^[ \t]*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gm]
};
function functionsOf(path, text) {
  const out = new Map();
  const twice = new Set();
  for (const re of PY.test(path) ? DEFS.py : DEFS.js) {
    for (const m of String(text || '').matchAll(re)) {
      if (out.has(m[1])) twice.add(m[1]); // the same name in two places: which one a call means is unknown
      out.set(m[1], m[2].replace(/\s+/g, ' ').trim());
    }
  }
  for (const n of twice) out.delete(n);
  return out;
}
const params = (s) => {
  let depth = 0;
  const out = [''];
  for (const ch of s) {
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    if (ch === ',' && !depth) out.push('');
    else out[out.length - 1] += ch;
  }
  return out.map((x) => x.trim()).filter((x) => x && x !== 'self' && x !== 'cls' && x !== '*' && x !== '/');
};
const nameOf = (p) => p.replace(/[=:].*$/s, '').replace(/\?\s*$/, '').replace(/^(?:\.\.\.|\*+)/, '').trim();
const optional = (p) => /=|\?\s*(?::|$)|^\.\.\.|^\*/.test(p);

// Can a call that fitted `a` no longer fit `b`? By position in JavaScript, where another name
// changes nothing; by name too in Python (keyword arguments).
function callsMayBreak(a, b, python) {
  if (b.length < a.length || b.slice(a.length).some((p) => !optional(p))) return true;
  if (python) return a.some((p, i) => nameOf(b[i]) !== nameOf(p));
  const now = b.map(nameOf);
  return a.some((p, i) => p.startsWith('{') !== b[i].startsWith('{') || (!p.startsWith('{') && now[i] !== nameOf(p) && now.includes(nameOf(p))));
}

// Functions an edit removed, or whose callers may no longer fit.
function changedFunctions(path, before, after) {
  if (!isCode(path) || before == null || after == null) return [];
  const [was, now] = [functionsOf(path, before), functionsOf(path, after)];
  const out = [];
  for (const [name, sig] of was) {
    if (name.length < 3) continue;
    const method = PY.test(path) && /^(?:self|cls)\b/.test(sig);
    if (!now.has(name)) {
      // Still there in another form: defined twice, imported, assigned, or a method now.
      const n = esc(name);
      const kept = new RegExp(`(?:function\\s*\\*?\\s*|(?:const|let|var|def|class)\\s+)${n}(?![\\w$])|(?:^|[^\\w$=!<>])${n}\\s*=(?!=)|\\bimport\\b[^\\n;]*\\b${n}\\b|\\{[^{}\\n]*\\b${n}\\b[^{}\\n]*\\}\\s*=|^\\s*(?:async\\s+|static\\s+)*${n}\\s*\\([^)]*\\)\\s*\\{`, 'm');
      if (!kept.test(after)) out.push({ name, gone: true, method });
      continue;
    }
    const [a, b] = [params(sig), params(now.get(name))];
    if (callsMayBreak(a, b, PY.test(path))) out.push({ name, method, from: `${name}(${a.join(', ')})`, to: `${name}(${b.join(', ')})` });
  }
  return out.slice(0, 5);
}
const callPattern = (names) => `(^|[^\\w$])(${names.map(esc).join('|')})(?![\\w$])`;
const defLine = (name) => new RegExp(`(?:function\\s*\\*?\\s*|(?:const|let|var|def)\\s+)${esc(name)}(?![\\w$])`);

// The lines of the edited file itself that name one of them, as search hits.
function ownCalls(path, after, names) {
  const re = new RegExp(callPattern(names));
  const hits = [];
  String(after).split('\n').forEach((text, i) => {
    const m = re.exec(text);
    if (m) hits.push({ path, line: i + 1, text: text.length > 400 ? text.slice(Math.max(0, m.index - 100), m.index + 300) : text.trim() });
  });
  return hits;
}
// What to add to the edit's result; '' when nothing that changed is used anywhere. A use is a
// call, or the bare name handed on; an id, a text or another object's method is none.
function callersText(path, changed, hits) {
  const lines = [];
  const stem = esc(stemOf(path));
  for (const f of changed) {
    const n = esc(f.name);
    const def = defLine(f.name);
    const others = new Set(hits.filter((h) => h.path !== path && def.test(h.text)).map((h) => h.path)); // has one of its own
    const own = f.method ? `\\.${n}\\s*\\(` : `(?:^|[^\\w$.]|\\b(?:${stem}|window|globalThis|this|self)\\.)${n}\\s*\\(`;
    const use = new RegExp(f.method ? own : `${own}|(?:^|[=(,:?&|]|=>|\\breturn)\\s*${n}\\s*(?=[,;)}\\]]|$)`);
    const at = hits.filter((h) => {
      if (!isCode(h.path) || others.has(h.path) || def.test(h.text) || /^\s*(?:\/\/|#|\*|import\b|from\b)/.test(h.text)) return false;
      const handler = /\bon\w+\s*=\s*(["'])(.*?)\1/.exec(h.text); // onclick="start()" is a call in a text
      return use.test(h.text.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')) || (!!handler && use.test(handler[2]));
    });
    if (!at.length) continue;
    const where = at.slice(0, 6).map((h) => `${h.path}:${h.line}`).join(', ') + (at.length > 6 ? ` (+${at.length - 6} more)` : '');
    lines.push(f.gone ? `- ${f.name} is no longer defined here, but is used at ${where}` : `- ${f.from} is now ${f.to}; called at ${where}`);
  }
  return lines.length ? `\n[This edit changed what other code calls. Check these places and adjust them if needed:\n${lines.join('\n')}]` : '';
}

const ImpactExports = { isCode, importPattern, usedBy, functionsOf, changedFunctions, callPattern, ownCalls, callersText };
if (typeof module !== 'undefined' && module.exports) module.exports = ImpactExports;
if (typeof window !== 'undefined') window.Impact = ImpactExports;
})();
