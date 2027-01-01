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
  return (log || []).filter((e) => e.kind === 'response' && e.ok && !e.aborted && e.at >= since).map((e) => ({
    at: e.at, prompt: num(e.promptTokens), reused: e.cachedTokens == null ? null : num(e.cachedTokens), output: num(e.completionTokens), rate: num(e.genTokPerSec), ms: num(e.ms)
  })).reverse();
}
// Where the time of the task went, in ms: loading, reading, writing, and the rest (tools, waiting
// for the user). `now` is the end for a task still running.
function timeSplit(log, since, now) {
  const t = { load: 0, read: 0, write: 0, other: 0 };
  for (const e of log || []) {
    if (e.kind !== 'response' || !e.ok || e.at < since) continue;
    t.load += num(e.loadMs);
    t.read += num(e.promptMs);
    if (e.genTokPerSec > 0) t.write += (num(e.completionTokens) / e.genTokPerSec) * 1000;
    else t.write += Math.max(0, num(e.ms) - num(e.loadMs) - num(e.promptMs));
  }
  t.other = Math.max(0, now - since - t.load - t.read - t.write);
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

const push = (list, v) => { list.push(v); if (list.length > KEEP) list.splice(0, list.length - KEEP); return list; };
const kilo = (n) => (n >= 10000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(Math.round(n)));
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

const MonitorExports = { KEEP, steps, timeSplit, liveRate, phaseOf, PHASES, push, kilo, gb, span, shortCard, points };
if (typeof module !== 'undefined' && module.exports) { module.exports = MonitorExports; return; }

// ---------- on screen ----------
const hist = { rate: [], cpu: [], cards: {} };
let live = { conv: null, tokens: [] }; // token counts of the running step
let hw = null;
let models = [];
let ctx = null;
let timer = null;
let tick = 0;
let body = null;

// Shown for a conversation that has run a task here, until the user goes back to the start page.
const wanted = () => !!(state.ws && state.conv && state.settings?.monitor !== false && (state.monitorPinned || (state.conv.monitorOn && (state.conv.busy || state.conv.log?.length))));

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

function sample() {
  const c = state.conv;
  const p = c?.live;
  const key = p ? `${c.id}|${p.startedAt}` : null;
  if (live.conv !== key) live = { conv: key, tokens: [] };
  if (p?.firstAt) push(live.tokens, { at: Date.now(), tokens: p.tokens });
  push(hist.rate, p?.firstAt ? liveRate(live.tokens) : 0);
}
async function measure() {
  if (tick % 2 === 0) {
    hw = await api.monitorHardware().catch(() => null);
    if (hw) push(hist.cpu, hw.cpuPct);
    for (const [i, g] of (hw?.cards || []).entries()) push((hist.cards[i] ||= []), g.util);
  }
  if (tick % 8 === 0 && state.settings.provider === 'ollama') models = await api.ollamaPs(workingNode()?.baseUrl || state.settings.baseUrl).catch(() => []);
}

function draw() {
  const c = state.conv;
  if (!body?.isConnected || !c) return;
  const now = Date.now();
  const p = c.live;
  const phase = phaseOf({ busy: c.busy, waiting: !!c.pendingQuestion || convStatus(c) === 'waiting', live: p, silent: !!p && Progress.pastReading(p, now) });
  const since = c.taskStartedAt || c.log?.find((e) => e.kind === 'request')?.at || now;
  const list = steps(c.log, since);
  if (!ctx || tick % 5 === 0) ctx = contextUse(c);
  const at = `${CacheKeep.serverKey(workingNode()?.baseUrl || state.settings.baseUrl)}|${state.settings.model}`;
  const known = state.speeds[at] || {};
  const rate = p?.firstAt ? liveRate(live.tokens) : 0;
  const end = c.busy ? now : c.updatedAt || now;
  const split = timeSplit(c.log, since, Math.max(end, list[0]?.at || 0));
  const total = Math.max(1, split.load + split.read + split.write + split.other);
  const remote = workingNode();
  const doneN = (c.todos || []).filter((t) => t.status === 'completed').length;

  const tiles = [
    tile('Writing speed', rate ? `${rate.toFixed(0)} tok/s` : known.write ? `${known.write.toFixed(0)} tok/s` : '–', rate ? 'now, about' : known.write ? 'last measured' : 'after the first step', chart(hist.rate)),
    tile('Reading speed', known.read ? `${Math.round(known.read).toLocaleString('en-US')} tok/s` : '–', known.read ? 'last measured' : 'after the first long read'),
    tile('Context', `${kilo(ctx.tokens)} of ${kilo(ctx.window)}`, `${Math.round((ctx.tokens / ctx.window) * 100)}% used`, bar(ctx.tokens / ctx.window, true)),
    ...(remote ? [] : (hw?.cards || []).map((g, i) => tile(shortCard(g.name), `${g.util}%`, `${gb(g.usedMB)} of ${gb(g.totalMB)} GB · ${g.temp} °C${g.watts ? ` · ${Math.round(g.watts)} W` : ''}`, bar(g.usedMB / Math.max(1, g.totalMB)), chart(hist.cards[i] || [], 100)))),
    ...(remote || !hw ? [] : [
      tile('Processor', `${hw.cpuPct}%`, `${hw.threads} threads`, chart(hist.cpu, 100)),
      tile('Memory', `${hw.ramUsedGB.toFixed(1)} of ${hw.ramGB.toFixed(0)} GB`, `${Math.round((hw.ramUsedGB / hw.ramGB) * 100)}% used`, bar(hw.ramUsedGB / hw.ramGB, true))])
  ];
  const seg = (k, label) => (split[k] / total > 0.005 ? el('div', { class: `mon-seg ${k}`, style: `flex:${split[k]}`, title: `${label}: ${span(split[k])}` }) : null);
  const key = (k, label) => (split[k] / total > 0.005 ? el('span', { class: 'mon-key' }, el('i', { class: k }), `${label} ${span(split[k])} (${Math.round((split[k] / total) * 100)}%)`) : null);
  const kids = c.subagents || [];

  body.replaceChildren(
    el('div', { class: 'mon-state' }, el('span', { class: `mon-dot ${phase}` }), el('b', { text: phase === 'idle' && list.length ? { error: 'Stopped with an error', stopped: 'Stopped' }[c.status] || 'Finished' : PHASES[phase] }),
      el('span', { class: 'mon-s', text: [c.busy && c.activity && phase === 'tool' ? c.activity : '', `${modelWithPlace(convModelLabel(c))}`, c.todos?.length ? `plan ${doneN}/${c.todos.length}` : '', `${c.busy ? 'running' : 'took'} ${span(end - since)}`].filter(Boolean).join(' · ') })),
    el('div', { class: 'mon-grid' }, ...tiles),
    ...(remote ? [el('div', { class: 'hint', text: `Qwen runs on ${remote.name}. Graphics card figures can only be read on the PC this app runs on.` })] : []),
    ...(kids.length ? [el('h3', { text: 'Subtasks' }), ...kids.map((k) => el('div', { class: 'mon-row' }, el('span', { text: k.title.replace(/^↳ /, '') }), el('span', { class: 'mon-s', text: `${convModelLabel(k)} · ${k.busy ? k.activity || 'working' : convStatus(k)}` })))] : []),
    ...(list.length ? [
      el('h3', { text: 'Where the time went' }),
      el('div', { class: 'mon-split' }, ...[seg('write', 'Writing'), seg('read', 'Reading'), seg('load', 'Loading the model'), seg('other', 'Tools and waiting')].filter(Boolean)),
      el('div', { class: 'mon-keys' }, ...[key('write', 'Writing'), key('read', 'Reading'), key('load', 'Loading'), key('other', 'Tools and waiting')].filter(Boolean)),
      el('h3', { text: `Steps (${list.length})` }),
      el('div', { class: 'mon-table' }, ...['Time', 'Prompt', 'Reused', 'Written', 'Speed', 'Took'].map((t) => el('span', { class: 'mon-h', text: t })),
        ...list.slice(0, 8).flatMap((s) => [new Date(s.at).toLocaleTimeString(), s.prompt.toLocaleString('en-US'), s.reused == null ? '–' : s.reused.toLocaleString('en-US'), s.output.toLocaleString('en-US'), s.rate ? `${s.rate} tok/s` : '–', span(s.ms)].map((t) => el('span', { text: t }))))] : []),
    ...(models.length ? [el('h3', { text: `Loaded models${remote ? ` on ${remote.name}` : ''}` }), ...models.map((m) => el('div', { class: 'mon-row' }, el('span', { text: m.name }), el('span', { class: 'mon-s', text: `window ${num(m.context_length).toLocaleString('en-US')}${m.size ? ` · ${(m.size / 1024 ** 3).toFixed(1)} GB${m.size_vram < m.size * 0.95 ? `, ${Math.round((m.size_vram / m.size) * 100)}% on the graphics card` : ''}` : ''}` })))] : [])
  );
}

async function beat() {
  if (!body?.isConnected || $('#home').classList.contains('hidden') || !wanted()) return stop();
  sample();
  draw();
  const mine = tick++;
  await measure().catch(() => {});
  if (mine === 0) draw(); // the first figures at once
}
function stop() {
  clearInterval(timer);
  timer = null;
}
// Fills the home panel; returns false when the start page belongs there.
function render(home) {
  if (!wanted()) { stop(); return false; }
  if (timer && body?.isConnected) return true; // already on screen: it redraws itself
  body = el('div', { class: 'mon-body' });
  home.replaceChildren(el('div', { class: 'home-inner mon' },
    el('div', { class: 'mon-head' }, el('h1', { text: 'Monitor' }),
      el('button', { class: 'ghost', text: 'Start page', title: 'Back to the start page. The Monitor button in the bar below opens this again.', onclick: () => { state.monitorPinned = false; if (state.conv) state.conv.monitorOn = false; stop(); renderCenter(); } })),
    body));
  tick = 0;
  ctx = null;
  stop();
  timer = setInterval(() => beat().catch(() => {}), 1000);
  beat().catch(() => {});
  return true;
}

window.Monitor = { ...MonitorExports, wanted, render };
})();
