'use strict';

// The files of the open project for another PC of the user's (v0.91): to look at, never to change.
// Only what lies in the project folder, also behind links; without the secrets QWS knows, and
// without the files that are secrets themselves. Each answer says of which project it is, and a
// request for another one than is open now gets nothing.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const MAX_TEXT = 2 * 1024 * 1024;
const MAX_LIST = 2000;
const MAX_WALK = 8000;
const PICTURE = /\.(?:png|jpe?g)$/i;
// Files whose whole point is a secret.
const SECRET = /^(?:\.env(?:rc|\..+)?|\.htpasswd|secrets?\.(?:json|ya?ml|toml|txt)|\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|credentials(?:\.(?:json|toml|ya?ml))?|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:pem|key|p12|pfx|jks|keystore|ppk|kdbx))$/i;
const PLAIN = /^\.env\.(?:example|sample|template|dist)$/i; // these have none
const isSecret = (name) => SECRET.test(name) && !PLAIN.test(name);
const idOf = (root) => crypto.createHash('sha256').update(`project:${root}`).digest('hex').slice(0, 16);

// deps: root(): the open project or ''; ignored: folder names that are left out; safe(text): without known
// secrets; picture(buffer): a JPEG of it, or null.
function createFiles({ root, ignored = new Set(), safe = (t) => t, picture = () => null, platform = process.platform }) {
  const bad = (error, more = {}) => ({ error, ...more });
  // The real place of `rel`, or null when it is not in the project.
  async function within(base, rel) {
    const r = String(rel ?? '');
    if (r.includes('\0') || r.length > 1000 || path.isAbsolute(r) || /^[a-z]:/i.test(r)) return null;
    if (platform === 'win32' && r.includes(':')) return null; // "a.txt::$DATA" is another name of a.txt
    const real = await fsp.realpath(path.resolve(base, r || '.')).catch(() => null);
    const home = await fsp.realpath(base).catch(() => null);
    if (!real || !home) return null;
    const at = path.relative(home, real);
    if (at === '..' || at.startsWith(`..${path.sep}`) || path.isAbsolute(at)) return null;
    // Not through a folder that is never shown (.git holds addresses with tokens in them).
    if (at.split(path.sep).some((p) => p.toLowerCase() === '.git')) return null;
    return { real, at: at.split(path.sep).join('/') };
  }
  async function list(base, rel) {
    const w = await within(base, rel);
    if (!w) return bad('This folder is not in the project.');
    const all = await fsp.readdir(w.real, { withFileTypes: true }).catch(() => null);
    if (!all) return bad('This folder can\'t be read.');
    const entries = all.filter((e) => (e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules') || e.isFile())
      .map((e) => ({ name: e.name, dir: e.isDirectory() })).sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    return { path: w.at, entries: entries.slice(0, MAX_LIST), more: Math.max(0, entries.length - MAX_LIST) };
  }
  async function read(base, rel, rev) {
    const w = await within(base, rel);
    const st = w && await fsp.stat(w.real).catch(() => null);
    if (!st) return bad('This file is not there any more.', { gone: true });
    if (!st.isFile()) return bad('That is not a file.');
    const now = `${Math.round(st.mtimeMs)}-${st.size}`, name = path.basename(w.real);
    if (isSecret(name) || isSecret(path.basename(String(rel)))) return bad('This file holds secrets, so it is not shown on other PCs.');
    if (rev && rev === now) return { same: true, rev: now };
    if (PICTURE.test(name) && st.size < 30 * 1024 * 1024) { const p = picture(await fsp.readFile(w.real)); return p ? { path: w.at, picture: p.toString('base64'), rev: now } : bad('This picture can\'t be shown.', { rev: now }); }
    if (st.size > MAX_TEXT) return bad(`This file is too large to show (${(st.size / 1e6).toFixed(1)} MB).`);
    const buf = await fsp.readFile(w.real);
    if (buf.subarray(0, 8000).includes(0)) return bad('This is not a text file.');
    const raw = buf.toString('utf8'), text = safe(raw);
    return { path: w.at, text, rev: now, hidden: text !== raw };
  }
  // By name: files whose path has every word of `q`, the best first.
  async function find(base, q) {
    const words = String(q ?? '').toLowerCase().split(/[\s\\/]+/).filter(Boolean).slice(0, 6);
    if (!words.length) return { files: [] };
    const out = [], stack = [''];
    let seen = 0;
    while (stack.length && seen < MAX_WALK) {
      const dir = stack.pop();
      const l = await fsp.readdir(path.join(base, dir), { withFileTypes: true }).catch(() => []);
      for (const e of l) {
        if (++seen > MAX_WALK) break;
        const p = dir ? `${dir}/${e.name}` : e.name; // (links are neither: they are not followed)
        if (e.isDirectory()) { if (!ignored.has(e.name) && e.name !== '.git') stack.push(p); } else if (e.isFile()) { const low = p.toLowerCase(); if (words.every((x) => low.includes(x))) out.push(p); }
      }
    }
    const score = (p) => { const name = p.split('/').pop().toLowerCase(); return (name === words.at(-1) ? 0 : name.startsWith(words.at(-1)) ? 1 : name.includes(words.at(-1)) ? 2 : 3) * 1000 + p.length; };
    return { files: out.sort((a, b) => score(a) - score(b)).slice(0, 60), more: seen >= MAX_WALK };
  }
  // `ask(op, path, rev, root)`: what Qwen changed in the chat on screen; the window knows that.
  async function act(m, ask) {
    const base = root();
    if (!base) return bad('No project is open there.', { in: '' });
    const id = idOf(base);
    if (m.in && m.in !== id) return bad('Another project is open there now.', { in: id, moved: true });
    let r;
    if (m.op === 'list') r = await list(base, m.path);
    else if (m.op === 'read') r = await read(base, m.path, m.rev);
    else if (m.op === 'find') r = await find(base, m.q);
    else if (m.op === 'changes') r = await ask('changes', '', '', base);
    else if (m.op === 'diff') {
      const p = String(m.path || '');
      r = isSecret(p.split(/[\\/]/).pop()) ? bad('This file holds secrets, so it is not shown on other PCs.') : await ask('diff', p, String(m.rev || ''), base);
      if (!r.error && !r.same && [r.before, r.after].some((t) => String(t ?? '').length > MAX_TEXT)) r = bad('This change is too large to show.');
      if (!r.error && !r.same) { const cut = (t) => (t == null ? null : safe(String(t))); /* whole: half a secret is not known as one */ r = { ...r, before: cut(r.before), after: cut(r.after) }; }
    } else r = bad('Unknown request');
    if (root() !== base) return bad('Another project is open there now.', { in: root() ? idOf(root()) : '', moved: true }); // meanwhile
    return { in: id, ...r };
  }
  return { act };
}
module.exports = { createFiles, isSecret, idOf, MAX_TEXT };
