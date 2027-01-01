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
// A script written out in the command that writes files.
const INLINE = /(?:\bnode(?:\.exe)?\b[^&|;"']*?\s(?:-e|--eval|-p)|\bpy(?:thon[\d.]*)?(?:\.exe)?\b[^&|;"']*?\s-c|\bpowershell|\bpwsh|\bsed\s+-i|\bperl\s+-\w*[pi]e?)\b/i;
const WRITES = /writeFile|Set-Content|Out-File|Add-Content|WriteAll(?:Text|Lines)|\bsed\s+-i|\bperl\s+-\w*i|\bopen\([^)]*['"][wa]b?\\?['"]|write_text|\|\s*(?:sc|ac)\s|[^=\s>]\s*>\s*["']?[\w./\\ -]+\.\w+/i;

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
  return !!ownScript(command, own);
}
// The script Qwen created in this task that the command runs, or undefined.
function ownScript(command, own) {
  const c = command.replace(/\\/g, '/');
  const moves = /\b(?:cd|pushd|Set-Location)\s/i.test(c);
  const esc = (p) => p.replace(/[^\w]/g, '\\$&');
  return own.find((p) => {
    if (!/\.(?:[cm]?js|py|ps1|bat|cmd|sh|rb|pl|ts)$/i.test(p)) return false;
    return (moves ? [p, p.split('/').pop()] : [p]).some((n) => new RegExp(`\\b(?:node|py|python3?|powershell|pwsh|bash|sh|ruby|perl|cmd|tsx|call)\\b[^&|;]*(?:^|[\\s"'./])${esc(n)}(?=$|[\\s"'&|;])`, 'i').test(c)
      || (/\.(?:bat|cmd|ps1|sh)$/i.test(n) && new RegExp(`(?:^|[&|;])\\s*["']?(?:\\./)?${esc(n)}(?=$|[\\s"'&|;])`, 'i').test(c)));
  });
}
// A program Qwen wrote may rightly write a short file: data it keeps, a page it generates from
// other sources. It is an edit only when its text both reads and writes that very file.
const VERSIONS = /\bgit(?:\.exe)?\s+(?:-\S+\s+)*(?:checkout|switch|restore|reset|pull|merge|rebase|stash|apply|am|cherry-pick|revert|clean)\b/i;
const DATA = /\.(?:jsonl?|db|sqlite3?|xml|ya?ml|txt|ini|toml|html?\.gz)$/i;
function editsIt(text, rel) {
  const name = rel.split('/').pop();
  // It reads src/index.html and writes public/index.html: a build.
  const named = (text.replace(/\\+/g, '/').match(/[\w./:-]+/g) || []).map((p) => p.replace(/^\.?\//, '')).filter((p) => p === name || p.endsWith(`/${name}`));
  // A bare name in a message, or a full path beside a relative one, is the same file.
  const paths = [...new Set(named)].filter((p, _i, all) => !all.some((q) => q !== p && q.endsWith(`/${p}`)));
  return !DATA.test(rel) && paths.length === 1 && /readFile|\bopen\(|read_text|Get-Content|\bgc\b|ReadAll/i.test(text) && /writeFile|\bopen\([^)]*["'][wa]|write_text|Set-Content|Out-File|WriteAll/i.test(text);
}
// Whether a command wiped a file rather than changed it.
function wiped(rel, before, after, command, own) {
  if (MACHINE.test(rel) || !oneOff(command, own)) return false; // a git command alone is no one-off script
  // Another version brought in on purpose, beside a script that is about something else.
  if (/\bgit(?:\.exe)?\s+show\b/i.test(command)) return false;
  if (VERSIONS.test(command) && !command.replace(new RegExp(`${VERSIONS.source}[^&|;]*`, 'gi'), '').includes(rel.split('/').pop())) return false;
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

const backupOf = (c, rel, before) => c.rel.startsWith(`${rel}.`) || /\.(?:bak|orig|old|backup)\w*$|backup/i.test(c.rel) || (c.before === null && c.after === before && c.rel.split('.').pop() === rel.split('.').pop() && /copy|backup|old|orig|save/i.test(c.rel));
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
    const wipe = before !== null && after !== null && wiped(rel, before, after, command, own) && !moved(before, after, changed.filter((c) => c.rel !== rel && c.after && !backupOf(c, rel, before)).map((c) => c.after));
    const script = wipe && !INLINE.test(command) ? ownScript(command, own) : undefined;
    const source = script && (b.files.get(script)?.buf || a.files.get(script)?.buf);
    const edit = !script || (!!source && editsIt(source.toString('utf8'), rel));
    if (!wipe && files.length >= MAX_REPORT) { more++; continue; }
    let restored = false;
    if (wipe && restore && edit) {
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
  return { files, more, touched, oneOff: oneOff(command, own) };
}

module.exports = { snapshot, settle, wiped, oneOff, decode };
