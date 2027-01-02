'use strict';

// Working on another PC of the user's (v0.90): the switch at the top left, and the window of that
// PC: its chats, projects and files, its monitor, plan and pictures, its chat with questions and
// approvals. All of it is that PC's own: nothing is run or saved here, and everything that is
// sent names the PC it was made for. Texts from there are shown like Qwen's answers here: as
// cleaned Markdown or as plain text, never as a page.

(() => {
// What the list says of a PC. Pure, for tests.
function lineOf(p, now = Date.now()) {
  if (p.state === 'unpaired') return 'It does not know this PC any more. Pair it again.';
  if (p.state !== 'live') return p.seen ? `Last seen ${since(now - p.seen)}` : p.state === 'finding' ? 'Looking for it…' : 'Not reached yet';
  if (p.old) return 'Its QWS is older than 0.90. Update it there.';
  return [p.project, p.title, p.waiting ? '' : p.busy ? p.label : 'nothing running'].filter(Boolean).join(' · ');
}
const since = (ms) => (ms < 90_000 ? 'just now' : ms < 5_400_000 ? `${Math.round(ms / 60_000)} minutes ago` : ms < 130_000_000 ? `${Math.round(ms / 3_600_000)} hours ago` : `${Math.round(ms / 86_400_000)} days ago`);
const dotOf = (p) => (p.state !== 'live' ? 'error' : p.waiting ? 'warn' : 'ready');
const PeerViewExports = { lineOf, since, dotOf };
if (typeof module !== 'undefined' && module.exports) { module.exports = PeerViewExports; return; }

let list = [];
let on = null; // the PC that is worked on: { id, name, data, chat, rev, menu, run, … }
const drafts = new Map();
const peer = (id) => list.find((p) => p.id === id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const n = (x) => Math.round(Number(x) || 0);

// ---------- the switch ----------
const hereWaits = () => [...state.convs.values()].some((c) => c.pendingApproval || c.pendingQuestion);
function drawSwitch() {
  const b = $('#btn-pc'), waiting = list.filter((p) => p.waiting && p.id !== on?.id && p.state === 'live').length + (on && hereWaits() ? 1 : 0);
  $('#pc-name').textContent = on ? on.name : 'This PC';
  $('#pc-dot').className = `dot ${on ? dotOf(peer(on.id) || { state: 'lost' }) : 'ready'}`;
  $('#pc-badge').classList.toggle('hidden', !waiting);
  $('#pc-badge').textContent = waiting || '';
  b.title = waiting ? `${waiting} ${waiting === 1 ? 'PC is' : 'PCs are'} waiting for your answer` : 'Work on this PC or on another one of yours';
  if ($('#pc-menu')) drawMenu();
}
function item(dot, name, right, text, onclick, { cls = '', wait: w = false } = {}) {
  return el('button', { class: `pc-item ${cls}`, onclick }, el('i', { class: `dot ${dot}` }), el('b', { text: name }), el('u', { text: right }), el('small', {}, text, w ? el('span', { class: 'wait', text: `${text ? ' · ' : ''}waiting for your answer` }) : null));
}
function drawMenu() {
  const m = $('#pc-menu');
  const again = (state.settings.pairAgain || []).filter((a) => !list.some((p) => p.name === a.name));
  m.replaceChildren(
    item('ready', 'This PC', '', [state.ws?.name, state.conv?.busy ? 'Qwen is working' : 'nothing running'].filter(Boolean).join(' · '), () => { closeMenu(); leave(); }, { cls: on ? '' : 'on', wait: hereWaits() }),
    ...list.map((p) => item(dotOf(p), p.name, p.state === 'live' ? `${p.away ? 'Tailscale' : 'home'} · ${p.ms} ms` : p.state === 'unpaired' ? 'not allowed' : 'not there', lineOf(p), () => { closeMenu(); enter(p.id); }, { cls: `${on?.id === p.id ? 'on' : ''}${p.state === 'live' ? '' : ' off'}`, wait: p.state === 'live' && p.waiting })),
    ...again.map((a) => item('', a.name || a.host, 'pair again', 'PCs are paired with six digits now, once.', () => { closeMenu(); add(a); }, { cls: 'off' })),
    item('', '+ Add a PC…', '', 'QWS has to be open there.', () => { closeMenu(); add(); }));
}
function closeMenu() { $('#pc-menu')?.remove(); document.removeEventListener('mousedown', outside, true); }
function outside(e) { if (!e.target.closest('#pc-menu, #btn-pc')) closeMenu(); }
function openMenu() {
  if ($('#pc-menu')) return closeMenu();
  const r = $('#btn-pc').getBoundingClientRect(), m = el('div', { id: 'pc-menu' });
  m.style.left = `${Math.round(r.left)}px`;
  m.style.top = `${Math.round(r.bottom + 4)}px`;
  document.body.append(m);
  drawMenu();
  document.addEventListener('mousedown', outside, true);
}

// ---------- the window of that PC ----------
async function enter(id) {
  const p = peer(id);
  if (!p) return;
  if (p.state === 'unpaired') return add({ name: p.name, host: p.ip });
  leave();
  const me = on = { id, name: p.name, data: null, chat: null, rev: '', menu: null, pics: new Map(), pic: '', run: true, lost: false, askKey: '' };
  document.body.classList.add('on-peer');
  $('#peer-bar').classList.remove('hidden');
  $('#peer-view').classList.remove('hidden');
  build(me);
  drawSwitch();
  for (let round = 0; me.run; round++) {
    me.odd = false;
    try { if (await follow(me, round) === false) return; } catch (e) { // a newer QWS may send other things
      me.odd = true;
      if (!me.told) { me.told = true; api.logWrite('notice', `the window of ${me.name}: ${e.message}`); }
      try { draw(me); } catch { /* the rest can't be shown either */ }
    }
    await Promise.race([wait(me.lost ? 2500 : 1000), new Promise((go) => { me.kick = go; })]);
  }
}
// One round: its figures, and what is on screen besides them. False: this window is closed.
async function follow(me, round) {
  const id = me.id;
  const d = await api.peersSay(id, { do: 'monitor' });
  if (!me.run) return false;
  me.unpaired = d?.error === 'pair';
  me.lost = !d?.phase;
  if (!me.lost) {
    me.data = d;
    me.name = peer(id)?.name || me.name;
    if (d.mayChat) { const c = await api.peersSay(id, { do: 'chat', rev: me.rev, full: true }); if (!me.run) return false; if (c?.rev && !c.same) { me.rev = c.rev; me.chat = c; drawChat(me); } }
    if (d.mayControl && (round % 4 === 0 || me.fresh)) { me.fresh = false; const m = await api.peersSay(id, { do: 'control', op: 'menu' }); if (!me.run) return false; if (Array.isArray(m?.chats)) me.menu = m; }
    const pics = d.pictures || [], want = (pics.find((x) => x.name === me.pic) || pics.at(-1))?.name;
    if (want && !me.pics.has(want)) { const r = await api.peersSay(id, { do: 'picture', name: want }); if (!me.run) return false; if (!r?.lost) me.pics.set(want, r?.picture ? `data:image/jpeg;base64,${r.picture}` : ''); if (me.pics.size > 24) me.pics.delete(me.pics.keys().next().value); }
  }
  if (!me.lost && d.mayFiles) await me.files.beat(round);
  if (!me.run) return false;
  draw(me);
  return true;
}
function leave() {
  if (!on) return;
  on.run = false;
  on.files.dispose();
  on.kick?.();
  drafts.set(on.id, on.parts.draft.value);
  on = null;
  document.body.classList.remove('on-peer');
  $('#peer-bar').classList.add('hidden');
  $('#peer-view').classList.add('hidden');
  $('#peer-view').replaceChildren();
  drawSwitch();
}
// What the user does there. `me`: the window it was made in; for that PC only, once, or not at all.
async function act(me, msg) {
  if (me !== on || me.lost) { flash(`Not sent: ${me.name} is not there.`); return null; }
  const r = await api.peersSay(me.id, msg);
  if (r?.lost) { toast({ key: 'peer', icon: 'alert', timeout: 9000, text: r.sent === false ? `Not sent: ${me.name} is not there.` : `It is not certain that this reached ${me.name}. Look whether it happened, then try again.` }); return null; }
  if (r?.error) toast({ key: 'peer', icon: 'alert', timeout: 9000, text: `${me.name}: ${r.error}` });
  else if (r?.note) flash(`${me.name}: ${r.note}`);
  me.fresh = true;
  me.kick?.();
  return r;
}
function build(me) {
  const files = me.files = PeerFiles.create(me, (m) => api.peersSay(me.id, m), () => draw(me));
  const list2 = el('div', { class: 'pv-list' }), seg = el('div', { class: 'seg pv-seg' }), side = el('div', { class: 'pv-side' }, seg, files.box, list2), main = el('div', { class: 'pv-main' }), tabs = el('div', { class: 'pv-tabs' }), hint2 = el('div', { class: 'hint pv-path' }), middle = el('div', { class: 'pv-middle' }, tabs, hint2, main, ...files.nodes), log = el('div', { class: 'pv-log' }), ask = el('div'), title = el('b'), tag = el('span', { class: 'pv-tag' });
  const stop = el('button', { class: 'ghost danger-text hidden', text: 'Stop', onclick: () => act(me, { do: 'control', op: 'stop', id: me.chat?.id || '' }) });
  const draft = el('textarea', { rows: 2, spellcheck: true }), send = el('button', { class: 'primary', text: 'Send', onclick: () => write(me) });
  draft.value = drafts.get(me.id) || '';
  draft.oninput = () => { me.mid = ''; };
  draft.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); write(me); } };
  const box = el('div', { class: 'pv-in' }, draft, send);
  me.parts = { side: list2, seg, tabs, hint2, main, log, ask, title, tag, stop, draft, send, box };
  $('#peer-view').replaceChildren(side, middle, el('div', { class: 'pv-chat' }, el('div', { class: 'pv-head' }, title, tag, stop), log, ask, box));
  draw(me);
}
async function write(me) {
  const { draft, send } = me.parts, text = draft.value.trim();
  if (!text || !me.chat || send.disabled) return;
  send.disabled = true;
  me.mid ||= [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join(''); // the same when it is sent again: it counts once
  const r = await act(me, { do: 'message', id: me.chat.id, mid: me.mid, text });
  send.disabled = false;
  if (r?.ok && draft.value.trim() === text) { draft.value = ''; me.mid = ''; }
  me.down = true;
}
const may = (what) => el('p', { class: 'hint', text: `Not allowed for this PC. There: Settings → Remote sessions → tick “${what}” for this PC.` });
function set(node, kids) { // only what changed is drawn anew: a click or a selection is not lost
  const box = el('div', {}, ...kids.flat().filter(Boolean)), now = box.innerHTML;
  if (node.was === now) return;
  node.was = now;
  const at = node.scrollTop;
  node.replaceChildren(...box.childNodes);
  node.scrollTop = at;
}
function draw(me) {
  if (me !== on) return;
  const d = me.data, p = me.parts, bar = $('#peer-bar');
  bar.classList.toggle('lost', me.lost && !!d);
  set(bar, [el('b', { text: `You are working on ${me.name}` }), el('span', { text: me.unpaired ? 'It does not know this PC any more. Pair it again.' : me.odd ? 'It sends something this QWS can\'t show. Is one of the two older? Update both.' : me.lost ? (d ? 'The connection is lost. What you see is from before; QWS keeps trying.' : 'Connecting…') : `Chats, files, commands and figures are those of ${me.name}.${peer(me.id)?.away ? ' Connected over Tailscale.' : ''}` }), el('button', { class: 'ghost', text: 'Back to this PC', onclick: leave })]);
  const live = !!d && !me.lost;
  p.tag.textContent = `on ${me.name}`;
  p.title.textContent = me.chat?.title || 'Chat';
  p.stop.classList.toggle('hidden', !(live && d.busy && d.mayControl));
  p.box.classList.toggle('hidden', !(d && d.mayWrite));
  p.draft.placeholder = `Write to Qwen on ${me.name}…`;
  p.send.disabled = !live || !!d?.ask;
  drawAsk(me, live ? d.ask : null);
  const f = me.f, may2 = d?.mayFiles;
  set(p.seg, [['chats', 'Chats'], ['files', 'Files'], ['changes', 'Changes']].map(([k, t]) => el('button', { class: f.view === k ? 'on' : '', text: t, onclick: () => { f.view = k; f.why = ''; draw(me); me.kick?.(); } })));
  me.files.box.classList.toggle('hidden', f.view !== 'files' || !may2);
  set(p.tabs, me.files.tabs());
  p.hint2.textContent = me.files.hint();
  p.hint2.classList.toggle('hidden', !f.at);
  p.main.classList.toggle('hidden', !!f.at);
  if (f.view === 'chats' || !d) drawSide(me); else if (!may2) set(p.side, [d.mayFiles === undefined ? el('p', { class: 'hint', text: `QWS on ${me.name} is older than 0.91. Update it there to see its files.` }) : may('files')]); else set(p.side, me.files.side());
  if (d) set(p.main, figures(me, d));
  else set(p.main, [el('p', { class: 'hint', text: me.unpaired ? 'This PC was removed in the settings there.' : `Connecting to ${me.name}…` })]);
  if (d && !d.mayChat) set(p.log, [may('chat')]);
}
function drawSide(me) {
  const m = me.menu, d = me.data;
  if (!d) return set(me.parts.side, []);
  if (!d.mayControl) return set(me.parts.side, [may('steers')]);
  if (!m) return set(me.parts.side, [el('p', { class: 'hint', text: 'Loading…' })]);
  const row = (x, side, op) => { const b = el('button', { class: `pv-row${x.open ? ' on' : ''}`, title: x.title || x.name, onclick: () => act(me, { do: 'control', op, id: x.id }) }, el('i', { class: `dot ${x.busy ? 'warn' : op === 'openchat' ? 'ready' : ''}` }), el('span', { text: x.title || x.name }), el('small', { text: side || '' })); b.dataset.id = x.id; return b; };
  set(me.parts.side, [
    el('div', { class: 'pv-h' }, el('span', { text: `Chats${m.project ? ` in ${m.project}` : ''}` }), el('button', { class: 'ghost small', text: '+ New', onclick: () => act(me, { do: 'control', op: 'newchat' }) })),
    ...m.chats.map((c) => row(c, c.busy ? 'working' : c.when, 'openchat')),
    el('div', { class: 'pv-h' }, el('span', { text: `Projects on ${me.name}` }), el('button', { class: 'ghost small', text: '+ New', onclick: () => newProject(me) })),
    ...(m.projects || []).map((x) => row(x, x.open ? 'open' : x.in, 'openproject'))]);
}
async function newProject(me) {
  const name = el('input', { placeholder: 'Name of the project', maxLength: 60, spellcheck: false });
  const make = (github) => async () => { if (!name.value.trim()) return name.focus(); t.close(); await act(me, { do: 'control', op: 'newproject', name: name.value.trim(), github }); };
  const t = toast({ key: 'peer-project', icon: 'folderPlus', text: [el('b', { text: `New project on ${me.name}` }), name, el('div', { class: 'hint', text: 'It becomes a folder in “QWS Projects” there. GitHub asks once more before anything is made.' })], actions: [{ label: 'GitHub, public', onClick: make('public') }, { label: 'GitHub, private', onClick: make('private') }, { label: `Only on ${me.name}`, primary: true, onClick: make('') }] });
  name.focus();
}
const bar2 = (share) => { const i = el('i'); i.style.width = `${Math.max(0, Math.min(1, share || 0)) * 100}%`; return el('div', { class: `pv-bar${share > 0.9 ? ' full' : ''}` }, i); };
const card = (t, big, small, share) => el('div', { class: 'pv-card' }, el('em', { text: t }), el('strong', { text: big }), small ? el('p', { text: small }) : null, share === undefined ? null : bar2(share));
function figures(me, d) {
  const kilo = (x) => (n(x) >= 1000 ? `${Math.round(n(x) / 1000)}K` : `${n(x)}`), speed = (x) => (n(x) ? `${n(x)} tok/s` : '–'), stats = (x) => (n(x?.max) ? `avg ${n(x.avg)} · max ${n(x.max)}` : 'after the first step');
  const s = n(d.seconds), time = s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : s ? `${s} s` : '';
  const pics = d.pictures || [], pic = pics.find((x) => x.name === me.pic) || pics.at(-1), src = pic && me.pics.get(pic.name), steps = d.plan?.steps || [];
  return [
    el('div', { class: 'pv-state', text: d.label || '' }),
    el('div', { class: 'hint', text: [d.project, d.model, d.node && `on ${d.node}`, time, n(d.steps) && `${n(d.steps)} step${n(d.steps) === 1 ? '' : 's'}`].filter(Boolean).join(' · ') }),
    el('div', { class: 'pv-cards' }, card('Writing', speed(n(d.write?.now) || d.write?.last), stats(d.write)), card('Reading', speed(d.read?.last), stats(d.read)), card('Context', `${kilo(d.context?.used)} of ${kilo(d.context?.size)}`, '', n(d.context?.size) ? n(d.context.used) / n(d.context.size) : 0),
      ...(d.gpus || []).map((g) => card(`${g.name || 'Graphics card'} · ${n(g.temp)} °C`, `${n(g.util)}%`, `${(n(g.used) / 1024).toFixed(1)} of ${Math.round(n(g.total) / 1024)} GB${g.doing ? ` · ${g.doing}` : ''}`, n(g.util) / 100)),
      d.cpu ? card(`Processor${n(d.cpu.temp) ? ` · ${n(d.cpu.temp)} °C` : ''}`, `${n(d.cpu.pct)}%`, '', n(d.cpu.pct) / 100) : null,
      d.memory ? card('Memory', `${n(d.memory.used)} of ${n(d.memory.total)} GB`, '', n(d.memory.total) ? n(d.memory.used) / n(d.memory.total) : 0) : null),
    steps.length ? [el('div', { class: 'pv-h' }, el('span', { text: `Plan · ${n(d.plan.done)} of ${n(d.plan.total)} done` })), ...steps.map((x) => el('div', { class: `pv-plan s${n(x.state)}` }, el('i', { text: ['·', '›', '✓'][n(x.state)] || '·' }), el('span', { text: x.text })))] : null,
    pic ? [el('div', { class: 'pv-h' }, el('span', { text: 'Pictures' })), src ? el('img', { class: 'pv-pic', src, alt: pic.label || '' }) : el('p', { class: 'hint', text: src === '' ? 'This picture is gone.' : 'Loading the picture…' }),
      el('div', { class: 'pv-pics' }, ...[...pics].reverse().slice(0, 12).map((x) => { const b = el('button', { class: x === pic ? 'on' : 'ghost', text: x.label || x.name, onclick: () => { me.pic = x === pics.at(-1) ? '' : x.name; draw(me); me.kick?.(); } }); b.dataset.id = x.name; return b; }))] : null
  ].flat();
}
function drawChat(me) {
  const log = me.parts.log, low = log.scrollHeight - log.scrollTop - log.clientHeight < 80 || me.down || me.shownChat !== me.chat.id;
  me.down = false;
  me.shownChat = me.chat.id;
  const kids = (me.chat.entries || []).map((e) => {
    if (e.w === 'step') return el('div', { class: 'pv-msg step' }, el('i', { class: `dot ${['warn', 'ready', 'error'][n(e.s)] || ''}` }), el('span', { text: e.t, title: e.t }), el('small', { text: e.m || '' }));
    const m = el('div', { class: `pv-msg ${{ user: 'user', error: 'error', note: 'note' }[e.w] || 'qwen md'}` });
    if (e.w === 'user' || e.w === 'error' || e.w === 'note') m.textContent = e.t; else renderMarkdown(m, e.t, { foreign: true });
    return m;
  });
  log.was = null;
  const at = log.scrollTop;
  log.replaceChildren(...(kids.length ? kids : [el('p', { class: 'hint', text: 'Nothing was written here yet.' })]));
  log.scrollTop = low ? log.scrollHeight : at;
}
// What QWS there asks. Word for word what is shown goes back with the answer.
function drawAsk(me, a) {
  const key = a ? JSON.stringify([a, !!me.data.mayAnswer]) : '';
  if (me.askKey === key) return;
  me.askKey = key;
  const box = me.parts.ask;
  box.className = a ? 'pv-ask' : '';
  if (!a) return box.replaceChildren();
  if (!me.data.mayAnswer) return box.replaceChildren(el('p', { text: `QWS on ${me.name} is asking something. It is answered there, or tick “answers” for this PC there.` }));
  const since2 = Date.now(), calm = (f) => () => { if (Date.now() - since2 > 500) f(); }; // it comes by itself: a click meant for something else does not count
  const give = async (value) => { for (const b of box.querySelectorAll('button')) b.disabled = true; const r = await act(me, { do: 'answer', id: a.id, value, shown: a }); if (!r || r.error) { me.askKey = ''; me.kick?.(); } };
  if (a.kind === 'question') {
    const values = (a.questions || []).map(() => ''), send = el('button', { class: 'primary', text: 'Send', onclick: calm(() => give(values.map((v) => v.trim()))) }), check = () => { send.disabled = values.some((v) => !v.trim()); };
    check();
    return box.replaceChildren(el('b', { text: a.title }), ...(a.questions || []).map((q, i) => {
      const own = el('input', { placeholder: 'Write an answer…' }), picks = (q.options || []).map((o) => el('button', { class: 'ghost', text: o, onclick: () => { values[i] = o; own.value = ''; picks.forEach((b, k) => b.classList.toggle('on', q.options[k] === o)); check(); } }));
      own.oninput = () => { values[i] = own.value; picks.forEach((b) => b.classList.remove('on')); check(); };
      return el('div', {}, el('p', { text: q.text }), el('div', { class: 'pv-opts' }, ...picks), own);
    }), el('div', { class: 'btns' }, el('button', { class: 'ghost', text: 'Skip', onclick: calm(() => give(null)) }), send));
  }
  const pre = el('pre', { text: String(a.text || '') });
  let sure = 0;
  const go = el('button', { class: 'primary', text: `Run on ${me.name}`, onclick: calm(() => {
    if (a.warn && !sure) { sure = Date.now(); go.textContent = `Press again: run on ${me.name}`; return; }
    if (a.warn && Date.now() - sure < 400) return;
    give(true);
  }) });
  if (!/^(?:Run|Launch|Install|Open)/.test(a.title)) go.textContent = `Allow on ${me.name}`;
  const label = go.textContent, read = () => { const end = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 3; if (end) { go.disabled = false; if (!sure) go.textContent = label; pre.onscroll = null; } };
  box.replaceChildren(...[el('b', { text: a.title }), pre, a.onPC || a.warn ? el('p', { class: 'warn', text: a.onPC ? `This is decided on ${me.name} itself. ${a.onPC}` : a.warn }) : null, el('div', { class: 'btns' }, el('button', { class: 'ghost danger-text', text: 'Reject', onclick: calm(() => give(false)) }), a.onPC ? null : go)].filter(Boolean));
  if (pre.scrollHeight > pre.clientHeight + 3) { go.disabled = true; go.textContent = 'Scroll to the end first'; pre.onscroll = read; }
}

// ---------- adding a PC ----------
let adding = null; // ends the one that is open
async function add(known = {}) {
  adding?.();
  let open = true, searching = true;
  const body = el('div'), t = toast({ key: 'peer-add', icon: 'server', text: body, onDismiss: () => stop() });
  const stop = () => { open = searching = false; if (adding === stop) adding = null; api.peersPairStop(); };
  adding = stop;
  const where = el('input', { placeholder: 'or its address or name: 192.168.1.20, alien', value: known.host || '', spellcheck: false });
  const found = el('div', {}, el('p', { class: 'hint', text: 'Looking for QWS on this network…' }));
  const go = async (o) => {
    searching = false;
    const r = await api.peersPair(o);
    if (r.state === 'bad') { toast({ key: 'peer', icon: 'alert', timeout: 9000, text: r.error }); searching = true; look(); return; }
    follow();
  };
  body.replaceChildren(el('b', { text: known.name ? `Pair ${known.name} again` : 'Add a PC' }), el('p', { class: 'hint', text: 'QWS has to be open there, with Settings → Remote sessions → “Show the monitor on other devices” switched on.' }), found, where, el('div', { class: 't-actions' }, el('button', { class: 'primary', text: 'Connect', onclick: () => where.value.trim() && go({ address: where.value.trim() }) })));
  const look = async () => {
    while (open && searching) {
      const l = await api.peersFind().catch(() => []);
      if (!open || !searching) return;
      found.replaceChildren(...(l.length ? l.map((f) => item('ready', f.name, f.ip, peerHere(f.name), () => go({ address: f.ip, port: f.port, name: f.name }))) : [el('p', { class: 'hint', text: 'Looking for QWS on this network… Away from home, use its Tailscale name.' })]));
      await wait(2500);
    }
  };
  const peerHere = (name) => (list.some((p) => p.name === name) ? 'in the list already' : '');
  const follow = async () => {
    const TEXT = { asking: (s) => [`Asking ${s.name}…`], busy: (s) => [`${s.name} is busy with another request. This goes on by itself.`], refused: (s) => [`${s.name} did not allow it. You can ask again in a minute.`], none: (s) => [`No answer from ${s.name}. Is QWS open there, and the sharing switched on?`], self: () => ['That is this PC.'], full: () => ['This PC knows 12 others already. Forget one in Settings → Remote sessions first.'], known: (s) => [`${s.name} knows this PC, but this PC does not know it. There: Settings → Remote sessions → remove this PC, then pair again.`] };
    for (let was = ''; open;) {
      const s = await api.peersPairState();
      if (!open) return;
      if (s.state === 'kept') { open = false; t.close(); await forgetOld(known); flash(`${s.name} is added`); enter(s.pub); return; }
      const key = `${s.state}${s.pin}`;
      if (key !== was) {
        was = key;
        const pin = () => el('div', { class: 'pc-pin', text: `${s.pin.slice(0, 3)} ${s.pin.slice(3)}` });
        if (s.state === 'waiting') body.replaceChildren(el('b', { text: `${s.name} is asking` }), pin(), el('p', { class: 'hint', text: `Is the same number shown on ${s.name}? Then allow it there.` }));
        else if (s.state === 'confirm') { const t0 = Date.now(); body.replaceChildren(el('b', { text: `${s.name} says you allowed this PC` }), pin(), el('p', { class: 'hint', text: `Did ${s.name} show this same number, and did you allow it there?` }), el('div', { class: 't-actions' }, el('button', { class: 'ghost', text: 'No', onclick: () => { stop(); t.close(); } }), el('button', { class: 'primary', text: 'Yes, the same', onclick: () => { if (Date.now() - t0 > 600) api.peersConfirm(); } }))); } else body.replaceChildren(el('p', { text: (TEXT[s.state] || TEXT.asking)(s)[0] }));
      }
      if (['refused', 'none', 'self', 'known', 'full', 'off'].includes(s.state)) return;
      await wait(500);
    }
  };
  look();
  where.focus();
}
async function forgetOld(known) {
  const left = (state.settings.pairAgain || []).filter((a) => a.host !== known.host);
  if (left.length !== (state.settings.pairAgain || []).length) state.settings = await api.setSettings({ pairAgain: left });
}
// Settings → Remote sessions → Your other PCs.
function settings() {
  const box = $('#peer-settings');
  if (!box) return;
  box.replaceChildren(...list.map((p) => el('div', { class: 'mcp-item' }, el('span', { class: `dot ${dotOf(p)}` }), el('div', { class: 'mcp-main' }, el('div', { class: 'mcp-name', text: p.name }), el('div', { class: 'mcp-sub', text: lineOf(p) })), el('button', { class: 'icon-btn', title: `Forget ${p.name}`, onclick: async () => { if (on?.id === p.id) leave(); await api.peersForget(p.id); } }, iconEl('trash')))),
    ...(list.length ? [] : [el('div', { class: 'hint', text: 'No other PC yet.' })]), el('button', { class: 'ghost', onclick: () => { $('#settings-modal').classList.add('hidden'); add(); } }, iconEl('plus'), 'Add a PC'));
}
async function init() {
  $('#btn-pc').onclick = openMenu;
  api.onPeers((l) => { list = l; drawSwitch(); if (!$('#settings-modal')?.classList.contains('hidden')) settings(); });
  list = await api.peersList().catch(() => []);
  drawSwitch();
  if (state.settings?.shareNote) {
    state.settings = await api.setSettings({ shareNote: false });
    toast({ key: 'share-note', icon: 'server', text: [el('b', { text: 'Your other PCs are paired in a new way.' }), ' The pairing code is gone. To let another PC work on this one, switch on “Show the monitor on other devices” in Settings → Remote sessions. It is off, and devices you allowed earlier would be let in again with it.'], actions: [{ label: 'Open Settings', primary: true, onClick: openSettings }] });
  }
  setInterval(drawSwitch, 3000); // whether this PC waits for an answer
  // The keys of the window below it (save, new chat, go to file…) are this PC's: not while another one is shown.
  window.addEventListener('keydown', (e) => {
    if (!on) return;
    if (e.key === 'Escape' && $('#pc-menu')) { closeMenu(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && ['p', 'f'].includes(e.key.toLowerCase()) && on.data?.mayFiles) { // go to a file there; look in the open one
      if (e.key.toLowerCase() === 'f' && e.target.closest?.('.pv-editor')) return;
      e.preventDefault(); e.stopImmediatePropagation(); on.files.find(); return;
    }
    const k = e.key.toLowerCase(), plain = e.shiftKey ? k === 'z' : ['a', 'c', 'v', 'x', 'z', 'y'].includes(k);
    const typing = e.target.closest?.('input, textarea') && ['arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'backspace', 'delete', 'home', 'end'].includes(k) || (e.shiftKey && k === 'v');
    if (((e.ctrlKey || e.metaKey) && !plain && !typing) || /^F\d+$/.test(e.key)) { e.stopImmediatePropagation(); if (!e.altKey) e.preventDefault(); }
  }, true);
}
window.PeerView = { ...PeerViewExports, init, settings, enter, leave, add, get on() { return on; }, get list() { return list; } };
})();
