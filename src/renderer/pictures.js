'use strict';

// The Pictures page of the monitor (v0.83): what a task looks like while it is worked on. The
// newest picture large, the earlier ones below it, and a slider to compare before and after.
// Collected from test_app, tools that return images (Blender, GIMP, the browser), and images the
// work changed in the project. Kept by src/pictures.js.

(() => {
// Which picture is the "before" of number i: the last one of the same thing, else the one before.
function beforeOf(list, i) {
  for (let k = i - 1; k >= 0; k--) if (list[k].label === list[i].label) return k;
  return i - 1;
}
function labelOf(name, args = {}) {
  if (name === 'test_app') return `Test of ${String(args.command || 'the app').slice(0, 100)}`;
  const m = /^mcp__(.+?)__(.+)$/.exec(name || '');
  return m ? `${m[1]}: ${m[2].replace(/_/g, ' ')}` : String(name || 'Picture').replace(/_/g, ' ');
}
const PicturesExports = { beforeOf, labelOf };
if (typeof module !== 'undefined' && module.exports) { module.exports = PicturesExports; return; }

const sources = new Map(); // "conversation/name" → data URL, the last few
let node = null;
let shown = { conv: null, pick: null, compare: false, count: -1 }; // pick: null follows the newest

const listOf = (c) => c?.pictures || [];
async function load(c) {
  if (!c || c.pictures) return;
  c.pictures = [];
  const list = await api.picturesList(c.id).catch(() => []);
  if (list.length && !c.pictures.length) { c.pictures = list; changedFor(c); }
}
async function source(c, p) {
  const key = `${c.id}/${p.name}`;
  if (!sources.has(key)) {
    const src = await api.pictureRead(c.id, p.name).catch(() => null);
    if (!src) return '';
    sources.set(key, src);
    if (sources.size > 60) sources.delete(sources.keys().next().value);
  }
  return sources.get(key);
}
function changedFor(c) {
  if (c !== state.conv) return;
  badge();
  Monitor.refresh();
}
function badge() {
  const n = listOf(state.conv).length;
  const b = $('#sb-pictures');
  b.classList.toggle('hidden', !n);
  b.lastElementChild.textContent = `Pictures (${n})`;
}
// A subtask's pictures belong to the conversation the user sees.
const ownerOf = (c) => (c.parentId && state.convs.get(c.parentId)) || c;

async function add(conv, src, label, file) {
  const c = ownerOf(conv);
  const m = /^data:(image\/[\w+.-]+);base64,(.+)$/s.exec(src || '');
  if (!m) return;
  await load(c);
  const list = await api.pictureAdd(c.id, { mime: m[1], data: m[2], label, file }).catch(() => null);
  if (!list) return;
  c.pictures = list;
  sources.set(`${c.id}/${list.at(-1).name}`, src);
  changedFor(c);
}
// After a step that may have written files: images in the project that are new or changed.
async function look(c, since) {
  for (const p of await api.picturesChanged(since).catch(() => [])) await add(c, `data:${p.mime};base64,${p.data}`, p.file, p.file);
}

const picture = (c, p, cls) => { const img = el('img', { class: cls || '', alt: p.label }); source(c, p).then((s) => { if (s) img.src = s; }); return img; };
const when = (p) => new Date(p.at).toLocaleTimeString();

// The newest one, for the overview.
function newest(c) {
  const p = listOf(c).at(-1);
  if (!p) return null;
  if (newest.key !== `${c.id}/${p.name}`) {
    newest.key = `${c.id}/${p.name}`;
    newest.node = el('button', { class: 'pic-newest', title: 'Show all pictures', onclick: () => Monitor.open('pictures') }, picture(c, p), el('div', {}, el('b', { text: 'Newest picture' }), el('div', { class: 'mon-s', text: `${p.label} · ${when(p)}` }), listOf(c).length > 1 ? el('div', { class: 'mon-s', text: `${listOf(c).length} pictures in all` }) : ''));
  }
  return newest.node;
}

// The whole page. The same node as long as nothing changed, so that the slider can be dragged.
function view(c) {
  load(c);
  const list = listOf(c);
  if (node && shown.conv === c.id && shown.count === list.length && shown.last === list.at(-1)?.name && !shown.stale) return node;
  if (shown.conv !== c.id) shown = { conv: c.id, pick: null, compare: false };
  Object.assign(shown, { count: list.length, last: list.at(-1)?.name, stale: false });
  if (!list.length) return (node = el('div', { class: 'hint pic-none', text: 'No pictures yet. Test photos, views from Blender and GIMP, and images that change in the project appear here while Qwen works.' }));
  let i = list.findIndex((p) => p.name === shown.pick);
  if (i < 0) { i = list.length - 1; shown.pick = null; }
  const again = () => { shown.stale = true; Monitor.refresh(); };
  const go = (k) => { shown.pick = k >= list.length - 1 ? null : list[Math.max(0, k)].name; again(); };
  const p = list[i];
  const b = i > 0 ? beforeOf(list, i) : -1;
  const both = shown.compare && b >= 0;
  const stage = el('div', { class: 'pic-stage' }, picture(c, p));
  let slider = null;
  if (both) {
    const over = el('div', { class: 'pic-before' }, picture(c, list[b]));
    const line = el('div', { class: 'pic-line' });
    const set = (v) => { over.style.clipPath = `inset(0 ${100 - v}% 0 0)`; line.style.left = `${v}%`; };
    stage.append(over, line, el('span', { class: 'pic-tag left', text: `Before · ${when(list[b])}` }), el('span', { class: 'pic-tag right', text: `After · ${when(p)}` }));
    slider = el('input', { type: 'range', min: '0', max: '100', value: String(shown.at ?? 50), class: 'pic-slider', title: 'Drag to compare', 'aria-label': 'Compare before and after', oninput: (e) => { shown.at = Number(e.target.value); set(shown.at); } });
    set(shown.at ?? 50);
  }
  const strip = el('div', { class: 'pic-strip' }, ...list.map((x, k) => el('button', { class: `pic-thumb${k === i ? ' on' : ''}`, title: `${x.label}\n${when(x)}`, onclick: () => go(k) }, picture(c, x))));
  node = el('div', { class: 'pic-page' },
    el('div', { class: 'pic-head' },
      el('div', { class: 'pic-title' }, el('b', { text: p.label }), el('span', { class: 'mon-s', text: `${when(p)} · ${i + 1} of ${list.length}${shown.pick ? '' : ' · newest'}` })),
      el('button', { class: 'ghost', text: 'Earlier', onclick: () => go(i - 1) }),
      el('button', { class: 'ghost', text: 'Later', onclick: () => go(i + 1) }),
      el('button', { class: `ghost${both ? ' on' : ''}`, text: 'Before / after', title: 'Compare with the picture of the same thing before it', onclick: () => { shown.compare = !shown.compare; again(); } })),
    stage, slider || '', strip);
  const heads = node.querySelectorAll('.pic-head button');
  heads[0].disabled = i === 0;
  heads[1].disabled = i === list.length - 1;
  heads[2].disabled = b < 0;
  setTimeout(() => strip.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), 0);
  return node;
}

// For a device that shows the monitor: the last ones it can show, and one of them.
const forDevice = (c) => listOf(c).filter((p) => /\.(?:png|jpg)$/.test(p.name)).slice(-16).map((p) => ({ name: p.name, label: p.label, at: when(p) }));
const sourceOf = async (name) => { const c = state.conv; const p = c && listOf(c).find((x) => x.name === name); return p ? source(c, p) : ''; };

window.Pictures = { ...PicturesExports, forDevice, sourceOf, add, look, load, view, newest, badge, count: (c) => listOf(c).length };
})();
