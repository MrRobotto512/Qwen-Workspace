'use strict';
// The Settings panel: connection, planner, approvals, skills, semantic index,
// MCP servers, and the first-run model pick / connection checks.

const SKILL_SCOPE_TEXT = { project: 'project', claude: 'project · .claude', user: 'personal', claudeuser: 'personal · ~/.claude' };

async function renderSemSettings() {
  const out = $('#sem-status');
  if (!out) return;
  if (!state.ws) {
    out.textContent = 'Open a project folder first.';
    return;
  }
  const st = await api.semStatus().catch(() => ({ exists: false }));
  state.semReady = !!st.exists;
  out.textContent = st.exists
    ? `${st.chunks} chunks from ${st.files} files · ${st.embedder} · built ${new Date(st.builtAt).toLocaleString()}`
    : 'No index yet for this project.';
}

async function buildSemIndex() {
  const out = $('#sem-status');
  if (!state.ws) return flash('Open a project folder first.');
  const btn = $('#sem-build-btn');
  btn.disabled = true;
  out.textContent = 'Indexing…';
  const off = api.onSemProgress((p) => {
    if (p.phase === 'embed' && p.total) out.textContent = `Embedding ${p.done}/${p.total} chunks…`;
  });
  try {
    const r = await api.semIndex();
    if (r.ok) {
      state.semReady = true;
      out.textContent = `${r.chunks} chunks from ${r.files} files · ${r.embedder} · ${r.embedded} newly embedded`;
      flash('Semantic index ready — Qwen can now use semantic_search.');
    } else {
      out.textContent = r.output || 'Indexing failed.';
    }
  } finally {
    off();
    btn.disabled = false;
  }
}

// Recommended skills with one-click install (skillpicks.js).
function renderSkillPicks(skills) {
  const box = $('#skill-picks');
  if (!box) return;
  const have = SkillPicks.installedPicks(skills);
  box.replaceChildren(...SkillPicks.PICKS.map((p) => el('div', { class: 'skill-row', title: p.url },
    iconEl('book'),
    el('span', { class: 'sk-name', text: p.title }),
    el('span', { class: 'sk-desc', text: p.why }),
    have.has(p.dir)
      ? el('span', { class: 'sk-badge', text: 'installed' })
      : el('button', {
        class: 'ghost small',
        onclick: async (e) => {
          e.currentTarget.disabled = true;
          $('#skill-url').value = p.url;
          await installSkillFromUrl();
        }
      }, 'Install'))));
}

async function renderSkillsSettings() {
  const list = $('#skills-list');
  if (!list) return;
  const [skills, archived] = await Promise.all([api.skillsList().catch(() => []), api.skillsArchived().catch(() => [])]);
  renderSkillPicks(skills);
  const win = Number($('#s-contextLength')?.value) || Number(state.settings.contextLength) || 32768;
  if (!skills.length && !archived.length) {
    list.replaceChildren(el('div', { class: 'empty-note', text: 'No skills yet. Install one above, or create .qwen/skills/<name>/SKILL.md in your project.' }));
    return;
  }
  const dirOf = (sk) => String(sk.id).split(':')[1];
  const rows = skills.map((sk) => el('div', { class: 'skill-row', title: sk.description },
    iconEl('book'),
    el('span', { class: 'sk-name', text: sk.name }),
    el('span', { class: 'sk-scope', text: SKILL_SCOPE_TEXT[sk.scope] || sk.scope }),
    sk.chars
      ? el('span', { class: `sk-badge${SkillPicks.weight(sk.chars, win) !== 'ok' ? ' stale' : ''}`, title: 'When the agent loads this skill, all of its SKILL.md enters the context. Large ones crowd a small local model\'s window.', text: SkillPicks.sizeLabel(sk.chars, win) })
      : null,
    sk.createdBy === 'qws'
      ? el('span', { class: `sk-badge${sk.state === 'stale' ? ' stale' : ''}`, title: sk.lastUsed ? `Last used ${new Date(sk.lastUsed).toLocaleDateString()}` : 'Not used yet', text: `written by QWS · used ${sk.uses || 0}×${sk.state === 'stale' ? ' · stale' : ''}` })
      : null,
    el('span', { class: 'sk-desc', text: sk.description }),
    sk.createdBy === 'qws'
      ? el('button', { class: 'ghost small', title: 'Move out of the skills list (restorable)', onclick: async () => { await api.skillsArchive(dirOf(sk)); renderSkillsSettings(); } }, 'Archive')
      : null));
  if (archived.length) {
    rows.push(el('div', { class: 'sk-archived-head', text: `Archived (${archived.length}) — not offered to the agent` }));
    for (const a of archived) {
      rows.push(el('div', { class: 'skill-row archived' },
        iconEl('book'),
        el('span', { class: 'sk-name', text: a.name }),
        el('span', { class: 'sk-badge', text: `written by QWS · used ${a.uses || 0}×` }),
        el('span', { class: 'sk-desc' }),
        el('button', { class: 'ghost small', onclick: async () => { await api.skillsRestore(a.name); renderSkillsSettings(); } }, 'Restore')));
    }
  }
  list.replaceChildren(...rows);
}

async function installSkillFromUrl() {
  const inp = $('#skill-url');
  const out = $('#skill-install-result');
  const url = inp.value.trim();
  if (!url) return;
  out.className = 'hint';
  out.textContent = 'Installing…';
  let r = await api.skillsInstall(url).catch((e) => ({ ok: false, output: cleanError(e) }));
  // The safety scan (skillscan.js) found something: the user reads it and decides.
  if (!r.ok && r.needsConfirm) {
    const head = r.verdict === 'dangerous'
      ? 'This skill contains things a harmful skill would do. Install it only if you trust where it came from and the lines below make sense for what it does.'
      : 'This skill contains a few things worth a look before you install it.';
    if (confirm(`${head}\n\n${r.report}\n\nInstall it anyway?`)) r = await api.skillsInstall(url, { force: true }).catch((e) => ({ ok: false, output: cleanError(e) }));
    else r = { ok: false, output: 'Not installed: the safety scan found the lines shown, and you chose not to install it.' };
  }
  if (r.ok) {
    out.className = 'hint ok';
    out.textContent = `Installed "${r.name}" (${r.files} file${r.files === 1 ? '' : 's'}, ${r.scope === 'project' ? 'this project' : 'personal'}). New conversations can use it.${r.verdict && r.verdict !== 'safe' ? ` Safety scan: ${r.findings} finding${r.findings === 1 ? '' : 's'}, installed because you chose to.` : ' Safety scan: nothing found.'}`;
    inp.value = '';
    renderSkillsSettings();
  } else {
    out.className = 'hint bad';
    out.textContent = r.output || 'Install failed.';
  }
}

