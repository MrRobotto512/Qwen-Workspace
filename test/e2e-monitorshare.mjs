// The monitor on another device (v0.82). The app for the Switch, built for this PC
// (make -C switch pc), finds the real QWS by broadcast, is allowed once, and shows the figures.
// Without that build only QWS's side is tested.
// Run under a display: xvfb-run -a npm run test:e2e:monitorshare
import { electron } from './launch.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import dgram from 'node:dgram';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`MONITORSHARE SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=MONITORSHARE smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-share-'));
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-smi-'));
fs.writeFileSync(path.join(bin, 'nvidia-smi'), `#!/bin/sh
case "$1" in
*utilization*) echo "NVIDIA GeForce RTX 4070, 92, 11302, 12282, 61, 143.20, 200.00, 4, 16, 00000000:0B:00.0, Disabled"; echo "NVIDIA GeForce RTX 3060, 47, 9000, 12288, 54, 83.10, 170.00, 3, 8, 00000000:0C:00.0, Enabled";;
-q) printf 'GPU 00000000:0B:00.0\\n        Tx Throughput                     : 21000 KB/s\\n        Rx Throughput                     : 3475000 KB/s\\nGPU 00000000:0C:00.0\\n        Tx Throughput                     : 1000 KB/s\\n        Rx Throughput                     : 475000 KB/s\\n';;
*) echo "NVIDIA GeForce RTX 4070, 12282"; echo "NVIDIA GeForce RTX 3060, 12288";;
esac
`, { mode: 0o755 });
const ollamaLog = path.join(bin, 'server.log');
fs.writeFileSync(ollamaLog, `msg="starting llama-server" cmd="x"
llama_model_loader: - kv   5:                               general.name str              = Qwen4 35B A3B
llama_prepare_model_devices: using device CUDA0 (NVIDIA GeForce RTX 4070) (0000:0b:00.0) - 11106 MiB free
llama_prepare_model_devices: using device CUDA1 (NVIDIA GeForce RTX 3060) (0000:0c:00.0) - 11253 MiB free
load_tensors:        CUDA0 model buffer size =   614.25 MiB
load_tensors:        CUDA1 model buffer size =   983.28 MiB
load_tensors:    CUDA_Host model buffer size = 32798.00 MiB
llama_kv_cache:      CUDA0 KV buffer size =   312.50 MiB
llama_kv_cache:      CUDA1 KV buffer size =   312.50 MiB
impl:      CUDA0 MoE cache size =  6607.89 MiB for 9732.00 MiB of host experts, 0% of the misses on the CPU
impl: 21 layers, q6_K:  1737 slots (67.9%, 21.7 tokens worth)
impl:      CUDA1 MoE cache size =  6465.25 MiB for 9366.00 MiB of host experts, 0% of the misses on the CPU
impl: 20 layers, q4_K:  1589 slots (69.0%, 22.1 tokens worth)
`);
let release;
const held = new Promise((r) => (release = r));
const server = http.createServer((req, res) => {
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: [{ name: 'mock:7b', size: 5e9 }] });
  if (req.url === '/api/ps') return json({ models: [{ name: 'mock:7b', size: 6e9, size_vram: 6e9, context_length: 32768 }] });
  req.resume();
  req.on('end', async () => {
    if (req.url !== '/api/chat') return json({});
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    let on = true;
    held.then(() => { on = false; });
    while (on) { res.write(`${JSON.stringify({ message: { role: 'assistant', content: 'word ' }, done: false })}\n`); await new Promise((r) => setTimeout(r, 40)); }
    res.end(`${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 5000, prompt_eval_duration: 2e9, eval_count: 100, eval_duration: 2e9 })}\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = 8932;
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', QWS_OLLAMA_LOG: ollamaLog, PATH: `${bin}:${process.env.PATH}` } });
const win = await app.firstWindow();
win.on('dialog', (d) => d.accept().catch(() => {}));
const key = 'ab'.repeat(32);
const ask = async (method, p) => { const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers: { 'X-QWS-Device': key } }); return [r.status, await r.json()]; };
const until = async (f, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await f().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 250)); } return null; };
let device;
let twin;
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ b, dir }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'mock:7b', modelPicked: true, contextLength: 32768, agentMode: true, approvalMode: 'auto', planFirst: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false, monitor: false });
    await openWorkspace(dir);
    newChat();
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });
  if (await ask('GET', '/monitor').catch(() => null)) fail('it listens although it is off');
  await win.evaluate(() => { openSettings(); document.querySelector('#s-share-enabled').checked = true; document.querySelector('#s-save').click(); });
  if (!(await until(async () => (await ask('GET', '/monitor'))[0] === 401))) fail('it does not listen after it was switched on');

  // QWS's side: one question, then figures, with the monitor not even on screen here.
  const pair = (await ask('POST', '/pair?name=Test%20pad'))[1];
  const card = await until(() => win.evaluate(() => document.querySelector('#toasts .toast[data-key="pair-monitor"]')?.innerText));
  if (pair.state !== 'waiting' || !card?.includes('Test pad') || !card.includes(pair.pin)) fail(`the question: ${JSON.stringify(pair)} / ${card}`);
  const press = (t) => win.evaluate((x) => [...document.querySelectorAll('#toasts .toast[data-key="pair-monitor"] button')].find((b) => b.textContent === x).click(), t);
  await press('Allow');
  await win.evaluate(() => { document.querySelector('#prompt').value = 'write'; document.querySelector('#btn-send').onclick(); });
  await win.evaluate(() => { state.conv.todos = [{ content: 'Read the page', status: 'completed' }, { content: 'Replace the placeholders', status: 'in_progress' }, { content: 'Test it', status: 'pending' }]; });
  const got = await until(async () => { const [s, j] = await ask('GET', '/monitor'); return s === 200 && j.write?.now > 0 && j.gpus?.length === 2 && j.gpus[0].part && j; }, 25000);
  if (!got || got.phase !== 'writing' || got.gpus[0].util !== 92 || got.gpus[0].part !== '21 of 41 layers' || got.gpus[0].model < 7000 || got.plan.done !== 1 || got.plan.step !== 'Replace the placeholders' || !got.cpu.cores.length) fail(`the figures: ${JSON.stringify(got || (await ask('GET', '/monitor')))}`);
  if (/write a|placeholder page|"display"|"history"/.test(JSON.stringify(got))) fail('more than figures was sent');
  // A page saved in Settings does not lose the allowed device.
  await win.evaluate(() => { openSettings(); document.querySelector('#s-save').click(); });
  if ((await until(async () => (await ask('GET', '/monitor'))[0])) !== 200) fail('the device was forgotten with a saved page');

  // The app itself.
  // A PC on cable and Wi-Fi answers from two addresses. It is one QWS: no choice to make.
  const hello = await new Promise((r) => { const u = dgram.createSocket('udp4'); u.on('message', (m) => { u.close(); r(JSON.parse(m)); }); u.send('QWS-MONITOR?', PORT, '127.0.0.1'); setTimeout(() => r(null), 4000); });
  if (!hello?.id || hello.qws !== 1 || hello.port !== PORT) fail(`the answer to a search: ${JSON.stringify(hello)}`);
  twin = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  twin.on('message', (_m, from) => twin.send(JSON.stringify(hello), from.port, from.address));
  await new Promise((r) => twin.bind(PORT, '127.0.0.2', r));
  const exe = path.resolve('switch/build/qws-monitor');
  if (fs.existsSync(exe)) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-pad-'));
    const shot = path.join(home, 'shot.bmp');
    const keep = (n) => { if (process.env.SHOT) fs.copyFileSync(shot, process.env.SHOT.replace(/\.bmp$/, `-${n}.bmp`)); };
    device = spawn(exe, [], { env: { ...process.env, QWS_MONITOR_DIR: home, QWS_MONITOR_SHOT: shot, ASAN_OPTIONS: 'detect_leaks=0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    device.stderr.on('data', (d) => (said += d));
    const second = await until(() => win.evaluate(() => document.querySelector('#toasts .toast[data-key="pair-monitor"]')?.innerText), 20000);
    if (!second?.includes('Nintendo Switch')) fail(`the app was not found by itself or did not ask: ${second} ${said.slice(0, 600)}`);
    await new Promise((r) => setTimeout(r, 1500));
    keep('pair');
    await press('Allow');
    const saved = await until(async () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).ip, 15000);
    if (!saved) fail(`the app did not get figures: ${said.slice(0, 600)}`);
    await new Promise((r) => setTimeout(r, 6000));
    keep('live');
    if (device.exitCode !== null || /ERROR|runtime error/.test(said)) fail(`the app: ${device.exitCode} ${said.slice(0, 1500)}`);
  } else console.log('(the app is not built here: make -C switch pc)');
  // Removed in Settings: out at once.
  await win.evaluate(async () => { for (const d of (await api.monitorShare()).devices) await api.monitorShareForget(d.id); });
  if ((await ask('GET', '/monitor'))[0] !== 401) fail('a removed device still sees the monitor');
  await win.evaluate(() => api.setSettings({ monitorShare: { enabled: false } }));
  if (!(await until(async () => !(await ask('GET', '/monitor').catch(() => null)), 5000)) && (await ask('GET', '/monitor').catch(() => null))) fail('it listens after it was switched off');
} catch (e) {
  fail(e.stack || e);
} finally {
  release();
  device?.kill();
  twin?.close();
  await app.close().catch(() => {});
  server.close();
}
if (!process.exitCode) console.log('monitorshare smoke ok: found by broadcast, asked once with the same number, figures only, kept over a saved page, and out when removed');
