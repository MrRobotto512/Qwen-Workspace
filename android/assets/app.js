'use strict';
// The phone's screens. Native (Main.java, Core.java) has the connection and the phone's key; here
// is which PC is meant, what is shown, and what the user decides. Everything that comes from a PC
// is put in as text, never as HTML. An answer, a message or an order goes to the PC whose screen
// the user had before them, once, or not at all.
const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e[k] = v;
  e.append(...kids.flat().filter((k) => k != null && k !== false));
  return e;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 8932;

// ---------- asking the native side ----------
const open = new Map();
let calls = 0;
const native = (what, ...args) => new Promise((r) => { open.set(++calls, r); window.Native[what](calls, ...args); });
function done(id, text) { const r = open.get(id); open.delete(id); let j; try { j = JSON.parse(text); } catch { j = { error: 'none' }; } r?.(j); }

// ---------- the PCs, and the line to one of them ----------
let pcs = []; // { pub, name, ip, home, away, port }, the one in use first
let line = null; // { pc, s, ip }: the line that is open
let turn = 0; // another PC was chosen: what runs for the old one ends
let data = null, missed = 0, status = 'finding', hidden = false, kick = () => {};
const pause = (ms) => new Promise((r) => { const t = setTimeout(r, ms); kick = () => { clearTimeout(t); r(); }; });
const savePcs = () => native('save', JSON.stringify({ pcs }));
const isPc = (p) => p && /^[0-9a-f]{64}$/.test(p.pub) && typeof p.name === 'string';
const isIp = (ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split('.').every((n) => +n < 256);

async function sayOn(l, msg) {
  const r = await native('say', l.s, JSON.stringify(msg));
  if (r.picture) return { picture: r.picture };
  if (r.j === undefined) return { lost: r.error || 'none' };
  try { return JSON.parse(r.j); } catch { return { lost: 'none' }; }
}
// Opens a line to this very PC, known by its key, wherever it is. Null: not there.
async function reach(pc, ip, port = pc.port || PORT) {
  if (!isIp(ip)) return null;
  const h = await native('hello', ip, port);
  return h.pub === pc.pub ? { pc, s: h.s, ip, port } : null;
}
async function seek(pc, mine) { // where it was last, at home, over Tailscale; then by calling out
  for (const ip of new Set([pc.ip, pc.home, pc.away])) { const l = ip && (await reach(pc, ip)); if (l || mine !== turn) return l; }
  for (const f of await found()) { const l = await reach(pc, f.ip, f.port); if (l || mine !== turn) return l; }
  return null;
}
async function found() {
  const r = await native('find', window.QWS_PORT || PORT, 1300);
  const seen = new Set();
  return (Array.isArray(r) ? r : []).flatMap(({ ip, raw }) => {
    let j; try { j = JSON.parse(raw); } catch { return []; }
    if (j?.qws !== 1 || !(j.port > 0 && j.port < 65536) || (j.id && seen.has(j.id))) return [];
    seen.add(j.id);
    return [{ ip, port: j.port, name: String(j.name || ip).slice(0, 40) }];
  });
}
async function follow() {
  const mine = ++turn;
  line = null; data = null; missed = 0; status = 'finding';
  fresh();
  draw();
  while (mine === turn) {
    if (!pcs.length) return;
    if (hidden) { await pause(3_600_000); continue; }
    if (!line) {
      const l = await seek(pcs[0], mine);
      if (mine !== turn) return;
      if (!l) { status = 'lost'; draw(); await pause(2500); continue; }
      line = l;
    }
    const l = line, r = await sayOn(l, { do: 'monitor' });
    if (mine !== turn) return;
    if (r.phase) {
      missed = 0; status = 'live'; data = r;
      const at = r.at || {}, pc = l.pc, now = JSON.stringify(pc);
      Object.assign(pc, { name: String(r.pc || pc.name).slice(0, 60), ip: l.ip, port: l.port, ...(isIp(at.home?.[0] || '') ? { home: at.home[0] } : {}), away: isIp(at.away || '') ? at.away : '' });
      if (JSON.stringify(pc) !== now) savePcs();
      await more(l);
      if (mine !== turn) return;
    } else if (r.error === 'pair') { status = 'unpaired'; data = null; draw(); await pause(4000); line = null; continue; } else {
      line = null;
      if (++missed >= 3) { status = 'lost'; closeAsk(); }
    }
    draw();
    await pause(line ? 1000 : 300);
  }
}
// What the page on screen needs besides the figures.
let chat = null, rev = '', menu = null, tab = 'monitor';
const pictures = new Map();
let shownPic = '';
function fresh() { closeScreen(); all = { at: 0, list: null }; chat = null; rev = ''; menu = null; pictures.clear(); shownPic = ''; closeAsk(); hiddenAsk = ''; }
async function more(l) {
  if (tab === 'chat' && data.mayChat) {
    const r = await sayOn(l, { do: 'chat', rev });
    if (r.rev && !r.same && l.pc === pcs[0]) { rev = r.rev; chat = r; }
  }
  if (tab === 'pcs' && all.at < Date.now() - 2500) { const r = await sayOn(l, { do: 'pcs' }); if (l.pc === pcs[0]) all = { at: Date.now(), list: Array.isArray(r.pcs) ? r.pcs : null }; }
  if (tab === 'projects' && data.mayControl) { const r = await sayOn(l, { do: 'control', op: 'menu' }); if (Array.isArray(r.chats)) menu = r; }
  if (tab === 'progress') {
    const list = data.pictures || [], want = (list.find((p) => p.name === shownPic) || list.at(-1))?.name;
    if (want && !pictures.has(want)) { const r = await sayOn(l, { do: 'picture', name: want }); pictures.set(want, r.picture ? `data:image/jpeg;base64,${r.picture}` : ''); if (pictures.size > 16) pictures.delete(pictures.keys().next().value); }
  }
}
// The line to this PC as long as it is the one on screen. A line that broke is made anew: that is waited for.
async function lineTo(pc) {
  for (let i = 0; i < 40 && pc && pc === pcs[0] && status === 'live' && !line; i++) await wait(100);
  return pc && pc === pcs[0] && status === 'live' && line?.pc === pc ? line : null;
}
// ---------- all PCs ----------
// What the PC on screen knows of the others, and the phone's own look at those it is paired with.
let all = { at: 0, list: null };
const others = new Map(); // pub → { l: its line, d: its figures, at }
let round2 = false;
async function lookAround() {
  if (round2) return;
  round2 = true;
  while (tab === 'pcs' && !hidden) {
    const todo = pcs.slice(status === 'live' ? 1 : 0), one = async (p) => {
      const o = others.get(p.pub) || {};
      others.set(p.pub, o);
      for (const ip of o.l ? [0] : new Set([p.ip, p.home, p.away])) { if (ip) o.l = await reach(p, ip); if (o.l) break; }
      const r = o.l ? await sayOn(o.l, { do: 'monitor' }) : {};
      if (r.phase) { o.d = r; o.at = Date.now(); } else { o.l = null; o.d = null; }
    };
    await Promise.all([0, 1].map(async () => { while (todo.length) { await one(todo.shift()); draw(); } })); // two at a time: the rest of the app goes on
    draw();
    await wait(3000);
  }
  round2 = false;
}
function everyPc() {
  const out = [], known = new Map(pcs.map((p) => [p.name, p])), own = status === 'live' ? pcs[0] : null;
  if (own && data) out.push({ ...data, name: own.name, pc: own, on: true, waiting: !!data.ask }); // what a PC sends never replaces which one it is
  for (const p of pcs) if (p !== own) { const o = others.get(p.pub); out.push({ ...(o?.d || {}), name: p.name, pc: p, on: !!o?.d, looked: !!o, waiting: !!o?.d?.ask }); }
  if (own) for (const x of all.list || []) if (!x.here && !known.has(x.name)) out.push({ ...x, pc: null, looked: true });
  return out;
}

// Something the user decided, for the PC that was on screen then. Once: never again by itself.
const sent = new Set(); // what is on its way: a second tap on the same adds nothing
async function order(msg, pc) {
  const same = JSON.stringify(msg);
  if (sent.has(same)) return null;
  sent.add(same);
  try { return await send(msg, pc); } finally { sent.delete(same); }
}
async function send(msg, pc) {
  const slow = setTimeout(() => toast('Sending…'), 800), l = await lineTo(pc), r = l && (await sayOn(l, msg));
  clearTimeout(slow);
  if ($('toast').textContent === 'Sending…') $('toast').hidden = true;
  if (!l) { toast('Not sent: the PC is not there.'); return null; }
  if (r.lost) { toast('It did not get through. Look whether it happened, then try again.'); return null; }
  if (r.error) { toast(r.error); return r; }
  if (r.note) toast(r.note);
  kick();
  return r;
}

// ---------- the pages ----------
const n = (x) => (Number.isFinite(+x) ? +x : 0);
const kilo = (x) => (n(x) >= 1000 ? `${Math.round(n(x) / 1000)}K` : `${n(x)}`);
const rate = (mb) => (n(mb) >= 1000 ? `${(n(mb) / 1000).toFixed(1)} GB/s` : `${Math.round(n(mb))} MB/s`);
const time = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);
const NS = 'http://www.w3.org/2000/svg';
function svg(cls, w, h, shapes) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('class', cls); s.setAttribute('viewBox', `0 0 ${w} ${h}`); s.setAttribute('preserveAspectRatio', 'none');
  for (const [tag, at] of shapes) { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); s.append(e); }
  return s;
}
function graph(list, top) {
  const v = (list || []).map(n), max = top || Math.max(1, ...v);
  if (v.length < 2) return null;
  const pts = v.map((y, i) => `${(i / (v.length - 1)) * 100},${33 - (Math.min(y, max) / max) * 31}`).join(' ');
  return svg('line', 100, 34, [['polygon', { points: `0,34 ${pts} 100,34`, fill: '#8b6cff33' }], ['polyline', { points: pts, fill: 'none', stroke: '#8b6cff', 'stroke-width': 1.6, 'vector-effect': 'non-scaling-stroke' }]]);
}
const bar = (share) => { const i = el('i'); i.style.width = `${Math.max(0, Math.min(1, share || 0)) * 100}%`; return el('div', { class: `bar${share > 0.9 ? ' full' : ''}` }, i); };
const card = (...kids) => el('div', { class: 'card' }, ...kids);
const row = (a, b, hot) => el('div', { class: 'row' }, el('span', { text: a }), el('span', { text: b, class: hot ? 'hot' : '' }));
const tile = (title, big, small, ...kids) => card(el('h3', { text: title }), el('div', { class: 'big', text: big }), el('div', { class: 'small', text: small }), ...kids);