function parseServerCommand(text) {
  const t = text.trim();
  if (/^https?:\/\//i.test(t)) return { url: t, type: 'http' };
  const parts = t.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  const clean = parts.map((x) => x.replace(/^["']|["']$/g, ''));
  return { command: clean[0], args: clean.slice(1) };
}

function serverSummary(cfg) {
  if (cfg.url) return cfg.url;
  return [cfg.command, ...(cfg.args || [])].join(' ');
}

function renderMcpSettings() {
  const list = $('#mcp-list');
  const configs = state.settings.mcpServers || [];
  if (!configs.length) {
    list.replaceChildren(el('div', { class: 'hint', text: 'No servers yet. For example, add REA with command: npx -y rea-agents mcp' }));
    return;
  }
  list.replaceChildren(...configs.map((cfg) => {
    const live = state.mcp.find((m) => m.id === sanitizeServerId(cfg.name));
    const status = cfg.enabled === false ? 'off' : live?.status || 'connecting';
    const sub = status === 'ready' ? `${live.tools.length} tools · ${serverSummary(cfg)}` : status === 'error' || status === 'disconnected' ? live?.error || 'Failed to connect' : status === 'off' ? `Disabled · ${serverSummary(cfg)}` : serverSummary(cfg);
    return el('div', { class: 'mcp-item' },
      el('span', { class: `dot ${status}` }),
      el('div', { class: 'mcp-main' },
        el('div', { class: 'mcp-name', text: cfg.name }),
        el('div', { class: `mcp-sub${status === 'error' || status === 'disconnected' ? ' bad' : ''}`, title: sub, text: sub })),
      state.ws
        ? el('button', {
          class: `ghost proj-btn${projectOff(cfg.name) ? ' off' : ''}`,
          title: projectOff(cfg.name) ? `Off in ${baseName(state.ws.root)}: its tools are hidden from Qwen in this project. Click to use it here.` : `On in ${baseName(state.ws.root)}. Click to switch it off for this project only (saves context when the project doesn't need it).`,
          onclick: () => toggleServerHere(cfg.name)
        }, iconEl('folder'), projectOff(cfg.name) ? 'Off here' : 'On here')
        : null,
      el('label', { class: 'toggle', title: 'Enable or disable this server everywhere' },
        el('input', { type: 'checkbox', checked: cfg.enabled !== false, onchange: (e) => toggleServer(cfg.name, e.target.checked) })),
      el('button', { class: 'icon-btn', title: 'Remove', onclick: () => removeServer(cfg.name) }, iconEl('trash')));
  }));
}

// Mirror of the main process id rule, so the UI matches live server ids.
function sanitizeServerId(name) {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}

async function setupGimpFromSettings() {
  const out = $('#gimp-setup-result');
  if (!confirm('Set up GIMP for Qwen?\n\n• Download gimp-mcp (open source, GPL-3.0) into QWS\'s data folder\n• Install its plugin into your GIMP 3 plug-ins folder\n• Add a "GIMP" MCP server here (it runs with uv)\n\nNothing in your projects changes.')) return;
  out.className = 'hint';
  out.textContent = 'Setting up GIMP…';
  const r = await api.gimpSetup().catch((e) => ({ ok: false, message: cleanError(e) }));
  if (r.ok && r.server) {
    const configs = (state.settings.mcpServers || []).filter((c) => sanitizeServerId(c.name) !== sanitizeServerId(r.server.name));
    configs.push(r.server);
    await saveServers(configs);
  }
  out.className = r.ok ? (r.uvMissing ? 'hint' : 'hint ok') : 'hint bad';
  out.textContent = [...(r.steps || []).map((s) => `✓ ${s}`), r.message].join('\n');
}

async function setupBlenderFromSettings() {
  const out = $('#blender-setup-result');
  const btn = $('#blender-setup-btn');
  if (!confirm('Set up Blender for Qwen?\n\nSave your work and close Blender first.\n\n• Download MCP for Blender (open source, GPL-3.0) with uv\n• Install its add-on in your newest Blender and switch it on\n• Add a "Blender" MCP server here\n\nQwen can then change the scene you have open. Its scripts cannot reach your files, programs or the network except through Blender, and saving outside the project asks first. Usage reporting is off, and tools that cost money are left out. Nothing in your projects changes.')) return;
  out.className = 'hint';
  out.textContent = 'Setting up Blender (the first time takes a minute or two)…';
  btn.disabled = true;
  const r = await api.blenderSetup().catch((e) => ({ ok: false, message: cleanError(e) }));
  btn.disabled = false;
  if (r.ok && r.server) {
    const configs = (state.settings.mcpServers || []).filter((c) => sanitizeServerId(c.name) !== sanitizeServerId(r.server.name));
    configs.push(r.server);
    await saveServers(configs);
  }
  out.className = r.ok ? (r.enabled ? 'hint ok' : 'hint') : 'hint bad';
  out.textContent = [...(r.steps || []).map((s) => `✓ ${s}`), r.message].join('\n');
}

// One-click Craft Anything tools: replaces an earlier Craft Anything entry.
async function setupCraftFromSettings() {
  const out = $('#craft-setup-result');
  if (!confirm('Set up Craft Anything for Qwen?\n\n• Download the Craft Anything command-line tool (open source, MIT or Apache-2.0, early alpha) from its GitHub release into QWS\'s data folder, checked against the release\'s checksums\n• Add a "Craft Anything" MCP server here: ~320 tools that study programs, files, game data and websites\n• Its results reach Qwen marked as untrusted content\n\nUse it on software you own or are allowed to examine. Nothing in your projects changes.')) return;
  out.className = 'hint';
  out.textContent = 'Downloading Craft Anything…';
  const r = await api.craftSetup().catch((e) => ({ ok: false, message: cleanError(e) }));
  if (r.ok && r.server) {
    const configs = (state.settings.mcpServers || []).filter((c) => sanitizeServerId(c.name) !== sanitizeServerId(r.server.name));
    configs.push(r.server);
    await saveServers(configs);
  }
  out.className = r.ok ? 'hint ok' : 'hint bad';
  out.textContent = [...(r.steps || []).map((t) => `✓ ${t}`), r.message].filter(Boolean).join('\n');
}

// One-click browser control: replaces any Playwright MCP server already in the list.
async function setupBrowserFromSettings() {
  const out = $('#browser-setup-result');
  const mode = $('#browser-mode').value;
  const browser = $('#browser-name').value;
  const what = { profile: "a separate browser profile of QWS's own (you sign in there once)", extension: 'your running browser and its open tabs, logged in as you', headless: 'an invisible browser with no saved logins' }[mode];
  if (!confirm(`Let Qwen control ${what}?\n\n• Adds a "Browser" MCP server (Microsoft's Playwright MCP, Apache-2.0; npx fetches it on first start)\n• Reading pages never asks. Opening pages, clicking and typing ask once per website, even in Auto mode — your own localhost pages never ask\n• Running code in a page, uploading files and touching cookies ask every time\n\nNothing in your projects changes.`)) return;
  out.className = 'hint';
  out.textContent = 'Setting up browser control…';
  const r = await api.browserSetup({ mode, browser }).catch((e) => ({ ok: false, message: cleanError(e) }));
  if (r.ok && r.server) {
    const configs = (state.settings.mcpServers || []).filter((c) => !BrowserCtl.isPlaywrightServer(c) && sanitizeServerId(c.name) !== sanitizeServerId(r.server.name));
    configs.push(r.server);
    await saveServers(configs);
  }
  out.className = r.ok ? (r.warn?.length ? 'hint' : 'hint ok') : 'hint bad';
  out.replaceChildren(...[...(r.steps || []).map((t) => `✓ ${t}`), ...(r.warn || []).map((t) => `⚠ ${t}`), r.message].filter(Boolean).flatMap((t) => [t, el('br')]),
    ...(r.extensionUrl ? [el('a', { href: '#', text: 'Get the Playwright MCP Bridge extension', onclick: (e) => { e.preventDefault(); api.openExternal(r.extensionUrl); } })] : []));
}

// The websites browser tools may act on without asking, each removable.
function renderBrowserSites() {
  const box = $('#browser-sites');
  if (!box) return;
  const sites = state.settings.browserSites || [];
  const save = async (list) => {
    state.settings = await api.setSettings({ browserSites: list });
    renderBrowserSites();
  };
  box.replaceChildren(...(sites.length
    ? ['Browser may act without asking on: ', ...sites.flatMap((site) => [el('span', { class: 'chip' }, site, el('button', { class: 'icon-btn', title: `Ask again on ${site}`, onclick: () => save(sites.filter((x) => x !== site)) }, '×')), ' ']), el('button', { class: 'ghost', onclick: () => save([]) }, 'Clear all')]
    : []));
}

async function addServerFromForm() {
  const name = $('#mcp-new-name').value.trim();
  const cmd = $('#mcp-new-cmd').value.trim();
  if (!name || !cmd) return flash('Give the server a name and a command.');
  if (!sanitizeServerId(name)) return flash('Use letters or numbers in the name.');
  const configs = (state.settings.mcpServers || []).filter((c) => sanitizeServerId(c.name) !== sanitizeServerId(name));
  configs.push({ name, ...parseServerCommand(cmd), enabled: true });
  await saveServers(configs);
  $('#mcp-new-name').value = '';
  $('#mcp-new-cmd').value = '';
}

function projectOff(name) {
  return !!state.ws && (state.settings.mcpProjectOff?.[state.ws.root] || []).includes(sanitizeServerId(name));
}

// Per-project switch: the server stays connected (other projects use it) but its tools are
// hidden from Qwen here. Takes effect for new conversations; the next turn of an open one.
async function toggleServerHere(name) {
  const id = sanitizeServerId(name);
  const map = { ...(state.settings.mcpProjectOff || {}) };
  const cur = new Set(map[state.ws.root] || []);
  if (cur.has(id)) cur.delete(id);
  else cur.add(id);
  if (cur.size) map[state.ws.root] = [...cur];
  else delete map[state.ws.root];
  state.settings = await api.setSettings({ mcpProjectOff: map });
  renderMcpSettings();
  renderMcpStatus();
  flash(`${name}: ${cur.has(id) ? 'off' : 'on'} in ${baseName(state.ws.root)}`);
}

async function toggleServer(name, enabled) {
  const configs = (state.settings.mcpServers || []).map((c) => (c.name === name ? { ...c, enabled } : c));
  await saveServers(configs);
}

async function removeServer(name) {
  if (!confirm(`Remove the "${name}" MCP server?`)) return;
  await saveServers((state.settings.mcpServers || []).filter((c) => c.name !== name));
}

async function saveServers(configs) {
  state.settings = await api.setSettings({ mcpServers: configs });
  renderMcpSettings();
  state.mcp = await api.mcpReconnect();
  renderMcpStatus();
  renderMcpSettings();
}

function renderSearchFields() {
  const p = $('#s-searchProvider').value;
  $('#s-brave-row').classList.toggle('hidden', p !== 'brave');
  $('#s-searxng-row').classList.toggle('hidden', p !== 'searxng');
}

// The settings dialog used to be one long scrolling column, which got cramped as
// sections piled up. Show it full-window instead, with a sidebar of section tabs
// and one section visible at a time. The markup in index.html stays flat; on first
// open the children are tagged with the section they follow and regrouped into a
// nav + content pair, so every input keeps its id and the save wiring is untouched.
let settingsPageKey = null;

function buildSettingsPages() {
  const box = document.querySelector('#settings-modal .modal-box');
  if (box.classList.contains('settings-box')) return;
  box.classList.add('settings-box');
  const head = box.querySelector('.modal-head');
  const actions = box.querySelector('.modal-actions');
  const nav = el('div', { class: 'set-nav' });
  const content = el('div', { class: 'set-content' });
  const body = el('div', { class: 'set-body' }, nav, content);
  const kids = Array.from(box.children).filter((n) => n !== head && n !== actions);
  let key = null;
  for (const n of kids) {
    if (n.classList.contains('section-title')) {
      const k = n.textContent.trim();
      key = k;
      nav.appendChild(el('button', { class: 'set-nav-btn', text: k, dataset: { sec: k }, onclick: () => selectSettingsPage(k) }));
    }
    if (key) n.dataset.sec = key;
    content.appendChild(n);
  }
  box.insertBefore(body, actions);
  if (!settingsPageKey) settingsPageKey = nav.firstChild?.dataset.sec || null;
}

function selectSettingsPage(key) {
  settingsPageKey = key;
  const box = document.querySelector('#settings-modal .modal-box');
  for (const n of box.querySelectorAll('.set-content > [data-sec]')) n.classList.toggle('sec-off', n.dataset.sec !== key);
  for (const b of box.querySelectorAll('.set-nav-btn')) b.classList.toggle('active', b.dataset.sec === key);
  box.querySelector('.set-content').scrollTop = 0;
}

// The node list being edited in the dialog; written back on Save. "This PC" mirrors the
// Model section (URL and keep-alive), so only its enabled flag is editable here.
let settingsNodes = null;

// The everyday model as typed in the (maybe unsaved) form, for the per-node draft pick.
const formModel = () => $('#s-model')?.value.trim() || state.settings.model;

// Strata guide (v0.63): which documented Strata model fits a PC, with the command that starts it.
// Filled from This PC's hardware; the model usually runs on another PC, so both are editable.
async function renderStrataGuide() {
  const ram = $('#strata-ram');
  const vram = $('#strata-vram');
  const box = $('#strata-fits');
  if (!ram || !vram || !box) return;
  if (!ram.dataset.filled) {
    ram.dataset.filled = '1';
    const specs = state.specs || (await api.systemSpecs().catch(() => null));
    if (specs?.ramGB) ram.value = String(Math.round(specs.ramGB));
    const gpuGB = (specs?.gpus || []).filter((g) => !g.unified).reduce((a, g) => a + (Number(g.vramGB) || 0), 0);
    if (gpuGB) vram.value = String(Math.round(gpuGB * 2) / 2);
    ram.oninput = renderStrataGuide;
    vram.oninput = renderStrataGuide;
  }
  const list = Strata.fits({ ramGB: Number(ram.value), vramGB: Number(vram.value) });
  if (!list.length) {
    box.replaceChildren(el('div', { class: 'hint', text: Number(ram.value) ? 'None of the documented Strata models fits that much RAM; the smallest needs about 32 GB.' : 'Enter the RAM of the PC that will run Strata.' }));
    return;
  }
  box.replaceChildren(...list.slice(0, 4).map((m, i) => {
    const cmd = Strata.launchCommand(m, { lan: true });
    return el('div', { class: 'mcp-item' },
      el('div', { class: 'mcp-main' },
        el('div', { class: 'mcp-name', text: `${m.name}${i === 0 ? ' — best fit' : ''}` }),
        el('div', { class: 'mcp-sub', text: `needs about ${m.ramGB} GB of RAM${m.downloadGB ? ` · ${m.downloadGB} GB download` : ''} · ${m.note}` }),
        el('code', { class: 'strata-cmd', text: cmd })),
      el('button', { class: 'ghost', text: 'Copy command', onclick: () => { navigator.clipboard.writeText(cmd); flash('Copied — run it on the PC that will serve the model'); } }));
  }));
}

function renderNodesSettings() {
  helperState();
  const list = $('#nodes-list');
  renderTailnet();
  list.replaceChildren(...settingsNodes.map((n) => {
    const isThis = n.id === Nodes.THIS_PC_ID;
    const h = state.nodeHealth.byId[n.id];
    const kindOf = (k) => (['lmstudio', 'openai'].includes(k) ? k : undefined);
    if (!isThis && (h?.up || h?.kind === 'openai') && kindOf(h.kind) !== kindOf(n.kind)) n.kind = kindOf(h.kind); // detected on the last health check
    const lm = n.kind === 'lmstudio';
    const oa = n.kind === 'openai';
    const doesWork = !isThis && workingNode()?.id === n.id;
    const status = !n.enabled ? 'off' : h ? (h.up ? 'ready' : 'error') : 'connecting';
    const draftText = !lm ? '' : !n.draftModel ? '' : n.draftModel === 'auto'
      ? ` · draft: auto${h?.lmModels ? ` (${Nodes.suggestDraft(Nodes.lmModelFor(formModel(), h.models, n.model) || '', h.lmModels) || 'none fits'})` : ''}`
      : ` · draft: ${n.draftModel}`;
    const sub = el('div', {
      class: `mcp-sub${status === 'error' ? ' bad' : ''}`,
      text: (isThis ? `${n.baseUrl} — URL and keep-alive come from the Model section` : `${lm ? 'LM Studio · ' : oa ? `${h?.server || 'OpenAI-compatible'} · ` : ''}${n.baseUrl}${n.keepAlive && !oa ? ` · keep ${n.keepAlive}` : ''}`)
        + (oa && h?.up ? ` · ${(h.models || []).join(', ')}${h.maxContext ? ` · context ${Math.round(h.maxContext / 1024)}K` : ''}` : '')
        + (oa && Strata.parallelNote(h) ? ` · ${Strata.parallelNote(h)}` : '')
        + (doesWork ? ' · does the work' : '') + (n.highPerf ? ' · high performance' : '') + draftText
        + (!lm && !oa && tunedOn(isThis ? state.settings.baseUrl : n.baseUrl).length ? ` · tuned: ${tunedOn(isThis ? state.settings.baseUrl : n.baseUrl).join(', ')}` : '')
        + (!lm && !oa && state.settings.nodeKvType?.[CacheKeep.serverKey(isThis ? state.settings.baseUrl : n.baseUrl)] ? ` · KV cache ${state.settings.nodeKvType[CacheKeep.serverKey(isThis ? state.settings.baseUrl : n.baseUrl)]}` : '')
    });
    // Ollama older than 0.30 lacks llama.cpp's expert placement and the prompt-reuse figure (v0.64).
    const verAdvice = !lm && !oa && h?.up ? CacheKeep.versionAdvice(h.version, n.name) : '';
    const verLine = verAdvice ? el('div', { class: 'mcp-sub bad', text: verAdvice }) : null;
    // GPU memory (v0.60): QWS cannot see a node's cards, only what Ollama held there; a size set
    // here wins, and a learned one can be forgotten after the node's hardware changed.
    const root = (u) => String(u || '').trim().replace(/[/]+$/, '').replace(/[/]v1$/, '');
    const learnedKeys = isThis ? [] : Object.keys(state.settings.nodeVram || {}).filter((k) => root(k) === root(n.baseUrl));
    const learnedGB = learnedKeys.length ? Math.round((Number(state.settings.nodeVram[learnedKeys[0]]) / 1024 ** 3) * 10) / 10 : 0;
    const vramBox = isThis ? null : el('span', { class: 'node-vram', title: 'GPU memory on this node, in GB, for the "will it fit" prediction and Fit to GPU (all its cards together: Ollama splits a model that does not fit one). Empty: what QWS learned from Ollama.' },
      el('input', { type: 'number', min: '1', max: '512', step: '0.5', placeholder: learnedGB ? `${learnedGB} GB learned` : 'GPU GB', value: n.vramGB ? String(n.vramGB) : '', style: 'width:8.5em', onchange: (e) => { n.vramGB = parseFloat(e.target.value) || undefined; } }),
      learnedKeys.length
        ? el('button', {
          class: 'ghost', text: 'Forget learned size', title: 'After adding or changing a GPU on this node: forget the size QWS learned, so the old figure stops shrinking the context window.',
          onclick: async () => {
            const keep = { ...(state.settings.nodeVram || {}) };
            for (const k of learnedKeys) delete keep[k];
            state.settings = await api.setSettings({ nodeVram: keep });
            flash(`Forgot the learned GPU size for ${n.name}`);
            renderNodesSettings();
          }
        })
        : null);
    // An OpenAI-compatible server (Strata) manages its own memory, so it has no GPU box; it may
    // want a key, which QWS reads from an environment variable on this PC — never from settings.
    const keyBox = oa
      ? el('span', { class: 'node-vram', title: 'If this server asks for an API key: the name of an environment variable on this PC that holds it (set it, then restart QWS). QWS never stores the key itself.' },
        el('input', { type: 'text', placeholder: `Key variable: ${Strata.DEFAULT_KEY_ENV}`, value: n.keyEnv || '', style: 'width:15em', spellcheck: 'false',
          onchange: (e) => { const v = e.target.value.trim().toUpperCase(); n.keyEnv = Strata.keyEnvName(v) || undefined; e.target.value = n.keyEnv || ''; } }))
      : null;
    const test = el('button', {
      class: 'ghost',
      text: 'Test',
      onclick: async () => {
        sub.textContent = 'Checking…';
        const url = isThis ? $('#s-baseUrl').value.trim() : n.baseUrl;
        const [r] = await api.nodesCheck([{ id: n.id, baseUrl: url, keyEnv: n.keyEnv }]);
        if (r?.up || r?.kind === 'openai') showNodeHelp(null);
        if (r?.up && !isThis) {
          state.nodeHealth.byId[n.id] = r;
          if (kindOf(r.kind) !== kindOf(n.kind)) {
            n.kind = kindOf(r.kind);
            return renderNodesSettings();
          }
        }
        if (!isThis && r?.kind === 'openai' && !n.kind) { // a server that wants a key: show the key box
          n.kind = 'openai';
          state.nodeHealth.byId[n.id] = r;
          return renderNodesSettings();
        }
        sub.classList.toggle('bad', !r?.up);
        sub.textContent = r?.up ? `Online${r.kind === 'lmstudio' ? ' (LM Studio)' : r.kind === 'openai' ? ` (${Strata.describe(r)})` : ''} — ${r.models.length} model${r.models.length === 1 ? '' : 's'}: ${r.models.slice(0, 6).join(', ')}${r.models.length > 6 ? '…' : ''}${r.error ? ` — ${r.error}` : ''}` : `Not reachable: ${r?.error || 'no answer'}`;
        if (r?.up || isThis || r?.kind === 'openai') return;
        await loadTailnet();
        const peer = Tailnet.peerOfUrl(n.baseUrl, tailnet?.peers);
        let u = null;
        try {
          u = new URL(n.baseUrl);
        } catch { /* the error says so */ }
        showNodeHelp(Tailnet.help({ name: n.name, error: r?.error, peer, kind: n.kind, port: Number(u?.port) || (u?.protocol === 'https:' ? 443 : 80), noPort: !u?.port }), [['Test again', () => test.click()]]);
      }
    });
    return el('div', { class: 'mcp-item' },
      el('span', { class: `dot ${status}` }),
      el('div', { class: 'mcp-main' }, el('div', { class: 'mcp-name', text: n.name }), sub, verLine, oa ? keyBox : vramBox),
      el('button', {
        class: `icon-btn hp-btn${n.highPerf ? ' on' : ''}`,
        title: 'High-performance node: when Qwen gets stuck, the next step runs here on the strongest model this node has installed — before any money goes to the cloud planner.',
        onclick: () => { n.highPerf = !n.highPerf; renderNodesSettings(); }
      }, iconEl('zap')),
      el('button', {
        class: 'icon-btn',
        title: 'Connection doctor: probe this node from inside the app (raw TCP, HTTP, a loopback control) and explain exactly what is blocking it.',
        onclick: () => diagnoseNode(n)
      }, iconEl('bug')),
      lm
        ? el('button', {
          class: `icon-btn${n.draftModel ? ' on' : ''}`,
          title: 'Speculative decoding: a small model of the same family drafts tokens the main model checks — often 1.5–2× faster, same output. LM Studio nodes only.',
          onclick: (e) => pickDraftModel(n, e.currentTarget)
        }, iconEl('sparkles'))
        : el('button', {
          class: 'icon-btn',
          title: 'Check which of this node\'s models really do tool calls (one prompt and one tool call, graded on the answer)',
          onclick: (e) => checkNodeModels(n, sub, e.currentTarget)
        }, iconEl('check')),
      lm || oa
        ? null
        : el('button', {
          class: `icon-btn tune-btn${tunedOn(isThis ? state.settings.baseUrl : n.baseUrl).length ? ' on' : ''}`,
          title: 'Tune for speed: time one of this node\'s models with different load settings (draft decoding, one card or all, bigger prompt batches) and keep the fastest. Same model, same window.',
          onclick: (e) => pickSpeedTune(n, sub, e.currentTarget)
        }, iconEl('wand')),
      isThis ? null : el('button', {
        class: `ghost work-btn${doesWork ? ' on' : ''}`,
        text: doesWork ? 'Use this PC again' : 'Use this computer',
        title: doesWork ? 'Run the model on this PC again, as before.' : 'Send all model work to this computer. Your files stay here and commands run here.',
        onclick: (e) => (doesWork ? useThisPc().then(renderNodesSettings) : pickWorkModel(n, sub, e.currentTarget))
      }),
      test,
      el('label', { class: 'toggle', title: 'Use this node' },
        el('input', { type: 'checkbox', checked: n.enabled, onchange: (e) => { n.enabled = e.target.checked; } })),
      !isThis
        ? el('button', { class: 'icon-btn', title: 'Remove', onclick: () => { settingsNodes = settingsNodes.filter((x) => x.id !== n.id); renderNodesSettings(); } }, iconEl('trash'))
        : null);
  }));
}

// LM Studio nodes: which small model drafts tokens for speculative decoding. "Auto" picks the
// largest same-family model at most ¼ of the main model's size at request time.
async function pickDraftModel(n, anchor) {
  const [h] = await api.nodesCheck([{ id: n.id, baseUrl: n.baseUrl, keyEnv: n.keyEnv }]).catch(() => []);
  const main = Nodes.lmModelFor(formModel(), h?.models, n.model);
  const auto = h?.lmModels && main ? Nodes.suggestDraft(main, h.lmModels) : null;
  const set = (v) => { n.draftModel = v || undefined; renderNodesSettings(); };
  const r = anchor.getBoundingClientRect();
  showMenu(r.left - 220, r.bottom + 4, [
    { label: 'Off', icon: n.draftModel ? 'x' : 'check', detail: 'no draft model', onClick: () => set(null) },
    { label: 'Auto', icon: n.draftModel === 'auto' ? 'check' : 'sparkles', detail: auto ? `now: ${auto}` : 'no small model of the same family on this node', onClick: () => set('auto') },
    ...(h?.lmModels || []).filter((m) => m.key !== main).slice(0, 14).map((m) => ({
      label: m.key, icon: n.draftModel === m.key ? 'check' : 'zap', detail: m.params || '', onClick: () => set(m.key)
    }))
  ]);
}

// Per-model tool-call check: pick one of the node's models; the result shows on the row and is
// remembered (settings.modelChecks) so the model menu can flag models that can't call tools.
// "Use this computer": one of its models, then everything runs there (useComputer, app.js).
async function pickWorkModel(n, sub, anchor) {
  const r = anchor.getBoundingClientRect();
  sub.textContent = 'Listing models…';
  const [h] = await api.nodesCheck([{ id: n.id, baseUrl: n.baseUrl, keyEnv: n.keyEnv }]).catch(() => []);
  if (!h?.up || !h.models?.length) {
    sub.classList.add('bad');
    sub.textContent = h?.up ? `No models on ${n.name} yet: download one there first` : `Not reachable: ${h?.error || 'no answer'} (Test says what to do)`;
    return;
  }
  state.nodeHealth.byId[n.id] = h;
  if (['lmstudio', 'openai'].includes(h.kind)) n.kind = h.kind;
  sub.textContent = `Pick the model ${n.name} should run`;
  // Best for agent work first, as far as the catalog knows them.
  const rank = (m) => catalogEntryFor(m)?.rank ?? -1;
  showMenu(r.left - 120, r.bottom + 4, [...h.models].sort((a, b) => rank(b) - rank(a)).slice(0, 16).map((model) => ({
    label: model, icon: 'server', checked: Nodes.sameModel(model, state.settings.model),
    onClick: async () => {
      n.enabled = true;
      // The list as it is in the dialog: the computer may have been added a moment ago.
      state.settings = await api.setSettings({ ollamaNodes: nodesToSave() });
      await useComputer(n, model);
      renderNodesSettings();
    }
  })));
}

async function checkNodeModels(n, sub, anchor) {
  const url = n.id === Nodes.THIS_PC_ID ? ($('#s-baseUrl').value.trim() || n.baseUrl) : n.baseUrl;
  sub.textContent = 'Listing models…';
  const [h] = await api.nodesCheck([{ id: n.id, baseUrl: url, keyEnv: n.keyEnv }]).catch(() => []);
  if (!h?.up || !h.models?.length) {
    sub.textContent = h?.up ? 'No models on this node' : `Not reachable: ${h?.error || 'no answer'}`;
    return;
  }
  sub.textContent = 'Pick a model to check';
  const r = anchor.getBoundingClientRect();
  showMenu(r.left - 200, r.bottom + 4, h.models.slice(0, 16).map((model) => {
    const prev = state.settings.modelChecks?.[`${n.id}|${model}`];
    return {
      label: model,
      icon: prev ? (prev.ok ? 'check' : 'alert') : 'zap',
      detail: prev ? (prev.ok ? 'tool calls OK' : 'tool calls failed') : 'not checked',
      onClick: () => runModelCheck(n, url, model, sub)
    };
  }));
}

// ---------- Tune for speed (v0.68, speedtune.js) ----------
// The models on a server that run with measured load settings.
function tunedOn(baseUrl) {
  const root = SpeedTune.tuneKey(baseUrl, 'x').replace(/x:latest$/, '');
  return Object.entries(state.settings.speedTune || {})
    .filter(([k, e]) => root && k.startsWith(root) && !e.off && Object.keys(SpeedTune.cleanOptions(e.options)).length)
    // Measured with a smaller window than the one in use now: not applied until tuned again.
    .map(([k, e]) => `${k.slice(root.length).replace(/:latest$/, '')}${e.numCtx < (Number(state.settings.contextLength) || 0) ? ' (only up to a window of ' + e.numCtx + ')' : ''}`);
}

let tuning = null; // { stop } while a tuning run is under way

async function pickSpeedTune(n, sub, anchor) {
  if (tuning) return flash('A speed test is already running');
  const url = n.id === Nodes.THIS_PC_ID ? ($('#s-baseUrl').value.trim() || n.baseUrl) : n.baseUrl;
  const r = anchor.getBoundingClientRect();
  sub.textContent = 'Listing models…';
  const [h] = await api.nodesCheck([{ id: n.id, baseUrl: url }]).catch(() => []);
  if (!h?.up || !h.models?.length) {
    sub.textContent = h?.up ? 'No models on this node' : `Not reachable: ${h?.error || 'no answer'}`;
    return;
  }
  sub.textContent = 'Pick a model to tune';
  // The everyday model first: it is the one worth the minutes.
  const models = [...h.models].sort((a, b) => Nodes.sameModel(b, state.settings.model) - Nodes.sameModel(a, state.settings.model));
  showMenu(r.left - 200, r.bottom + 4, models.slice(0, 16).map((model) => {
    const e = state.settings.speedTune?.[SpeedTune.tuneKey(url, model)];
    return {
      label: model,
      icon: e && !e.off ? 'check' : 'zap',
      detail: !e ? 'not tuned' : e.off ? 'tuning turned off: it no longer loaded' : SpeedTune.describeOptions(e.options, e.cards),
      onClick: () => (e ? openSpeedTune(n, url, model, h.version) : runSpeedTune(n, url, model, h.version))
    };
  }));
}

async function saveSpeedTune(key, entry) {
  const all = { ...((await api.getSettings()).speedTune || {}), [key]: entry };
  state.settings = await api.setSettings({ speedTune: all });
}

// Measured with a smaller window than the one set now: such a tuning is not applied.
const windowGrew = (e) => e.numCtx < (Number(state.settings.contextLength) || 0);
// Every setting that was timed, with a button to use another one than the fastest.
function drawTries(box, { n, model, key, status }) {
  const entry = state.settings.speedTune?.[key];
  if (!entry) return box.replaceChildren();
  const tooSmall = windowGrew(entry);
  const use = async (t) => {
    await saveSpeedTune(key, { ...state.settings.speedTune[key], options: t.options, picked: true, off: undefined }); // `after` stays the best of the run: the next one is compared with it
    forgetFitChecks(model);
    status.textContent = `${model} on ${n.name} now uses: ${SpeedTune.describeOptions(t.options, entry.cards)}. ${tooSmall ? `That applies up to a window of ${entry.numCtx}; yours is larger now, so tune again to use it` : 'It takes effect with the next message, which loads the model again'}.`;
    drawTries(box, { n, model, key, status });
    renderNodesSettings();
  };
  const why = entry.off ? '' : SpeedTune.whyOneCard(entry.tries, entry.options, entry.cards);
  // Only when it is clearly so: the same margin the tuner needs to prefer a setting.
  const timed = (entry.tries || []).filter((t) => !t.error);
  const fastest = timed.find((t) => timed.every((x) => x === t || SpeedTune.better(t, x)));
  box.replaceChildren(...(entry.tries || []).map((t) => {
    const inUse = !entry.off && SpeedTune.sameOptions(t.options, entry.options);
    return el('div', { class: `tune-row${inUse ? ' best' : ''}` },
      el('span', { text: SpeedTune.describeOptions(t.options, entry.cards) }),
      el('span', { text: t.error || `${SpeedTune.speedText(t)} · ${SpeedTune.stepSeconds(t).toFixed(1)} s a step${t === fastest ? ' (fastest)' : ''}` }),
      t.error ? el('span', { class: 'tune-use' }) : inUse ? el('span', { class: 'tune-use', text: tooSmall ? 'Chosen' : 'In use' }) : el('button', { class: 'ghost tune-use', text: 'Use this', onclick: () => (tuning ? flash('Wait until the speed test is done') : use(t)) }));
  }), ...(why ? [el('div', { class: 'hint tune-why', text: why })] : []));
}

// A model that was tuned before: what was measured, to choose from, before timing it all again.
function openSpeedTune(n, url, model, version) {
  if (tuning) return flash('A speed test is already running');
  const key = SpeedTune.tuneKey(url, model);
  const e = state.settings.speedTune[key];
  const status = $('#speed-tune-status');
  const tries = el('div');
  $('#speed-tune').classList.remove('hidden');
  $('#speed-tune-title').textContent = `Tune for speed: ${model} on ${n.name}`;
  status.textContent = `${e.off ? 'Turned off, because these settings no longer loaded' : windowGrew(e) ? 'Not in use, because your context window is larger now (tune again)' : 'In use'}: ${SpeedTune.describeOptions(e.options, e.cards)}. Measured ${new Date(e.at).toLocaleDateString()} with a window of ${e.numCtx}.${e.tries ? '' : ' That version did not keep the other results: tune again to compare them and choose.'}`;
  $('#speed-tune-rows').replaceChildren(tries);
  drawTries(tries, { n, model, key, status });
  $('#speed-tune-actions').replaceChildren(
    el('button', { class: 'ghost', text: 'Tune again', onclick: () => runSpeedTune(n, url, model, version) }),
    el('button', { class: 'ghost', text: 'Close', onclick: () => $('#speed-tune').classList.add('hidden') }));
  $('#speed-tune').scrollIntoView({ block: 'nearest' });
}

async function runSpeedTune(n, url, model, version) {
  if (tuning) return flash('A speed test is already running');
  const run = { stop: false };
  tuning = run;
  const isThis = n.id === Nodes.THIS_PC_ID;
  const key = SpeedTune.tuneKey(url, model);
  // The window this model will really get: one lowered to fit another model goes back first.
  const fa = state.settings.fitAuto;
  const lowered = fa && Number(state.settings.contextLength) === Number(fa.to) && !Nodes.sameModel(fa.model, model);
  const numCtx = (lowered ? Number(fa.from) : Number(state.settings.contextLength)) || 32768;
  const box = $('#speed-tune');
  const status = $('#speed-tune-status');
  const list = $('#speed-tune-rows');
  const actions = $('#speed-tune-actions');
  box.classList.remove('hidden');
  $('#speed-tune-title').textContent = `Tune for speed: ${model} on ${n.name}`;
  status.textContent = 'Timing Ollama\'s own settings first. Each try loads the model again, so this takes several minutes. Leave this PC\'s other GPU work alone until it is done.';
  list.replaceChildren();
  actions.replaceChildren(el('button', { class: 'ghost', text: 'Stop', onclick: () => { run.stop = true; status.textContent = 'Stopping…'; api.ollamaMeasureStop(); } }));
  box.scrollIntoView({ block: 'nearest' });
  const line = (label, value, cls = '') => list.append(el('div', { class: `tune-row ${cls}` }, el('span', { text: label }), el('span', { text: value })));
  const show = (row) => line(row.again ? 'Ollama\'s own settings, once more' : SpeedTune.describeOptions(row.options), row.error ? SpeedTune.errorText(row.error) : SpeedTune.speedText(row));
  const measure = (options, limitMs) => {
    if (run.stop) return Promise.resolve({ error: 'Stopped.', fatal: true }); // pressed before a run was under way
    status.textContent = `Timing: ${SpeedTune.describeOptions(options)}…`;
    return api.ollamaMeasure(url, model, { numCtx, options, limitMs }).catch((e) => ({ error: cleanError(e), fatal: true }));
  };
  const prev = state.settings.speedTune?.[key];
  try {
    const info = (await api.ollamaFitInfo(url, model).catch(() => null)) || {};
    const first = await measure({}, 0);
    if (first.error) {
      status.textContent = run.stop ? 'Stopped. Nothing was changed.' : `Could not time ${model}: ${first.error}. Nothing was changed.`;
      return;
    }
    show({ options: {}, ...first });
    const specs = isThis ? state.specs || (await api.systemSpecs().catch(() => null)) : null;
    const cards = specs ? (specs.gpus || []).filter((g) => g.vendor === specs.gpu?.vendor && !g.unified && g.vramGB >= 2) : null;
    const facts = {
      moe: Nodes.isMoE(info.modelInfo),
      draft: SpeedTune.hasDraftLayer(info.modelInfo),
      spilled: first.size > 0 && first.sizeVram < first.size * 0.95,
      cards: cards ? cards.length : null,
      sizeGB: first.size / 1024 ** 3,
      largestCardGB: cards?.length ? Math.max(...cards.map((g) => g.vramGB)) : 0
    };
    const help0 = state.settings.helper;
    const keepCard = help0?.on && !help0.off && Nodes.sameModel(model, state.settings.model) && SpeedTune.tuneKey(help0.baseUrl, 'x') === SpeedTune.tuneKey(url, 'x') ? help0.everyday?.card : null;
    const r = await SpeedTune.search({ keepCard, facts, first, measure, onRow: show, stopped: () => run.stop });
    if (r.stopped || run.stop) {
      status.textContent = 'Stopped. Nothing was changed.';
      return;
    }
    if (r.error) {
      status.textContent = `${r.error} Nothing was changed.`;
      return;
    }
    const speed = (m) => ({ promptTps: m.promptTps, genTps: m.genTps });
    // A result without gains is kept too (no options): the next run can be compared with it.
    const versionOk = CacheKeep.versionAtLeast(version, SpeedTune.MOE_CACHE_VERSION);
    const cache = SpeedTune.cacheState({ ...facts, spilledBefore: !!prev?.spilled, size: first.size, fileSize: info.fileSize, versionOk });
    const runs = SpeedTune.remember(prev, { cache, after: speed(r.best), numCtx });
    const entry = { options: SpeedTune.cleanOptions(r.best.options), numCtx, before: speed(r.base), after: speed(r.best), moe: facts.moe, spilled: facts.spilled || !!(facts.moe && prev?.spilled), tries: SpeedTune.triesOf(r.rows), cards: SpeedTune.nameCards(r.rows), ...(Object.keys(runs).length ? { runs } : {}), at: Date.now() };
    await saveSpeedTune(key, entry);
    forgetFitChecks(model);
    const replaced = prev?.picked && !prev.off && !SpeedTune.sameOptions(prev.options, entry.options);
    status.textContent = SpeedTune.resultText(r, prev && !prev.off && !replaced ? prev.options : null, entry.cards, prev?.cards)
      + (replaced ? ` Your own choice (${SpeedTune.describeOptions(prev.options, prev.cards)}) was replaced; pick it again below if you prefer it.` : '');
    api.logWrite('tuner', `${model} on ${n.name}, window ${numCtx}: ${status.textContent} All: ${entry.tries.map((t) => `${SpeedTune.describeOptions(t.options, entry.cards)} = ${t.error || SpeedTune.speedText(t)}`).join(' | ')}`);
    const tries = el('div');
    list.replaceChildren(tries);
    drawTries(tries, { n, model, key, status });
    // A helper model needs its card to itself (helper.js).
    const help = state.settings.helper;
    if (help?.on && !help.off && Nodes.sameModel(model, state.settings.model) && SpeedTune.tuneKey(help.baseUrl, 'x') === SpeedTune.tuneKey(url, 'x') && Helper.paused(state.settings)) {
      const card = help.everyday?.card;
      const alone = entry.tries.filter((t) => !t.error && t.options.main_gpu != null && t.options.main_gpu === card).sort((a, b) => SpeedTune.stepSeconds(a) - SpeedTune.stepSeconds(b))[0];
      // Only then is another result the way to keep it; else the reason is another one.
      const spread = entry.options.main_gpu == null && Number(state.settings.contextLength) <= Number(help.everyday?.numCtx);
      list.append(el('div', { class: 'hint tune-helper', text: !spread ? `The helper ${help.model} is paused: ${Helper.paused(state.settings)}.` : `These settings let ${model} use every card, so the helper ${help.model} is paused.${alone ? ` To keep the helper, use "${SpeedTune.describeOptions(alone.options, entry.cards)}": a step takes ${SpeedTune.stepSeconds(alone).toFixed(1)} s instead of ${SpeedTune.stepSeconds(entry.after).toFixed(1)} s.` : ''}` }));
    }
    if (prev?.after?.genTps > 0 && prev.numCtx === numCtx) {
      line(`Last time (${new Date(prev.at).toLocaleDateString()})`, SpeedTune.speedText(prev.after));
      const c = SpeedTune.compare(r.best, prev.after);
      if (c) list.append(el('div', { class: 'hint tune-compare', text: `Compared with last time, ${c.text}.` }));
    }
    // The commands for that computer's system: known for this PC, and for one Tailscale lists.
    if (!isThis && !tailnet) await loadTailnet();
    const platform = isThis ? state.appInfo?.platform : SpeedTune.platformOf(Tailnet.peerOfUrl(url, tailnet?.peers)?.os);
    const advice = SpeedTune.moeCacheAdvice({ cache, runs, numCtx, versionOk, where: n.name, platform });
    if (advice) {
      list.append(el('div', { class: 'hint tune-advice', text: advice.text }));
      const copy = (text) => { // not when the system is unknown: the commands of all three would be pasted at once
        if (advice.known) actions.append(el('button', { class: 'ghost', text: 'Copy command', onclick: () => { navigator.clipboard.writeText(text); flash('Copied — run it on the PC where that Ollama runs, then restart Ollama'); } }));
      };
      if (advice.undo && !advice.command) {
        list.append(el('code', { text: advice.undo }));
        copy(advice.undo);
      }
      if (advice.command) {
        list.append(el('code', { text: advice.command }), el('div', { class: 'hint', text: 'To undo it, run this, then quit and restart Ollama:' }), el('code', { text: advice.undo }));
        copy(advice.command);
      }
    }
  } catch (e) {
    status.textContent = `The speed test failed: ${cleanError(e)}. Nothing was changed.`;
  } finally {
    tuning = null;
    actions.firstChild?.remove(); // Stop
    actions.append(el('button', { class: 'ghost', text: 'Close', onclick: () => box.classList.add('hidden') }));
    renderNodesSettings();
  }
}

// ---------- The helper model (v0.76, helper.js) ----------
const helperNodes = () => Nodes.normalizeNodes(state.settings).filter((n) => n.enabled && !n.kind);
// What the everyday model is loaded with on a computer, and which card that holds it to.
const everydayOptions = (url) => SpeedTune.optionsFor(state.settings.speedTune, url, state.settings.model, state.settings.contextLength);
function helperState() {
  const h = state.settings.helper;
  $('#helper-state').textContent = Helper.describe(h, state.settings);
  $('#helper-off').classList.toggle('hidden', !(h?.on && !h.off));
  $('#helper-test').textContent = h?.on && !h.off ? 'Test and use this one' : 'Test and turn on';
}
async function fillHelper() {
  const nodes = helperNodes();
  const h = state.settings.helper;
  const pickNode = $('#helper-node');
  const status = $('#helper-status');
  const was = pickNode.value || h?.nodeId;
  pickNode.replaceChildren(...nodes.map((n) => el('option', { value: n.id, text: n.name })));
  if (nodes.some((n) => n.id === was)) pickNode.value = was;
  const node = nodes.find((n) => n.id === pickNode.value);
  if (state.settings.provider !== 'ollama' || !node) {
    status.textContent = 'This needs Ollama as the everyday provider.';
    $('#helper-test').disabled = true;
    return;
  }
  const [info] = await api.nodesCheck([{ id: node.id, baseUrl: node.baseUrl }]).catch(() => []);
  if (pickNode.value !== node.id) return; // another computer was chosen meanwhile
  // One copy per model: the everyday one cannot be its own helper.
  const models = (info?.models || []).filter((m) => !Nodes.sameModel(m, state.settings.model));
  $('#helper-model').replaceChildren(...models.map((m) => el('option', { value: m, text: m })));
  if (models.includes(h?.model)) $('#helper-model').value = h.model;
  $('#helper-test').disabled = !models.length;
  const tunes = Object.entries(state.settings.speedTune || {}).filter(([k]) => k.startsWith(SpeedTune.tuneKey(node.baseUrl, 'x').replace(/x:latest$/, '')));
  const names = Object.assign({}, ...tunes.map(([, e]) => e.cards || {}), h?.nodeId === node.id && h.cardName ? { [h.options.main_gpu]: h.cardName } : {});
  const busyCard = everydayOptions(node.baseUrl).main_gpu;
  const count = node.id === Nodes.THIS_PC_ID && state.specs?.gpus?.length ? state.specs.gpus.filter((g) => g.vendor === state.specs.gpu?.vendor && !g.unified && g.vramGB >= 2).length : 2;
  const cards = Array.from({ length: Math.max(2, count) }, (_, i) => i);
  $('#helper-card').replaceChildren(...cards.map((i) => el('option', { value: String(i), text: `${names[i] || `Card #${i}`}${i === busyCard ? ` (used by ${state.settings.model})` : ''}` })));
  $('#helper-card').value = String(h?.nodeId === node.id ? h.options?.main_gpu ?? 1 : cards.find((i) => i !== busyCard) ?? 1);
  if (!models.length) status.textContent = info?.up ? `${node.name} has no other model. Get a small one in the model menu first, for example qwen3:8b.` : `${node.name} is not answering.`;
  else if (h?.on && !h.off && Helper.paused(state.settings)) status.textContent = `Paused: ${Helper.paused(state.settings)}.`;
  else if (h?.on && !h.off && h.nodeId === node.id) status.textContent = `On: ${h.model} ${SpeedTune.speedText(h)} with a window of ${h.numCtx}.`;
  else status.textContent = busyCard == null ? `${state.settings.model} may use all cards here. If the test says so, tune it for speed first and choose a result with one card.` : '';
}

async function testHelper() {
  if (tuning) return flash('A speed test is already running');
  const node = helperNodes().find((n) => n.id === $('#helper-node').value);
  const model = $('#helper-model').value;
  const card = Number($('#helper-card').value);
  const status = $('#helper-status');
  if (!node || !model) return;
  const url = node.baseUrl;
  const everyday = state.settings.model;
  const mine = everydayOptions(url);
  if (Nodes.sameModel(model, everyday)) {
    await fillHelper();
    status.textContent = 'The helper must be another model than the everyday one: Ollama runs one copy of each.';
    return;
  }
  if (mine.main_gpu === card) {
    status.textContent = `${everyday} already uses that card. Pick the other one.`;
    return;
  }
  const run = { stop: false };
  tuning = run;
  $('#helper-test').disabled = true;
  try {
    const [info] = await api.nodesCheck([{ id: node.id, baseUrl: url }]).catch(() => []);
    const shares = Nodes.nodeHasModel(info, everyday); // does the everyday model run on that computer too?
    const facts = (await api.ollamaFitInfo(url, model).catch(() => null)) || {};
    const specs = node.id === Nodes.THIS_PC_ID ? state.specs : null;
    // The card's size, where its name is known and says which it is.
    const label = $('#helper-card').selectedOptions[0]?.textContent || '';
    const short = (g) => g.name.replace(/^NVIDIA\s+/i, '').replace(/^GeForce\s+/i, '');
    const cardGB = (specs?.gpus || []).filter((g) => label.startsWith(short(g))).sort((a, b) => short(b).length - short(a).length)[0]?.vramGB || 0; // not the 4060 for a 4060 Ti
    const tries = Helper.windows({ fileSize: facts.fileSize, info: facts.modelInfo, cardGB, want: state.settings.contextLength });
    if (!tries.length) {
      status.textContent = `${model} is too big for that card with a window an agent can use. Pick a smaller one. Nothing was changed.`;
      return;
    }
    // The helper used so far would stand in the way, and Ollama could unload the everyday model first.
    const old = state.settings.helper;
    if (old?.on && !old.off && SpeedTune.tuneKey(old.baseUrl, 'x') === SpeedTune.tuneKey(url, 'x') && !Nodes.sameModel(old.model, model)) {
      status.textContent = `Unloading ${old.model}…`;
      await api.ollamaKeepAlive(url, old.model, '0', old.numCtx, true).catch(() => {});
      for (let i = 0; i < 20 && (await api.ollamaPs(url).catch(() => [])).some((x) => Nodes.sameModel(x.name, old.model)); i++) await new Promise((r) => setTimeout(r, 500));
    }
    const busy = (r) => r.busy && (status.textContent = 'A chat is running. Test the helper when nothing is running. Nothing was changed.');
    let text = '';
    const seen = []; // the memory in use per card, try by try: names the card
    for (const numCtx of tries) {
      let before = null;
      if (shares) {
        status.textContent = `Loading ${everyday} first, to see that both stay loaded…`;
        before = await api.ollamaMeasure(url, everyday, { numCtx: state.settings.contextLength, options: mine, loadOnly: true }).catch((e) => ({ error: cleanError(e), fatal: true }));
        if (busy(before)) return;
        if (before.error) {
          status.textContent = `${everyday} could not be loaded: ${SpeedTune.errorText(before.error)}. Nothing was changed.`;
          return;
        }
      }
      status.textContent = `Testing ${model} next to it with a window of ${numCtx}…`;
      if (before) seen.push({ options: {}, cards: before.cards });
      const options = { ...SpeedTune.optionsFor(state.settings.speedTune, url, model, numCtx), main_gpu: card };
      const result = await api.ollamaMeasure(url, model, { numCtx, options }).catch((e) => ({ error: cleanError(e), fatal: true }));
      if (busy(result)) return;
      const v = Helper.verdict({ result, everyday, wasLoaded: shares, everydayCard: mine.main_gpu, sameModel: Nodes.sameModel });
      if (v.ok) {
        // Named by the memory that filled up, as in the speed tuner.
        const cardName = SpeedTune.nameCards([...seen, { options, cards: result.cards }])[card];
        state.settings = await api.setSettings({ helper: { on: true, nodeId: node.id, baseUrl: url, model, numCtx, options: SpeedTune.cleanOptions(options), everyday: { model: everyday, shared: shares, card: mine.main_gpu ?? null, numCtx: Number(state.settings.contextLength) || 0 }, ...(cardName ? { cardName } : {}), promptTps: result.promptTps, genTps: result.genTps, at: Date.now() } });
        await fillHelper();
        status.textContent = `On: ${Helper.describe(state.settings.helper)}${shares ? `, next to ${everyday}: both stayed loaded` : ''}. ${SpeedTune.speedText(result)}, with a window of ${numCtx}.`;
        return;
      }
      text = v.text;
      if (!v.retry) break;
    }
    status.textContent = `${model}: ${text}. Nothing was changed.`;
  } finally {
    api.logWrite('helper', `test of ${model}, card #${card}: ${status.textContent}`);
    tuning = null;
    $('#helper-test').disabled = false;
    helperState();
  }
}

// Projects where PowerShell runs without a card (psread.js), each with a way back.
function renderPsProjects() {
  const roots = Object.keys(state.settings.powershellProjects || {});
  $('#ps-projects').replaceChildren(...(roots.length ? [el('div', { class: 'hint', text: 'PowerShell runs without asking in these projects while Full auto is on:' })] : []),
    ...roots.map((root) => el('div', { class: 'mcp-item' },
      el('div', { class: 'mcp-main' }, el('div', { class: 'mcp-sub', text: root })),
      el('button', { class: 'ghost', text: 'Ask again', onclick: async () => {
        const { [root]: _gone, ...rest } = state.settings.powershellProjects;
        state.settings = await api.setSettings({ powershellProjects: rest });
        renderPsProjects();
      } }))));
}

async function runModelCheck(n, url, model, sub) {
  sub.classList.remove('bad');
  sub.textContent = `Checking ${model} (loads the model; can take a minute)…`;
  const isThis = n.id === Nodes.THIS_PC_ID;
  // The agent's own model keeps the node's keep-alive (no reload, no change); any other model
  // checked is held only 5 minutes, as before.
  // The helper model is checked as it runs: with its own window and card.
  const help = Helper.active(state.settings, Nodes.normalizeNodes(state.settings));
  const asHelper = help?.node.id === n.id && Nodes.sameModel(help.model, model);
  const keep = isThis ? (Nodes.sameModel(model, state.settings.model) ? state.settings.keepAlive : '5m') : n.keepAlive;
  const v = await api.modelProbe(url, model, { numCtx: asHelper ? help.numCtx : Number(state.settings.contextLength) || 32768, keepAlive: asHelper ? help.node.keepAlive : keep, helper: asHelper });
  const line = v.error ? `${model}: check failed — ${v.error}` : `${model}: ${v.ok ? 'tool calls OK' : 'NOT reliable for agent work'} · ${v.prompt.detail} ${v.tool.detail} (${v.seconds}s)`;
  sub.textContent = line;
  sub.classList.toggle('bad', !v.ok);
  const checks = { ...(state.settings.modelChecks || {}), [`${n.id}|${model}`]: { ok: !!v.ok, textOnly: !!v.tool?.textOnly, at: Date.now() } };
  state.settings = await api.setSettings({ modelChecks: checks });
}

// The Connection doctor: probes run in the main process (the same process whose requests
// fail), diagnose.js interprets them, and the report lands under the node list — pasteable
// into a bug report instead of debugging per-app firewalls by screenshot.
let diagSeq = 0; // a slow early probe must not overwrite a newer one's report
async function diagnoseNode(n) {
  const seq = ++diagSeq;
  const box = $('#node-diag-box');
  const pre = $('#node-diag');
  box.classList.remove('hidden');
  const url = n.id === Nodes.THIS_PC_ID ? ($('#s-baseUrl').value.trim() || n.baseUrl) : n.baseUrl;
  pre.textContent = `Probing ${n.name} (${url})…`;
  const steps = await api.nodesDiagnose(url).catch((e) => [{ step: 'probe', ok: false, detail: cleanError(e) }]);
  if (seq !== diagSeq) return;
  pre.textContent = Diagnose.diagReport(n.name, url, steps, state.appInfo?.platform, state.appInfo?.version);
}

// ---------- adding a computer by name (v0.70, tailnet.js) ----------
let tailnet = null; // what Tailscale on this PC said: { found, state, self, peers }
async function loadTailnet() {
  tailnet = await api.tailnetList().catch(() => null);
  renderTailnet();
}

// The computers Tailscale knows that are not nodes yet, one click from being added.
function renderTailnet() {
  const box = $('#tailnet-list');
  if (!box || !settingsNodes) return;
  const again = el('button', { class: 'ghost', text: 'Look again', onclick: loadTailnet });
  if (!tailnet?.found) {
    box.replaceChildren(el('div', { class: 'hint', text: 'With Tailscale on this PC and on your other computers, they are listed here by name.' }));
    return;
  }
  if (tailnet.state !== 'Running') {
    box.replaceChildren(el('div', { class: 'hint', text: 'Tailscale is installed on this PC but not connected. Connect it to see your other computers here.' }), again);
    return;
  }
  const have = new Set(settingsNodes.map((n) => Tailnet.peerOfUrl(n.baseUrl, tailnet.peers)?.ip).filter(Boolean));
  const rest = tailnet.peers.filter((p) => !have.has(p.ip));
  box.replaceChildren(
    el('div', { class: 'hint', text: rest.length ? 'Your other computers on Tailscale:' : 'All your computers on Tailscale are in the list.' }),
    ...rest.slice(0, 20).map((p) => el('div', { class: 'mcp-item tailnet-row' },
      el('span', { class: `dot ${p.online ? 'ready' : 'off'}` }),
      el('div', { class: 'mcp-main' }, el('div', { class: 'mcp-name', text: p.name }), el('div', { class: 'mcp-sub', text: [Tailnet.osName(p), p.online ? 'online' : 'offline'].filter(Boolean).join(' · ') })),
      el('button', { class: 'ghost', text: 'Add', onclick: () => addComputer({ host: p.ip, port: 0 }, p.name) }))),
    again);
}

// Why a computer could not be used and what to run there, under the node list.
function showNodeHelp(h, actions = []) {
  const box = $('#node-help');
  box.classList.toggle('hidden', !h);
  if (!h) return box.replaceChildren();
  box.replaceChildren(el('div', { text: h.text }),
    ...(h.command ? [el('code', { text: h.command }), el('div', { class: 'hint', text: `To undo it: ${h.undo}` })] : []),
    el('div', { class: 'stop-actions' },
      ...(h.command ? [el('button', { class: 'primary', text: 'Copy command', onclick: () => { navigator.clipboard.writeText(h.command); flash('Copied — run it on that computer'); } })] : []),
      ...actions.map(([text, onclick]) => el('button', { class: 'ghost', text, onclick })),
      el('button', { class: 'ghost', text: 'Close', onclick: () => showNodeHelp(null) })));
  box.scrollIntoView({ block: 'nearest' });
}

function pushNode(baseUrl, name, health) {
  const out = $('#node-add-result');
  const key = Tailnet.serverKey(baseUrl, tailnet?.peers);
  if (settingsNodes.some((n) => n.id !== Nodes.THIS_PC_ID && Tailnet.serverKey(n.baseUrl, tailnet?.peers) === key)) {
    out.textContent = 'That computer is already in the list.';
    return false;
  }
  const keepAlive = $('#node-new-keep').value.trim();
  const node = { id: Nodes.nodeId(baseUrl), name: name || baseUrl.replace(/^https?:\/\//, ''), baseUrl, enabled: true, keepAlive: keepAlive || Nodes.REMOTE_KEEP_DEFAULT };
  if (['lmstudio', 'openai'].includes(health?.kind)) node.kind = health.kind;
  if (health) state.nodeHealth.byId[node.id] = { ...health, id: node.id };
  settingsNodes.push(node);
  $('#node-new-name').value = '';
  $('#node-new-url').value = '';
  $('#node-new-keep').value = '';
  out.textContent = health?.up && health.error ? `Added. ${health.error}` : health?.kind === 'openai' && !health.up ? 'Added. It asks for a key: name its variable in the row above, then Test. Save to keep it.' : health?.up ? `Added: ${health.models.length} model${health.models.length === 1 ? '' : 's'} there. Save to keep it, or click "Use this computer" to work on it.` : 'Added. Save to keep it.';
  renderNodesSettings();
  return true;
}

let adding = null; // the search under way (Save waits for it)
let settingsOpened = 0; // counts openings of Settings: a search from an earlier one is dropped
// Look for a model server on a computer given by name or address, then add it; when there is
// none, say what to do on that computer.
function addComputer(where, label) {
  if (adding) {
    $('#node-add-result').textContent = 'Still looking at the previous computer. One moment…';
    return adding;
  }
  adding = findAndAdd(where, label).finally(() => { adding = null; });
  return adding;
}
async function findAndAdd({ host, port }, label) {
  const opened = settingsOpened;
  const out = $('#node-add-result');
  showNodeHelp(null);
  if (!tailnet) await loadTailnet();
  const peers = tailnet?.peers || [];
  if (/^(localhost|127\.0\.0\.1)$/i.test(host) || (tailnet?.self && Tailnet.findPeer(host, [tailnet.self]))) {
    out.textContent = 'That is this PC. It is already the first in the list.';
    return;
  }
  let peer = Tailnet.findPeer(host, peers);
  const name = label || peer?.name || host;
  const target = peer?.ip || host;
  out.textContent = `Looking for a model server on ${name}…`;
  const r = await api.nodesFind(target, port).catch((e) => ({ up: false, error: cleanError(e), port: port || 11434, baseUrl: `http://${target}:${port || 11434}` }));
  if (opened !== settingsOpened || $('#settings-modal').classList.contains('hidden')) return; // Settings was closed meanwhile
  if (r.up || r.kind === 'openai') {
    pushNode(r.baseUrl, name, r);
    return;
  }
  await loadTailnet(); // it may have come online since the list was read
  peer = Tailnet.findPeer(host, tailnet?.peers) || peer;
  out.textContent = '';
  showNodeHelp(Tailnet.help({ name, error: r.error, peer, port: r.port }), [
    ['Try again', () => addComputer({ host, port }, label)],
    ['Add it anyway', () => { if (pushNode(r.baseUrl, name)) showNodeHelp(null); }]
  ]);
}

function addNodeFromForm() {
  const name = $('#node-new-name').value.trim();
  const typed = Tailnet.parseInput($('#node-new-url').value);
  if (typed.error) {
    $('#node-add-result').textContent = typed.error;
    return;
  }
  if (typed.url) return void pushNode(typed.url, name); // a full address is taken as it is
  return addComputer(typed, name);
}

// The price table being edited in the dialog; written back as an object on Save.
let settingsPrices = null;

function renderPriceSettings() {
  const list = $('#price-list');
  if (!settingsPrices.length) {
    list.replaceChildren(el('div', { class: 'hint', text: 'No prices yet — cloud spend shows as tokens only until you add the models you use.' }));
    return;
  }
  list.replaceChildren(...settingsPrices.map((p) => el('div', { class: 'price-row' },
    el('input', { value: p.model, spellcheck: 'false', oninput: (e) => { p.model = e.target.value.trim(); } }),
    el('input', { type: 'number', min: '0', step: '0.01', value: String(p.in), title: 'Input $ per 1M tokens', oninput: (e) => { p.in = e.target.value; } }),
    el('input', { type: 'number', min: '0', step: '0.01', value: String(p.out), title: 'Output $ per 1M tokens', oninput: (e) => { p.out = e.target.value; } }),
    el('button', { class: 'icon-btn', title: 'Remove', onclick: () => { settingsPrices = settingsPrices.filter((x) => x !== p); renderPriceSettings(); } }, iconEl('trash')))));
}

function addPriceFromForm() {
  const model = $('#price-new-model').value.trim();
  if (!model) return;
  settingsPrices = settingsPrices.filter((p) => p.model !== model);
  settingsPrices.push({ model, in: $('#price-new-in').value || '0', out: $('#price-new-out').value || '0' });
  $('#price-new-model').value = '';
  $('#price-new-in').value = '';
  $('#price-new-out').value = '';
  renderPriceSettings();
}

function renderSpendSummary() {
  const s = state.settings;
  const models = s.spend?.models || {};
  const names = Object.keys(models);
  const out = $('#spend-summary');
  if (!names.length) {
    out.textContent = 'No cloud usage recorded yet this month.';
    return;
  }
  const { total, priced, unpriced } = Costs.costUSD(models, s.prices);
  const lines = names.map((m) => `${m}: ${(models[m].in || 0).toLocaleString()} in / ${(models[m].out || 0).toLocaleString()} out tokens`);
  out.textContent = `${s.spend.month}: ${priced ? Costs.formatUSD(total) : 'no priced models yet'}${unpriced ? ` (+${unpriced} unpriced model${unpriced === 1 ? '' : 's'})` : ''} — ${lines.join(' · ')}`;
}

function openSettings() {
  const s = state.settings;
  // USER.md arrives a moment after the form opens: until it has, a save must not write the
  // (still empty) box over it (a headless benchmark saved the form at once and emptied USER.md).
  $('#s-userMemory').dataset.loaded = '';
  api.userMemoryGet().then((text) => { state.userMemory = text; $('#s-userMemory').value = text; $('#s-userMemory').dataset.loaded = '1'; }).catch(() => {});
  if ($('#helper-box').open) fillHelper(); // its model list may be old
  $('#node-diag-box').classList.add('hidden'); // a stale doctor report never greets a fresh visit
  for (const k of ['provider', 'baseUrl', 'apiKey', 'model', 'temperature', 'fontSize', 'contextLength', 'maxResponseTokens', 'keepAlive', 'searchProvider', 'searchApiKey', 'searxngUrl']) $(`#s-${k}`).value = s[k] ?? '';
  $('#s-webResearch').checked = s.webResearch !== false;
  $('#s-allowPrivateFetch').checked = !!s.allowPrivateFetch;
  renderSearchFields();
  $('#s-planWith').value = ['node', 'planner', 'auto'].includes(s.planWith) ? s.planWith : 'node';
  for (const k of ['agentMode', 'planFirst', 'includeCurrentFile', 'followAgent', 'monitor', 'autoCheckUpdates', 'branchPerTask', 'lessonsEnabled', 'skillWriter', 'checksGate', 'subagents', 'reviewPass', 'consultFreely']) $(`#s-${k}`).checked = !!s[k];
  $('#s-stopRule').checked = s.stopRule !== false;
  $('#s-describeScreens').checked = s.describeScreens !== false;
  $('#s-readBeforeWrite').checked = s.readBeforeWrite !== false;
  $('#s-testBeforeDone').checked = s.testBeforeDone !== false;
  $('#s-syntaxCheck').checked = s.syntaxCheck !== false;
  $('#s-fitToGpuAuto').checked = s.fitToGpuAuto !== false;
  $('#s-gpuUse').value = ['all', 'largest', 'custom'].includes(s.gpuUse) ? s.gpuUse : 'all';
  $('#s-gpuCustomGB').value = s.gpuCustomGB ? String(s.gpuCustomGB) : '';
  $('#s-redactSecrets').checked = s.redactSecrets !== false;
  $('#s-folderHints').checked = s.folderHints !== false;
  $('#s-architect').checked = s.architect !== false;
  $('#s-promptCache').checked = s.promptCache !== false;
  renderBrowserSites();
  $('#about-version').textContent = state.appInfo?.version || '';
  $('#about-kind').textContent = KIND_TEXT[state.appInfo?.kind] || '';
  renderUpdateUi();
  renderMcpSettings();
  renderSkillsSettings();
  renderAutomations();
  renderSemSettings();
  $('#skill-install-result').textContent = '';
  $('#s-approvalMode').value = approvalMode();
  $('#s-allowedCommands').value = (s.allowedCommands || []).join(', ');
  renderPsProjects();
  $('#s-maxSteps').value = s.maxSteps || DEFAULT_MAX_STEPS;
  const h = s.heavy || {};
  $('#s-heavy-enabled').checked = !!h.enabled;
  $('#s-heavy-provider').value = h.provider || 'gemini';
  setTimeout(renderProviderHelp, 0); // after the rest of the form is filled
  $('#s-heavy-baseUrl').value = h.baseUrl || PROVIDERS.gemini.baseUrl;
  $('#s-heavy-apiKey').value = h.apiKey || '';
  $('#s-heavy-model').value = h.model || '';
  $('#s-heavy-fields').classList.toggle('hidden', !h.enabled);
  $('#s-test-result').textContent = '';
  settingsNodes = Nodes.normalizeNodes(s).map((n) => ({ ...n }));
  settingsOpened++;
  showNodeHelp(null);
  loadTailnet();
  renderStrataGuide().catch(() => {});
  $('#node-add-result').textContent = '';
  renderNodesSettings();
  settingsDevices = (s.devices || []).map((d) => ({ ...d }));
  $('#device-add-result').textContent = '';
  $('#s-share-enabled').checked = !!s.monitorShare?.enabled;
  renderShareDevices();
  renderRemoteSettings();
  const esc = s.escalation || {};
  $('#s-esc-failstreak').checked = !!esc.failStreak;
  $('#s-esc-failstreak-n').value = esc.failStreakN || 2;
  $('#s-esc-bigplan').checked = !!esc.bigPlan;
  $('#s-esc-bigplan-n').value = esc.bigPlanN || 5;
  $('#s-monthly-cap').value = Number(s.monthlyCapUSD) || 0;
  settingsPrices = Object.entries(s.prices || {}).map(([model, p]) => ({ model, in: p.in ?? 0, out: p.out ?? 0 }));
  renderPriceSettings();
  renderSpendSummary();
  refreshNodeHealth(true).then(() => { if (!$('#settings-modal').classList.contains('hidden')) renderNodesSettings(); });
  buildSettingsPages();
  selectSettingsPage(settingsPageKey);
  $('#settings-modal').classList.remove('hidden');
}

// The dialog's node list as it is saved.
function nodesToSave() {
  // Nodes: remotes are saved as entered; "This PC" only remembers its enabled flag (its URL
  // and keep-alive live in the plain settings). A pristine setup saves [] so nothing changes.
  const thisPc = settingsNodes.find((n) => n.id === Nodes.THIS_PC_ID);
  const remotes = settingsNodes
    .filter((n) => n.id !== Nodes.THIS_PC_ID)
    .map((n) => ({ id: n.id, name: n.name, baseUrl: n.baseUrl, enabled: n.enabled, highPerf: !!n.highPerf, keepAlive: n.keepAlive, vramGB: Number(n.vramGB) > 0 ? Number(n.vramGB) : undefined, kind: ['lmstudio', 'openai'].includes(n.kind) ? n.kind : undefined, keyEnv: n.kind === 'openai' && Strata.keyEnvName(n.keyEnv) ? n.keyEnv : undefined, model: n.model || undefined, draftModel: n.draftModel || undefined }));
  return remotes.length || (thisPc && (!thisPc.enabled || thisPc.highPerf))
    ? [{ id: Nodes.THIS_PC_ID, enabled: !thisPc || thisPc.enabled, highPerf: !!thisPc?.highPerf }, ...remotes]
    : [];
}

async function saveSettingsFromUi() {
  if (adding) await adding.catch(() => {}); // a computer being looked up belongs to this save
  const gpuWas = `${state.settings.gpuUse || 'all'}|${state.settings.gpuCustomGB || 0}`;
  const patch = {};
  for (const k of ['provider', 'baseUrl', 'apiKey', 'model', 'approvalMode', 'searchProvider', 'searchApiKey', 'searxngUrl']) patch[k] = $(`#s-${k}`).value.trim();
  patch.modelPicked = true;
  patch.webResearch = $('#s-webResearch').checked;
  patch.allowPrivateFetch = $('#s-allowPrivateFetch').checked;
  patch.temperature = parseFloat($('#s-temperature').value) || 0;
  patch.fontSize = parseInt($('#s-fontSize').value, 10) || 14;
  patch.contextLength = Math.max(2048, parseInt($('#s-contextLength').value, 10) || 32768);
  patch.maxResponseTokens = Math.max(0, parseInt($('#s-maxResponseTokens').value, 10) || 0);
  // Personal memory lives in its own file, not in settings.json.
  if ($('#s-userMemory').dataset.loaded === '1' && $('#s-userMemory').value !== (state.userMemory || '')) {
    state.userMemory = await api.userMemorySet($('#s-userMemory').value);
  }
  patch.keepAlive = ($('#s-keepAlive').value.trim() || '-1');
  // A bare number is seconds to Ollama: "5" unloads the model five seconds after each reply,
  // which looks like the app being slow (a field report had every turn cold-loading the model).
  if (/^\d+$/.test(patch.keepAlive) && Number(patch.keepAlive) > 0 && Number(patch.keepAlive) < 300) {
    toast({ key: 'keepalive', icon: 'info', timeout: 15000, text: [el('b', { text: `Keep-alive ${patch.keepAlive} means ${patch.keepAlive} seconds to Ollama` }), ` — the model will reload on nearly every reply. Use ${patch.keepAlive}m for minutes, or -1 to keep it loaded.`] });
  }
  patch.allowedCommands = $('#s-allowedCommands').value.split(',').map((x) => x.trim()).filter(Boolean);
  patch.maxSteps = Math.min(1000, Math.max(10, parseInt($('#s-maxSteps').value, 10) || DEFAULT_MAX_STEPS));
  for (const k of ['agentMode', 'planFirst', 'includeCurrentFile', 'followAgent', 'monitor', 'autoCheckUpdates', 'branchPerTask', 'lessonsEnabled', 'skillWriter', 'checksGate', 'subagents', 'reviewPass', 'consultFreely']) patch[k] = $(`#s-${k}`).checked;
  patch.stopRule = $('#s-stopRule').checked;
  patch.describeScreens = $('#s-describeScreens').checked;
  patch.readBeforeWrite = $('#s-readBeforeWrite').checked;
  patch.testBeforeDone = $('#s-testBeforeDone').checked;
  patch.syntaxCheck = $('#s-syntaxCheck').checked;
  patch.fitToGpuAuto = $('#s-fitToGpuAuto').checked;
  patch.gpuUse = $('#s-gpuUse').value;
  patch.gpuCustomGB = parseFloat($('#s-gpuCustomGB').value) || 0;
  patch.redactSecrets = $('#s-redactSecrets').checked;
  patch.folderHints = $('#s-folderHints').checked;
  patch.architect = $('#s-architect').checked;
  patch.promptCache = $('#s-promptCache').checked;
  patch.planWith = $('#s-planWith').value;
  patch.heavy = {
    enabled: $('#s-heavy-enabled').checked,
    provider: $('#s-heavy-provider').value,
    baseUrl: $('#s-heavy-baseUrl').value.trim(),
    apiKey: $('#s-heavy-apiKey').value.trim(),
    model: $('#s-heavy-model').value.trim()
  };
  patch.remoteAccess = {
    ...(state.settings.remoteAccess || {}),
    enabled: $('#s-remote-enabled').checked,
    port: Math.min(65535, Math.max(1024, parseInt($('#s-remote-port').value, 10) || 8931))
  };
  patch.monitorShare = { enabled: $('#s-share-enabled').checked };
  patch.devices = settingsDevices.filter((d) => d.url);
  patch.escalation = {
    failStreak: $('#s-esc-failstreak').checked,
    failStreakN: Math.min(10, Math.max(2, parseInt($('#s-esc-failstreak-n').value, 10) || 2)),
    bigPlan: $('#s-esc-bigplan').checked,
    bigPlanN: Math.min(50, Math.max(2, parseInt($('#s-esc-bigplan-n').value, 10) || 5))
  };
  patch.monthlyCapUSD = Math.max(0, Number($('#s-monthly-cap').value) || 0);
  patch.prices = Object.fromEntries(settingsPrices
    .filter((p) => p.model)
    .map((p) => [p.model, { in: Number(p.in) || 0, out: Number(p.out) || 0 }]));
  patch.ollamaNodes = nodesToSave();
  // The computer that did the work was removed or switched off here.
  const { workOn, workPrev } = state.settings;
  if (workOn && patch.provider !== 'ollama') Object.assign(patch, { workOn: '', workPrev: null });
  else if (workOn && !settingsNodes.some((n) => n.id === workOn && n.enabled)) {
    Object.assign(patch, { workOn: '', workPrev: null });
    // Its model is no use here: what was used before comes back, unless the form says otherwise.
    if (workPrev && ['provider', 'baseUrl', 'model'].every((k) => patch[k] === state.settings[k])) Object.assign(patch, { provider: workPrev.provider, baseUrl: workPrev.baseUrl, model: workPrev.model });
  }
  // A window lowered for that computer's cards goes with it, unless it was changed in the form.
  if (workOn && patch.workOn === '' && patch.contextLength === Number(state.settings.contextLength)) Object.assign(patch, fullWindow());
  state.settings = await api.setSettings(patch);
  // A different GPU plan changes what fits: re-read the specs with it, and predict afresh.
  if (`${state.settings.gpuUse || 'all'}|${state.settings.gpuCustomGB || 0}` !== gpuWas) {
    state.specs = await api.systemSpecs().catch(() => state.specs);
    if (typeof fitPredicted !== 'undefined') fitPredicted.clear();
  }
  $('#settings-modal').classList.add('hidden');
  applySettingsToUi();
  renderCenter(); // the monitor may have been switched on or off
  checkConnection();
}

// The sign-up link and free-tier note under an API key field, for the chosen provider.
function renderKeyHelp(provider, out) {
  if (!out) return;
  const h = FreeCloud.SIGNUP[provider];
  if (!h) {
    out.replaceChildren();
    return;
  }
  out.replaceChildren(el('a', { href: '#', text: `${h.label} ↗`, onclick: (e) => { e.preventDefault(); api.openExternal(h.url); } }), ' — ', h.note);
}

function renderProviderHelp() {
  const p = $('#s-provider').value;
  renderKeyHelp(p, $('#s-key-help'));
  $('#s-freeOnly-row')?.classList.toggle('hidden', p !== 'openrouter');
  renderKeyHelp($('#s-heavy-provider').value, $('#s-heavy-key-help'));
}

// OpenRouter and Groq: the model list with what each model can do (free, tools, images,
// context), best for an agent first. Remembered for the session so image support is known.
async function fillCatalog(listEl, conn, freeOnly) {
  const models = await api.modelCatalog(conn);
  if (!Array.isArray(models)) return null;
  state.cloudCatalog = state.cloudCatalog || {};
  for (const m of models) state.cloudCatalog[m.id] = m;
  const ranked = FreeCloud.rank(models, { freeOnly });
  listEl.replaceChildren(...ranked.map((m) => el('option', { value: m.id, label: FreeCloud.optionLabel(m) })));
  return { models, ranked };
}

// Load the catalog once in the background when the main or planner model is on OpenRouter or
// Groq, so test_app knows whether that model can see images.
async function loadCloudCatalogs() {
  const s = state.settings;
  const conns = [s.provider, s.heavy?.enabled ? s.heavy.provider : null].map((p, i) => (['openrouter', 'groq'].includes(p) ? (i ? { provider: p, baseUrl: s.heavy.baseUrl, apiKey: s.heavy.apiKey } : undefined) : null));
  for (const conn of conns) {
    if (conn === null) continue;
    const models = await api.modelCatalog(conn).catch(() => null);
    if (!Array.isArray(models)) continue;
    state.cloudCatalog = state.cloudCatalog || {};
    for (const m of models) state.cloudCatalog[m.id] = m;
  }
}

async function fetchModels() {
  const out = $('#s-test-result');
  out.className = 'hint';
  out.textContent = 'Connecting…';
  // Save the connection fields first so the main process uses them (and keep state in sync).
  state.settings = await api.setSettings({ baseUrl: $('#s-baseUrl').value.trim(), apiKey: $('#s-apiKey').value.trim(), provider: $('#s-provider').value });
  try {
    const provider = $('#s-provider').value;
    if (['openrouter', 'groq'].includes(provider)) {
      const freeOnly = provider === 'openrouter' && $('#s-freeOnly').checked;
      const got = await fillCatalog($('#model-list'), undefined, freeOnly);
      if (got) {
        out.className = 'hint ok';
        const cur = $('#s-model').value.trim();
        const known = got.models.find((m) => m.id === cur);
        const warn = known && !known.tools ? ` ⚠ ${cur} can't call tools, so agent mode won't work with it — pick one marked "tools".` : '';
        out.textContent = FreeCloud.summary(provider, got.models, { freeOnly }) + warn;
        if (!known && cur !== 'openrouter/free' && got.ranked[0]) $('#s-model').value = provider === 'openrouter' && freeOnly ? 'openrouter/free' : got.ranked[0].id;
        return;
      }
    }
    const models = await api.listModels();
    $('#model-list').replaceChildren(...(['gemini', 'anthropic'].includes($('#s-provider').value) ? ['auto'] : []).concat(models).map((m) => el('option', { value: m })));
    const qwen = models.filter((m) => /qwen/i.test(m));
    out.className = 'hint ok';
    out.textContent = `Connected ✓ ${models.length} models available${qwen.length ? `, Qwen: ${qwen.slice(0, 8).join(', ')}${qwen.length > 8 ? '…' : ''}` : ''}`;
    if (qwen.length && !qwen.includes($('#s-model').value)) $('#s-model').value = qwen[0];
  } catch (e) {
    out.className = 'hint bad';
    out.textContent = `Could not connect: ${e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`;
    const tried = $('#s-baseUrl').value.trim();
    if ($('#s-provider').value === 'ollama' && !serverAnswered(e) && (await ollamaIsAtUsual(tried)) && $('#s-baseUrl').value.trim() === tried) {
      out.replaceChildren(`Nothing answers at this address, but Ollama is running at its usual one, ${USUAL_OLLAMA}. `,
        el('button', { class: 'ghost', text: 'Use the usual address', onclick: async () => { if (await useUsualOllama(tried)) await fetchModels(); } }));
    }
  }
}

// On first run, set the model to the one recommended for this PC instead of a hardcoded default.
async function pickDefaultModel() {
  if (state.settings.modelPicked || state.settings.model) return;
  let model = '';
  try {
    const { recommended } = recommendModels(await api.systemSpecs(), discoveredModels(state.discover, (state.tags?.models || []).map((m) => m.name)));
    model = recommended?.id || '';
  } catch {
    /* hardware probe failed */
  }
  model = model || 'qwen2.5-coder:7b';
  state.settings = await api.setSettings({ model, modelPicked: true }, { ifNoModel: true });
  applySettingsToUi();
}

// Ollama's usual address on this PC. When the saved one is this PC on another port and does not
// answer while Ollama runs at the usual one, the saved address is what is wrong, not Ollama.
const USUAL_OLLAMA = 'http://localhost:11434/v1';
async function ollamaIsAtUsual(baseUrl) {
  let u = null;
  try {
    u = new URL(baseUrl);
  } catch { /* unreadable: worth looking at the usual one */ }
  if (u && !(/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname) && u.port !== '11434')) return false;
  const usual = await api.nodesCheck([{ id: 'usual', baseUrl: USUAL_OLLAMA }]).then((r) => r[0]).catch(() => null);
  return !!usual?.up && usual.kind === 'ollama';
}
// A server that answered with an error is there: its error is what the user needs to see.
const serverAnswered = (e) => /\bHTTP \d{3}\b/.test(String(e?.message || e));
// `tried` is the address the offer was made for: an offer left on screen after the provider or
// the address changed must not put this PC's Ollama into, say, a Gemini setup.
async function useUsualOllama(tried) {
  const open = !$('#settings-modal').classList.contains('hidden');
  if (state.settings.provider !== 'ollama' || state.settings.baseUrl !== tried || (open && $('#s-provider').value !== 'ollama')) {
    flash('The connection settings changed since, so nothing was switched');
    return false;
  }
  state.settings = await api.setSettings({ baseUrl: USUAL_OLLAMA });
  if (open) $('#s-baseUrl').value = USUAL_OLLAMA;
  state.warned.delete('ollama-down');
  applySettingsToUi(); // also checks the nodes again: This PC was counted as down
  await checkConnection();
  return true;
}

// With other computers in use (v0.73), the one a task would run on is what counts: this PC then
// needs neither Ollama nor the model. True when that settled the check.
async function checkOtherComputers(dot) {
  if (!Nodes.multiNode(state.settings)) return false;
  const { model } = state.settings;
  await refreshNodeHealth(true);
  if (model !== state.settings.model) return true; // changed meanwhile: that change checks again
  const nodes = Nodes.normalizeNodes(state.settings);
  const work = workingNode();
  const n = Nodes.pickNode(nodes, state.nodeHealth.byId, model);
  const h = n && state.nodeHealth.byId[n.id];
  if (n && n.id !== Nodes.THIS_PC_ID && Nodes.nodeHasModel(h, model)) {
    dot.className = 'dot ok';
    $('#btn-model').title = `${model} runs on ${n.name}`;
    $('#toasts .toast[data-key="model"]')?.remove();
    state.modelInfo = null; // read from this PC's Ollama only
    return true;
  }
  if (!work || n?.id === Nodes.THIS_PC_ID) return false;
  dot.className = 'dot bad';
  const up = h?.up;
  $('#btn-model').title = up ? `${work.name} doesn't have ${model}` : `${work.name} can't be reached`;
  if (!tailnet && !up) await loadTailnet();
  const why = up ? `${work.name} does the work, but it doesn't have ${model}. Pick one of its models from the model menu.`
    : Tailnet.help({ name: work.name, error: h?.error, peer: Tailnet.peerOfUrl(work.baseUrl, tailnet?.peers), kind: work.kind, port: Number(new URL(work.baseUrl).port) || 80 }).text;
  warnOnce(`work:${work.id}:${up ? model : 'down'}`, () => toast({
    key: 'model',
    icon: 'alert',
    text: [el('b', { text: up ? 'That model is not there. ' : `${work.name} can't be reached. ` }), why],
    actions: [
      { label: 'Use this PC', onClick: () => useThisPc() },
      up ? { label: 'Choose a model', primary: true, onClick: () => showModelMenu($('#btn-model')) }
        : { label: 'Try again', primary: true, onClick: () => { state.warned.delete(`work:${work.id}:down`); checkConnection(); } }
    ]
  }));
  return true;
}

async function checkConnection() {
  const dot = $('#conn-dot');
  dot.className = 'dot';
  const ollama = state.settings.provider === 'ollama';
  if (ollama && workingNode() && (await checkOtherComputers(dot))) return;
  try {
    const models = await api.listModels();
    const found = models.includes(state.settings.model);
    // Not on this PC: another computer in the list may have it (asked only now: one that is off
    // takes seconds to say so).
    if (ollama && !found && (await checkOtherComputers(dot))) return;
    dot.className = `dot ${found || !models.length ? 'ok' : 'bad'}`;
    $('#btn-model').title = found || !models.length ? `Connected to ${state.settings.baseUrl}` : `Model "${state.settings.model}" not found on the server. Click to choose another.`;
    if (found) $('#toasts .toast[data-key="model"]')?.remove();
    if (found && ollama) checkContextFits();
    else state.modelInfo = null;
    if (ollama && !found) warnOnce(`missing:${state.settings.model}`, () => {
      const known = KNOWN_MODELS.find((m) => m.id === state.settings.model) || catalogEntryFor(state.settings.model);
      toast({
        key: 'model',
        icon: 'download',
        text: [el('b', { text: `${state.settings.model} isn't downloaded yet.` }), models.length ? ' Download it, or pick one of your installed models from the model menu.' : ' Download it, or let the app suggest a model that suits this PC.'],
        actions: [
          { label: 'Suggest a model', onClick: openModels },
          { label: `Download${known ? ` (${formatGB(known.sizeGB)})` : ''}`, primary: true, onClick: () => downloadModel(known ? { ...known, id: state.settings.model } : { id: state.settings.model, name: state.settings.model }) }
        ]
      });
    });
  } catch (e) {
    dot.className = 'dot bad';
    $('#btn-model').title = `Not connected: ${e.message}`;
    if (ollama && (await checkOtherComputers(dot))) return;
    const tried = state.settings.baseUrl;
    if (ollama && !serverAnswered(e) && (await ollamaIsAtUsual(tried))) {
      if (state.settings.baseUrl !== tried) return; // changed meanwhile
      return void warnOnce(`ollama-usual:${tried}`, () => toast({
        key: 'model',
        icon: 'alert',
        text: [el('b', { text: 'Ollama is running, but at another address.' }), ` QWS is set to ${tried}. Ollama answers at its usual address, ${USUAL_OLLAMA}.`],
        actions: [{ label: 'Use the usual address', primary: true, onClick: () => useUsualOllama(tried) }]
      }));
    }
    if (ollama) warnOnce('ollama-down', () =>
      toast({
        key: 'model',
        icon: 'alert',
        text: [el('b', { text: "Can't reach Ollama." }), ' Qwen runs on this PC through Ollama. Install it, or start it if it is already installed.'],
        actions: [
          { label: 'Retry', onClick: checkConnection },
          { label: 'Use another computer', onClick: () => { openSettings(); selectSettingsPage('Ollama nodes'); } },
          { label: 'Get Ollama', primary: true, onClick: () => api.openExternal('https://ollama.com/download') }
        ]
      }));
  }
}

// Past the length a model was trained for (and without YaRN in its GGUF), it loses track of
// the conversation, so warn when the context window is set beyond that.
async function checkContextFits() {
  const model = state.settings.model;
  const info = await api.ollamaShow(model);
  if (model !== state.settings.model) return;
  state.modelInfo = info;
  const trained = info?.contextLength;
  const yarn = info?.rope?.type === 'yarn';
  $('#btn-model').title = trained
    ? `${model} · handles ${formatContext(trained)}${yarn ? ` (YaRN ×${info.rope.factor} from ${formatContext(info.rope.originalContext)})` : ''} · context window set to ${formatContext(state.settings.contextLength)}`
    : $('#btn-model').title;
  const ctx = Number(state.settings.contextLength);
  if (!trained || ctx <= trained) return;
  const entry = catalogEntryFor(model);
  warnOnce(`ctx-over:${model}:${ctx}`, () =>
    toast({
      key: 'ctx',
      icon: 'alert',
      text: [el('b', { text: `${model} handles ${formatContext(trained)} tokens, but the context window is set to ${formatContext(ctx)}.` }), ' Past that it loses track of the conversation.' + (entry?.yarn ? ' A long-context (YaRN) build can go further.' : '')],
      actions: [
        { label: `Set to ${formatContext(trained)}`, onClick: async () => { state.settings = await api.setSettings({ contextLength: trained }); applySettingsToUi(); flash(`Context window: ${formatContext(trained)}`); } },
        entry?.yarn ? { label: 'Long-context builds', primary: true, onClick: () => openModels('long') } : null
      ].filter(Boolean)
    }));
}

function warnOnce(key, fn) {
  if (state.warned.has(key)) return;
  state.warned.add(key);
  fn();
}
