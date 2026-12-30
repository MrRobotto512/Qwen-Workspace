// Adding a computer by name (v0.70), in the real app with a scripted `tailscale` tool and Ollama:
//  1. Settings lists the computers Tailscale knows (no phone), and Add connects one by address;
//  2. typing its name works the same; a computer already in the list is not added twice;
//  3. a computer that refuses the connection gets the command to run there, and can be added
//     anyway; its Test button shows the same help;
//  4. an offline computer and an unknown name are explained; this PC's own name is recognised;
//  5. without Tailscale the form still takes a URL;
//  6. a login page on another port is not taken for a model server and is sent no key, a node
//     added by its DNS name is not added again, and Save waits for a computer being looked up.
// Run under a display: xvfb-run -a npm run test:e2e:tailnet
import { _electron as electron } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`TAILNET SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=TAILNET smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-tailnet-'));
const hosts = [];
const server = http.createServer((req, res) => {
  hosts.push(req.headers.host);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(req.url === '/api/version' ? '{"version":"0.40.26"}' : '{"models":[{"name":"qwen3:14b","size":9000000000},{"name":"qwen3:8b","size":5000000000}]}');
});
await new Promise((r) => server.listen(0, '127.0.0.3', r)); // "Alien": only this loopback address answers
const port = server.address().port;
const pageAuth = [];
const page = http.createServer((req, res) => { pageAuth.push(req.headers.authorization); res.writeHead(401); res.end('log in'); });
await new Promise((r) => page.listen(0, '127.0.0.4', r)); // some other program on "Robot"
const peer = (n, ip, more = {}) => ({ HostName: n, DNSName: `${n.toLowerCase()}.tail1.ts.net.`, OS: 'windows', TailscaleIPs: [ip], Online: true, ...more });
const status = { BackendState: 'Running', Self: peer('Shop', '100.64.0.1'), Peer: {
  a: peer('Alien', '127.0.0.3'), b: peer('Robot', '127.0.0.4'), c: peer('Attic', '127.0.0.5', { Online: false }), d: peer('Phone', '127.0.0.6', { OS: 'iOS' })
} };
const tool = path.join(dir, 'tailscale');
fs.writeFileSync(tool, `#!/bin/sh\n[ "$1 $2" = "status --json" ] || exit 2\ncat <<'JSON'\n${JSON.stringify(status)}\nJSON\n`, { mode: 0o755 });

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', QWS_TAILSCALE: tool, QWS_NODE_PORTS: `${port},${page.address().port}`, STRATA_API_KEY: 'secret-key' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
let saved = null;
const text = (sel) => win.evaluate((s) => document.querySelector(s)?.textContent || '', sel);
const until = (fn, arg, what) => win.waitForFunction(fn, arg, { timeout: 15_000 }).catch(() => fail(what));
const rows = () => win.evaluate(() => [...document.querySelectorAll('.tailnet-row')].map((r) => r.querySelector('.mcp-name').textContent));
const press = (box, label) => win.evaluate(([b, l]) => [...document.querySelectorAll(`${b} button`)].find((x) => x.textContent === l).click(), [box, label]);
const add = (name) => win.evaluate((n) => { document.querySelector('#node-new-url').value = n; document.querySelector('#node-add-btn').onclick(); }, name);
const nodes = () => win.evaluate(() => settingsNodes.filter((n) => n.id !== 'this-pc').map((n) => [n.name, n.baseUrl]));
const open = () => win.evaluate(async () => { state.settings = await api.setSettings({ ollamaNodes: [] }); openSettings(); });
const listed = () => until(() => document.querySelectorAll('.tailnet-row').length === 3, null, 'the computers were not listed');

