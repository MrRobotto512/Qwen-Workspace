'use strict';

// The monitor (v0.78, an idea from Strata's terminal monitor): while a task runs and no file is
// open, the middle of the window shows what the model and this PC are doing instead of the start
// page. The figures are worked out here, from the task's own log and live progress; drawing them
// is at the end. Nothing is measured while the monitor is not on screen.

(() => {
const KEEP = 60; // samples per small chart, one a second
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

// ---------- figures ----------
// The task's finished steps, newest first, from the conversation's log.
function steps(log, since = 0) {
  return (log || []).filter((e) => e.kind === 'response' && e.at >= since).map((e) => ({
    at: e.at, status: outcome(e), prompt: num(e.promptTokens), reused: e.cachedTokens == null ? null : num(e.cachedTokens), output: num(e.completionTokens), rate: num(e.genTokPerSec), promptMs: num(e.promptMs), ms: num(e.ms)
  })).reverse();
}
// Average and highest speeds of a task's steps, null where nothing was measured. Averages are
// over all tokens; very short steps are left out of the highest, where they only add noise.
function speedStats(list) {
  const wrote = list.filter((s) => s.rate > 0 && s.output >= 20);
  const read = list.filter((s) => s.promptMs > 0 && s.reused != null && s.prompt - s.reused >= 200).map((s) => ({ n: s.prompt - s.reused, ms: s.promptMs }));
  const sum = (l, f) => l.reduce((a, x) => a + f(x), 0);
  const top = (l) => (l.length ? Math.max(...l) : null);
  return {
    write: wrote.length ? { avg: sum(wrote, (s) => s.output) / sum(wrote, (s) => s.output / s.rate), max: top(wrote.filter((s) => s.output >= 50).map((s) => s.rate)) ?? top(wrote.map((s) => s.rate)) } : null,
    read: read.length ? { avg: sum(read, (s) => s.n) / (sum(read, (s) => s.ms) / 1000), max: top(read.filter((s) => s.n >= 1000).map((s) => (s.n * 1000) / s.ms)) ?? top(read.map((s) => (s.n * 1000) / s.ms)) } : null
  };
}
// Running totals of a task, kept on the conversation: its log is cut in long tasks.
const newTask = (at) => ({ at, steps: 0, all: 0, load: 0, read: 0, write: 0 });
// Add a finished, stopped or failed step: `e` is its 'response' event. Without the server's own
// times (cloud models, LM Studio) the wait for the first token counts as reading.
function account(task, e) {
  if (!task || !e) return;
  task.all = num(task.all) + 1; // failed and stopped ones too
  if (!(e.ms > 0)) return;
  const load = num(e.loadMs);
  const read = e.promptMs != null ? num(e.promptMs) : Math.max(0, (e.firstMs != null ? num(e.firstMs) : num(e.ms)) - load);
  task.load += load;
  task.read += read;
  task.write += Math.max(0, num(e.ms) - load - read);
  if (e.ok && !e.aborted) task.steps++;
}
// For a conversation from before the totals were kept: worked out from its last task's log.
function taskFromLog(log) {
  const start = (log || []).map((e, i) => (e.kind === 'request' && !e.step ? i : -1)).filter((i) => i >= 0).pop();
  if (start == null) return null;
  const task = newTask(log[start].at);
  for (const e of log.slice(start)) if (e.kind === 'response') account(task, e);
  return task;
}
// Where the time went, in ms, the running step included: loading, reading, writing, and the rest
// (tools, waiting for the user). `now` is the end for a finished task.
function timeSplit(task, live, now) {
  const t = { load: task.load, read: task.read, write: task.write, other: 0 };
  if (live) {
    const first = live.firstAt || now;
    t[live.loading && !live.firstAt ? 'load' : 'read'] += Math.max(0, first - live.startedAt);
    t.write += Math.max(0, now - first);
  }
  t.other = Math.max(0, now - task.at - t.load - t.read - t.write);
  return t;
}
// The writing speed of the last seconds from token counts seen over time: [{ at, tokens }].
function liveRate(samples, span = 5000) {
  if (!samples || samples.length < 2) return 0;
  const end = samples[samples.length - 1];
  const from = samples.find((s) => end.at - s.at <= span) || samples[0];
  const dt = (end.at - from.at) / 1000;
  return dt > 0 && end.tokens >= from.tokens ? (end.tokens - from.tokens) / dt : 0;
}
// 'loading' | 'reading' | 'writing' | 'thinking' | 'silent' | 'tool' | 'waiting' | 'idle'.
// `silent`: past the time reading can take with nothing sent, as while a tool call is written.
function phaseOf({ busy, waiting, live, silent }) {
  if (!busy) return 'idle';
  if (waiting) return 'waiting';
  if (!live) return 'tool';
  if (live.loading && !live.firstAt) return 'loading';
  if (!live.firstAt || live.phase === 'prompt') return silent ? 'silent' : 'reading';
  return live.phase === 'thinking' ? 'thinking' : 'writing';
}
const PHASES = { loading: 'Loading the model', reading: 'Reading', thinking: 'Thinking', writing: 'Writing', silent: 'Writing a file or tool call', tool: 'Running a tool', waiting: 'Waiting for you', idle: 'Idle' };

// How far the running step is: while it reads, an estimate from the last measured speed; while it
// writes, what it has written (nobody knows how long the answer gets).
function progressOf(live, phase, now) {
  if (!live) return null;
  if (phase === 'writing' || phase === 'thinking') return { text: `about ${kilo(live.tokens)} tokens written`, share: null };
  if (phase !== 'reading') return null;
  const total = live.newTokens != null && live.newTokens < live.promptTokens ? live.newTokens : live.promptTokens;
  if (!(total > 0)) return null;
  // Nothing read here yet: it may be waiting behind another conversation (progress.js).
  if (!(live.readRate > 0) || live.mayGuess === false) return { text: `${kilo(total)} tokens to read`, share: null };
  const done = Math.min(total * 0.99, ((now - live.startedAt) / 1000) * live.readRate);
  return { text: `about ${kilo(done)} of ${kilo(total)} tokens`, share: done / total };
}
const STRIP = ['idle', 'loading', 'reading', 'thinking', 'writing', 'tool', 'waiting'];
// The step behind a log event: 'Done', 'Stopped', 'Cut off' or 'Failed'.
const outcome = (e) => (!e.ok ? 'Failed' : e.aborted ? (e.by === 'user' ? 'Stopped' : 'Cut off') : 'Done');
const speed = (mbs) => (mbs == null ? '–' : mbs >= 1000 ? `${(mbs / 1000).toFixed(1)} GB/s` : mbs >= 10 ? `${Math.round(mbs)} MB/s` : `${mbs.toFixed(1)} MB/s`);

const push = (list, v) => { list.push(v); if (list.length > KEEP) list.splice(0, list.length - KEEP); return list; };
const kilo = (n) => (n >= 10000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(Math.round(n)));
// How many of n go in a row of at most `most`, so that the rows are as even as can be.
const perRow = (n, most) => Math.ceil(n / Math.max(1, Math.ceil(n / most))) || 1;
const gb = (mb) => (mb / 1024).toFixed(1);
function span(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
const shortCard = (name) => String(name || '').replace(/^NVIDIA\s+/i, '').replace(/^GeForce\s+/i, '');
// The points of a small chart in a 100 x 24 box, newest at the right.
function points(list, max) {
  const top = Math.max(1e-9, max || Math.max(...list, 1));
  return list.map((v, i) => `${(100 - (list.length - 1 - i) * (100 / (KEEP - 1))).toFixed(1)},${(23 - Math.min(1, Math.max(0, v / top)) * 22).toFixed(1)}`).join(' ');
}

// What a card is doing, in a few words, and what it holds. `job`: its part of the model (from
// src/gpujobs.js). Only said when there is more than one card: one alone does everything.
function cardDoing(g, list, phase) {
  const names = [...new Set(list.map((j) => j.name).filter(Boolean))].join(' + ');
  if (!list.length) return g.util >= 10 ? 'Busy with another program' : 'Not used by the model';
  if (phase === 'loading') return 'Loading the model';
  if (g.util < 3) return 'Waiting, model ready';
  const act = { reading: 'Reading the prompt', thinking: 'Thinking', writing: 'Writing', silent: 'Writing' }[phase];
  return act ? `${act}${names ? ` · ${names}` : ''}` : 'Busy with another program';
}
function cardHolds(j) {
  const g = (mb) => `${(mb / 1024).toFixed(1)} GB`;
  return {
    part: j.layers ? `${j.layers} of ${j.layersAll} layers` : `${Math.round(j.share * 100)}% of the model`,
    mem: [`${g(j.modelMB)} ${j.cacheMB ? 'fixed' : 'model'}`, j.cacheMB ? `${g(j.cacheMB)} cache` : '', `${g(j.contextMB + j.computeMB)} context`].filter(Boolean).join(' · '),
    tip: j.cacheMB ? `The model is too big for the cards, so ${g(j.hostMB)} of it is in normal memory. This card keeps its fixed part and a cache with room for ${Math.round((100 * j.cacheMB) / j.cacheOf)}% of the experts of its layers; the others are fetched when they are needed (PCIe, to card).`
      : j.hostMB > 200 ? `${g(j.hostMB)} of the model did not fit on the cards and runs on the processor.` : 'The whole model is on the cards.'
  };
}

// How a card's memory is shared: [the model, everything else] in MB, or null when not known.
function cardShare(g, list) {
  if (!list.length) return null;
  const model = list.reduce((a, j) => a + (j.modelMB || 0) + (j.cacheMB || 0) + (j.contextMB || 0) + (j.computeMB || 0), 0);
  return model > 0 && model <= g.usedMB * 1.02 ? [Math.min(model, g.usedMB), Math.max(0, g.usedMB - model)] : null;
}

const MonitorExports = { cardShare, cardDoing, cardHolds, speedStats, perRow, KEEP, steps, newTask, account, taskFromLog, timeSplit, liveRate, phaseOf, PHASES, push, kilo, gb, span, shortCard, points, progressOf, outcome, speed, STRIP };
if (typeof module !== 'undefined' && module.exports) { module.exports = MonitorExports; return; }

// ---------- on screen ----------
const hist = { rate: [], cpu: [], cpuTemp: [], diskR: [], diskW: [], cards: {} };
let tab = 'overview';
let held = null; // frozen: the moment shown, while the task goes on
let live = { conv: null, tokens: [] }; // token counts of the running step
let hw = null;
let models = [];
let jobs = []; // per card: what it holds of the loaded models
let phaseNow = 'idle';
const ended = (c) => (c.jobs?.size && c.status === 'done' ? 'Waiting for a background command' : { error: 'Stopped with an error', stopped: 'Stopped' }[c.status] || 'Finished');
let ctx = null;
let timer = null;
let tick = 0;
let coolUntil = -1; // the cards are looked at a few times more after a task, as they calm down
let noDisk = 0;
let body = null;
let wasBusy = false;
let drawn = null; // the conversation on screen

// Shown for a conversation that has run a task here, until the user goes back to the start page.
// The setting is about showing by itself: the button below always works.
const wanted = () => !!(state.ws && state.conv && (state.monitorPinned || (state.settings?.monitor !== false && state.conv.monitorOn && (state.conv.busy || state.conv.log?.length))));

function chart(list, max) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 24');
  svg.setAttribute('preserveAspectRatio', 'none');
  const line = document.createElementNS(ns, 'polyline');
  line.setAttribute('points', points(list, max));
  svg.append(line);
  return svg;
}
const bar = (share, warn) => el('div', { class: 'mon-bar' }, el('div', { class: `mon-fill${warn && share > 0.9 ? ' full' : ''}`, style: `width:${Math.round(Math.min(1, Math.max(0, share)) * 100)}%` }));
const tile = (title, value, sub, ...more) => el('div', { class: 'mon-tile' }, el('div', { class: 'mon-t', text: title }), el('div', { class: 'mon-v', text: value }), el('div', { class: 'mon-s', text: sub || '' }), ...more);
// One line of a hardware panel: a name, the figure, and a small chart or bar.
const reading = (name, value, more, cls = '') => el('div', { class: `mon-line ${cls}` }, el('span', { class: 'mon-n', text: name }), el('span', { class: 'mon-x', text: value }), more || el('span'));
const panel = (title, sub, ...lines) => el('div', { class: 'mon-panel' }, el('div', { class: 'mon-pt' }, el('b', { text: title }), el('span', { class: 'mon-s', text: sub || '' })), ...lines.filter(Boolean));
function cardPanel(g, i) {
  const h = hist.cards[i] || { util: [], temp: [], watts: [], link: [] };
  const many = hw.cards.length > 1;
  const list = (many && jobs[i]) || [];
  const share = cardShare(g, list);
  const held1 = list.length === 1 ? cardHolds(list[0]) : null;
  const line = (name, value, tip) => el('div', { class: 'mon-line mon-wide', title: tip || '' }, el('span', { class: 'mon-n', text: name }), el('span', { class: 'mon-x', text: value }));
  return panel(shortCard(g.name), many && g.screen ? 'also runs the screen' : '',
    many && jobs.length ? line('Doing', cardDoing(g, list, phaseNow)) : null,
    held1 ? line('Its part', held1.part, held1.tip) : list.length ? line('Its part', `parts of ${list.length} models`) : null,
    held1 ? line('Holds', held1.mem, held1.tip) : null,
    reading('Load', `${g.util}%`, chart(h.util, 100)),
    reading('Memory', `${gb(g.usedMB)} of ${gb(g.totalMB)} GB`, bar(g.usedMB / Math.max(1, g.totalMB))),
    share ? el('div', { class: 'mon-line mon-wide small', title: 'The model as Ollama lists it. Everything else: Windows, the screen, open programs, and what the graphics driver needs itself.' }, el('span', { class: 'mon-n', text: '' }), el('span', { class: 'mon-x', text: `${gb(share[0])} GB model · ${gb(share[1])} GB everything else` })) : null,
    g.temp ? reading('Temperature', `${Math.round(g.temp)} °C`, chart(h.temp, 100), g.temp >= 85 ? 'hot' : '') : null,
    g.watts ? reading('Power', `${Math.round(g.watts)}${g.limitW ? ` of ${Math.round(g.limitW)}` : ''} W`, chart(h.watts, g.limitW || undefined)) : null,
    g.pcieGen ? reading('PCIe', `Gen ${g.pcieGen} x${g.pcieWidth}`) : null,
    g.pcieGen && g.toCard != null ? reading('', `to card ${speed(g.toCard)}`, chart(h.link), 'small') : null,
    g.pcieGen && g.toCard != null ? reading('', `from card ${speed(g.fromCard)}`, null, 'small') : null);
}
// Every thread of the processor as a small upright bar, in rows of the same length.
const coreBars = (cores) => el('div', { class: 'mon-cores', style: `--wide:${perRow(cores.length, 24)};--narrow:${perRow(cores.length, 12)}` },
  ...cores.map((v, i) => el('div', { class: 'mon-core', title: `Thread ${i + 1}: ${v}%` }, el('div', { class: `mon-corefill${v >= 90 ? ' full' : ''}`, style: `height:${Math.max(3, v)}%` }), el('span', { text: String(v) }))));
function cpuPanel(h) {
  const p = panel('Processor', `${h.threads} threads`, el('div', { class: 'mon-lines' }, ...[reading('All', `${h.cpuPct}%`, chart(hist.cpu, 100)),
    h.cpuTemp != null ? reading('Temperature', `${h.cpuTemp} °C`, chart(hist.cpuTemp, 100), h.cpuTemp >= 90 ? 'hot' : '')
      : h.tempNote ? el('div', { class: 'mon-line mon-note', title: 'Windows does not share the processor\'s temperature. MSI Afterburner does, with "CPU temperature" switched on under Monitoring, and so does LibreHardwareMonitor with its web server on (Options, Remote Web Server, Run).' }, el('span', { class: 'mon-n', text: 'Temperature' }), el('span', { class: 'mon-s', text: 'not shared (point here)' })) : null].filter(Boolean)), coreBars(h.cores || []));
  return p;
}

function sample() {
  const c = state.conv;
  const p = c?.live;
  const key = p ? `${c.id}|${p.startedAt}` : null;
  if (live.conv !== key) live = { conv: key, tokens: [] };
  if (p?.firstAt) push(live.tokens, { at: Date.now(), tokens: p.tokens });
  push(hist.rate, p?.firstAt ? liveRate(live.tokens) : 0);
}
// While nothing runs the cards are looked at once in a while only: each look starts nvidia-smi.
// The processor, memory and disks cost next to nothing. True when there is something new.
let measuredAt = 0;
async function measure(at, busy) {
  const look = at % 2 === 0;
  if (look) measuredAt = Date.now();
  if (look) {
    const withCards = at % (busy ? 2 : 60) === 0 || at <= coolUntil;
    const got = await api.monitorHardware(withCards).catch(() => null);
    if (held) return false;
    noDisk = got?.disk ? 0 : noDisk + 1; // its reader takes a moment to start again after a pause
    hw = got && { ...got, cards: got.cards || hw?.cards || [], disk: got.disk || (noDisk < 6 ? hw?.disk : null) };
    if (hw) push(hist.cpu, hw.cpuPct);
    if (hw?.cpuTemp != null) push(hist.cpuTemp, hw.cpuTemp);
    if (got?.disk) { push(hist.diskR, hw.disk.read); push(hist.diskW, hw.disk.write); }
    for (const [i, g] of (got?.cards || []).entries()) {
      const h = (hist.cards[i] ||= { util: [], temp: [], watts: [], link: [] });
      push(h.util, g.util);
      push(h.temp, g.temp);
      push(h.watts, g.watts);
      push(h.link, g.toCard ?? 0);
    }
  }
  if (at % (busy ? 8 : 60) === 0 && state.settings.provider === 'ollama') {
    const got = await api.ollamaPs(workingNode()?.baseUrl || state.settings.baseUrl).catch(() => []);
    if (!held) models = got;
    if (hw?.cards.length > 1 && !workingNode()) {
      const on = got.filter((m) => m.size_vram > 0).length;
      const is = await api.monitorGpuJobs(hw.cards.map((g) => g.pci), on).catch(() => []);
      if (!held) jobs = on && !is.some((x) => x.length) ? [] : is; // not in the log: nothing is claimed
    }
  }
  return look && !held;
}

function draw() {
  const c = held?.conv || state.conv;
  if (!body?.isConnected || !c) return;
  if (tab === 'pictures') { // its own node: a slider that is dragged stays in place
    const page = Pictures.view(state.conv);
    if (body.childElementCount !== 1 || body.firstElementChild !== page) body.replaceChildren(page);
    return;
  }
  const now = held?.at || Date.now();
  const p = c.live;
  const phase = phaseOf({ busy: c.busy, waiting: !!c.pendingQuestion || convStatus(c) === 'waiting', live: p, silent: !!p && Progress.pastReading(p, now) });
  phaseNow = phase;
  const task = c.task || taskFromLog(c.log) || newTask(now);
  const since = task.at;
  const list = steps(c.log, since);
  if (!ctx || (c.busy && tick % 5 === 0)) ctx = contextUse(c);
  const known = (held?.speeds || state.speeds)[c.lastSpeedKey] || {}; // of the model and computer the last step ran on
  const rate = p?.firstAt ? liveRate(live.tokens) : 0;
  const end = c.busy ? now : Math.max(c.taskEndedAt || 0, list[0]?.at || since);
  const split = timeSplit(task, c.busy ? p : null, end);
  const total = Math.max(1, split.load + split.read + split.write + split.other);
  const remote = workingNode();
  const doneN = (c.todos || []).filter((t) => t.status === 'completed').length;

  const stats = speedStats(list);
  const whole = (n) => Math.round(n).toLocaleString('en-US');
  const range = (s, none) => (s ? `avg ${whole(s.avg)} · max ${whole(s.max)}` : none);
  const tiles = [
    tile('Writing speed', rate ? `${rate.toFixed(0)} tok/s` : known.write ? `${known.write.toFixed(0)} tok/s` : '–', range(stats.write, rate ? 'now, about' : known.write ? 'last measured' : 'after the first step'), chart(hist.rate)),
    tile('Reading speed', known.read ? `${Math.round(known.read).toLocaleString('en-US')} tok/s` : '–', range(stats.read, known.read ? 'last measured' : 'after the first long read')),
    tile('Context', `${kilo(ctx.tokens)} of ${kilo(ctx.window)}`, `${Math.round((ctx.tokens / ctx.window) * 100)}% used`, bar(ctx.tokens / ctx.window, true))
  ];
  const panels = remote || !hw ? [] : [
    hw.cards.length ? el('div', { class: 'mon-cards' }, ...hw.cards.map(cardPanel)) : null,
    cpuPanel(hw),
    panel('Memory and disks', '', el('div', { class: 'mon-lines' }, ...[
      reading('Memory', `${hw.ramUsedGB.toFixed(1)} of ${hw.ramGB.toFixed(0)} GB`, bar(hw.ramUsedGB / hw.ramGB, true)),
      hw.disk ? reading('Disk read', speed(hw.disk.read), chart(hist.diskR)) : null,
      hw.disk ? reading('Disk write', speed(hw.disk.write), chart(hist.diskW)) : null
    ].filter(Boolean)))
  ].filter(Boolean);
  const seg = (k, label) => (split[k] / total > 0.005 ? el('div', { class: `mon-seg ${k}`, style: `flex:${split[k]}`, title: `${label}: ${span(split[k])}` }) : null);
  const key = (k, label) => (split[k] / total > 0.005 ? el('span', { class: 'mon-key' }, el('i', { class: k }), `${label} ${span(split[k])} (${Math.round((split[k] / total) * 100)}%)`) : null);
  const kids = c.subagents || [];

  const step = progressOf(p, phase, now);
  const lit = phase === 'silent' ? 'writing' : phase;
  const done = phase === 'idle' && list.length ? ended(c) : PHASES[phase];
  const table = (rows) => el('div', { class: 'mon-table' }, ...['Time', 'Status', 'Prompt', 'Reused', 'Written', 'Speed', 'Took'].map((t) => el('span', { class: 'mon-h', text: t })),
    ...rows.flatMap((r) => [new Date(r.at).toLocaleTimeString(), r.status, r.prompt ? r.prompt.toLocaleString('en-US') : '–', r.reused == null ? '–' : r.reused.toLocaleString('en-US'), r.output ? r.output.toLocaleString('en-US') : '–', r.rate ? `${r.rate} tok/s` : '–', r.ms ? span(r.ms) : '–'].map((t, i) => el('span', { class: i === 1 ? `mon-st ${r.status === 'Done' ? 'ok' : 'bad'}` : '', text: t }))));
  const views = {
    overview: () => [
      el('div', { class: 'mon-grid' }, ...tiles),
      ...(Pictures.count(state.conv) ? [Pictures.newest(state.conv)] : []),
      ...(panels.length ? [el('div', { class: 'mon-panels' }, ...panels)] : []),
      ...(remote ? [el('div', { class: 'hint', text: `Qwen runs on ${remote.name}. Hardware figures can only be read on the PC this app runs on.` })] : []),
      ...(kids.length ? [el('h3', { text: 'Subtasks' }), ...kids.map((k) => el('div', { class: 'mon-row' }, el('span', { text: k.title.replace(/^↳ /, '') }), el('span', { class: 'mon-s', text: `${convModelLabel(k)} · ${k.busy ? k.activity || 'working' : convStatus(k)}` })))] : []),
      ...(list.length || task.read || (p && c.busy) ? [
        el('h3', { text: 'Where the time went' }),
        el('div', { class: 'mon-split' }, ...[seg('write', 'Writing'), seg('read', 'Reading'), seg('load', 'Loading the model'), seg('other', 'Tools and waiting')].filter(Boolean)),
        el('div', { class: 'mon-keys' }, ...[key('write', 'Writing'), key('read', 'Reading'), key('load', 'Loading'), key('other', 'Tools and waiting')].filter(Boolean)),
        ...(list.length ? [el('h3', { text: `Last steps (of ${Math.max(num(task.all), task.steps, list.length)})` }), table(list.slice(0, 6))] : [])] : []),
      ...(models.length ? [el('h3', { text: `Loaded models${remote ? ` on ${remote.name}` : ''}` }), ...models.map((m) => el('div', { class: 'mon-row' }, el('span', { text: m.name }), el('span', { class: 'mon-s', text: `window ${num(m.context_length).toLocaleString('en-US')}${m.size ? ` · ${(m.size / 1024 ** 3).toFixed(1)} GB${m.size_vram < m.size * 0.95 ? `, ${Math.round((m.size_vram / m.size) * 100)}% on the graphics card` : ''}` : ''}` })))] : [])
    ],
    steps: () => [list.length ? table(list.slice(0, 200)) : el('div', { class: 'hint', text: 'No finished step yet.' })],
    log: () => {
      const ev = (c.log || []).filter((e) => e.at >= since).slice(-200).reverse();
      return [ev.length ? el('div', { class: 'mon-log' }, ...ev.map((e) => el('div', { class: e.kind === 'error' || (e.kind === 'tool' && e.failed) || (e.kind === 'response' && !e.ok) ? 'bad' : e.kind === 'notice' ? 'note' : '' }, el('span', { text: new Date(e.at).toLocaleTimeString() }), DebugLog.line(e, e.at).replace(/^\+0\.0s\s*/, '')))) : el('div', { class: 'hint', text: 'Nothing logged yet.' })];
    }
  };
  body.replaceChildren(
    el('div', { class: 'mon-state' }, el('span', { class: `mon-dot ${phase}` }), el('b', { text: done }),
      el('span', { class: 'mon-s', text: [c.busy && c.activity && phase === 'tool' ? c.activity : '', `${modelWithPlace(convModelLabel(c))}`, c.todos?.length ? `plan ${doneN}/${c.todos.length}` : '', `${c.busy ? 'running' : 'took'} ${span(end - since)}`].filter(Boolean).join(' · ') })),
    el('div', { class: 'mon-strip' }, ...STRIP.map((k) => el('span', { class: k === lit ? 'on' : '', text: { idle: 'Idle', loading: 'Loading', reading: 'Reading', thinking: 'Thinking', writing: 'Writing', tool: 'Tool', waiting: 'Waiting' }[k] })), el('span', { class: 'mon-s mon-step', text: step?.text || '' })),
    el('div', { class: 'mon-bar mon-progress' }, el('div', { class: 'mon-fill', style: `width:${step?.share ? Math.round(step.share * 100) : 0}%` })),
    ...views[tab]()
  );
}

// Hold the moment on screen: what the conversation says now is copied, since the task goes on.
function freeze(on) {
  const c = state.conv;
  held = on && c ? { at: Date.now(), speeds: { ...state.speeds }, conv: { ...c, live: c.live && { ...c.live }, task: c.task && { ...c.task }, log: [...(c.log || [])], todos: [...(c.todos || [])], subagents: (c.subagents || []).map((k) => ({ ...k })) } } : null;
  const head = body?.parentElement?.querySelector('.mon-head');
  if (!head) return;
  head.querySelector('.mon-freeze').textContent = held ? 'Go on' : 'Freeze';
  const l = head.querySelector('.mon-live');
  l.textContent = held ? 'Frozen' : 'Live';
  l.classList.toggle('off', !!held);
}
async function beat() {
  if (!body?.isConnected || $('#home').classList.contains('hidden')) return stop();
  if (!wanted()) { stop(); return renderCenter(); } // switched off in Settings meanwhile
  const c = state.conv;
  if (held && drawn !== c.id) freeze(false); // another conversation
  if (document.hidden || held) return;
  const busy = c.busy || (c.subagents || []).some((k) => k.busy);
  if (drawn !== c.id) { drawn = c.id; ctx = null; hist.rate = []; }
  if (busy) sample();
  if (busy || wasBusy || tick % 10 === 0) draw();
  if (wasBusy && !busy) { ctx = null; coolUntil = tick + 7; } // the last figures of a finished task
  wasBusy = busy;
  const mine = tick++;
  const fresh = await measure(mine, busy).catch(() => false);
  if (mine === 0 || (fresh && !busy && tab === 'overview')) draw();
}
function stop() {
  clearInterval(timer);
  timer = null;
}
function show(k) {
  tab = k;
  for (const b of body?.parentElement?.querySelectorAll('.mon-tabs button') || []) b.classList.toggle('on', b.dataset.tab === k);
  draw();
}
// From elsewhere in the app: the monitor at one of its pages.
function open(k) {
  state.monitorPinned = true;
  tab = k;
  renderCenter();
  show(k);
}
const refresh = () => { if (timer && !$('#home').classList.contains('hidden')) draw(); };
// Fills the home panel; returns false when the start page belongs there.
function render(home) {
  if (!wanted()) { stop(); return false; }
  if (timer && body?.isConnected) { // already on screen: it redraws itself
    if (drawn !== state.conv.id || state.conv.busy !== wasBusy) { tick = 0; coolUntil = -1; beat().catch(() => {}); }
    return true;
  }
  held = null; // opened anew
  body = el('div', { class: 'mon-body' });
  home.replaceChildren(el('div', { class: 'home-inner mon' },
    el('div', { class: 'mon-head' }, el('h1', { text: 'Monitor' }),
      el('span', { class: 'mon-live', text: 'Live' }),
      el('div', { class: 'mon-tabs' }, ...[['overview', 'Overview'], ['steps', 'Steps'], ['log', 'Log'], ['pictures', 'Pictures']].map(([k, label]) => el('button', { class: `ghost${tab === k ? ' on' : ''}`, text: label, dataset: { tab: k }, onclick: () => show(k) }))),
      el('button', { class: 'ghost mon-freeze', text: 'Freeze', title: 'Hold the figures still to read them. The task goes on.', onclick: () => { freeze(!held); if (held) draw(); else beat().catch(() => {}); } }),
      el('button', { class: 'ghost', text: 'Start page', title: 'Back to the start page. The Monitor button in the bar below opens this again.', onclick: () => { state.monitorPinned = false; if (state.conv) state.conv.monitorOn = false; stop(); renderCenter(); } })),
    body));
  tick = 0;
  coolUntil = -1;
  ctx = null;
  stop();
  timer = setInterval(() => beat().catch(() => {}), 1000);
  beat().catch(() => {});
  return true;
}

// The same figures as plain data, for a device that shows the monitor (src/monitorshare.js). It
// works while the monitor is not on screen here too: then the looks are taken now.
let glances = 0;
async function snapshot() {
  const c = state.conv;
  const busy = !!c?.busy;
  if (Date.now() - measuredAt > 1900 || !hw?.cards?.length) await measure((glances++ % 4) * 2, true).catch(() => {});
  if (busy && (!timer || document.hidden)) sample();
  const now = Date.now();
  const p = c?.live;
  const phase = !c ? 'idle' : phaseOf({ busy, waiting: !!c.pendingQuestion || convStatus(c) === 'waiting', live: p, silent: !!p && Progress.pastReading(p, now) });
  const task = c ? c.task || taskFromLog(c.log) : null;
  const list = task ? steps(c.log, task.at) : [];
  const known = (c && state.speeds[c.lastSpeedKey]) || {};
  const stats = speedStats(list);
  const use = c ? contextUse(c) : { tokens: 0, window: 0 };
  const todos = c?.todos || [];
  const remote = workingNode();
  const end = busy ? now : Math.max(c?.taskEndedAt || 0, list[0]?.at || 0);
  const r = (x) => Math.round(Number(x) || 0);
  return {
    busy, phase, label: phase === 'idle' && list.length ? ended(c) : PHASES[phase],
    project: String(state.ws?.name || ''), title: c?.display.length ? String(c.title || '').slice(0, 120) : '',
    model: c ? String(state.settings.model || '') : '', node: remote?.name || '', seconds: task && end ? Math.max(0, r((end - task.at) / 1000)) : 0,
    plan: { done: todos.filter((t) => t.status === 'completed').length, total: todos.length, step: String(todos.find((t) => t.status === 'in_progress')?.content || '').slice(0, 120), steps: todos.slice(0, 24).map((t) => ({ text: String(t.content || '').slice(0, 160), state: t.status === 'completed' ? 2 : t.status === 'in_progress' ? 1 : 0 })) },
    activity: String(c?.activity || '').slice(0, 120), ask: DeviceAsk.open(), pictures: c ? Pictures.forDevice(c) : [],
    write: { now: p?.firstAt ? r(liveRate(live.tokens)) : 0, last: r(known.write), avg: r(stats.write?.avg), max: r(stats.write?.max), line: hist.rate.slice(-60).map(r) },
    read: { last: r(known.read), avg: r(stats.read?.avg), max: r(stats.read?.max) },
    context: { used: r(use.tokens), size: r(use.window) },
    gpus: remote || !hw ? [] : hw.cards.slice(0, 4).map((g, i) => {
      const mine = jobs[i] || [];
      const h = mine.length === 1 ? cardHolds(mine[0]) : null;
      return { name: shortCard(g.name), util: r(g.util), used: r(g.usedMB), total: r(g.totalMB), temp: r(g.temp), watts: r(g.watts), limit: r(g.limitW), toCard: r(g.toCard), doing: hw.cards.length > 1 && jobs.length ? cardDoing(g, mine, phase) : '', part: h?.part || '', model: r(cardShare(g, mine)?.[0]), line: (hist.cards[i]?.util || []).slice(-60).map(r) };
    }),
    cpu: remote || !hw ? null : { pct: r(hw.cpuPct), temp: hw.cpuTemp == null ? 0 : r(hw.cpuTemp), cores: (hw.cores || []).slice(0, 64).map(r) },
    memory: remote || !hw ? null : { used: Math.round(hw.ramUsedGB * 10) / 10, total: r(hw.ramGB) },
    disk: remote || !hw?.disk ? null : { read: Math.round(hw.disk.read * 10) / 10, write: Math.round(hw.disk.write * 10) / 10 },
    steps: list.length ? Math.max(num(task.all), task.steps, list.length) : 0
  };
}

window.Monitor = { ...MonitorExports, wanted, render, snapshot, open, refresh };
})();
