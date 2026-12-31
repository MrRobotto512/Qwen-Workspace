'use strict';
// ===================================================================
// Models for this PC
// ===================================================================
async function showModelMenu(anchor) {
  const r = anchor.getBoundingClientRect();
  let models = [];
  try {
    models = await api.listModels();
  } catch {
    /* server not reachable */
  }
  const checks = state.settings.modelChecks || {};
  // Other computers' models (v0.73): choosing one puts that computer to work.
  // Each is asked on its own, so one that is off does not hide the others, and also while a cloud
  // provider is in use (refreshNodeHealth then checks nothing).
  const others = Nodes.normalizeNodes(state.settings).filter((x) => x.enabled && x.id !== Nodes.THIS_PC_ID);
  await Promise.race([
    Promise.all(others.map((n) => api.nodesCheck([{ id: n.id, baseUrl: n.baseUrl, keyEnv: n.keyEnv }]).then(([h]) => { if (h) state.nodeHealth.byId[n.id] = h; }).catch(() => {}))),
    new Promise((res) => setTimeout(res, 1500))
  ]);
  const work = workingNode();
  const items = models.slice(0, 14).map((id) => ({
    label: id,
    // Results of Settings → Ollama nodes → check models, for This PC.
    detail: checks[`this-pc|${id}`] ? (checks[`this-pc|${id}`].ok ? 'tool calls OK' : 'no reliable tool calls') : undefined,
    checked: !work && id === state.settings.model,
    onClick: async () => {
      if (work) return useThisPc(id);
      state.settings = await api.setSettings({ model: id, modelPicked: true });
      applySettingsToUi();
      checkConnection();
      flash(`Model: ${id}`);
    }
  }));
  for (const n of others) {
    const h = state.nodeHealth.byId[n.id];
    if (items.length) items.push('-');
    if (!h?.up) {
      items.push({ label: h ? `${n.name} can't be reached` : `${n.name} has not answered yet`, icon: 'alert', onClick: () => { openSettings(); selectSettingsPage('Ollama nodes'); } });
      continue;
    }
    for (const id of (h.models || []).slice(0, 12)) items.push({ label: id, detail: `on ${n.name}`, icon: 'server', checked: work?.id === n.id && Nodes.sameModel(id, state.settings.model), onClick: () => useComputer(n, id) });
  }
  if (work) items.push({ label: 'Use this PC again', icon: 'undo', onClick: () => useThisPc() });
  if (items.length) items.push('-');
  items.push({ label: 'Models for this PC…', icon: 'cpu', onClick: () => openModels('standard') });
  items.push({ label: 'Long context (YaRN)…', icon: 'book', onClick: () => openModels('long') });
  items.push({ label: 'Model settings…', icon: 'settings', onClick: openSettings });
  showMenu(r.right - 240, r.bottom + 4, items);
}

async function openModels(mode) {
  if (typeof mode === 'string') state.modelsMode = mode;
  $('#settings-modal').classList.add('hidden');
  $('#models-modal').classList.remove('hidden');
  if (!state.specs) $('#m-list').replaceChildren(el('div', { class: 'quick-empty', text: 'Checking this PC…' }));
  const [specs, tags] = await Promise.all([api.systemSpecs(), api.ollamaTags()]);
  state.specs = specs;
  state.tags = tags;
  forgetMissing();
  renderModels();
  discoverModels();
  renderOtherNodes();
  refreshNodeHealth(true).then(renderOtherNodes);
}

// What in QWS points at a model on a server: the everyday model, the planner, a node's pinned
// model. Said in the removal question, so nobody removes the model in use by surprise.
function modelUses(model, baseUrl) {
  const s = state.settings;
  const root = (u) => CacheKeep.serverKey(u);
  const uses = [];
  // The server the removal goes to: a node's, or the one the Models window lists (main.js
  // ollamaBase: the configured Ollama, else this PC's default).
  const target = root(baseUrl || localOllama());
  const onThisPc = target === root(localOllama());
  if (Nodes.sameModel(model, s.model) && (s.provider === 'ollama' ? onThisPc || Nodes.multiNode(s) : false)) uses.push('the everyday model');
  if (s.heavy?.enabled && Nodes.sameModel(model, s.heavy.model) && s.heavy.provider === 'ollama' && root(s.heavy.baseUrl) === target) uses.push('the planner model');
  return uses;
}

