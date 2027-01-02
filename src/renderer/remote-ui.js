'use strict';
// What devices of the user's (a phone, a Switch, another PC; monitorshare.js) ask of this QWS, and
// which of them may do what. The other end, this PC working on another one, is peerview.js.
async function handleRemoteAsk({ id, kind, payload }) {
  let result;
  try {
    if (kind === 'monitor') result = { ok: true, monitor: await Monitor.snapshot() };
    else if (kind === 'pairMonitor') result = { ok: true, allowed: await askPairMonitor(payload || {}) };
    else if (kind === 'deviceAnswer') result = DeviceAsk.answer(payload || {});
    else if (kind === 'chat') result = { ok: true, chat: DeviceChat.now() };
    else if (kind === 'deviceControl') result = await DeviceControl.run(payload || {});
    else if (kind === 'deviceChanges') result = await changesForDevice(payload || {});
    else if (kind === 'deviceMessage') result = await DeviceChat.send(payload || {});
    else if (kind === 'pictureOf') result = { ok: true, src: await Pictures.sourceOf(payload?.name) };
    else result = { ok: false, code: 400, error: 'Unknown action' };
  } catch (e) {
    result = { ok: false, code: 500, error: cleanError(e) };
  }
  api.remoteAnswer(id, result);
}

// What Qwen changed in the chat on screen, for another PC (src/devicefiles.js).
const counted = new WeakMap(); // a change → { stamp, add, del }: counting lines is work, and it is asked for again and again
let serials = 0;
const serial = new WeakMap(); // a change → a number of its own: another chat may have changed the same file
async function changesForDevice({ op, path, rev, root }) {
  const moving = { error: 'Another project is being opened there.' };
  if (state.ws?.root !== root) return moving;
  const all = state.conv?.changes || new Map(), now = async (p, c) => (c.deleted ? '' : await api.read(p).catch(() => null));
  if (op === 'changes') {
    const list = [...all].slice(0, 300), stamps = await api.stamps(list.map(([p]) => p)), files = [];
    for (const [i, [p, c]] of list.entries()) {
      const stamp = `${stamps[i]}|${c.deleted ? 'D' : ''}|${c.original === null ? -1 : c.original.length}`;
      let n = counted.get(c);
      if (n?.stamp !== stamp) { const t = await now(p, c), d = t === null ? { added: 0, removed: 0 } : diffStats(c.original ?? '', t); counted.set(c, (n = { stamp, add: d.added, del: d.removed })); }
      files.push({ path: p, st: c.deleted ? 'D' : c.original === null ? 'A' : 'M', add: n.add, del: n.del });
    }
    return state.ws?.root === root ? { files } : moving;
  }
  const c = all.get(path);
  if (!c) return { error: 'This change is not there any more.' };
  if (!serial.has(c)) serial.set(c, ++serials);
  const is = `${(await api.stamps([path]))[0]}|${c.deleted ? 'D' : ''}|${serial.get(c)}`;
  if (rev === is) return { same: true, rev: is };
  const after = await now(path, c);
  return state.ws?.root !== root ? moving : after === null ? { error: 'This file can\'t be shown.' } : { before: c.original ?? '', after, rev: is };
}

// Runs a conversation without putting it on screen — the same shape automations use.
async function runRemoteConversation(c) {
  setBusy(c, true);
  let failed = false;
  try {
    failed = await runConversation(c);
  } catch (e) {
    failed = true;
    addError(c, `Something went wrong: ${cleanError(e)}`);
  } finally {
    c.status = c.stopRequested ? 'stopped' : failed ? 'error' : 'done';
    setBusy(c, false);
    saveConv(c, true);
    flushSpend();
    proposeLessons(c);
    proposeSkill(c, failed);
    maybeReviewPass(c, failed);
    continueIfSteered(c);
    maybeCheckGoal(c, failed);
  }
}

// A device on the network asks to see the monitor: allowed here, by the user, once.
function askPairMonitor({ name, pin }) {
  return new Promise((resolve) => {
    const may = (v) => () => { resolve(v); setTimeout(renderShareDevices, 500); };
    const t = toast({
      key: 'pair-monitor',
      onDismiss: () => resolve(false),
      icon: 'server',
      text: [el('b', { text: `${name} wants to show your QWS monitor.` }), ` Allow it only if it shows the number ${pin.slice(0, 3)} ${pin.slice(3)}. It sees the figures, the plan and the pictures of the task. With "everything" it also shows the chat, answers for you (risky steps after a warning), writes to Qwen, opens and makes projects, and sees the files of the open one: whoever holds it can use this PC through Qwen. You can change that in Settings → Remote sessions.`],
      actions: [{ label: 'Not now', onClick: () => resolve(false) }, { label: 'Allow everything', onClick: may('answer') }, { label: 'Allow, only look', primary: true, onClick: may('look') }]
    });
    setTimeout(() => { t.close(); resolve(false); }, 110_000);
  });
}
api.onMonitorShareChanged?.(() => renderShareDevices());
// The devices that may see the monitor, in Settings.
async function renderShareDevices() {
  const box = $('#s-share-devices');
  if (!box) return;
  const st = await api.monitorShare().catch(() => null);
  if (!st) return;
  box.replaceChildren(
    ...(st.problem ? [el('div', { class: 'hint danger-text', text: st.problem })] : []),
    ...st.devices.map((d) => {
      const box2 = (what, on, label, title) => { const b = el('input', { type: 'checkbox', checked: on, onchange: async () => { await api.monitorShareMay(d.id, what, b.checked); renderShareDevices(); } }); return el('label', { class: 'check', title }, b, label); };
      return el('div', { class: 'mcp-item' }, el('span', { class: 'dot ready' }), el('div', { class: 'mcp-main' }, el('div', { class: 'mcp-name', text: d.name }), el('div', { class: 'mcp-sub', text: `may see the monitor${d.chat ? ', the chat' : ''}${d.answer ? ', answer' : ''}${d.write ? ', write to Qwen' : ''}${d.control ? ', steer' : ''}${d.files ? ', see the files' : ''}${d.screen ? ', use the screen' : ''}${d.at ? `, since ${new Date(d.at).toLocaleDateString()}` : ''}` })),
        box2('chat', d.chat, ' chat', 'It shows the chat on screen here, without secrets and thinking, and what your other PCs work on (their projects and the titles of their chats)'),
        box2('answer', d.answer, ' answers', 'It can answer Qwen\'s questions and approve steps that are not risky'),
        d.answer ? box2('risky', d.risky, ' risky steps', 'It can also approve steps that could delete, overwrite or start something, after a warning and a second press') : null,
        box2('write', d.write, ' writes', 'It can send messages to Qwen in the chat on screen here. Qwen then does what it may do on this PC.'),
        box2('control', d.control, ' steers', 'It can stop Qwen, change chats, and open and make projects. Making a repository on GitHub still asks with a card.'),
        box2('files', d.files, ' files', 'It can look at the files of the project that is open here, without the secrets QWS knows. It can change none of them.'),
        box2('screen', d.screen, ' screen', 'It sees everything on this PC\'s screen and uses its mouse and keyboard: whoever holds it can do what you can do here, also allow every step of Qwen. A sign with Stop is shown here meanwhile.'),        el('button', { class: 'icon-btn', title: 'Remove this device', onclick: async () => { await api.monitorShareForget(d.id); renderShareDevices(); } }, iconEl('trash')));
    }));
}
