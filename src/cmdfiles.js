'use strict';

// What a command did to the project's files (v0.81). A field report: asked to change one function
// of a 2,300-line page, Qwen ran `node -e` that cut the function out, changed it, and wrote only
// that piece back over the whole page. It printed "ok", so nobody noticed; the script ran some
// sixty times more. Here the project's text files are kept in memory before a command of the
// agent runs and compared after it: changes are shown and can be reverted like any other, and a
// file that a one-off script emptied is put back at once. A build or generator may shrink its
// output: that is shown, not undone.

const fs = require('fs');
const path = require('path');

const MAX_FILE = 1024 * 1024;
const MAX_FILES = 3000;
const MAX_TOTAL = 48 * 1024 * 1024;
const MAX_MS = 1500; // a slow disk or a huge project: the command is not held up for longer
const MAX_REPORT = 500;
const BIG = 3000; // characters; below this a rewrite is easily redone
const LEFT = 0.4; // less than this share left: most of the file is gone

// Files that programs rightly rewrite or empty: locks, logs, generated output.
const MACHINE = /(?:^|\/)(?:package-lock\.json|[^/]*[.-]lock(?:\.\w+)?|[^/]*\.(?:log|map|tmp|csv|tsv|out|min\.\w+|snap))$/i;
// git commands that bring in other versions of files on purpose.
const VERSIONS = /(?:^|[&|;\n(]\s*)git(?:\.exe)?\s+(?:-\S+\s+)*(?:checkout|switch|restore|reset|pull|merge|rebase|stash|apply|am|cherry-pick|revert|clean)\b/i;
// A script written out in the command that writes files.
const INLINE = /(?:\bnode(?:\.exe)?\s+(?:-e|--eval|-p)|\bpy(?:thon3?)?(?:\.exe)?\s+-c|\bpowershell|\bpwsh|\bsed\s+-i|\bperl\s+-\w*[pi]e?)\b/i;
const WRITES = /writeFile|Set-Content|Out-File|Add-Content|WriteAll(?:Text|Lines)|\bsed\s+-i|\bperl\s+-\w*i|\bopen\([^)]*['"][wa]b?['"]|write_text|[^=\s>]\s*>\s*["']?[\w./\\ -]+\.\w+/i;

// UTF-8, or the UTF-16 that Windows PowerShell's ">" and Out-File write; null for other data.
function decode(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  return buf.subarray(0, 4096).includes(0) ? null : buf.toString('utf8');
}
// Whether the text written back would be the same bytes again.
const faithful = (buf, text) => text !== null && Buffer.from(text, 'utf8').equals(buf);

// The project's files, { files: Map rel -> { m, s, buf }, complete }. `buf` is null for a file too
// big to keep. `known`: an earlier look, whose unchanged files are not read again; so a look that
// ran out of time gets further the next time.
async function snapshot(root, ignored, known = null, now = Date.now) {
  const files = new Map();
  const end = now() + MAX_MS;
  let total = 0;
  const late = () => now() > end || files.size > MAX_FILES || total > MAX_TOTAL;
  const one = async (abs, r) => {
    try {
      const st = await fs.promises.stat(abs);
      const had = known?.get(r);
      if (had && had.m === st.mtimeMs && had.s === st.size) files.set(r, had);
      else files.set(r, { m: st.mtimeMs, s: st.size, buf: st.size > MAX_FILE ? null : await fs.promises.readFile(abs) });
      if (files.get(r).buf) total += st.size;
    } catch {
      /* gone or locked meanwhile */
    }
  };
  const walk = async (dir, rel) => {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return true;
    }
    const list = entries.filter((e) => e.isFile());
    for (let i = 0; i < list.length; i += 16) {
      if (late()) return false;
      await Promise.all(list.slice(i, i + 16).map((e) => one(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name)));
    }
    for (const e of entries) {
      if (e.isDirectory() && !ignored.has(e.name) && (late() || !(await walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name)))) return false;
    }
    return true;
  };
  const complete = await walk(root, '');
  return { files, complete };
}

