// MCP (Model Context Protocol) client. Connects to the servers configured in Settings, lists
// their tools, and calls them for the agent. Servers run as the user, so their tools go through
// the same approval flow as the built-in ones.
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport, getDefaultEnvironment } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

// serverId -> { client, transport, status, tools, error }
const servers = new Map();
let onChange = () => {};

function setOnChange(fn) {
  onChange = fn;
}

function sanitizeId(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

function toolName(serverId, name) {
  return `mcp__${serverId}__${name}`;
}

function parseToolName(full) {
  const m = /^mcp__([a-z0-9_]+)__(.+)$/.exec(full);
  return m ? { serverId: m[1], tool: m[2] } : null;
}

function describe() {
  return [...servers.entries()].map(([id, s]) => ({
    id,
    status: s.status,
    error: s.error || null,
    tools: (s.tools || []).map((t) => ({ name: toolName(id, t.name), rawName: t.name, readOnly: !!t.annotations?.readOnlyHint, description: t.description || '', parameters: t.inputSchema || { type: 'object', properties: {} } }))
  }));
}

// Where programs are found now: one installed while the app runs (uv, Node) is not in the path
// the app was started with. Set by main.js.
let pathNow = () => '';
const setPath = (f) => { pathNow = f; };
function programPath() {
  const p = pathNow();
  return p ? { PATH: p } : {};
}

function makeTransport(cfg) {
  if (cfg.type === 'http' || cfg.url) {
    return new StreamableHTTPClientTransport(new URL(cfg.url));
  }
  if (!cfg.command) throw new Error('A stdio server needs a command.');
  return new StdioClientTransport({
    command: cfg.command,
    args: Array.isArray(cfg.args) ? cfg.args : [],
    // The server's own env plus a few overrides; never the full parent environment.
    env: { ...getDefaultEnvironment(), ...programPath(), ...(cfg.env || {}) },
    cwd: cfg.cwd || undefined,
    stderr: 'ignore'
  });
}

async function connectOne(cfg) {
  const id = sanitizeId(cfg.id || cfg.name);
  if (!id) throw new Error('Each MCP server needs a name.');
  await disconnectOne(id);
  const entry = { status: 'connecting', tools: [], error: null, cfg };
  servers.set(id, entry);
  onChange();
  try {
    const client = new Client({ name: 'qwen-workspace', version: '1.0.0' }, { capabilities: {} });
    const transport = makeTransport(cfg);
    await client.connect(transport, { timeout: 20_000 });
    const { tools } = await client.listTools();
    // A server set up with a list of tools shows the model only those (blendersetup.js).
    const listed = (tools || []).filter((t) => !Array.isArray(cfg.tools) || cfg.tools.includes(t.name));
    Object.assign(entry, { client, transport, status: 'ready', tools: listed });
    client.onclose = () => {
      if (servers.get(id) === entry && entry.status === 'ready') {
        entry.status = 'disconnected';
        entry.error = 'The server stopped.';
        onChange();
      }
    };
  } catch (err) {
    entry.status = 'error';
    entry.error = cleanMcpError(err);
  }
  onChange();
  return describe().find((s) => s.id === id);
}

async function disconnectOne(id) {
  const entry = servers.get(sanitizeId(id));
  if (!entry) return;
  try {
    await entry.client?.close();
  } catch {
    /* already gone */
  }
  servers.delete(sanitizeId(id));
  onChange();
}

// Connects every configured server, replacing whatever is currently connected.
async function connectAll(configs) {
  const wanted = new Set((configs || []).filter((c) => c.enabled !== false).map((c) => sanitizeId(c.id || c.name)));
  for (const id of [...servers.keys()]) if (!wanted.has(id)) await disconnectOne(id);
  await Promise.all((configs || []).filter((c) => c.enabled !== false).map((c) => connectOne(c).catch(() => {})));
  return describe();
}

async function callTool(fullName, args, { timeout = 120_000 } = {}) {
  const parsed = parseToolName(fullName);
  if (!parsed) throw new Error(`Not an MCP tool: ${fullName}`);
  const entry = servers.get(parsed.serverId);
  if (!entry || entry.status !== 'ready') throw new Error(`MCP server "${parsed.serverId}" is not connected.`);
  if (Array.isArray(entry.cfg?.tools) && !entry.cfg.tools.includes(parsed.tool)) throw new Error(`The tool "${parsed.tool}" is switched off.`);
  const res = await entry.client.callTool({ name: parsed.tool, arguments: args || {} }, undefined, { timeout });
  return { ...flattenContent(res.content), isError: !!res.isError };
}

// MCP results are content blocks. Text becomes the tool result; images (an ImageContent block,
// or an embedded resource whose blob is an image) are kept as { mime, data } so a vision model
// can see them — servers like gimp-mcp verify every edit with a snapshot, and used to get back
// only the words "[image: image/png]". At most MAX_IMAGES, each under MAX_IMAGE_B64.
const MAX_IMAGES = 4;
const MAX_IMAGE_B64 = 8 * 1024 * 1024;
function flattenContent(content) {
  const images = [];
  const take = (mime, data) => {
    if (!/^image\/(png|jpe?g|webp|gif)$/i.test(String(mime || '')) || typeof data !== 'string' || !data) return '[image: unsupported format]';
    if (data.length > MAX_IMAGE_B64) return `[image: ${mime}, too large to pass on]`;
    if (images.length >= MAX_IMAGES) return `[image: ${mime}, more than ${MAX_IMAGES} in one result]`;
    images.push({ mime: String(mime).toLowerCase(), data });
    return `[image ${images.length}: ${mime}]`;
  };
  const text = (content || [])
    .map((c) => {
      if (c?.type === 'text') return c.text;
      if (c?.type === 'image') return take(c.mimeType || 'image/png', c.data);
      if (c?.type === 'resource') {
        if (c.resource?.blob && /^image\//i.test(c.resource.mimeType || '')) return take(c.resource.mimeType, c.resource.blob);
        return c.resource?.text || `[resource: ${c.resource?.uri || ''}]`;
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
  return { text: text || (images.length ? '(an image)' : '(no output)'), images };
}

function cleanMcpError(err) {
  const msg = String(err?.message || err);
  if (/ENOENT/.test(msg)) return 'Command not found. Is it installed and on your PATH? (On Windows, Node-based servers need Node.js installed.)';
  if (/timed out|timeout/i.test(msg)) return 'The server did not respond in time.';
  return msg.slice(0, 400);
}

module.exports = { setPath, connectAll, connectOne, disconnectOne, callTool, describe, setOnChange, parseToolName, toolName, sanitizeId, flattenContent, MAX_IMAGES };