// The Ollama the Models window lists (state.tags.base from main.js ollamaBase).
const localOllama = () => state.tags?.base || (state.settings.provider === 'ollama' ? state.settings.baseUrl : 'http://localhost:11434');
// What to call that server: "this PC" when it is local, else its host (it may be another PC).
function localName() {
  try {
    const host = new URL(localOllama()).hostname;
    return /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i.test(host) ? 'this PC' : host;
  } catch {
    return 'this PC';
  }
}

// Remove a downloaded model, after asking (v0.66). `node` is a remote node, or null for the
// server the Models window lists.
async function removeModel(model, node = null) {
  const sizeGB = node ? (state.nodeHealth.byId[node.id]?.sizes?.[model] || 0) / 1e9 : (state.tags?.models || []).find((m) => m.name === model)?.size / 1e9 || 0;
  if (state.pulls.has(model) && !node) return flash(`${model} is still downloading: cancel it first`);
  if (!confirm(removeQuestion(model, { where: node ? node.name : localName(), sizeGB, uses: modelUses(model, node?.baseUrl) }))) return;
  const res = await api.ollamaRemove(model, node ? node.baseUrl : undefined);
  if (!res?.ok) {
    toast({ key: `rm-${model}`, icon: 'alert', text: `Couldn't remove ${model}: ${res?.error || 'no answer'}` });
    return;
  }
  flash(`Removed ${model}${node ? ` from ${node.name}` : ''}`);
  if (node) {
    // Re-check just this node (refreshNodeHealth skips everything when only This PC is
    // enabled, which would leave the removed model listed).
    const [h] = await api.nodesCheck([{ id: node.id, baseUrl: node.baseUrl, keyEnv: node.keyEnv }]).catch(() => []);
    if (h) state.nodeHealth.byId[node.id] = h;
    else {
      const old = state.nodeHealth.byId[node.id];
      if (old?.models) old.models = old.models.filter((x) => x !== model);
    }
  } else state.tags = await api.ollamaTags();
  if (!$('#models-modal').classList.contains('hidden')) {
    renderModels();
    renderOtherNodes();
  }
  if (!node) checkConnection();
}

// Every model downloaded on this PC, with its size and a Remove button — including ones the
// catalog above does not list (other families, Hugging Face builds, custom tags).
function renderInstalled() {
  const box = $('#m-installed');
  if (!box) return;
  const tags = state.tags;
  const list = tags?.running ? [...(tags.models || [])].sort((a, b) => (b.size || 0) - (a.size || 0)) : [];
  if (!list.length) {
    box.replaceChildren();
    return;
  }
  const total = list.reduce((n, m) => n + (m.size || 0), 0) / 1e9;
  box.replaceChildren(
    el('div', { class: 'section-title', text: `Downloaded on ${localName()} · ${formatGB(total)}` }),
    ...list.map((m) => {
      const uses = modelUses(m.name);
      return el('div', { class: 'mcp-item', dataset: { installed: m.name } },
        el('div', { class: 'mcp-main' },
          el('div', { class: 'mcp-name', text: m.name }),
          el('div', { class: 'mcp-sub', text: [formatGB((m.size || 0) / 1e9), m.params, m.quant, uses.length ? `in use as ${uses.join(' and ')}` : ''].filter(Boolean).join(' · ') })),
        el('button', { class: 'icon-btn', title: `Remove ${m.name} from ${localName()}`, disabled: state.pulls.has(m.name), onclick: () => removeModel(m.name) }, iconEl('trash')));
    }));
}

