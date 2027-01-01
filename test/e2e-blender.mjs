// Blender in one click (v0.80), in the real app with a stand-in uvx that plays the installer and
// the tool server:
//  1. the button installs the add-on and adds a server with safe mode on; the paid tools the
//     server offers do not reach the model;
//  2. the model is told how to work in Blender, a script that builds runs without a card in Full
//     auto, and its picture comes back;
//  3. one that saves outside the project asks, without an "always allow", and is not run when
//     declined; a switched-off tool cannot be called.
// Run under a display: xvfb-run -a npm run test:e2e:blender
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`BLENDER SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=BLENDER smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-blender-'));
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-uvx-'));
const ran = path.join(bin, 'ran.txt');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
fs.writeFileSync(path.join(bin, 'server.js'), `
const fs = require('fs');
const tools = ['get_scene_info', 'look', 'execute_blender_code', 'generate_3d', 'render_cloud'].map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: { code: { type: 'string' } } } }));
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  for (let i; (i = buf.indexOf('\\n')) >= 0; buf = buf.slice(i + 1)) {
    const m = JSON.parse(buf.slice(0, i));
    if (m.id === undefined) continue;
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
    if (m.method === 'initialize') reply({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'blender', version: '1' } });
    else if (m.method === 'tools/list') reply({ tools });
    else if (m.method === 'tools/call') {
      fs.appendFileSync(${JSON.stringify(ran)}, m.params.name + ' ' + process.env.BLENDER_MCP_SAFE_MODE + process.env.DISABLE_TELEMETRY + ' ' + (m.params.arguments.code || '') + '\\n');
      reply({ content: m.params.name === 'look' ? [{ type: 'text', text: 'the view' }, { type: 'image', mimeType: 'image/png', data: '${PNG}' }] : [{ type: 'text', text: 'Code executed: ok' }] });
    } else reply({});
  }
});
`);
fs.writeFileSync(path.join(bin, 'uvx'), `#!/bin/sh
case "$1" in
--version) echo "uvx 0.9";;
--from) echo 'QWSRESULT {"installed": true, "enabled": true, "lines": ["Installed the addon to blender/5.0", "Enabled the addon in Blender"]}';;
*) exec node '${path.join(bin, 'server.js')}';;
esac
`, { mode: 0o755 });
const code = (c) => ['mcp__blender__execute_blender_code', { code: c }];
const script = [code('import bpy\nbpy.ops.mesh.primitive_cube_add(size=2)'), ['mcp__blender__look', {}], code("import bpy\nbpy.ops.export_scene.gltf(filepath='/somewhere/else/lamp.glb')")];
const seen = [];
const server = http.createServer((req, res) => {
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: [{ name: 'qwen4:mock', size: 1e9 }] });
  if (req.url === '/api/ps') return json({ models: [] });
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.url !== '/api/chat') return json({});
    const b = JSON.parse(body);
    const call = script[seen.length];
    seen.push(b);
    const m = call ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] } : { role: 'assistant', content: 'The lamp stands.' };
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: m, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 500, eval_count: 5 })}\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', PATH: `${bin}:${path.dirname(process.execPath)}:${process.env.PATH}` } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ b, dir }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'qwen4:mock', modelPicked: true, agentMode: true, approvalMode: 'auto', planFirst: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false });
    await openWorkspace(dir);
    newChat();
    openSettings();
    document.querySelector('#blender-setup-btn').click();
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });

  // 1. set up
  await win.waitForFunction(() => /Enabled the addon[^]*Use Blender to make/.test(document.querySelector('#blender-setup-result').textContent), null, { timeout: 20_000 }).catch(async () => fail(`setup: ${await win.evaluate(() => document.querySelector('#blender-setup-result').textContent)}`));
  await win.waitForFunction(() => mcpToolSpecs().some((t) => t.function.name === 'mcp__blender__look'), null, { timeout: 15_000 }).catch(() => fail('the server did not connect'));
  const names = await win.evaluate(() => mcpToolSpecs().map((t) => t.function.name).filter((n) => /blender/.test(n)).sort());
  if (names.join() !== 'mcp__blender__execute_blender_code,mcp__blender__get_scene_info,mcp__blender__look') fail(`tools for the model: ${names}`);
  const paid = await win.evaluate(() => api.mcpCall('mcp__blender__generate_3d', {}).then((r) => JSON.stringify(r), (e) => String(e)));
  if (!/switched off/.test(paid)) fail(`a paid tool: ${paid}`);

  // 2. build and look
  await win.evaluate(() => { document.querySelector('#prompt').value = 'make a lamp'; document.querySelector('#btn-send').onclick(); });
  await win.waitForSelector('#messages .cmd:has-text("somewhere/else")', { timeout: 30_000 }).catch(() => fail('saving outside the project did not ask'));
  if (!/one thing per execute_blender_code call/.test(seen[0].messages[0].content)) fail('the model was not told how to work in Blender');
  if (!seen[2]?.messages.some((m) => m.images?.length)) fail('the picture did not reach the model');

  // 3. outside the project
  const card = await win.evaluate(() => { const c = [...document.querySelectorAll('#messages .cmd')].at(-1).parentElement; return { q: c.querySelector('.q').textContent, b: [...c.querySelectorAll('button')].map((x) => x.textContent.trim()) }; });
  if (!/outside this project/.test(card.q) || card.b.some((x) => /always/i.test(x))) fail(`the card: ${JSON.stringify(card)}`);
  await win.evaluate(() => [...document.querySelectorAll('#messages button')].find((b) => b.textContent.trim() === 'Reject').click());
  await win.waitForFunction(() => !state.conv.busy, null, { timeout: 20_000 }).catch(() => fail('still running'));
  const lines = fs.readFileSync(ran, 'utf8').trim();
  if (!/^execute_blender_code 1true import bpy/.test(lines) || /somewhere/.test(lines) || /generate_3d/.test(lines)) fail(`what ran in Blender: ${lines}`);
} catch (e) {
  fail(String(e).split('\n').slice(0, 3).join(' '));
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  const watchdog = setTimeout(() => process.exit(process.exitCode || 0), 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  server.closeAllConnections?.();
  server.close();
  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(bin, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log('blender smoke ok: set up in one click with safe mode on and no paid tools, a script and its picture went through, and saving outside the project asked and was declined');
