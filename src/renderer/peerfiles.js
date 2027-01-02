'use strict';

// The files of another PC's project in its window (peerview.js, v0.91): the folders, a search by
// name, what Qwen changed, and the files themselves in an editor that only shows. Nothing of it is
// this PC's: nothing is opened, saved or run here.

(() => {
const LANG = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', java: 'java', json: 'json', html: 'html', css: 'css', md: 'markdown', yml: 'yaml', yaml: 'yaml', sh: 'shell', ps1: 'powershell', bat: 'bat', rs: 'rust', go: 'go', xml: 'xml', sql: 'sql', php: 'php', rb: 'ruby', lua: 'lua' };
const nameOf = (p) => String(p).split('/').pop();
const langOf2 = (p) => (/^(?:make|gnumake)file$/i.test(nameOf(p)) ? 'plaintext' : LANG[nameOf(p).split('.').pop().toLowerCase()] || 'plaintext');
// Where a path stands among the open ones after one is closed. Pure, for tests.
function afterClose(tabs, at, key) {
  const i = tabs.findIndex((t) => t.key === key), left = tabs.filter((t) => t.key !== key);
  return { tabs: left, at: at !== key ? at : (left[Math.min(i, left.length - 1)]?.key || '') };
}
const PeerFilesExports = { afterClose, langOf2 };
if (typeof module !== 'undefined' && module.exports) { module.exports = PeerFilesExports; return; }

// `ask(msg)`: to that PC, for reading. `draw()`: the window anew. `me.f` holds everything.
function create(me, ask, draw) {
  const f = (me.f = { in: '', dirs: new Map(), open: new Set(), tabs: [], at: '', view: 'chats', q: '', found: null, changes: null, editor: null, diff: null, models: [], turn: 0, why: '', whyChanges: '', foundFor: '', note: '' });
  const host = el('div', { class: 'pv-editor hidden' }), dhost = el('div', { class: 'pv-editor hidden' }), pic = el('img', { class: 'pv-pic hidden' }), note = el('p', { class: 'hint hidden' });
  const say = async (m) => {
    const was = f.in, r = await ask({ do: 'files', ...m, in: f.in });
    if (!me.run || was !== f.in) return null; // another project meanwhile
    if (!r || r.lost) return null; // nothing is known: what is shown stays
    if (r.moved) { reset(r.in); return null; }
    if (r?.in && !f.in) f.in = r.in;
    return r;
  };
  // Another project is open there: nothing of the old one stays.
  function reset(to = '') {
    f.turn++;
    Object.assign(f, { in: to, dirs: new Map(), open: new Set(), tabs: [], at: '', found: null, changes: null, why: '', whyChanges: '' });
    show();
    draw();
  }
  async function dir(p) {
    const r = await say({ op: 'list', path: p });
    if (!r) return false;
    if (Array.isArray(r.entries)) { f.dirs.set(p, r); if (!p) f.why = ''; return true; }
    f.dirs.delete(p);
    if (p) for (const o of [...f.open]) { if (o === p || o.startsWith(`${p}/`)) { f.open.delete(o); f.dirs.delete(o); } } // renamed or removed there
    else f.why = r.error || '';
    return true;
  }
  // Each round of the window: what is on screen, a little at a time.
  async function beat(round) {
    if (f.view === 'files' && (round % 6 === 0 || !f.dirs.size)) for (const p of ['', ...f.open].slice(0, 25)) { if (p && !f.open.has(p)) continue; if (!(await dir(p)) || !me.run) return; }
    if (f.view === 'changes' && (round % 3 === 0 || !f.changes)) { const r = await say({ op: 'changes' }); if (r) { f.whyChanges = r.error || ''; f.changes = r.files || []; } }
    const t = f.tabs.find((x) => x.key === f.at);
    if (t && round % 3 === 0) await load(t);
  }
  async function load(t) {
    const turn = f.turn, r = await say(t.diff ? { op: 'diff', path: t.path, rev: t.rev } : { op: 'read', path: t.path, rev: t.rev });
    if (!r || turn !== f.turn || !f.tabs.includes(t) || r.same) return;
    if (t.diff) t.was = true;
    t.why = r.error || '';
    t.rev = r.rev || '';
    t.pic = r.picture ? `data:image/jpeg;base64,${r.picture}` : '';
    t.text = r.text ?? null;
    t.before = r.before ?? '';
    t.after = r.after ?? '';
    t.hidden = !!r.hidden;
    if (f.at === t.key) { show(); draw(); }
  }
  function open(p, diff = false) {
    const key = `${diff ? 'd' : 'f'}:${p}`;
    if (!f.tabs.some((t) => t.key === key)) f.tabs = [...f.tabs, { key, path: p, diff, text: null, rev: '', why: '' }].slice(-20);
    f.at = key;
    show();
    draw();
    load(f.tabs.find((t) => t.key === key));
  }
  function close(key) { Object.assign(f, afterClose(f.tabs, f.at, key)); show(); draw(); }
  function models(...list) { const old = f.models; f.models = list; for (const m of old) m.dispose(); }
  function show() {
    const t = f.tabs.find((x) => x.key === f.at), on = (e, v) => e.classList.toggle('hidden', !v);
    const text = t && !t.diff && t.text !== null && !t.why, two = t && t.diff && !t.why && t.was;
    on(host, text); on(dhost, two); on(pic, t?.pic && !t.why); on(note, t && (t.why || (!text && !two && !t.pic)));
    if (!t) { f.editor?.setModel(null); f.diff?.setModel(null); models(); return; }
    note.textContent = t.why || 'Loading…';
    if (t.pic) pic.src = t.pic;
    const look = { theme: 'qwen-dark', automaticLayout: true, readOnly: true, domReadOnly: true, fontSize: state.settings.fontSize, fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace", minimap: { enabled: false }, scrollBeyondLastLine: false, links: false };
    if (text) {
      f.editor ||= monaco.editor.create(host, look);
      const m = f.editor.getModel();
      if (m && f.shown === t.key) { if (m.getValue() !== t.text) { const s = f.editor.saveViewState(); m.setValue(t.text); f.editor.restoreViewState(s); } } else { f.diff?.setModel(null); const n = monaco.editor.createModel(t.text, langOf2(t.path)); f.editor.setModel(n); models(n); }
    } else if (two) {
      f.diff ||= monaco.editor.createDiffEditor(dhost, { ...look, renderSideBySide: false, originalEditable: false });
      const a = monaco.editor.createModel(t.before, langOf2(t.path)), b = monaco.editor.createModel(t.after, langOf2(t.path));
      f.editor?.setModel(null);
      f.diff.setModel({ original: a, modified: b });
      models(a, b);
    }
    f.shown = t.key;
  }
  function dispose() { f.turn++; f.editor?.setModel(null); f.diff?.setModel(null); models(); f.editor?.dispose(); f.diff?.dispose(); f.editor = f.diff = null; }

  // ---------- drawing ----------
  const row = (text, cls, onclick, { deep = 0, side = '', title = text, id = text } = {}) => { const b = el('button', { class: `pv-row ${cls}`, title, onclick }, el('span', { text }), side ? el('small', { text: side }) : null); b.style.paddingLeft = `${8 + deep * 13}px`; b.dataset.id = id; return b; };
  function tree(p = '', deep = 0) {
    const d = f.dirs.get(p);
    if (!d) return deep ? [row('Loading…', 'dim', null, { deep, id: `${p}?` })] : [];
    return [...d.entries.flatMap((e) => {
      const at = p ? `${p}/${e.name}` : e.name, is = f.open.has(at);
      if (!e.dir) return [row(e.name, f.at === `f:${at}` ? 'on' : '', () => open(at), { deep: deep + 1, title: at, id: at })];
      return [row(`${is ? '▾' : '▸'} ${e.name}`, '', async () => { if (is) f.open.delete(at); else f.open.add(at); draw(); if (!is) { await dir(at); draw(); } }, { deep, title: at, id: at }), ...(is ? tree(at, deep + 1) : [])];
    }), ...(d.more ? [el('p', { class: 'hint', text: `and ${d.more} more` })] : [])];
  }
  function side() {
    if (f.view === 'changes') {
      if (f.whyChanges) return [el('p', { class: 'hint', text: f.whyChanges })];
      if (!f.changes) return [el('p', { class: 'hint', text: 'Loading…' })];
      return f.changes.length ? f.changes.map((c) => row(nameOf(c.path), f.at === `d:${c.path}` ? 'on' : '', () => open(c.path, true), { side: `${c.st} +${c.add} −${c.del}`, title: c.path, id: c.path })) : [el('p', { class: 'hint', text: 'Qwen changed no file in the chat that is open there.' })];
    }
    if (f.found) return [...(f.found.length ? f.found.map((p) => row(nameOf(p), f.at === `f:${p}` ? 'on' : '', () => open(p), { side: p.split('/').slice(0, -1).join('/'), title: p, id: p })) : [el('p', { class: 'hint', text: f.note || 'No file with this name.' })]), ...(f.less ? [el('p', { class: 'hint', text: 'The project is very large: not everything was searched.' })] : [])];
    if (f.why) return [el('p', { class: 'hint', text: f.why })];
    return f.dirs.size ? tree() : [el('p', { class: 'hint', text: 'Loading…' })];
  }
  let typed = null;
  const box = el('input', { class: 'pv-find', placeholder: 'Find a file by its name…', spellcheck: false, oninput: () => { clearTimeout(typed); typed = setTimeout(search, 250); }, onkeydown: (e) => { if (e.key === 'Escape') { box.value = ''; search(); } if (e.key === 'Enter' && f.found?.length && f.foundFor === box.value.trim()) open(f.found[0]); } });
  async function search() {
    const q = f.q = box.value.trim();
    if (!q) { f.found = null; return draw(); }
    let r = await say({ op: 'find', q });
    if (!r && me.run && f.q === q) { await new Promise((done) => setTimeout(done, 1000)); if (me.run && f.q === q) r = await say({ op: 'find', q }); } // lost: once more
    if (!me.run || f.q !== q) return;
    Object.assign(f, { found: r?.files || [], foundFor: q, less: !!r?.more, note: !r ? 'No answer from that PC. Type again to search.' : r.error || '' }); // never the hits of the word before
    draw();
  }
  function tabs() {
    return [el('button', { class: `pv-tab${f.at ? '' : ' on'}`, text: 'Monitor', onclick: () => { f.at = ''; show(); draw(); } }), ...f.tabs.map((t) => { const b = el('div', { class: `pv-tab${f.at === t.key ? ' on' : ''}`, title: t.path }, el('button', { text: `${nameOf(t.path)}${t.diff ? ' (changes)' : ''}`, onclick: () => { f.at = t.key; show(); draw(); load(t); } }), el('button', { class: 'x', text: '×', title: 'Close', onclick: () => close(t.key) })); b.dataset.id = t.key; return b; })];
  }
  return { beat, side, tabs, open, close, dispose, reset, box, nodes: [note, pic, host, dhost], find: () => { f.view = 'files'; draw(); box.focus(); box.select(); }, hint: () => { const t = f.tabs.find((x) => x.key === f.at); return t ? `${t.path}${t.hidden ? ' · secrets are hidden' : ''} · only to look at` : ''; } };
}
window.PeerFiles = { ...PeerFilesExports, create };
})();