// What each remote Ollama node has downloaded, each with a Remove button. Downloading and the
// hardware-fit estimates stay about this PC; a remote node manages its own models.
function renderOtherNodes() {
  const box = $('#m-nodes');
  if (!box) return;
  const s = state.settings;
  const remotes = s.provider === 'ollama' ? Nodes.normalizeNodes(s).filter((n) => n.id !== Nodes.THIS_PC_ID) : [];
  if (!remotes.length) {
    box.replaceChildren();
    return;
  }
  box.replaceChildren(
    el('div', { class: 'section-title', text: 'Other nodes' }),
    ...remotes.map((n) => {
      const h = state.nodeHealth.byId[n.id];
      const models = h?.up ? h.models || [] : [];
      // Only an Ollama node removes models through its API (LM Studio and Strata manage their own).
      const removable = h?.up && (h.kind || 'ollama') === 'ollama';
      return el('div', { class: 'mcp-item', dataset: { node: n.id } },
        el('span', { class: `dot ${!n.enabled ? '' : h?.up ? 'ready' : 'error'}` }),
        el('div', { class: 'mcp-main' },
          el('div', { class: 'mcp-name', text: `${n.name}${n.enabled ? '' : ' (disabled)'}` }),
          removable && models.length
            ? el('div', { class: 'node-models' }, ...models.map((m) => el('span', { class: 'node-model', dataset: { model: m } },
              el('span', { text: `${m}${h.sizes?.[m] ? ` · ${formatGB(h.sizes[m] / 1e9)}` : ''}` }),
              el('button', { class: 'icon-btn small', title: `Remove ${m} from ${n.name}`, onclick: () => removeModel(m, n) }, iconEl('trash')))))
            : el('div', {
              class: 'mcp-sub',
              title: models.join('\n'),
              text: !n.enabled && !h ? n.baseUrl : h?.up ? (models.length ? models.join(', ') : 'No models downloaded') : `Not reachable${h?.error ? `: ${h.error}` : ''}`
            })));
    }));
}

function installedNames() {
  return new Set((state.tags?.models || []).map((m) => m.name));
}

// Announced models (DISCOVER_CATALOG): look for each in Ollama's library, then as a Hugging
// Face GGUF, once per opening of Models (v0.65). Re-renders when an answer arrives.
async function discoverModels({ fresh = false } = {}) {
  for (const m of DISCOVER_CATALOG) {
    const cur = state.discover[m.id];
    if (cur?.status === 'checking' || cur?.status === 'ok') continue;
    state.discover[m.id] = { status: 'checking' };
    let found = null;
    let error = null;
    for (const tag of m.discover.tags) {
      const r = await api.ollamaLibrary(tag, { fresh }).catch((e) => ({ status: 'error', error: cleanError(e) }));
      if (r?.status === 'ok') {
        found = { status: 'ok', id: r.id, sizeGB: r.sizeGB, source: 'ollama' };
        break;
      }
      if (r?.status === 'error') error = r.error;
    }
    if (!found && m.discover.hf) {
      const h = await api.hfResolve(m.discover.hf, { fresh }).catch(() => null);
      if (h?.status === 'ok') found = { status: 'ok', id: h.ollamaId, sizeGB: h.sizeGB, source: 'huggingface' };
      else if (h?.status === 'error') error = error || h.error;
    }
    state.discover[m.id] = found || { status: error ? 'error' : 'missing', error };
    if (!$('#models-modal').classList.contains('hidden')) renderModels();
  }
}
// A model not found last time is looked for again: forget the "missing" and "error" answers
// (found ones stay, and a check still running is left to finish rather than started twice).
function forgetMissing() {
  state.discover = Object.fromEntries(Object.entries(state.discover).filter(([, d]) => d.status === 'ok' || d.status === 'checking'));
}
// The discovered models to list now (found, or already downloaded).
const discoveredNow = () => discoveredModels(state.discover, [...installedNames()]);