const PAGES = {
  pcs() {
    const line2 = (name, share, right) => el('div', { class: 'gline' }, el('span', { text: name }), bar(share / 100), el('span', { text: right }));
    return everyPc().map((x) => {
      const b = el('button', { class: `card pc${x.waiting ? ' waits' : ''}${x.on ? '' : ' gone'}`, onclick: () => { if (!x.pc) return toast(`The phone is not paired with ${x.name}. Tap the name at the top, then “Another PC”.`); tab = 'monitor'; if (x.pc !== pcs[0]) { pcs = [x.pc, ...pcs.filter((p) => p !== x.pc)]; savePcs(); follow(); } else { draw(); kick(); } } },
        el('div', { class: 'row' }, el('b', { class: 'name', text: x.name }), el('span', { text: !x.on ? (x.looked ? 'not there' : 'looking…') : x.busy || x.waiting ? x.model || '' : 'nothing running' })),
        x.on ? el('div', { class: 'small', text: [x.project, x.title, x.busy && !x.waiting ? x.label : ''].filter(Boolean).join(' · ') }) : null,
        ...(x.on ? (x.gpus || []).map((g) => line2(g.name || 'Graphics', n(g.util), `${n(g.util)}%${n(g.temp) ? ` · ${n(g.temp)} °C` : ''}`)) : []),
        x.on && x.cpu ? line2('CPU', n(x.cpu.pct), `${n(x.cpu.pct)}%${n(x.cpu.temp) ? ` · ${n(x.cpu.temp)} °C` : ''}`) : null,
        x.waiting ? el('div', { class: 'asks', text: 'Waiting for your answer. Tap to open.' }) : null);
      b.dataset.id = x.pc?.pub || x.name;
      return b;
    });
  },
  monitor(d) {
    const w = d.write || {}, r = d.read || {}, c = d.context || {}, speed = (x) => (n(x) ? `${n(x)} tok/s` : '–'), stats = (x) => (n(x.max) ? `avg ${n(x.avg)} · max ${n(x.max)}` : 'after the first step');
    return [
      card(el('div', { class: 'name', text: d.label || '' }), el('div', { class: 'small', text: [d.model, d.node && `on ${d.node}`, d.seconds && time(n(d.seconds)), n(d.steps) && `${d.steps} steps`].filter(Boolean).join(' · ') }), d.plan?.total ? [el('div', { class: 'row' }, el('span', { text: d.plan.step || 'Plan' }), el('b', { text: `${n(d.plan.done)}/${n(d.plan.total)}` })), bar(n(d.plan.done) / n(d.plan.total) * 0.9)] : null),
      el('div', { class: 'two' }, tile('Writing', speed(n(w.now) || w.last), stats(w), graph(w.line)), tile('Reading', speed(r.last), stats(r))),
      card(el('h3', { text: 'Context' }), el('div', { class: 'row' }, el('b', { text: `${kilo(c.used)} of ${kilo(c.size)}` }), el('span', { text: n(c.size) ? `${Math.round(n(c.used) / n(c.size) * 100)}%` : '' })), bar(n(c.size) ? n(c.used) / n(c.size) : 0)),
      ...(d.gpus || []).map((g) => card(el('div', { class: 'row' }, el('b', { class: 'name', text: g.name || 'Graphics card' }), el('span', { class: 'small', text: g.part || '' })), g.doing ? el('div', { class: 'doing', text: g.doing }) : null, row('Load', `${n(g.util)}%`), graph(g.line, 100), row('Memory', `${(n(g.used) / 1024).toFixed(1)} of ${Math.round(n(g.total) / 1024)} GB`), bar(n(g.total) ? n(g.used) / n(g.total) : 0), row('Heat', `${n(g.temp)} °C`, n(g.temp) >= 85), n(g.watts) ? row('Power', n(g.limit) ? `${n(g.watts)} of ${n(g.limit)} W` : `${n(g.watts)} W`) : null, row('To card', rate(g.toCard)))),
      d.cpu ? card(el('div', { class: 'row' }, el('b', { class: 'name', text: 'Processor' }), el('span', { text: `${n(d.cpu.pct)}%${n(d.cpu.temp) ? ` · ${n(d.cpu.temp)} °C` : ''}`, class: n(d.cpu.temp) >= 90 ? 'hot' : '' })), svg('cores', (d.cpu.cores || []).length * 10 || 1, 44, (d.cpu.cores || []).flatMap((v, i) => [['rect', { x: i * 10 + 1, y: 0, width: 8, height: 44, fill: '#121215' }], ['rect', { x: i * 10 + 1, y: 44 - n(v) * 0.44, width: 8, height: n(v) * 0.44, fill: n(v) >= 90 ? '#e2b23e' : '#8b6cff' }]]))) : null,
      d.memory ? card(row('Memory', `${n(d.memory.used)} of ${n(d.memory.total)} GB`), bar(n(d.memory.total) ? n(d.memory.used) / n(d.memory.total) : 0), d.disk ? row('Disk', `read ${rate(d.disk.read)} · write ${rate(d.disk.write)}`) : null) : null
    ];
  },
  progress(d) {
    const list = d.pictures || [], p = list.find((x) => x.name === shownPic) || list.at(-1), src = p && pictures.get(p.name), steps = d.plan?.steps || [];
    return [
      p ? [src ? el('img', { class: 'pic', src, alt: p.label || '', onclick: () => photo(src) }) : el('div', { class: 'card center', text: src === '' ? 'This picture is gone.' : 'Loading the picture…' }),
        el('div', { class: 'strip' }, ...[...list].reverse().map((x) => el('button', { text: x.label || x.name, class: x === p ? 'on' : '', onclick: () => { shownPic = x === list.at(-1) ? '' : x.name; draw(); kick(); } })))]
        : el('div', { class: 'card center', text: 'Pictures of the work appear here.' }),
      steps.length ? card(el('h3', { text: `Plan · ${n(d.plan.done)} of ${n(d.plan.total)} done` }), ...steps.map((s) => el('div', { class: `step s${n(s.state)}` }, el('i', { text: ['·', '>', '+'][n(s.state)] || '·' }), el('span', { text: s.text })))) : null,
      d.activity ? el('div', { class: 'small', text: d.activity }) : null
    ].flat();
  },
  chat(d) {
    if (!d.mayChat) return [may('chat')];
    if (!chat) return [el('div', { class: 'center', text: 'Loading the chat…' })];
    return chat.entries?.length ? chat.entries.map((e) => (e.w === 'step' ? el('div', { class: `msg tool s${n(e.s)}` }, el('i'), el('span', { text: e.t }), el('small', { text: e.m || '' })) : el('div', { class: `msg ${{ user: 'user', error: 'error', note: 'note' }[e.w] || 'qwen'}`, text: e.t }))) : [el('div', { class: 'center', text: 'Nothing was written here yet.' })];
  },
  projects(d) {
    if (!d.mayControl) return [may('steers')];
    if (!menu) return [el('div', { class: 'center', text: 'Loading…' })];
    const on = pcs[0], item = (x, side, op) => {
      const b = el('button', { class: `item${x.open ? ' on' : ''}`, onclick: () => order({ do: 'control', op, id: x.id }, on) }, el('span', { text: x.title || x.name }), el('small', { text: side || '' }));
      b.dataset.id = x.id; // two may look the same: draw() sees by this that they changed places
      return b;
    };
    return [el('h2', { text: `Chats${menu.project ? ` in ${menu.project}` : ''}` }), el('button', { class: 'item plain', text: '+ New chat', onclick: () => order({ do: 'control', op: 'newchat' }, on) }), ...menu.chats.map((c) => item(c, c.busy ? 'working' : c.when, 'openchat')),
      el('h2', { text: 'Projects' }), el('button', { class: 'item plain', text: '+ New project', onclick: () => newProject(on) }), ...(menu.projects || []).map((p) => item(p, p.in, 'openproject'))];
  },
  screen(d) {
    if (!d.mayScreen) return [may('screen')];
    return [el('div', { class: 'center' }, el('b', { text: `The screen of ${pcs[0].name}` }), 'See it, tap to click, and type. A sign is shown on the PC meanwhile.'), el('button', { class: 'btn go', text: 'Open the screen', onclick: () => openScreen(pcs[0]) })];
  }
};
const may = (what) => el('div', { class: 'center' }, el('b', { text: 'Not allowed for this phone' }), `On the PC: QWS → Settings → Remote sessions → tick “${what}” for this phone.${what === 'steers' ? ' This needs QWS 0.85 or newer there.' : what === 'screen' ? ' This needs QWS 0.89 or newer there. Whoever holds the phone can then do what you can do at the PC.' : ''}`);
// Drawn, not letters: a phone's font may not have them.
const icon = (...d) => svg('icon', 24, 24, d.map((p) => ['path', { d: p, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }]));
const TABS = [['pcs', ['M3 5h11v9H3z', 'M6 18h5', 'M17 9h4v9h-7v-1'], 'All PCs'], ['monitor', ['M3 13h4l3-8 4 14 3-6h4'], 'Monitor'], ['progress', ['M4 5h16v14H4z', 'M4 16l5-5 4 4 3-3 4 4'], 'Progress'], ['chat', ['M4 5h16v11H10l-5 4v-4H4z'], 'Chat'], ['projects', ['M3 7a2 2 0 012-2h4l2 3h8a2 2 0 012 2v7a2 2 0 01-2 2H5a2 2 0 01-2-2z'], 'Projects'], ['screen', ['M3 5h18v11H3z', 'M9 20h6', 'M12 16v4'], 'Screen']];

