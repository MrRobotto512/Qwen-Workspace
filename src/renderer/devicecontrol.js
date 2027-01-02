'use strict';

// What a device on the network can steer in QWS (v0.85), where the user allows it: stop Qwen, the
// chats of the open project, and projects: open a recent one, make a new one here, or one on
// GitHub too. Nothing takes a path: projects and chats are chosen from the list QWS gave, a new
// project has only a name. What GitHub does asks with a card, here and on the device, as always.

(() => {
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,59}$/u;
// A folder's name that every system takes, or ''.
function folderName(s) {
  const n = String(s ?? '').toWellFormed().trim().replace(/\s+/g, ' ').replace(/[. ]+$/, '');
  return NAME.test(n) && !/^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])(?:\.|$)/i.test(n) ? n : '';
}
// Recent projects as the device shows them. `id`: their place is not enough, the list moves.
function projectsOf(recent, open, idOf) {
  const names = recent.map((p) => p.split(/[\\/]+/).filter(Boolean));
  return recent.slice(0, 12).map((p, i) => {
    const n = names[i];
    return { id: idOf(p), name: n.at(-1) || p, in: n.length > 1 ? n.at(-2) : '', open: p === open };
  });
}
const DeviceControlExports = { folderName, projectsOf };
if (typeof module !== 'undefined' && module.exports) { module.exports = DeviceControlExports; return; }

// Short and the same each time; only to tell the projects of this list apart.
const idOf = (p) => { let h = 5381; for (const ch of p) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0; return `p${h.toString(36)}`; };
const told = (device, text) => toast({ key: 'device-control', icon: 'server', timeout: 8000, text: [el('b', { text: `${device}: ` }), text] });
// Nobody is at the PC to be asked about open files.
const unsaved = () => (state.tabs.some(isDirty) ? { error: 'There are unsaved changes in an open file on the PC' } : null);
const busyNow = () => [...state.convs.values()].some((c) => c.busy);
const recent = () => [...new Set([state.ws?.root, ...(state.settings.recentWorkspaces || [])].filter(Boolean))];

function menu() {
  const short = (t) => String(t || 'New chat').slice(0, 90).toWellFormed();
  const known = new Map(state.convList.map((m) => [m.id, { id: m.id, title: short(m.title), at: m.updatedAt || 0 }]));
  for (const c of state.convs.values()) if (!c.isSubagent && (c.display.length || c === state.conv)) known.set(c.id, { id: c.id, title: short(c.title), at: c.updatedAt || Date.now(), busy: !!c.busy });
  const chats = [...known.values()].sort((a, b) => b.at - a.at).slice(0, 20).map(({ at, ...x }) => ({ ...x, open: x.id === state.conv?.id, when: at ? new Date(at).toLocaleDateString() : '' }));
  return { chats, projects: projectsOf(recent(), state.ws?.root, idOf), project: state.ws?.name || '', busy: busyNow() };
}
// A card for the user that is no step of Qwen's: shown here as a notice, and on the device.
function card(c, opts, label) {
  return new Promise((resolve) => {
    if (c.pendingApproval) return resolve(false);
    const finish = (v) => { if (c.pendingApproval?.finish !== finish) return; c.pendingApproval = null; t.close(); renderHistory(); resolve(!!v); };
    const t = toast({ key: 'device-card', icon: 'server', text: [el('b', { text: opts.question }), ` ${opts.command}`], onDismiss: () => finish(false), actions: [{ label: 'Reject', onClick: () => finish(false) }, { label, primary: true, onClick: () => finish(true) }] });
    c.pendingApproval = { id: DeviceAsk.newId(), opts, finish };
    renderHistory();
  });
}
async function newProject({ name, github, device }) {
  const folder = folderName(name);
  if (!folder) return { error: 'Use letters, numbers, spaces, - and _ for the name' };
  if (busyNow()) return { error: 'Qwen is working. Stop it first.' };
  if (unsaved()) return unsaved();
  const where = ['private', 'public'].includes(github) ? github : '';
  if (where) { // before anything is made
    const g = await ghCheck(true).catch(() => null);
    if (!g?.installed || !g.authed) return { error: 'GitHub is not set up on this PC. In QWS, open a project and choose Publish once.' };
  }
  const made = await api.projectCreate(folder);
  if (made.error) return made;
  if (unsaved() || busyNow()) return { error: 'The project was made, but not opened: somebody is working on the PC' }; // begun meanwhile
  await openWorkspace(made.path, true);
  if (state.ws?.root !== made.path) return { error: 'The project was made, but QWS could not open it' };
  toast({ key: 'device-project', icon: 'server', timeout: 9000, text: `New project made on ${device}: ${made.path}` });
  if (where) publish(state.conv, folder, where).catch((e) => toast({ icon: 'alert', timeout: 0, text: `GitHub: ${cleanError(e)}` })); // its card comes to the device by itself
  return { ok: true, note: where ? 'Made. Now confirm GitHub.' : `Made and opened: ${folder}` };
}
async function publish(c, folder, where) {
  const repo = GitHub.repoNameFrom(folder);
  const cmd = `gh repo create ${repo} --${where} --source . --remote origin`;
  const root = state.ws.root;
  if (!(await card(c, { kind: 'command', question: `Create the ${where} repository "${repo}" on GitHub?`, command: cmd }, 'Create'))) return;
  if (state.ws?.root !== root) return; // another project is open by now
  const r = await runGh(cmd, 120_000, root);
  const url = /https:\/\/github\.com\/\S+/.exec(r.output)?.[0];
  toast(r.code === 0 ? { icon: 'check', timeout: 12000, text: [el('b', { text: 'Repository created.' }), url ? ` ${url}` : ''] } : { icon: 'alert', timeout: 0, text: `gh repo create failed:\n${r.output.slice(0, 400)}` });
  refreshGitSync(false).catch(() => {});
}
async function run({ op, id, name, github, device }) {
  const c = state.conv;
  if (op === 'menu') return menu();
  if (op === 'stop') {
    if (!c || c.id !== id) return { error: 'QWS shows another chat now' };
    if (!c.busy) return { ok: true, note: 'It was not running' };
    stopChat(c);
    return { ok: true, note: 'Stopping…' };
  }
  if (op === 'newproject') return newProject({ name, github, device });
  if (op === 'openproject') {
    const dir = recent().find((p) => idOf(p) === id);
    if (!dir) return { error: 'This project is not in the list any more' };
    if (dir === state.ws?.root) return { ok: true, note: 'It is open' };
    if (busyNow()) return { error: 'Qwen is working. Stop it first.' };
    if (unsaved()) return unsaved();
    await openWorkspace(dir, true);
    if (state.ws?.root === dir) told(device, `opened the project ${state.ws.name}`);
    return state.ws?.root === dir ? { ok: true, note: `Opened: ${state.ws.name}` } : { error: 'QWS could not open it. Is the folder still there?' };
  }
  if (!state.ws) return { error: 'Open a project first' };
  if (op === 'newchat') { newChat(); told(device, 'began a new chat'); return { ok: true, note: 'A new chat' }; }
  if (op === 'openchat') {
    if (!state.convs.has(id) && !state.convList.some((m) => m.id === id)) return { error: 'This chat is not in the list any more' };
    await openConv(id);
    if (state.conv?.id === id && c?.id !== id) told(device, 'opened another chat');
    return state.conv?.id === id ? { ok: true, note: 'Opened' } : { error: 'QWS could not open it' };
  }
  return { error: 'Unknown request' };
}
window.DeviceControl = { ...DeviceControlExports, run };
})();
