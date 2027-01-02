// Installing (v0.88), after a field report: devkitPro was not in winget, its own installer was run
// silently and installed nothing. In the real app, told it runs on Windows, with a stand-in
// `winget` and `docker`:
//  1. a package winget does not have: Qwen is told of the Docker image that is here;
//  2. an install for this user only comes first, one for the whole PC after it;
//  3. an installer of its own is never opened without a yes, in Full auto neither.
// Run under a display: xvfb-run -a npm run test:e2e:install
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`INSTALL SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=INSTALL smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-in-'));
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-inbin-'));
const log = path.join(bin, 'log.txt');
fs.writeFileSync(path.join(bin, 'winget'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *devkit*) echo "No package found matching input criteria."; exit 20;;
  *Blender*--scope*) echo "No applicable installer found; see logs for more details."; exit 16;;
esac
echo "Successfully installed"
`, { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\necho "devkitpro/devkita64:latest"\n', { mode: 0o755 });
// The PC's list of programs grows when the installer is "clicked through".
const list = path.join(bin, 'programs.txt');
fs.writeFileSync(list, 'HKEY_X\\a\n    DisplayName    REG_SZ    Old\n');
fs.writeFileSync(path.join(bin, 'reg'), `#!/bin/sh\ncat "${list}"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'powershell'), `#!/bin/sh\necho "opened $QWS_INSTALLER" >> "${log}"\nprintf 'HKEY_X\\\\b\\n    DisplayName    REG_SZ    Tool\\n    DisplayVersion    REG_SZ    2.0\\n' >> "${list}"\necho "CODE 0"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(ws, 'tool-setup.exe'), 'MZ');
const SCRIPTS = {
  'get devkitPro': [['install_app', { name: 'devkitPro' }], ['install_app', { name: 'devkitPro', installer: 'https://x.example/devkitProUpdater.exe' }]],
  'get Blender': [['install_app', { id: 'BlenderFoundation.Blender' }]],
  'get a tool': [['install_app', { name: 'Tool', installer: 'tool-setup.exe' }]],
  'get a tool again': [['install_app', { name: 'Tool', installer: 'tool-setup.exe' }]]
};
let results = [];
const server = http.createServer((req, res) => {
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: [{ name: 'mock:7b', size: 1e9 }] });
  if (req.url === '/api/ps') return json({ models: [] });
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.url !== '/api/chat') return json({});
    const b = JSON.parse(body);
    const last = b.messages.at(-1);
    if (last.role === 'tool') results.push(last.content);
    const script = SCRIPTS[Object.keys(SCRIPTS).filter((k) => current === k)[0]];
    const call = script[results.length];
    const m = call ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] } : { role: 'assistant', content: `Finished: ${current}.` };
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: m, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: Math.ceil(body.length / 3.5), eval_count: 5 })}\n`);
  });
});
let current = '';
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', QWS_TEST_PLATFORM: 'win32', PATH: `${bin}:${process.env.PATH}` } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const ask = async (text) => {
  current = text;
  results = [];
  await win.evaluate((t) => { newChat(); document.querySelector('#prompt').value = t; document.querySelector('#btn-send').onclick(); }, text);
};
// Waits for the end of the task or a card; the card's text and buttons when there is one.
const outcome = async () => {
  await win.waitForFunction((t) => [...document.querySelectorAll('.msg.assistant .md')].some((e) => e.textContent.includes(`Finished: ${t}.`)) || document.querySelector('#messages .q + .cmd, #messages .q + .cmd-details'), current, { timeout: 30_000 });
  return win.evaluate(() => { const d = document.querySelector('#messages .q + .cmd, #messages .q + .cmd-details'); return d ? { text: d.parentElement.querySelector('.q').textContent, buttons: [...d.parentElement.querySelectorAll('button')].map((b) => b.textContent.trim()) } : null; });
};
const click = (label) => win.evaluate((l) => [...document.querySelectorAll('#messages button')].find((b) => b.textContent.trim().startsWith(l)).click(), label);
const finished = () => win.waitForFunction((t) => !state.conv?.busy && [...document.querySelectorAll('.msg.assistant .md')].some((e) => e.textContent.includes(`Finished: ${t}.`)), current, { timeout: 30_000 });
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ b, dir }) => {
    state.appInfo = { ...(state.appInfo || {}), platform: 'win32' };
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'mock:7b', modelPicked: true, contextLength: 16384, agentMode: true, approvalMode: 'auto', planFirst: false, stopRule: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false });
    await openWorkspace(dir);
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });

  // winget itself may ask, as any command: that is not what is looked at here.
  await win.evaluate(async () => { state.settings = await api.setSettings({ allowedCommands: ['winget install'] }); });

  await ask('get devkitPro');
  if (await outcome()) { await click('Run'); }
  await finished();
  if (!/winget has no package "devkitPro"[^]*Docker runs on this PC and already has devkitpro\/devkita64:latest/.test(results[0] || '')) fail(`not in winget: ${results[0]}`);
  if (!/Nothing has to be installed[^]*again: true/.test(results[1] || '')) fail(`an installer although Docker has it: ${results[1]}`);

  await ask('get Blender');
  await outcome();
  await finished();
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter((l) => /Blender/.test(l));
  if (calls.length !== 2 || !/--scope user/.test(calls[0]) || /--scope/.test(calls[1]) || !/succeeded/.test(results[0])) fail(`for this user first: ${JSON.stringify(calls)} ${results[0]}`);

  await ask('get a tool');
  let card = await outcome();
  if (!card || !/Open this installer on the PC/.test(card.text) || !(await win.evaluate((f) => document.querySelector('#messages .q + .cmd').textContent.includes(f), path.join(ws, 'tool-setup.exe'))) || card.buttons.some((b) => /^Always|don't ask/i.test(b))) fail(`the card: ${JSON.stringify(card)}`);
  if (process.env.SHOT) await win.screenshot({ path: process.env.SHOT });
  await click('Reject');
  await finished();
  if (!/declined to open this installer/.test(results[0] || '')) fail(`a no: ${results[0]}`);

  await ask('get a tool again');
  card = await outcome();
  if (!card) fail('the second time it did not ask');
  await click('Run');
  await finished();
if (!/The installer finished\. New programs: Tool 2\.0/.test(results[0] || '')) fail(`a yes: ${results[0]}`);
  if (fs.readFileSync(log, 'utf8').match(/^opened .*tool-setup\.exe$/gm)?.length !== 1) fail('opened more or less than once');
} catch (e) {
  console.error(current, JSON.stringify(results).slice(0, 900), await win.evaluate(() => document.querySelector("#messages").innerText.slice(-900)));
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
console.log('install smoke ok: the Docker image was named instead of an installer, the install for one user came first, and an installer of its own asked each time');