let before = '', drawnTab = '';
function draw() {
  const d = data, pc = pcs[0], live = status === 'live' && d;
  $('pcname').textContent = pc?.name || 'QWS Monitor';
  $('dot').className = !live ? (pc ? 'off' : '') : d.ask ? 'wait' : d.busy ? 'work' : '';
  $('phase').textContent = live ? d.label || '' : pc ? { finding: 'Looking…', lost: 'Not there', unpaired: 'Not allowed' }[status] || '' : '';
  $('stop').hidden = !(live && d.busy && d.mayControl);
  $('tabs').hidden = !pc;
  $('tabs').replaceChildren(...TABS.map(([k, i, t]) => el('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; if (k === 'pcs') { all.at = 0; lookAround(); } draw(); kick(); } }, icon(...i), t)));
  $('write').hidden = !(live && tab === 'chat' && d.mayWrite);
  const ask = live && d.ask;
  $('banner').hidden = !(ask && (!d.mayAnswer || hiddenAsk === ask.id));
  $('banner').textContent = ask && !d.mayAnswer ? 'QWS is asking something. Answer on the PC.' : 'QWS is waiting for your answer';
  if (ask && d.mayAnswer && hiddenAsk !== ask.id) showAsk(ask, pc); else if (!ask) closeAsk();
  const kids = (!pc ? [el('div', { class: 'center' }, el('b', { text: 'Connect to QWS' }), 'QWS has to be open on your PC, with “Show the monitor on other devices” switched on (Settings → Remote sessions).'), el('button', { class: 'btn go', text: 'Find my PC', onclick: addPc })]
    : tab === 'pcs' ? PAGES.pcs() : live ? PAGES[tab](d)
      : status === 'unpaired' ? [el('div', { class: 'center' }, el('b', { text: 'This PC does not know the phone any more' }), 'It was removed in the settings of QWS.'), el('button', { class: 'btn go', text: 'Pair again', onclick: addPc })]
        : [el('div', { class: 'center' }, el('b', { text: status === 'lost' ? `${pc.name} is not there` : `Looking for ${pc.name}…` }), status === 'lost' ? 'The phone keeps looking, at home and over Tailscale. Is QWS open, and is Tailscale on when you are away?' : '')]).flat().filter(Boolean);
  const main = $('page'), low = main.scrollHeight - main.scrollTop - main.clientHeight < 60, same = drawnTab === tab;
  const box = el('div', {}, ...kids), now = `${tab}${box.innerHTML}`;
  if (now === before) return;
  before = now;
  const at = main.scrollTop, side = main.querySelector('.strip')?.scrollLeft || 0;
  main.replaceChildren(...box.childNodes);
  if (main.querySelector('.strip')) main.querySelector('.strip').scrollLeft = side;
  main.scrollTop = tab === 'chat' && (low || !same) ? main.scrollHeight : same ? at : 0;
  drawnTab = tab;
}

// ---------- sheets ----------
let sheetOf = '', onBack = null;
function sheet(kind, kids, { back = closeSheet, cls = '' } = {}) {
  sheetOf = kind; onBack = back;
  $('sheet').className = cls; $('sheet').replaceChildren(...kids.flat().filter(Boolean));
  $('sheet').hidden = $('shade').hidden = false;
}
function closeSheet() { sheetOf = ''; onBack = null; $('sheet').hidden = $('shade').hidden = true; $('sheet').replaceChildren(); }
const button = (text, cls, onclick) => el('button', { class: `btn ${cls}`, text, onclick });
function photo(src) { const s = el('div', { class: 'scroll' }, el('img', { src, onclick: () => $('sheet').classList.toggle('zoom') })); sheet('photo', [s, el('div', { class: 'btns' }, button('Close', '', closeSheet))], { cls: 'photo' }); }
let toastTimer;
function toast(text) { $('toast').textContent = text; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500); }

// What QWS asks. Word for word what is shown goes back with the answer.
let asked = '', hiddenAsk = '', answered = '';
function closeAsk() { asked = ''; if (sheetOf === 'ask') closeSheet(); }
function showAsk(a, on) {
  const key = JSON.stringify(a);
  if (asked === key || answered === a.id || (sheetOf && sheetOf !== 'ask')) return;
  asked = key;
  const later = () => { hiddenAsk = a.id; closeAsk(); draw(); };
  const give = async (value) => { answered = a.id; closeAsk(); const r = await order({ do: 'answer', id: a.id, value, shown: a }, on); if (!r || r.error) { answered = ''; hiddenAsk = a.id; } draw(); };
  const opts = { back: later, cls: 'ask' }, born = Date.now();
  const calm = (f) => () => { if (Date.now() - born > 600) f(); }; // it comes by itself: a tap that was meant for what was there before does not count
  if (a.kind === 'question') {
    const values = (a.questions || []).map(() => '');
    const send = button('Send', 'go', () => give(values.map((v) => v.trim())));
    const check = () => { send.disabled = values.some((v) => !v.trim()); };
    check();
    return sheet('ask', [el('div', { class: 'over', text: 'Qwen asks' }), el('h1', { text: a.title }), el('div', { class: 'scroll' }, ...(a.questions || []).map((q, i) => {
      const own = el('input', { placeholder: 'Write an answer…', oninput: () => { values[i] = own.value; picks.forEach((p) => p.classList.remove('on')); check(); } });
      const picks = (q.options || []).map((o) => el('button', { class: 'item', onclick: () => { values[i] = o; own.value = ''; picks.forEach((p, k) => p.classList.toggle('on', q.options[k] === o)); check(); } }, el('span', { text: o })));
      return el('div', {}, el('p', { text: q.text }), ...picks, own);
    })), el('div', { class: 'btns' }, button('Later', '', calm(later)), button('Skip', '', calm(() => give(null))), send)], opts);
  }
  const text = String(a.text || ''), code = el('div', { class: 'scroll code' }, ...text.split('\n').map((l) => el('div', { text: l })));
  let seen = 0, whole = 0, tall = 0, end = 0, sure = 0; // seen: down to where, in pixels; whole: how many lines that is
  const allow = button('Allow', 'go', () => {
    if (!end || Date.now() - end < 600) return;
    if (a.warn && !sure) { sure = Date.now(); allow.textContent = 'Press again to allow'; allow.classList.add('sure'); return; }
    if (a.warn && Date.now() - sure < 500) return;
    give(true);
  });
  const far = el('p', { class: 'far', text: 'Scroll to the end to allow it.' });
  const look = () => { // Allow comes when every line was on screen
    if (asked !== key || !code.clientHeight) return;
    const foot = (k) => (k ? code.children[k - 1].getBoundingClientRect().bottom - code.getBoundingClientRect().top + code.scrollTop : 0);
    if (tall && tall !== code.scrollHeight && !end) seen = foot(whole); // the phone was turned: the lines are broken elsewhere now
    tall = code.scrollHeight;
    if (code.scrollTop <= seen + 2) seen = Math.max(seen, code.scrollTop + code.clientHeight);
    else if (code.scrollTop + code.clientHeight >= code.scrollHeight - 2 && !end) far.textContent = 'Part of it went by too fast. Scroll back a little.';
    while (whole < code.children.length && foot(whole + 1) <= seen + 1) whole++;
    if (!end && seen >= code.scrollHeight - 2) { end = Date.now(); allow.disabled = false; far.hidden = true; }
  };
  allow.disabled = true;
  code.onscroll = look;
  sheet('ask', [el('div', { class: 'over', text: 'QWS asks for your approval' }), el('h1', { text: a.title }), code, a.onPC || a.warn ? el('p', { class: 'warn', text: a.onPC || a.warn }) : null, a.onPC ? null : far, el('div', { class: 'btns' }, button('Later', '', calm(later)), button('Reject', 'no', calm(() => give(false))), a.onPC ? null : allow)], opts);
  new ResizeObserver(look).observe(code);
  requestAnimationFrame(() => requestAnimationFrame(look));
}

function newProject(on) {
  const name = el('input', { placeholder: 'Name', maxLength: 60 });
  const go = (github) => async () => { if (!name.value.trim()) return name.focus(); closeSheet(); await order({ do: 'control', op: 'newproject', name: name.value.trim(), github }, on); };
  sheet('new', [el('h1', { text: 'New project' }), el('p', { class: 'small', text: `It becomes a folder in “QWS Projects” on ${on?.name || 'the PC'}.` }), name, el('div', { class: 'btns' }, button('Only on the PC', 'go', go(''))), el('div', { class: 'btns' }, button('GitHub, private', '', go('private')), button('GitHub, public', '', go('public'))), el('p', { class: 'small', text: 'GitHub asks once more before anything is made there.' })]);
  name.focus();
}
function choosePc() {
  sheet('pcs', [el('h1', { text: 'Your PCs' }), el('div', { class: 'scroll' }, ...pcs.map((p, i) => el('button', { class: `item${i ? '' : ' on'}`, onclick: () => { closeSheet(); if (i) { pcs = [p, ...pcs.filter((x) => x !== p)]; savePcs(); } follow(); } }, el('span', { text: p.name }), el('small', { text: p.away ? 'also over Tailscale' : p.ip }))), el('button', { class: 'item plain', text: '+ Another PC', onclick: addPc })),
    el('div', { class: 'btns' }, pcs.length ? button(`Forget ${pcs[0].name}`, 'no', () => sheet('forget', [el('h1', { text: `Forget ${pcs[0].name}?` }), el('p', { text: 'To use it again, you pair it again. Remove the phone in the settings of QWS as well.' }), el('div', { class: 'btns' }, button('Keep it', '', closeSheet), button('Forget', 'no', () => { pcs.shift(); savePcs(); closeSheet(); follow(); }))])) : null, button('Close', '', closeSheet))]);
}

// ---------- pairing ----------
let pairing = 0;
async function addPc() {
  const mine = ++pairing, list = el('div', { class: 'scroll' }), ip = el('input', { placeholder: 'or its address: 192.168.1.20', inputMode: 'decimal' });
  const stop = () => { pairing++; closeSheet(); kick(); };
  const go = (f) => pair(f, ++pairing, stop);
  sheet('add', [el('h1', { text: 'Find your PC' }), list, ip, el('p', { class: 'small', text: 'Away from home: turn on Tailscale and enter the PC’s Tailscale address.' }), el('div', { class: 'btns' }, button('Cancel', '', stop), button('Connect', 'go', () => { const t = ip.value.trim(); if (isIp(t)) go({ ip: t, port: window.QWS_PORT || PORT, name: t }); else toast('An address looks like 192.168.1.20'); }))], { back: stop });
  while (mine === pairing) {
    const f = await found();
    if (mine !== pairing) return;
    list.replaceChildren(...(f.length ? f.map((x) => el('button', { class: 'item', onclick: () => go(x) }, el('span', { text: x.name }), el('small', { text: x.ip }))) : [el('p', { text: 'Looking for QWS on this network…' })]));
    await wait(1500);
  }
}
async function pair(f, mine, stop) {
  const say = (title, ...kids) => sheet('pair', [el('h1', { text: title }), ...kids, el('div', { class: 'btns' }, button('Cancel', '', stop))], { back: stop });
  say(`Asking ${f.name}…`);
  let l = null, compared = '', gone = 0;
  while (mine === pairing) {
    if (!l) {
      const h = await native('hello', f.ip, f.port);
      if (mine !== pairing) return;
      if (!h.pub) { if (++gone >= 4) return say(`No answer from ${f.name}`, el('p', { text: 'Is QWS open there, with “Show the monitor on other devices” switched on?' })); await wait(2200); continue; }
      gone = 0; compared = '';
      l = { s: h.s, pub: h.pub, pin: h.pin };
    }
    const r = await sayOn(l, { do: 'pair', name: 'Phone' });
    if (mine !== pairing) return;
    if (r.lost) { l = null; await wait(2200); continue; }
    const name = String(r.pc || f.name).slice(0, 60), big = () => el('div', { class: 'pin', text: `${l.pin.slice(0, 3)} ${l.pin.slice(3)}` });
    if (r.state === 'waiting') { if (compared !== l.pin) { compared = l.pin; say(`${name} is asking`, big(), el('p', { text: 'Is the same number shown in QWS? Then allow it there.' })); } } // always our own digits
    else if (r.state === 'busy') say(`${name} is busy with another request`, el('p', { text: 'This goes on by itself.' }));
    else if (r.state === 'refused') return say(`${name} did not allow it`, el('p', { text: 'You can ask again in a minute.' }));
    else if (r.state === 'allowed') {
      const old = pcs.find((p) => p.pub === l.pub);
      const keep = () => { pairing++; closeSheet(); const pc = old || { pub: l.pub, home: '', away: '' }; Object.assign(pc, { name, ip: f.ip, port: f.port }); pcs = [pc, ...pcs.filter((p) => p !== pc)].slice(0, 12); savePcs(); follow(); };
      if (old) return keep();
      if (compared !== l.pin) return say('Remove this phone in QWS first', el('p', { text: `${name} knows this phone, but this phone does not know it. In QWS: Settings → Remote sessions → remove “Phone”. Then pair again.` }));
      const since = Date.now();
      return sheet('pair', [el('h1', { text: `${name} says you allowed this phone` }), big(), el('p', { text: 'Did QWS show this same number, and did you allow it there?' }), el('div', { class: 'btns' }, button('No', 'no', stop), button('Yes, the same', 'go', () => { if (Date.now() - since > 700) keep(); }))], { back: stop });
    } else { l = null; await wait(2200); continue; }
    await wait(1000);
  }
}

// ---------- the PC's screen ----------
// Two lines of their own to the same PC, so that a tap never waits for a picture. What is seen is
// moved and zoomed at once; the sharp picture of that part comes after it. A tap goes to the
// screen it was made on, and only while that very PC is shown.
const glass = $('glass');
let view = null; // { pc, id, screens, z, ox, oy, pic: {…}, run }
const KEYS = [['Enter', 'enter'], ['Esc', 'esc'], ['Tab', 'tab'], ['Delete back', 'back'], ['Del', 'del'], ['Left', 'left'], ['Up', 'up'], ['Down', 'down'], ['Right', 'right'], ['Windows', 'win'], ['Copy', 'c', 'ctrl'], ['Paste', 'v', 'ctrl'], ['Undo', 'z', 'ctrl'], ['All', 'a', 'ctrl'], ['Save', 's', 'ctrl'], ['Next window', 'tab', 'alt'], ['Close window', 'f4', 'alt'], ['Page up', 'pageup'], ['Page down', 'pagedown'], ['F5', 'f5']];
function closeScreen() {
  if (!view) return;
  view.run = false;
  view = null;
  $('screen').hidden = true;
  for (const i of ['whole', 'part']) { $(i).removeAttribute('src'); $(i).hidden = true; }
}
let opening = false;
async function openScreen(pc) {
  if (opening || view) return;
  opening = true;
  const l = await lineTo(pc), r = l ? await sayOn(l, { do: 'screen', op: 'list' }) : {};
  opening = false;
  if (!l) return toast('The PC is not there.');
  if (view || pc !== pcs[0] || !Array.isArray(r.screens) || !r.screens.length) return toast(r.error || 'No screen was found.');
  const v = view = { pc, screens: r.screens, id: (r.screens.find((x) => x.main) || r.screens[0]).id, z: 1, ox: 0, oy: 0, run: true, eyes: null, hands: null, queue: [], sending: false, live: false, still: 0, wake() {} }; // live: what is on the glass is this screen, just now
  $('screen').hidden = false;
  $('keys').hidden = $('typing').hidden = true;
  $('keys').replaceChildren(...KEYS.map(([t, k, mod]) => el('button', { text: t, onclick: () => send2({ t: 'key', k, mods: mod ? [mod] : [] }) })));
  tools();
  fit();
  toast('Tap: click. Hold: right click. Hold and move: drag. Two fingers: scroll or zoom.');
  for (let first = true; v.run; first = false) {
    if (v !== view) return;
    if (hidden) { v.live = false; await wait(400); continue; }
    const t0 = Date.now(), ok = await look2(v, first);
    if (!ok) v.live = false;
    // Where nothing moves, a picture a second is enough; a finger on the glass wakes it.
    if (v.run && v === view) await Promise.race([wait(Math.max(ok ? 60 : 900, (v.still > 5 ? 1000 : 280) - (Date.now() - t0))), new Promise((go) => { v.wake = ok ? go : () => {}; })]);
  }
}
const shown = (v) => v.screens.find((x) => x.id === v.id);
function fit() { const v = view, s = shown(v), w = glass.clientWidth, h = glass.clientHeight; v.min = Math.min(w / s.w, h / s.h); v.z = v.min; v.ox = (w - s.w * v.z) / 2; v.oy = (h - s.h * v.z) / 2; $('whole').hidden = $('part').hidden = true; v.again = true; v.live = false; v.still = 0; v.wake(); $('veil').textContent = 'Loading the screen…'; }
function keep() { // never lost outside
  const v = view, s = shown(v), W = glass.clientWidth, H = glass.clientHeight, w = s.w * v.z, h = s.h * v.z;
  v.ox = w <= W ? (W - w) / 2 : Math.min(0, Math.max(W - w, v.ox));
  v.oy = h <= H ? (H - h) / 2 : Math.min(0, Math.max(H - h, v.oy));
  v.still = 0;
  v.wake(); // another part: its own picture
  place();
}
function place() {
  const v = view, s = shown(v);
  for (const i of ['whole', 'part']) { const e = $(i), r = e.at; if (r) { e.style.width = `${r.w * s.w * v.z}px`; e.style.height = `${r.h * s.h * v.z}px`; e.style.transform = `translate(${v.ox + r.x * s.w * v.z}px, ${v.oy + r.y * s.h * v.z}px)`; } }
}
function seen(v) { // the part of the screen that is on the glass
  const s = shown(v), W = s.w * v.z, H = s.h * v.z, x = Math.max(0, -v.ox / W), y = Math.max(0, -v.oy / H);
  return { x, y, w: Math.min(1 - x, glass.clientWidth / W), h: Math.min(1 - y, glass.clientHeight / H) };
}
// A line for the screen: { s } of this very PC, or null. It is made anew when it broke.
async function side(v, which) {
  if (!v[which]) { const l = line?.pc === v.pc ? line : null; v[which] = l && (await reach(v.pc, l.ip, l.port)); }
  return v.run && v === view ? v[which] : null;
}
async function look2(v, first) {
  const l = await side(v, 'eyes');
  if (!l) { if (v.run) $('veil').textContent = 'Connecting…'; return false; }
  const r = seen(v), all = r.w > 0.98 && r.h > 0.98, id = v.id, again = v.again || first, px = Math.round(Math.min(1920, glass.clientWidth * Math.min(2, window.devicePixelRatio || 1) * 1.1));
  v.again = false;
  const t0 = Date.now(), a = await sayOn(l, { do: 'screen', op: 'shot', id, ...(all ? { x: 0, y: 0, w: 1, h: 1 } : r), px, fresh: again });
  if (!v.run || v !== view) return false;
  if (a.lost) { v.eyes = null; v.again = true; $('veil').textContent = 'Connecting…'; return false; }
  if (a.gone) { // that screen was unplugged
    const n2 = await sayOn(l, { do: 'screen', op: 'list' });
    if (!v.run || v !== view) return false;
    if (!n2.screens?.length) { closeScreen(); toast('That screen is not there any more.'); return false; }
    v.screens = n2.screens;
    if (!shown(v)) v.id = (v.screens.find((x) => x.main) || v.screens[0]).id;
    v.queue = [];
    fit(); tools();
    return false;
  }
  if (a.error) {
    v.again = true;
    if (a.stopped || /may not/.test(a.error)) { closeScreen(); toast('The screen was stopped on the PC.'); return false; }
    $('veil').textContent = a.error; $('whole').hidden = $('part').hidden = true;
    return false;
  }
  if (id !== v.id) return true;
  const good = { ...(all ? { x: 0, y: 0, w: 1, h: 1 } : r), at: t0 }; // what was seen, and when it was asked for
  if (a.same) { v.still++; v.live = !$('whole').hidden || !$('part').hidden; v.good = good; return true; }
  if (!a.picture) return false;
  v.still = 0;
  const e = $(all ? 'whole' : 'part');
  await new Promise((ok) => { const i = new Image(); i.onload = i.onerror = ok; i.src = `data:image/jpeg;base64,${a.picture}`; e.next = i.src; }); // no flicker
  if (!v.run || v !== view || id !== v.id) return false;
  e.src = e.next; e.at = all ? { x: 0, y: 0, w: 1, h: 1 } : r; e.hidden = false;
  if (all) $('part').hidden = true;
  v.live = true;
  v.good = good;
  $('veil').textContent = '';
  place();
  return true;
}
// What the fingers did, in order, a few at a time. Never sent twice: a click that may have got through is not made again.
async function send2(...events) {
  const v = view;
  if (!v) return;
  v.still = 0;
  v.wake();
  const moving = events.length === 1 && events[0].t === 'move' && v.queue.at(-1)?.t === 'move'; // only the newest place counts
  if (moving) v.queue.pop();
  v.queue.push(...events.map((e) => ({ ...e, id: v.id, at: Date.now() })));
  if (v.sending) return;
  v.sending = true;
  while (v.run && v.queue.length) {
    // What waited behind a slow line was meant for a screen that has changed since.
    const now = v.queue.filter((e) => e.t === 'up' || Date.now() - e.at < 1500);
    if (now.length < v.queue.length) toast('The line was slow, so that was not sent. Look what the screen shows.');
    v.queue = now;
    if (!now.length) break;
    const id = v.queue[0].id, n2 = v.queue.findIndex((e) => e.id !== id), some = v.queue.splice(0, Math.min(40, n2 < 0 ? 40 : n2)), l = await side(v, 'hands');
    const r = l ? await sayOn(l, { do: 'screen', op: 'input', id, events: some.map(({ id: _i, at: _t, ...e }) => e) }) : { lost: 1 };
    if (!v.run) return;
    if (r.lost) { v.hands = null; v.queue = []; toast('It did not get through. Look what the screen shows.'); } else if (r.error || r.note) { toast(r.error || r.note); if (r.error) v.queue = []; if (r.stopped) closeScreen(); }
  }
  v.sending = false;
}
function tools() {
  const v = view, b = (text, on, onclick) => el('button', { text, class: on ? 'on' : '', onclick });
  $('tools').replaceChildren(
    b('Keys', !$('keys').hidden, () => { $('keys').hidden = !$('keys').hidden; tools(); keep(); }),
    b('Type', !$('typing').hidden, () => { $('typing').hidden = !$('typing').hidden; tools(); keep(); if (!$('typing').hidden) $('typed').focus(); }),
    b('Fit', false, fit),
    ...(v.screens.length > 1 ? v.screens.map((s, i) => b(`Screen ${i + 1}`, s.id === v.id, () => { v.id = s.id; fit(); tools(); })) : []),
    el('button', { text: 'Close', class: 'end', onclick: closeScreen }));
}
$('typing').onsubmit = (e) => { e.preventDefault(); const t = $('typed').value; if (t) send2({ t: 'text', s: t }); else send2({ t: 'key', k: 'enter', mods: [] }); $('typed').value = ''; };
{ // the fingers
  let g = null, tapAt = null, holding = null;
  const spot = (t) => { const r = glass.getBoundingClientRect(); return { x: t.clientX - r.left, y: t.clientY - r.top }; };
  // Where on the PC's screen a finger is. A press counts only where a picture of the last seconds shows what is there.
  const on = (p, press = true) => {
    const v = view, s = shown(v), x = (p.x - v.ox) / (s.w * v.z), y = (p.y - v.oy) / (s.h * v.z), g2 = v.good;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    if (press && !(v.live && g2 && Date.now() - g2.at < 3500 && x >= g2.x && x <= g2.x + g2.w && y >= g2.y && y <= g2.y + g2.h)) return null;
    return { x, y };
  };
  const ring = (p, cls) => { const r = $('ring'); r.className = ''; r.style.left = `${p.x}px`; r.style.top = `${p.y}px`; void r.offsetWidth; r.className = cls; };
  const two = (t) => { const a = spot(t[0]), b = spot(t[1]); return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  glass.ontouchstart = (e) => {
    e.preventDefault();
    if (!view) return;
    clearTimeout(holding);
    if (e.touches.length === 1) {
      const p = spot(e.touches[0]);
      g = { kind: 'tap', from: p, p, ox: view.ox, oy: view.oy };
      holding = setTimeout(() => { if (g?.kind === 'tap') { g.kind = 'hold'; ring(g.from, 'hold'); } }, 480);
    } else if (g?.kind === 'drag') return; else { const c = two(e.touches); g = { kind: 'two', c, from: c, z: view.z, at: on(c) }; $('ring').className = ''; }
  };
  glass.ontouchmove = (e) => {
    e.preventDefault();
    const v = view;
    if (!g || !v) return;
    if (e.touches.length === 1 && g.kind !== 'two') {
      const p = spot(e.touches[0]), far = Math.hypot(p.x - g.from.x, p.y - g.from.y) > 11;
      g.p = p;
      if (g.kind === 'tap' && far) { clearTimeout(holding); g.kind = 'pan'; }
      if (g.kind === 'hold' && far) { const a = on(g.from); if (!a) { g = null; return; } g.kind = 'drag'; send2({ t: 'down', b: 'l', ...a }); }
      if (g.kind === 'drag') { const a = on(p, false); if (a) send2({ t: 'move', ...a }); ring(p, 'hold'); }
      if (g.kind === 'pan') { v.ox = g.ox + p.x - g.from.x; v.oy = g.oy + p.y - g.from.y; keep(); }
    } else if (e.touches.length === 2 && g.kind !== 'drag') {
      const c = two(e.touches);
      if (g.kind === 'two') { if (Math.abs(c.d / g.from.d - 1) > 0.12) g.kind = 'zoom'; else if (Math.hypot(c.x - g.from.x, c.y - g.from.y) > 14) g.kind = 'wheel'; }
      if (g.kind === 'zoom') {
        const z = Math.min(Math.max(v.min * 8, 2), Math.max(v.min, v.z * (c.d / g.c.d)));
        v.ox = c.x - (g.c.x - v.ox) * (z / v.z); v.oy = c.y - (g.c.y - v.oy) * (z / v.z); v.z = z;
        keep();
      }
      if (g.kind === 'wheel' && g.at) { const dy = Math.round((c.y - g.c.y) * 4), dx = Math.round((g.c.x - c.x) * 4); if (Math.abs(dy) + Math.abs(dx) < 30) return; send2({ t: 'wheel', ...g.at, dy, dx: Math.abs(dx) > Math.abs(dy) * 2 ? dx : 0 }); }
      g.c = c;
    }
  };
  const end = (e, cancelled) => {
    e.preventDefault();
    clearTimeout(holding);
    const was = g;
    if (e.touches.length) { if (was && was.kind !== 'drag') g = { kind: 'over' }; return; }
    g = null;
    if (!was || !view) return;
    if (was.kind === 'drag') { $('ring').className = ''; send2({ t: 'up', b: 'l', ...(on(was.p, false) || {}) }); return; }
    if (cancelled) { $('ring').className = ''; return; }
    if (was.kind !== 'tap' && was.kind !== 'hold') return;
    let p = was.from;
    if (was.kind === 'tap' && tapAt && Date.now() - tapAt.t < 450 && Math.hypot(p.x - tapAt.p.x, p.y - tapAt.p.y) < 28) p = tapAt.p; // the second of a double click is where the first was
    tapAt = { p, t: Date.now() };
    const a = on(p);
    if (!a) return;
    ring(p, 'on');
    send2({ t: 'click', b: was.kind === 'hold' ? 'r' : 'l', ...a });
  };
  glass.ontouchend = (e) => end(e, false);
  glass.ontouchcancel = (e) => end(e, true);
  window.addEventListener('resize', () => { if (view) { const near = view.z <= view.min * 1.02; const s = shown(view); view.min = Math.min(glass.clientWidth / s.w, glass.clientHeight / s.h); if (near || view.z < view.min) fit(); else keep(); } });
}

// ---------- writing ----------
const draft = $('draft');
let mid = '';
const grow = () => { draft.style.height = 'auto'; draft.style.height = `${Math.min(draft.scrollHeight + 2, 130)}px`; $('send').disabled = !draft.value.trim(); };
draft.oninput = () => { mid = ''; grow(); };
$('write').onsubmit = async (e) => {
  e.preventDefault();
  const text = draft.value.trim(), on = pcs[0];
  if (!text || !chat || $('send').disabled) return;
  $('send').disabled = true;
  mid ||= [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join(''); // the same when it is sent again: it counts once
  const r = await order({ do: 'message', id: chat.id, mid, text }, on);
  if (r?.ok && draft.value.trim() === text) { draft.value = ''; mid = ''; }
  grow();
  if (r?.ok) { const m = $('page'); m.scrollTop = m.scrollHeight; }
};
$('stop').onclick = () => { const on = pcs[0]; sheet('stop', [el('h1', { text: 'Stop Qwen?' }), el('p', { class: 'small', text: 'What is done so far stays.' }), el('div', { class: 'btns' }, button('Go on', '', closeSheet), button('Stop', 'no', async () => { closeSheet(); const l = await lineTo(on), m = l && (await sayOn(l, { do: 'control', op: 'menu' })); const id = m?.chats?.find((c) => c.open)?.id; if (id) order({ do: 'control', op: 'stop', id }, on); else toast('Not sent: the PC is not there.'); }))]); };
$('pc').onclick = () => (pcs.length ? choosePc() : addPc());
$('shade').onclick = () => onBack?.();
$('banner').onclick = () => { hiddenAsk = ''; draw(); };

window.App = {
  done,
  away(v) { hidden = v; if (!v) { kick(); if (tab === 'pcs') lookAround(); } },
  back() { if (onBack) { onBack(); return true; } if (view) { closeScreen(); return true; } if (tab !== 'monitor') { tab = 'monitor'; draw(); kick(); return true; } return false; }
};
$('send').replaceChildren(icon('M4 12h15', 'M13 5l7 7-7 7'));
$('pc').lastElementChild.replaceWith(icon('M7 10l5 5 5-5'));
grow();
native('load').then((c) => { pcs = (Array.isArray(c.pcs) ? c.pcs : []).filter(isPc); follow(); });
