'use strict';

// The chat as a device on the network shows it (v0.84): what the user wrote, what Qwen answered,
// and each step as one line. Not the thinking, not what the steps returned. Secrets are taken out
// in the main process (redact.js) before anything leaves.

(() => {
const ENTRIES = 120;
const EACH = 2400;
const ALL = 24_000;

// Markdown as plain text: the device has one font and no formatting.
function plain(md) {
  return String(md || '')
    .replace(/<think>[^]*?(?:<\/think>|$)/g, '')
    .replace(/^```.*$/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^(\s*)[-*+]\s+/gm, '$1• ')
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-*:?\s*$/gm, '')
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
const short = (s, n) => (s.length > n ? `${s.slice(0, n).toWellFormed()}…` : s);
const plainMessage = (s) => String(s ?? '').toWellFormed().replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f]/g, '').trim().slice(0, 4000);
const noTags = (h) => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// `stepText(call, rec)`: the one line of a step. `live(item)`: the text of an answer still being
// written. Newest entries win when it is too much. w: who; s: 0 running, 1 done, 2 failed.
function entries(display, { stepText, live = () => '' }) {
  const out = [];
  for (const d of display.slice(-ENTRIES)) {
    if (d.t === 'user') out.push({ w: 'user', t: short(plain(d.text), EACH) });
    else if (d.t === 'assistant') {
      const t = plain(d.content || live(d));
      if (t) out.push({ w: 'qwen', t: short(t, EACH) });
      for (const r of d.steps || []) out.push({ w: 'step', t: short(stepText(r.call, r), 160), m: short(noTags(r.metaHtml || r.meta), 60), s: r.status === 'running' ? 0 : r.status === 'bad' ? 2 : 1 });
    } else if (d.t === 'error') out.push({ w: 'error', t: short(plain(d.text), 600) });
    else if (d.t === 'notice' && d.text) out.push({ w: 'note', t: short(plain(d.text), 400) });
  }
  let left = ALL;
  const keep = [];
  for (const e of out.slice(-ENTRIES * 2).reverse()) {
    left -= e.t.length + 20;
    if (left < 0) break;
    keep.push(e);
  }
  return keep.reverse().filter((e) => e.t);
}
const DeviceChatExports = { plainMessage, plain, entries, ALL };
if (typeof module !== 'undefined' && module.exports) { module.exports = DeviceChatExports; return; }

const writing = new WeakMap(); // an answer being written → its text so far
function stepText(call, rec) {
  const name = call?.function?.name || '';
  const d = describeCall(name, safeArgs(call));
  return `${rec.verb || TOOL_INFO[name]?.verb || (name.startsWith('mcp__') ? mcpServerOf(name) : name)} ${d.target || ''}`.trim();
}
function now() {
  const c = state.conv;
  return { id: c?.id || '', title: String(c?.title || '').slice(0, 120), entries: c ? entries(c.display, { stepText, live: (d) => writing.get(d)?.() || '' }) : [] };
}
// A message typed on a device, for the chat it had on screen. `mid`: its number, so that one that
// is sent again after a lost reply counts once.
const taken = [];
async function send({ id, mid, text, device }) {
  const t = plainMessage(text);
  if (!t || !mid) return { error: 'The message is empty' };
  if (taken.includes(mid)) return { ok: true };
  const c = state.conv;
  if (!state.ws) return { error: 'Open a folder in QWS first' };
  if ((c?.id || '') !== String(id || '')) return { error: 'QWS shows another chat now. Look again, then send.' };
  if (c?.pendingQuestion || c?.pendingApproval) return { error: 'Qwen is waiting for an answer first' };
  taken.push(mid);
  if (taken.length > 50) taken.shift();
  toast({ key: 'device-message', icon: 'server', timeout: 8000, text: [el('b', { text: `Written on ${device}: ` }), short(t, 200)] });
  if (c) return remoteContinueConversation({ id: c.id, text: t });
  $('#prompt').value = t; // the start page: as if typed here
  $('#btn-send').onclick();
  return { ok: true };
}
window.DeviceChat = { ...DeviceChatExports, writing, now, send };
})();
