'use strict';

// What a command did to the project's files (v0.81). A field report: asked to change one function
// of a 2,300-line page, Qwen ran `node -e` that cut the function out, changed it, and wrote only
// that piece back over the whole page. It printed "ok", so nobody noticed; the script ran some
// sixty times more. Here the project's text files are kept in memory before a command of the
// agent runs and compared after it: changes are shown and can be reverted like any other, and a
// file that lost most of its text is put back at once.

const fs = require('fs');
const path = require('path');

const MAX_FILE = 1024 * 1024;
const MAX_FILES = 3000;
const MAX_TOTAL = 48 * 1024 * 1024;
const MAX_MS = 1500; // a slow disk or a huge project: the command is not held up for longer
const MAX_REPORT = 40;
const BIG = 3000; // characters; below this a rewrite is easily redone
const LEFT = 0.4; // less than this share left: most of the file is gone

// Files that programs rightly rewrite or empty: locks, logs, generated output.
const MACHINE = /(?:^|\/)(?:package-lock\.json|[^/]*[.-]lock(?:\.\w+)?|[^/]*\.(?:log|map|tmp|csv|tsv|out|min\.\w+|snap))$/i;
// Commands that bring in other versions of files on purpose.
const VERSIONS = /\bgit(?:\.exe)?\b|\b(?:svn|hg|patch)\s/i;

const isText = (buf) => !buf.subarray(0, 4096).includes(0);

// Every text file below `root`, { rel: { m, s, buf } }, or null when the project is too big to
// look through. `known`: the last snapshot, whose unchanged files are not read again.
async function snapshot(root, ignored, known = null, now = Date.now) {
  const files = new Map();
  const end = now() + MAX_MS;
  let total = 0;
  const walk = async (dir, rel) => {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const e of entries) {
      if (now() > end || files.size > MAX_FILES || total > MAX_TOTAL) return false;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!ignored.has(e.name) && !(await walk(path.join(dir, e.name), r))) return false;
      } else if (e.isFile()) {
        try {
          const abs = path.join(dir, e.name);
          const st = await fs.promises.stat(abs);
          const had = known?.get(r);
          if (had && had.m === st.mtimeMs && had.s === st.size) { files.set(r, had); total += st.size; continue; }
          if (st.size > MAX_FILE) { files.set(r, { m: st.mtimeMs, s: st.size, buf: null }); continue; }
          const buf = await fs.promises.readFile(abs);
          files.set(r, { m: st.mtimeMs, s: st.size, buf: isText(buf) ? buf : null });
          total += st.size;
        } catch {
          /* gone or locked meanwhile */
        }
      }
    }
    return true;
  };
  return (await walk(root, '')) ? files : null;
}

// Whether a command wiped a file rather than changed it.
function wiped(rel, before, after, command) {
  if (MACHINE.test(rel) || VERSIONS.test(command)) return false;
  return before.length >= BIG && after.length < before.length * LEFT;
}

// Compare two snapshots; wiped files are written back. Returns { files: [{ path, before, after,
// restored, left }], more }: `before`/`after` are texts, null for a file that did not exist.
// `left` is how many lines the command had left of a file that was put back.
async function settle(root, before, after, command) {
  const files = [];
  let more = 0;
  const text = (x) => (x ? x.buf.toString('utf8') : null);
  const lines = (t) => (t ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0);
  for (const rel of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(rel);
    const b = after.get(rel);
    if (a === b || (a && !a.buf) || (b && !b.buf)) continue;
    if (a && b && a.buf.equals(b.buf)) continue;
    const old = text(a);
    const now = text(b);
    const restored = !!(a && b && wiped(rel, old, now, command));
    if (!restored && files.length >= MAX_REPORT) { more++; continue; }
    if (restored) {
      const abs = path.join(root, rel);
      try {
        await fs.promises.writeFile(abs, a.buf);
        const st = await fs.promises.stat(abs);
        after.set(rel, { m: st.mtimeMs, s: st.size, buf: a.buf });
      } catch {
        files.push({ path: rel, before: old, after: now, restored: false, failed: true, left: lines(now) });
        continue;
      }
    }
    files.push({ path: rel, before: old, after: restored ? old : now, restored, left: restored ? lines(now) : undefined });
  }
  return { files, more };
}

module.exports = { snapshot, settle, wiped };