function renderModels() {
  const specs = state.specs;
  if (!specs) return;
  const tags = state.tags || { running: false };
  const [gpuText, ramText, cpuText] = describeSpecs(specs);
  $('#m-specs').replaceChildren(
    el('span', { class: `spec-chip${specs.gpu ? ' gpu' : ' warn'}`, title: specs.gpus.map((g) => `${g.name}: ${formatGB(g.vramGB)}`).join('\n') || 'No GPU detected' }, iconEl('cpu'), gpuText),
    el('span', { class: 'spec-chip' }, ramText),
    el('span', { class: 'spec-chip', title: specs.cpu }, cpuText),
    el('button', { class: 'icon-btn', title: 'Scan again', onclick: async () => { state.specs = await api.systemSpecs(true); state.tags = await api.ollamaTags(); renderModels(); } }, iconEl('refresh'))
  );

  const usingOllama = state.settings.provider === 'ollama';
  let notice;
  if (!tags.running) {
    notice = el('div', { class: 'notice warn' }, iconEl('alert'),
      el('span', { class: 'grow', text: "Ollama isn't running. It downloads and runs these models on this PC. Install it (or start it), then refresh." }),
      el('button', { class: 'ghost', onclick: async () => { state.tags = await api.ollamaTags(); renderModels(); } }, iconEl('refresh'), 'Refresh'),
      el('button', { class: 'primary', onclick: () => api.openExternal('https://ollama.com/download') }, 'Get Ollama'));
  } else if (!usingOllama) {
    notice = el('div', { class: 'notice' }, iconEl('info'),
      el('span', { class: 'grow', text: 'You are using a different provider. Choosing a model here switches the app to Ollama on this PC.' }));
  } else {
    const n = tags.models.length;
    notice = el('div', { class: 'notice ok' }, iconEl('check'),
      el('span', { class: 'grow', text: `Ollama is running with ${n} model${n === 1 ? '' : 's'} downloaded.` }));
  }
  const notices = [notice];
  if (!specs.gpu) {
    notices.push(el('div', { class: 'notice' }, iconEl('info'),
      el('span', { class: 'grow', text: 'Without a supported GPU, local models run on the CPU and respond slowly. For faster answers, use Qwen through a cloud provider (DashScope or OpenRouter) in Settings.' }),
      el('button', { class: 'ghost', onclick: openSettings }, 'Open Settings')));
  }
  // Announced models not found (yet): one line each, so their absence is explained.
  for (const m of DISCOVER_CATALOG) {
    const d = state.discover[m.id];
    if (discoveredNow().some((x) => x.name === m.name) || !d || d.status === 'checking') continue;
    notices.push(el('div', { class: 'notice' }, iconEl('info'),
      el('span', { class: 'grow', text: d.status === 'missing'
        ? `${m.name} is not in Ollama's library yet, and no Hugging Face build Ollama can pull was found. QWS looks again each time you open Models.`
        : `Couldn't check whether ${m.name} is in Ollama's library (${d.error || 'no answer'}).` }),
      el('button', { class: 'ghost', onclick: () => { forgetMissing(); discoverModels({ fresh: true }); renderModels(); } }, iconEl('refresh'), 'Check again')));
  }
  $('#m-ollama').replaceChildren(...notices);

  $$('#m-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.modelsMode));
  const fitOrder = { gpu: 3, mixed: 2, cpu: 1, none: 0 };
  if (state.modelsMode === 'long') {
    notices.push(el('div', { class: 'notice' }, iconEl('info'),
      el('span', { class: 'grow', text: "YaRN stretches a model's position encoding so it can read past the 32K tokens it was trained on, up to 128K. Ollama can't switch YaRN on by itself, so these are separate downloads with YaRN built in (Unsloth's builds on Hugging Face). Qwen notes YaRN can slightly lower quality on short prompts: use these for big tasks and keep a standard model for everyday work. Tip: setting OLLAMA_FLASH_ATTENTION=1 and OLLAMA_KV_CACHE_TYPE=q8_0 for Ollama roughly halves the memory long contexts need." })));
    $('#m-ollama').replaceChildren(...notices);
    const { models, recommended } = recommendLongContext(specs, discoveredNow());
    const sorted = [...models].sort((a, b) => (b.id === recommended?.id) - (a.id === recommended?.id) || fitOrder[b.fit] - fitOrder[a.fit] || b.rank - a.rank);
    $('#m-list').replaceChildren(...sorted.map((plan) => modelRow(longVariant(plan), plan.id === recommended?.id, false)));
    renderInstalled();
    return;
  }
  const { models, recommended, stronger } = recommendModels(specs, discoveredNow());
  const sorted = [...models].sort((a, b) => {
    const pri = (m) => (m.id === recommended?.id ? 2 : m.id === stronger?.id ? 1 : 0);
    return pri(b) - pri(a) || fitOrder[b.fit] - fitOrder[a.fit] || b.rank - a.rank;
  });
  $('#m-list').replaceChildren(...sorted.map((m) => modelRow(m, m.id === recommended?.id, m.id === stronger?.id)));
  renderInstalled();
}

// The row to show for a long-context plan: the regular model when its native context is
// enough, otherwise its YaRN build from Hugging Face (looked up on first view).
function longVariant(plan) {
  const detail = plan.needsYarn
    ? `trained on ${formatContext(plan.nativeCtx)} · YaRN ×${Math.round(plan.yarn.maxCtx / plan.nativeCtx)}`
    : `native ${formatContext(plan.nativeCtx)}, no YaRN needed`;
  if (!plan.needsYarn) return { ...plan, ctxDetail: detail };
  const hf = state.hf.get(plan.yarn.repo);
  if (!hf) resolveHf(plan.yarn.repo);
  return {
    ...plan,
    id: hf?.status === 'ok' ? hf.ollamaId : null,
    displayId: hf?.status === 'ok' ? hf.ollamaId : `hf.co/${plan.yarn.repo}`,
    name: `${plan.name} ${formatContext(plan.yarn.maxCtx)}`,
    sizeGB: hf?.sizeGB || plan.sizeGB,
    hf: hf || { status: 'loading' },
    yarnBuild: true,
    ctxDetail: detail
  };
}

async function resolveHf(repo) {
  if (state.hf.has(repo)) return;
  state.hf.set(repo, { status: 'loading' });
  let r;
  try {
    r = await api.hfResolve(repo);
  } catch (e) {
    r = { status: 'error', error: cleanError(e) };
  }
  state.hf.set(repo, r);
  if (!$('#models-modal').classList.contains('hidden') && state.modelsMode === 'long') renderModels();
}

function modelRow(m, isRec, isStrong) {
  const installed = !!m.id && installedNames().has(m.id);
  const inUse = installed && state.settings.provider === 'ollama' && state.settings.model === m.id && (!m.ctxDetail || state.settings.contextLength === m.ctx);
  const row = el('div', { class: `m-row${isRec ? ' rec' : ''}${m.fit === 'none' ? ' none' : ''}`, dataset: { model: m.id || m.displayId } },
    el('div', { class: 'm-title' },
      el('span', { class: 'name', text: m.name }),
      el('span', { class: 'id', text: m.displayId || m.id }),
      m.yarnBuild ? el('span', { class: 'tagb yarn', text: 'YaRN' }) : null,
      isRec ? el('span', { class: 'tagb rec', text: 'Recommended' }) : null,
      isStrong ? el('span', { class: 'tagb strong', text: 'Most capable that runs' }) : null,
      inUse ? el('span', { class: 'tagb use', text: 'In use' }) : installed ? el('span', { class: 'tagb inst', text: 'Downloaded' }) : null),
    el('div', { class: 'm-facts' },
      el('span', { class: `fit ${m.fit}`, text: FIT_INFO[m.fit].label }),
      el('span', { text: `${formatGB(m.sizeGB)} download` }),
      el('span', { text: `${formatContext(m.ctx)} context`, title: `Needs about ${formatGB(m.needGB)} of memory at this context size` }, m.ctxDetail ? el('span', { class: 'ctx-detail', text: ` (${m.ctxDetail})` }) : null),
      el('span', { text: `Agent: ${m.agent}` })),
    el('div', { class: 'm-note', text: m.note }),
    el('div', { class: 'm-act' }));
  renderModelAction(row, m, installed, inUse, isRec || isStrong);
  return row;
}

function renderModelAction(row, m, installed, inUse, highlight) {
  const act = row.querySelector('.m-act');
  if (m.yarnBuild && !m.id) {
    const st = m.hf.status;
    act.replaceChildren(
      st === 'error'
        ? el('button', { class: 'ghost', title: m.hf.error, onclick: () => { state.hf.delete(m.yarn.repo); renderModels(); } }, iconEl('refresh'), 'Retry')
        : el('button', { class: 'ghost', disabled: true, title: st === 'missing' ? `No 4-bit GGUF found in ${m.yarn.repo}` : '' }, st === 'loading' ? 'Checking Hugging Face…' : 'Not available'),
      ...(st === 'error' ? [el('div', { class: 'ptext', text: "Couldn't reach Hugging Face" })] : []));
    return;
  }
  const pull = state.pulls.get(m.id);
  if (pull) {
    const pct = pull.total ? Math.round((pull.completed / pull.total) * 100) : 0;
    act.replaceChildren(
      el('div', { class: 'progress' }, el('i', { style: `width:${pct}%` })),
      el('div', { class: 'ptext', text: pullText(pull) }),
      el('button', { class: 'ghost', onclick: () => api.ollamaPullCancel(m.id) }, 'Cancel'));
  } else if (inUse) {
    act.replaceChildren(el('button', { class: 'ghost', disabled: true }, iconEl('check'), 'In use'),
      el('button', { class: 'icon-btn', title: `Remove ${m.id} from ${localName()}`, onclick: () => removeModel(m.id) }, iconEl('trash')));
  } else if (installed) {
    act.replaceChildren(el('button', { class: 'primary', onclick: () => useModel(m) }, m.ctxDetail ? `Use at ${formatContext(m.ctx)}` : 'Use'),
      el('button', { class: 'icon-btn', title: `Remove ${m.id} from ${localName()}`, onclick: () => removeModel(m.id) }, iconEl('trash')));
  } else {
    act.replaceChildren(el('button', {
      class: highlight ? 'primary' : 'ghost',
      disabled: !state.tags?.running,
      title: state.tags?.running ? `Download ${m.id} with Ollama` : 'Start Ollama first',
      onclick: () => downloadModel(m)
    }, iconEl('download'), `Download ${formatGB(m.sizeGB)}`));
  }
}

function pullText(p) {
  if (p.status === 'downloading' || (p.total && /^pulling [0-9a-f]/.test(p.status))) {
    return `${formatGB((p.completed || 0) / 1e9)} of ${formatGB((p.total || 0) / 1e9)}`;
  }
  return (p.status || 'Starting').replace(/^\w/, (c) => c.toUpperCase());
}

api.onPullProgress((p) => {
  const cur = state.pulls.get(p.model);
  if (!cur) return;
  Object.assign(cur, p);
  const row = $(`#m-list .m-row[data-model="${CSS.escape(p.model)}"]`);
  if (!row) return;
  const pct = cur.total ? Math.round((cur.completed / cur.total) * 100) : 0;
  const bar = row.querySelector('.progress i');
  if (bar) {
    bar.style.width = `${pct}%`;
    row.querySelector('.ptext').textContent = pullText(cur);
  }
});

async function downloadModel(m) {
  if (state.pulls.has(m.id)) return;
  // A model that needs a newer Ollama would download and then fail to load ("unknown model
  // architecture"): say so first.
  // A source build reports 0.0.0: unknown, not old.
  if (m.minOllama && state.tags?.version && state.tags.version !== '0.0.0' && CacheKeep.versionAtLeast(state.tags.version, m.minOllama) === false) {
    toast({
      key: `pull-${m.id}`, icon: 'alert', timeout: 30000,
      text: `${m.name} needs Ollama ${m.minOllama} or newer; this PC has ${state.tags.version}. Update Ollama, then download it.`,
      actions: [{ label: 'Get Ollama', primary: true, onClick: () => api.openExternal('https://ollama.com/download') }]
    });
    return;
  }
  state.pulls.set(m.id, { status: 'starting', completed: 0, total: 0 });
  if (!$('#models-modal').classList.contains('hidden')) renderModels();
  flash(`Downloading ${m.id}…`);
  const res = await api.ollamaPull(m.id);
  state.pulls.delete(m.id);
  state.tags = await api.ollamaTags();
  if (res.ok) {
    const entry = state.specs ? recommendModels(state.specs, discoveredNow()).models.find((x) => x.id === m.id) : null;
    const target = m.ctx ? m : entry || m;
    toast({
      key: `pull-${m.id}`,
      icon: 'check',
      text: [el('b', { text: m.name || m.id }), ' is downloaded.'],
      actions: state.settings.model === m.id && state.settings.provider === 'ollama' ? [] : [{ label: 'Use it', primary: true, onClick: () => useModel(target) }],
      timeout: 20000
    });
    checkConnection();
  } else if (!res.cancelled) {
    toast({ key: `pull-${m.id}`, icon: 'alert', text: `Downloading ${m.id} failed: ${res.error}` });
  }
  if (!$('#models-modal').classList.contains('hidden')) renderModels();
}

async function useModel(m) {
  const base = state.tags?.base || 'http://localhost:11434';
  const patch = { provider: 'ollama', baseUrl: `${base}/v1`, model: m.id, modelPicked: true, workOn: '', workPrev: null, ...(workingNode() ? fullWindow() : {}) }; // this PC does the work from now on
  if (m.ctx) patch.contextLength = m.ctx;
  state.settings = await api.setSettings(patch);
  applySettingsToUi();
  checkConnection();
  if (!$('#models-modal').classList.contains('hidden')) renderModels();
  flash(`Using ${m.id}${m.ctx ? ` · ${formatContext(m.ctx)} context` : ''}`);
}
