'use strict';

// The chat as a device on the network shows it (v0.84): what the user wrote, what Qwen answered,
// and each step as one line. Not the thinking, not what the steps returned. Secrets are taken out
// in the main process (redact.js) before anything is shortened or leaves.

(() => {
const ENTRIES = 120;
const RAW = 20_000; // of one text, before secrets are taken out
const EACH = 2400;
const NEWEST = 12_000; // the last answer, to be read to its end
const ALL = 24_000;

// Markdown as plain text: the device has one font and no formatting. Every pattern is bounded:
// a model that is stuck writes thousands of line breaks or brackets.
// Qwen's thoughts: a block that begins a line. A text that only mentions the tag stays as it is.
// `live`: the text is still being written, and its beginning may be cut off in the middle of them.
const noThoughts = (t, live) => { const x = String(t || '').replace(/(^|\n)[ \t]*<think>[^]*?(?:<\/think>|$)/g, '$1'); return live ? x.replace(/^[^]*<\/think>/, '') : x; };
function plain(md) {
  return String(md || '')
    .slice(0, RAW)
    .replace(/\n[ \t]*(?:\n[ \t]*)+\n/g, '\n\n')
    .replace(/^```.*$/gm, '')
    .replace(/!\[([^\]\n]{0,200})\]\([^)\n]{0,500}\)/g, '$1')
    .replace(/\[([^\]\n]{1,200})\]\([^)\s]{1,500}\)/g, '$1')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/^([ \t]{0,20})[-*+][ \t]+/gm, '$1• ')
    .replace(/^[ \t|:-]{3,}$/gm, (l) => (l.includes('|') && l.includes('---') ? '' : l))
    .replace(/\*\*(?=\S)([^\n]{0,300}?\S)\*\*/g, '$1')
    .replace(/`([^`\n]{1,300})`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
const short = (s, n) => (s.length > n ? `${s.slice(0, n).toWellFormed()}…` : s);
const tail = (s, n) => (s.length > n ? `…${s.slice(-n).toWellFormed()}` : s);
// A text that is cut, or still being written, loses its last word: half a key is not known as one.
const whole = (s, more) => { const t = String(s || ''); return t.length > RAW ? t.slice(0, RAW).replace(/\S*$/, '') : more ? t.replace(/\S*$/, '') : t; };
const plainMessage = (s) => String(s ?? '').toWellFormed().replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f]/g, '').trim().slice(0, 4000);
const noTags = (h) => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// First in the window: the texts as they are. `stepText(call, rec)`: the one line of a step.
// `live(item)`: the text of an answer still being written. w: who; s: 0 running, 1 done, 2 failed.
function raw(display, { stepText, live = () => '' }) {
  const out = [];
  for (const d of display.slice(-ENTRIES)) {
    if (d.t === 'user') out.push({ w: 'user', t: whole(d.text) });
    else if (d.t === 'assistant') {
      const now = d.content ? '' : live(d);
      out.push({ w: 'qwen', t: d.content ? whole(d.content) : whole(now.length > RAW ? now.slice(-RAW).replace(/^\S*/, '') : now, true), ...(now ? { live: true } : {}) });
      for (const r of d.steps || []) out.push({ w: 'step', t: whole(stepText(r.call, r)), m: noTags(r.metaHtml || r.meta).slice(0, 2000), s: r.status === 'running' ? 0 : r.status === 'bad' ? 2 : 1 });
    } else if (d.t === 'error') out.push({ w: 'error', t: whole(d.text) });
    else if (d.t === 'notice' && d.text) out.push({ w: 'note', t: whole(d.text) });
  }
  return out.slice(-ENTRIES * 2);
}
// Then in the main process: without secrets (`safe`), as plain text, and only now shortened. The
// newest win when it is too much.
// `full`: for another PC, which has the room.
function shape(list, safe, full = false) {
  const more = full ? 8 : 1;
  const hide = (t) => safe(t).replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^]*$/, '«redacted»'); // one without its end, too
  const newest = list.findLastIndex((e) => e.w === 'qwen' && e.t.trim());
  let left = ALL * more;
  const keep = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    const said = e.w === 'qwen' ? noThoughts(hide(e.t), e.live) : hide(e.t);
    const t = full && e.w === 'qwen' ? said.toWellFormed().trim() : plain(said); // another PC draws the Markdown itself
    const text = e.w === 'step' ? short(t.replace(/\s+/g, ' '), 160) : e.w === 'note' ? short(t, 400) : e.w === 'error' ? short(t, 600) : i === newest ? (e.live ? tail : short)(t, full ? RAW : NEWEST) : short(t, EACH * more);
    if (!text) continue;
    left -= text.length + 20;
    if (left < 0) break;
    keep.push({ w: e.w, t: text, ...(e.w === 'step' ? { m: short(hide(e.m || ''), 60), s: e.s } : {}) });
  }
  return keep.reverse();
}
const DeviceChatExports = { plainMessage, plain, raw, shape, ALL };
if (typeof module !== 'undefined' && module.exports) { module.exports = DeviceChatExports; return; }

const writing = new WeakMap(); // an answer being written → its text so far
function stepText(call, rec) {
  const name = call?.function?.name || '';
  const d = describeCall(name, safeArgs(call));
  return `${rec.verb || TOOL_INFO[name]?.verb || (name.startsWith('mcp__') ? mcpServerOf(name) : name)} ${d.target || ''}`.trim();
}
function now() {
  const c = state.conv;
  return { id: c?.id || '', title: String(c?.title || '').slice(0, 120), entries: c ? raw(c.display, { stepText, live: (d) => writing.get(d)?.() || '' }) : [] };
}
// A message typed on a device, for the chat it had on screen. `mid`: its number, so that one that
// is sent again after a lost reply counts once.
const taken = [];
async function send({ id, mid, text, device }) {
  const t = plainMessage(text);
  if (!t || !mid) return { error: 'The message is empty' };
  if (taken.includes(mid)) return { ok: true };
  const c = state.conv;
  if (!state.ws || !c) return { error: 'Open a folder and a chat in QWS first' };
  if (c.id !== String(id || '')) return { error: 'QWS shows another chat now. Look again, then send.' };
  if (c.pendingQuestion || c.pendingApproval) return { error: 'Qwen is waiting for an answer first' };
  if (/^\/\w/.test(t)) return { error: 'Commands that begin with / work on the PC only' };
  taken.push(mid); // at once: a second copy may come while this one is added
  if (taken.length > 50) taken.shift();
  const r = await new Promise((done) => {
    if (c.busy) { queueSteer(c, t); return done({ ok: true }); }
    sendNow(c, t, { device: true, onAdded: () => done({ ok: true }) }).catch((e) => done({ error: cleanError(e) }));
  });
  if (!r.ok) { taken.splice(taken.lastIndexOf(mid), 1); return r; } // not there: the same message may be sent again
  toast({ key: 'device-message', icon: 'server', timeout: 8000, text: [el('b', { text: `Written on ${device}: ` }), short(t, 200)] });
  return r;
}
window.DeviceChat = { ...DeviceChatExports, writing, now, send };
})();