// Whether the command is a one-off edit: a script written out in it, or one that Qwen wrote in
// this task (`own`: paths of files it created).
function oneOff(command, own = []) {
  if (INLINE.test(command) && WRITES.test(command)) return true;
  if (/\bsed\s+-i/.test(command) || /^\s*(?:type|echo|cat|findstr|more|head|tail)\b[^|&]*[^=]>\s*\S/i.test(command)) return true;
  const c = command.replace(/\\/g, '/');
  return own.some((p) => /\.(?:[cm]?js|py|ps1|bat|cmd|sh|rb|pl|ts)$/i.test(p) && new RegExp(`\\b(?:node|py|python3?|powershell|pwsh|bash|sh|ruby|perl|cmd|tsx|call)\\b[^&|;]*(?:^|[\\s"'./])${p.replace(/[^\w]/g, '\\$&')}(?=$|[\\s"'&|;])`, 'i').test(c));
}
// Whether a command wiped a file rather than changed it.
function wiped(rel, before, after, command, own) {
  if (MACHINE.test(rel) || VERSIONS.test(command) || !oneOff(command, own)) return false;
  return before.length >= BIG && after.length < before.length * LEFT;
}
// Most of what left the file is in other files the command changed: split up, not lost.
function moved(before, after, others) {
  const kept = new Set(after.split(/\r?\n/).map((l) => l.trim()));
  const gone = [...new Set(before.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 12 && !kept.has(l)))];
  if (!gone.length) return false;
  const there = new Set(others.flatMap((t) => t.split(/\r?\n/).map((l) => l.trim())));
  return gone.filter((l) => there.has(l)).length > gone.length / 2;
}

// Compare two looks; wiped files are written back. Returns { files: [{ path, before, after,
// restored, left, plain }], more, touched }: `before`/`after` are texts, null for a file that did
// not exist; `plain` false when the old text can't be written back as it was (another encoding);
// `touched`: changed files whose text was not kept. `mine(rel)`: saved by QWS itself meanwhile.
async function settle(root, a, b, command, { own = [], mine = () => false, restore = true } = {}) {
  const files = [];
  let more = 0;
  let touched = 0;
  const lines = (t) => (t ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0);
  const changed = [];
  for (const rel of new Set([...a.files.keys(), ...b.files.keys()])) {
    const x = a.files.get(rel);
    const y = b.files.get(rel);
    if (x === y || mine(rel)) continue;
    if ((!x && !a.complete) || (!y && !b.complete)) continue; // perhaps only not looked at
    if ((x && !x.buf) || (y && !y.buf)) { touched++; continue; }
    if (x && y && x.buf.equals(y.buf)) continue;
    const before = x ? decode(x.buf) : null;
    const after = y ? decode(y.buf) : null;
    if ((x && before === null) || (y && after === null)) { touched++; continue; } // pictures and the like
    changed.push({ rel, x, before, after });
  }
  for (const { rel, x, before, after } of changed) {
    const wipe = before !== null && after !== null && wiped(rel, before, after, command, own) && !moved(before, after, changed.filter((c) => c.rel !== rel && c.after).map((c) => c.after));
    if (!wipe && files.length >= MAX_REPORT) { more++; continue; }
    let restored = false;
    if (wipe && restore) {
      const abs = path.join(root, rel);
      try {
        // Only if nobody saved it again since.
        if ((await fs.promises.readFile(abs)).equals(b.files.get(rel).buf)) {
          await fs.promises.writeFile(abs, x.buf);
          const st = await fs.promises.stat(abs);
          b.files.set(rel, { m: st.mtimeMs, s: st.size, buf: x.buf });
          restored = true;
        }
      } catch {
        /* shown as a change, which can be reverted */
      }
    }
    files.push({ path: rel, before, after: restored ? before : after, restored, left: wipe ? lines(after) : undefined, plain: !x || faithful(x.buf, before) });
  }
  return { files, more, touched };
}

module.exports = { snapshot, settle, wiped, oneOff, decode };
