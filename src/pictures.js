'use strict';

// The pictures of a conversation (v0.83): test photos, views from Blender and GIMP, images that
// changed in the project. Kept in the app's own folder, not in the project: the newest KEEP of
// each conversation, gone when it is deleted.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const KEEP = 40;
const MAX = 15 * 1024 * 1024;
const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp', 'image/svg+xml': '.svg' };
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml' };

function store(root) {
  const dirOf = (id) => { if (!/^[\w-]+$/.test(String(id))) throw new Error('bad id'); return path.join(root, String(id)); };
  const list = (id) => { try { const l = JSON.parse(fs.readFileSync(path.join(dirOf(id), 'index.json'), 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; } };
  return {
    list,
    // Returns the list, or null when nothing was added: the same picture of the same thing again.
    add(id, { data, mime, label, file }) {
      const ext = EXT[mime];
      const buf = Buffer.from(String(data || ''), 'base64');
      if (!ext || !buf.length || buf.length > MAX) return null;
      const all = list(id);
      const print = crypto.createHash('sha1').update(buf).digest('hex');
      const name = String(label || 'Picture').slice(0, 160);
      if (all.filter((p) => p.label === name).at(-1)?.print === print) return null;
      const dir = dirOf(id);
      fs.mkdirSync(dir, { recursive: true });
      const at = Date.now();
      const entry = { name: `${at}-${print.slice(0, 8)}${ext}`, label: name, at, print, ...(file ? { file: String(file) } : {}) };
      fs.writeFileSync(path.join(dir, entry.name), buf);
      all.push(entry);
      for (const old of all.splice(0, Math.max(0, all.length - KEEP))) if (!all.some((p) => p.name === old.name)) fs.rmSync(path.join(dir, old.name), { force: true });
      fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(all));
      return all;
    },
    read(id, name) {
      const p = list(id).find((x) => x.name === name);
      if (!p) return null;
      try { return `data:${MIME[path.extname(p.name)]};base64,${fs.readFileSync(path.join(dirOf(id), p.name)).toString('base64')}`; } catch { return null; }
    },
    remove(id) { fs.rmSync(dirOf(id), { recursive: true, force: true }); }
  };
}

// Images in the project that were written since `since`, the newest `most` in the order of writing.
async function changed(root, since, ignored, most = 6) {
  const found = [];
  let left = 8000;
  const walk = async (dir, rel, depth) => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (left-- <= 0) return;
      const sub = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (depth < 10 && !ignored.has(e.name) && e.name !== '.qwen') await walk(path.join(dir, e.name), sub, depth + 1); } else if (e.isFile() && MIME[path.extname(e.name).toLowerCase()]) {
        const st = await fsp.stat(path.join(dir, e.name)).catch(() => null);
        if (st && st.mtimeMs >= since && st.size > 0 && st.size <= MAX) found.push({ path: sub, at: st.mtimeMs });
      }
    }
  };
  await walk(root, '', 0);
  const out = [];
  for (const f of found.sort((a, b) => a.at - b.at).slice(-most)) {
    const buf = await fsp.readFile(path.join(root, f.path)).catch(() => null);
    if (buf) out.push({ file: f.path, mime: MIME[path.extname(f.path).toLowerCase()], data: buf.toString('base64') });
  }
  return out;
}

module.exports = { store, changed, KEEP };
