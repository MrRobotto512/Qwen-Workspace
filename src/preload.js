const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch, opts) => ipcRenderer.invoke('settings:set', patch, opts),

  pickWorkspace: () => ipcRenderer.invoke('workspace:pick'),
  setWorkspace: (dir) => ipcRenderer.invoke('workspace:set', dir),

  list: (rel) => ipcRenderer.invoke('fs:list', rel),
  listRecursive: (rel, limit, maxDepth) => ipcRenderer.invoke('fs:listRecursive', rel, limit, maxDepth),
  read: (rel) => ipcRenderer.invoke('fs:read', rel),
  exists: (rel) => ipcRenderer.invoke('fs:exists', rel),
  write: (rel, content) => ipcRenderer.invoke('fs:write', rel, content),
  mkdir: (rel) => ipcRenderer.invoke('fs:mkdir', rel),
  remove: (rel, opts) => ipcRenderer.invoke('fs:delete', rel, opts),
  search: (query, opts) => ipcRenderer.invoke('fs:search', query, opts),
  reveal: (rel) => ipcRenderer.invoke('shell:reveal', rel),

  runCommand: (command, timeoutMs, owner, opts) => ipcRenderer.invoke('cmd:run', command, timeoutMs, owner, opts),
  logWrite: (where, text) => ipcRenderer.send('log:write', where, text),
  logOpen: () => ipcRenderer.invoke('log:open'),
  logShare: () => ipcRenderer.invoke('log:share'),
  monitorGpuJobs: (pcis, loaded) => ipcRenderer.invoke('monitor:gpuJobs', pcis, loaded),
  monitorHardware: (withCards) => ipcRenderer.invoke('monitor:hardware', withCards),
  syntaxCheck: (rel, before) => ipcRenderer.invoke('syntax:check', rel, before),
  saveOutput: (label, text) => ipcRenderer.invoke('output:save', label, text),
  restoreSecrets: (text) => ipcRenderer.invoke('secrets:restore', text),
  backgroundList: () => ipcRenderer.invoke('cmd:background'),
  installsHave: (target) => ipcRenderer.invoke('installs:have', target),
  installsPrepare: (target) => ipcRenderer.invoke('installs:prepare', target),
  installsOpen: (file) => ipcRenderer.invoke('installs:open', file),
  installsDrop: (file) => ipcRenderer.invoke('installs:drop', file),
  installsStop: () => ipcRenderer.invoke('installs:stop'),
  stopBackgroundOf: (owner) => ipcRenderer.invoke('cmd:stopBackgroundOf', owner),
  stopBackground: (id) => ipcRenderer.invoke('cmd:stopBackground', id),
  onCommandDone: (fn) => ipcRenderer.on('cmd:done', (_e, job) => fn(job)),
  onBackground: (fn) => {
    const h = (_e, list) => fn(list);
    ipcRenderer.on('cmd:background', h);
    return () => ipcRenderer.removeListener('cmd:background', h);
  },
  guiTest: (opts) => ipcRenderer.invoke('gui:test', opts),
  guiTestPage: (opts) => ipcRenderer.invoke('gui:testPage', opts),
  guiSelfTest: (opts) => ipcRenderer.invoke('gui:selfTest', opts),
  readImage: (rel) => ipcRenderer.invoke('fs:readImage', rel),
  onCommandOutput: (cb) => {
    const fn = (_e, text) => cb(text);
    ipcRenderer.on('cmd:output', fn);
    return () => ipcRenderer.removeListener('cmd:output', fn);
  },

  appInfo: () => ipcRenderer.invoke('app:info'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateProgress: (cb) => {
    const fn = (_e, p) => cb(p);
    ipcRenderer.on('update:progress', fn);
    return () => ipcRenderer.removeListener('update:progress', fn);
  },
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),

  systemSpecs: (force) => ipcRenderer.invoke('system:specs', force),
  nodesCheck: (nodes) => ipcRenderer.invoke('nodes:check', nodes),
  ollamaFitInfo: (baseUrl, model) => ipcRenderer.invoke('ollama:fitinfo', baseUrl, model),
  ollamaPs: (baseUrl) => ipcRenderer.invoke('ollama:ps', baseUrl),
  ollamaKeepAlive: (baseUrl, model, keepAlive, numCtx, helper) => ipcRenderer.invoke('ollama:keepAlive', baseUrl, model, keepAlive, numCtx, helper),
  modelProbe: (baseUrl, model, opts) => ipcRenderer.invoke('model:probe', baseUrl, model, opts),
  tailnetList: () => ipcRenderer.invoke('tailnet:list'),
  nodesFind: (host, port) => ipcRenderer.invoke('nodes:find', host, port),
  nodesDiagnose: (baseUrl) => ipcRenderer.invoke('nodes:diagnose', baseUrl),
  ollamaTags: () => ipcRenderer.invoke('ollama:tags'),
  ollamaMeasure: (baseUrl, model, opts) => ipcRenderer.invoke('ollama:measure', baseUrl, model, opts),
  onSpeedTuneOff: (cb) => ipcRenderer.on('speedtune:off', (_e, info) => cb(info)),
  ollamaMeasureStop: () => ipcRenderer.invoke('ollama:measureStop'),
  ollamaRemove: (model, baseUrl) => ipcRenderer.invoke('ollama:remove', model, baseUrl),
  ollamaLibrary: (tag, opts) => ipcRenderer.invoke('ollama:library', tag, opts),
  ollamaPull: (model) => ipcRenderer.invoke('ollama:pull', model),
  ollamaPullCancel: (model) => ipcRenderer.invoke('ollama:pull-cancel', model),
  ollamaShow: (model) => ipcRenderer.invoke('ollama:show', model),
  hfResolve: (repo, opts) => ipcRenderer.invoke('hf:resolve', repo, opts),
  onPullProgress: (cb) => {
    const fn = (_e, p) => cb(p);
    ipcRenderer.on('ollama:pull-progress', fn);
    return () => ipcRenderer.removeListener('ollama:pull-progress', fn);
  },

  mcpList: () => ipcRenderer.invoke('mcp:list'),
  checkApi: (names, language) => ipcRenderer.invoke('api:check', names, language),
  blenderSetup: () => ipcRenderer.invoke('blender:setup'),
  gimpSetup: () => ipcRenderer.invoke('gimp:setup'),
  benchPrepare: (runId, taskId) => ipcRenderer.invoke('bench:prepare', runId, taskId),
  benchSave: (run) => ipcRenderer.invoke('bench:save', run),
  benchLast: () => ipcRenderer.invoke('bench:last'),
  benchHas: (tool) => ipcRenderer.invoke('bench:has', tool),
  craftSetup: () => ipcRenderer.invoke('craft:setup'),
  browserSetup: (opts) => ipcRenderer.invoke('browser:setup', opts),
  mcpReconnect: () => ipcRenderer.invoke('mcp:reconnect'),
  mcpConnectOne: (cfg) => ipcRenderer.invoke('mcp:connectOne', cfg),
  mcpDisconnect: (id) => ipcRenderer.invoke('mcp:disconnect', id),
  mcpCall: (name, args, timeout) => ipcRenderer.invoke('mcp:call', name, args, timeout),
  onMcpChanged: (cb) => {
    const fn = (_e, list) => cb(list);
    ipcRenderer.on('mcp:changed', fn);
    return () => ipcRenderer.removeListener('mcp:changed', fn);
  },

  semStatus: () => ipcRenderer.invoke('sem:status'),
  semIndex: () => ipcRenderer.invoke('sem:index'),
  semSearch: (query, k) => ipcRenderer.invoke('sem:search', query, k),
  onSemProgress: (cb) => {
    const fn = (_e, p) => cb(p);
    ipcRenderer.on('sem:progress', fn);
    return () => ipcRenderer.removeListener('sem:progress', fn);
  },

  webSearch: (query) => ipcRenderer.invoke('web:search', query),
  webFetch: (url) => ipcRenderer.invoke('web:fetch', url),

  templatesList: () => ipcRenderer.invoke('templates:list'),
  templatesInstall: (id) => ipcRenderer.invoke('templates:install', id),

  skillsList: () => ipcRenderer.invoke('skills:list'),
  skillsRead: (id, file) => ipcRenderer.invoke('skills:read', id, file),
  skillsInstall: (url, opts) => ipcRenderer.invoke('skills:install', url, opts),
  skillsCreate: (draft) => ipcRenderer.invoke('skills:create', draft),
  skillsUsed: (id) => ipcRenderer.invoke('skills:used', id),
  skillsCurate: (opts) => ipcRenderer.invoke('skills:curate', opts),
  skillsArchived: () => ipcRenderer.invoke('skills:archived'),
  skillsArchive: (name) => ipcRenderer.invoke('skills:archive', name),
  skillsRestore: (name) => ipcRenderer.invoke('skills:restore', name),

  programRun: (runId, code, names, timeoutMs) => ipcRenderer.invoke('program:run', runId, code, names, timeoutMs),
  programAnswer: (callId, result, failed) => ipcRenderer.invoke('program:answer', callId, result, failed),
  onProgramCall: (cb) => {
    const fn = (_e, p) => cb(p);
    ipcRenderer.on('program:call', fn);
    return () => ipcRenderer.removeListener('program:call', fn);
  },

  gitCommit: (message) => ipcRenderer.invoke('git:commit', message),
  gitInit: () => ipcRenderer.invoke('git:init'),
  gitClone: (url) => ipcRenderer.invoke('git:clone', url),
  gitEnsure: () => ipcRenderer.invoke('git:ensure'),
  gitInstall: () => ipcRenderer.invoke('git:install'),
  onGitInstallProgress: (cb) => {
    const fn = (_e, p) => cb(p);
    ipcRenderer.on('git:install-progress', fn);
    return () => ipcRenderer.removeListener('git:install-progress', fn);
  },

  peersList: () => ipcRenderer.invoke('peers:list'),
  peersSay: (id, msg) => ipcRenderer.invoke('peers:say', id, msg),
  peersFind: () => ipcRenderer.invoke('peers:find'),
  peersPair: (o) => ipcRenderer.invoke('peers:pair', o),
  peersPairState: () => ipcRenderer.invoke('peers:pairState'),
  peersPairStop: () => ipcRenderer.invoke('peers:pairStop'),
  peersConfirm: () => ipcRenderer.invoke('peers:confirm'),
  peersForget: (id) => ipcRenderer.invoke('peers:forget', id),
  onPeers: (fn) => ipcRenderer.on('peers:changed', (_e, list) => fn(list)),
  stamps: (list) => ipcRenderer.invoke('fs:stamps', list),
  monitorShare: () => ipcRenderer.invoke('monitor:share'),
  projectCreate: (name) => ipcRenderer.invoke('project:create', name),
  onMonitorShareChanged: (fn) => ipcRenderer.on('monitor:shareChanged', () => fn()),
  monitorShareMay: (id, what, on) => ipcRenderer.invoke('monitor:shareMay', id, what, on),
  monitorShareForget: (id) => ipcRenderer.invoke('monitor:shareForget', id),
  remoteAnswer: (id, result) => ipcRenderer.invoke('remote:answer', id, result),
  onRemoteAsk: (cb) => {
    const fn = (_e, p) => cb(p);
    ipcRenderer.on('remote:ask', fn);
    return () => ipcRenderer.removeListener('remote:ask', fn);
  },

  convList: (workspace) => ipcRenderer.invoke('conv:list', workspace),
  convLoad: (id) => ipcRenderer.invoke('conv:load', id),
  convSearch: (query, opts) => ipcRenderer.invoke('conv:search', query, opts),
  convCondensed: (id) => ipcRenderer.invoke('conv:condensed', id),
  userMemoryGet: () => ipcRenderer.invoke('userMemory:get'),
  userMemorySet: (text) => ipcRenderer.invoke('userMemory:set', text),
  userMemoryAppend: (fact) => ipcRenderer.invoke('userMemory:append', fact),
  convSave: (conv) => ipcRenderer.invoke('conv:save', conv),
  picturesList: (id) => ipcRenderer.invoke('pictures:list', id),
  pictureAdd: (id, p) => ipcRenderer.invoke('pictures:add', id, p),
  pictureRead: (id, name) => ipcRenderer.invoke('pictures:read', id, name),
  picturesChanged: (since) => ipcRenderer.invoke('pictures:changed', since),
  convDelete: (id) => ipcRenderer.invoke('conv:delete', id),

  modelCatalog: (override) => ipcRenderer.invoke('model:catalog', override),
  listModels: (override) => ipcRenderer.invoke('model:list', override),
  chatStream: (id, payload) => ipcRenderer.invoke('chat:stream', id, payload),
  chatAbort: (id) => ipcRenderer.invoke('chat:abort', id),
  onChatEvent: (cb) => {
    const fn = (_e, ev) => cb(ev);
    ipcRenderer.on('chat:event', fn);
    return () => ipcRenderer.removeListener('chat:event', fn);
  }
});
