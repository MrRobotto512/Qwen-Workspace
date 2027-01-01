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

// A pattern that finds the lines which bring a file in. Null for names that say nothing.
function importPattern(path) {
  const parts = String(path).split('/');
  const stem = parts.pop().replace(/\.[^.]+$/, '');
  if (PY.test(path)) {
    const name = stem === '__init__' ? parts.pop() : stem;
    return name && name.length > 1 ? `^\\s*(from\\s+[\\w.]*\\b${esc(name)}\\b[\\w.]*\\s+import|from\\s+[\\w.]+\\s+import\\s+.*\\b${esc(name)}\\b|import\\s+.*\\b${esc(name)}\\b)` : null;
  }
  const name = stem === 'index' && parts.length ? parts.pop() : stem;
  return `(from|import|require|src=|href=|importScripts|Worker)[^\\n]*['"/]${esc(name)}(\\.[a-z]+)?(\\?[^'"]*)?['"]`;
}
// "Used by src/a.js:3, src/b.js:12 (+2 more)", one line per file; '' when nobody does.
function usedBy(path, hits) {
  const files = new Map();
  for (const h of hits || []) if (h.path !== path && isCode(h.path) && !files.has(h.path)) files.set(h.path, h.line);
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
const nameOf = (p) => p.replace(/[=:].*$/s, '').trim();

// Functions an edit removed, or whose callers may no longer fit: parameters renamed, reordered
// or dropped, or a new one without a default. An added optional one at the end is harmless.
function changedFunctions(path, before, after) {
  if (!isCode(path) || before == null || after == null) return [];
  const [was, now] = [functionsOf(path, before), functionsOf(path, after)];
  const out = [];
  for (const [name, sig] of was) {
    if (name.length < 3) continue;
    if (!now.has(name)) {
      if (!new RegExp(`(?:function\\s*\\*?\\s*|(?:const|let|var|def|class)\\s+)${esc(name)}(?![\\w$])`).test(after)) out.push({ name, gone: true });
      continue;
    }
    const [a, b] = [params(sig), params(now.get(name))];
    const same = a.every((p, i) => b[i] !== undefined && nameOf(b[i]) === nameOf(p));
    if (!same || b.slice(a.length).some((p) => !/[=?]|^\.\.\.|^\*/.test(p))) out.push({ name, from: `${name}(${a.join(', ')})`, to: `${name}(${b.join(', ')})` });
  }
  return out.slice(0, 5);
}
const callPattern = (names) => `(^|[^\\w$])(${names.map(esc).join('|')})(?![\\w$])`;
const DEF_LINE = (name) => new RegExp(`(?:function\\s*\\*?\\s*|(?:const|let|var|def)\\s+)${esc(name)}(?![\\w$])`);

// The calls inside the edited file itself, as search hits.
function ownCalls(path, after, names) {
  const re = new RegExp(callPattern(names));
  const hits = [];
  String(after).split('\n').forEach((text, i) => { if (re.test(text)) hits.push({ path, line: i + 1, text: text.trim().slice(0, 200) }); });
  return hits;
}
// What to add to the edit's result; '' when nothing that changed is used anywhere.
function callersText(changed, hits) {
  const lines = [];
  for (const f of changed) {
    const re = new RegExp(f.gone ? callPattern([f.name]) : `(^|[^\\w$])${esc(f.name)}\\s*\\(`);
    const at = hits.filter((h) => isCode(h.path) && re.test(h.text) && !DEF_LINE(f.name).test(h.text) && !/^\s*(?:\/\/|#|\*)/.test(h.text));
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