try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  saved = await win.evaluate(() => api.getSettings());
  await open();
  await listed();
  if ((await rows()).join() !== 'Alien,Robot,Attic') fail(`listed: ${await rows()}`);

  // 1. one click
  await win.evaluate(() => [...document.querySelectorAll('.tailnet-row')].find((r) => r.textContent.includes('Alien')).querySelector('button').click());
  await until(() => settingsNodes.length === 2, null, 'Add did not add Alien');
  if (JSON.stringify(await nodes()) !== JSON.stringify([['Alien', `http://127.0.0.3:${port}`]])) fail(`nodes: ${JSON.stringify(await nodes())}`);
  if (!/Added: 2 models there/.test(await text('#node-add-result'))) fail(`result: ${await text('#node-add-result')}`);
  if ((await rows()).includes('Alien')) fail('an added computer is still offered');
  if (hosts.some((h) => h !== `127.0.0.3:${port}`)) fail(`requests should go to the address: ${hosts}`);

  // 2. by name, once
  await add('ALIEN');
  await until(() => /already in the list/.test(document.querySelector('#node-add-result').textContent), null, 'the same computer was not recognised');
  await open();
  await listed();
  await add('alien.tail1.ts.net');
  await until(() => settingsNodes.length === 2, null, 'typing the name did not add it');
  if ((await nodes())[0]?.[0] !== 'Alien') fail(`the name shown: ${JSON.stringify(await nodes())}`);

  // 3. refused
  await add('robot');
  await until(() => /tailscale serve --bg --tcp/.test(document.querySelector('#node-help').textContent), null, 'no command for the computer that refused');
  if (!/Robot can be reached, but nothing there accepts/.test(await text('#node-help'))) fail(`help: ${await text('#node-help')}`);
  if ((await nodes()).length !== 1) fail('a computer without a model server was added on its own');
  if (process.env.SHOT) {
    await win.evaluate(() => { [...document.querySelectorAll('.modal *, #settings *')].find((e) => e.children.length === 0 && e.textContent.trim() === 'Ollama nodes' && e.closest('button, a, .nav, [data-tab]'))?.click(); });
    await win.waitForTimeout(300);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(process.env.SHOT, Buffer.from(png, 'base64'));
  }
  await press('#node-help', 'Add it anyway');
  await until(() => settingsNodes.some((n) => n.name === 'Robot'), null, 'Add it anyway did nothing');
  if (await win.evaluate(() => !document.querySelector('#node-help').classList.contains('hidden'))) fail('the help stayed after adding');
  await win.evaluate(() => [...[...document.querySelectorAll('#nodes-list .mcp-item')].find((r) => r.textContent.includes('Robot')).querySelectorAll('button')].find((b) => b.textContent === 'Test').click());
  await until(() => /tailscale serve --bg --tcp/.test(document.querySelector('#node-help').textContent), null, 'Test gave no help');

  // 4. offline, unknown, this PC
  await add('attic');
  await until(() => /tailscale serve|offline in Tailscale/.test(document.querySelector('#node-help').textContent) && /Attic/.test(document.querySelector('#node-help').textContent), null, 'nothing said about Attic');
  await add('nosuchpc.invalid');
  await until(() => /nosuchpc\.invalid/.test(document.querySelector('#node-help').textContent), null, 'nothing said about an unknown name');
  await add('shop');
  await until(() => /That is this PC/.test(document.querySelector('#node-add-result').textContent), null, 'this PC was not recognised');
  await add('what is/this');
  if (!/not a computer name/.test(await text('#node-add-result'))) fail('nonsense was accepted');

  // 6. a login page, a DNS-named node, Save during a search
  if (!pageAuth.length || pageAuth.some((a) => a)) fail(`the login page got: ${pageAuth}`);
  await open();
  await listed();
  await add(`http://alien.tail1.ts.net:${port}`);
  await add('alien');
  await until(() => /already in the list/.test(document.querySelector('#node-add-result').textContent), null, 'a node added by its DNS name was added again');
  if ((await nodes()).length !== 1) fail(`nodes: ${JSON.stringify(await nodes())}`);
  await open();
  await listed();
  await add('alien');
  await win.evaluate(() => document.querySelector('#s-save').onclick());
  if (!(await win.evaluate(() => api.getSettings().then((s) => (s.ollamaNodes || []).some((n) => n.name === 'Alien'))))) fail('Save during the search lost the computer');

  // 5. no Tailscale
  fs.rmSync(tool);
  await open();
  await until(() => /With Tailscale on this PC/.test(document.querySelector('#tailnet-list').textContent), null, 'no hint without Tailscale');
  await add(`http://127.0.0.3:${port}`);
  if ((await nodes())[0]?.[1] !== `http://127.0.0.3:${port}`) fail('a full URL was not taken');
} catch (e) {
  fail(String(e).split('\n').slice(0, 2).join(' '));
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  if (saved) await win.evaluate(async (s) => { state.settings = await api.setSettings(s); }, saved).catch(() => {});
  const watchdog = setTimeout(() => process.exit(process.exitCode || 0), 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  server.close();
  page.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log('tailnet smoke ok: computers listed and added by name, connected by address, a refusing one got the command to run there, offline, unknown and own names were explained, and a URL still works without Tailscale');
