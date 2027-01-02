// The monitor, the running log and the re-read watch (v0.78), in the real app with a scripted
// Ollama and a stand-in nvidia-smi:
//  1. a task with no file open shows the monitor in place of the start page: live phase, cards,
//     context; the start page comes back with its button, the monitor with the one below;
//  2. after the task it still shows the steps and where the time went; a file the user opens
//     covers it, one Qwen opens does not cover a monitor the user opened;
//  3. reading the same lines a third time is named to the model;
//  4. the log has the steps and commands, no message text and no key; the app's own git calls do
//     not print in the terminal.
// Run under a display: xvfb-run -a npm run test:e2e:monitor
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`MONITOR SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=MONITOR smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-monitor-'));
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-smi-'));
fs.writeFileSync(path.join(bin, 'nvidia-smi'), `#!/bin/sh
case "$1" in
*utilization*) printf x >> '${path.join(bin, 'asked')}'; echo "NVIDIA GeForce RTX 4070, 92, 11302, 12282, 61, 143.20, 200.00, 4, 16, 00000000:0B:00.0, Disabled"; echo "NVIDIA GeForce RTX 3060, 7, 5900, 12288, 44, [N/A], [N/A], 3, 4, 00000000:0C:00.0, Enabled";;
-q) printf 'Attached GPUs : 2\nGPU 00000000:01:00.0\n    PCI\n        Tx Throughput                     : 21000 KB/s\n        Rx Throughput                     : 3475000 KB/s\nGPU 00000000:0C:00.0\n    PCI\n        Tx Throughput                     : N/A\n        Rx Throughput                     : N/A\n';;
*) echo "NVIDIA GeForce RTX 4070, 12282"; echo "NVIDIA GeForce RTX 3060, 12288";;
esac
`.replace(/\n(?=[ G]|')/g, '\\n'), { mode: 0o755 });
fs.writeFileSync(path.join(ws, 'page.html'), Array.from({ length: 200 }, (_, i) => `<p>line ${i}</p>`).join('\n'));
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
const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD';
const read = (a, b) => ['read_file', { path: 'page.html', start_line: a, end_line: b }];
const script = [read(1, 120), read(100, 200), read(1, 100), read(101, 200), read(1, 110), ['run_command', { command: `node -e "1" ${KEY}` }]];
let step = 0;
const seen = [];
let hold = null;
const server = http.createServer((req, res) => {
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: [{ name: 'mock:7b', size: 5e9 }] });
  if (req.url === '/api/ps') return json({ models: [{ name: 'mock:7b', size: 6e9, size_vram: 6e9, context_length: 32768 }] });
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    if (req.url !== '/api/chat') return json({});
    const b = JSON.parse(body);
    seen.push(String(b.messages.at(-1).content || ''));
    const call = script[step++];
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    if (step === 1) { // a slow first step: something to watch
      for (let i = 0; i < 40; i++) { res.write(`${JSON.stringify({ message: { role: 'assistant', content: '', thinking: `w${i} ` }, done: false })}\n`); await new Promise((r) => setTimeout(r, 100)); }
      if (hold) await hold;
    }
    const m = call ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] } : { role: 'assistant', content: 'All looked at.' };
    res.end(`${JSON.stringify({ message: m, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 5000, prompt_eval_cached_count: 4000, prompt_eval_duration: 2e9, eval_count: 100, eval_duration: 2e9 })}\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', QWS_OLLAMA_LOG: ollamaLog, PATH: `${bin}:${process.env.PATH}` } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const home = () => win.evaluate(() => (document.querySelector('#home').classList.contains('hidden') ? '(hidden)' : document.querySelector('#home').innerText));
const shows = (re, what) => win.waitForFunction((s) => !document.querySelector('#home').classList.contains('hidden') && new RegExp(s).test(document.querySelector('#home').innerText), re, { timeout: 15_000 }).catch(async () => fail(`${what}: ${(await home()).replace(/\n/g, ' | ').slice(0, 700)}`));
const shot = async (n) => { if (process.env.SHOT) await win.screenshot({ path: process.env.SHOT.replace(/\.png$/, `-${n}.png`) }); };
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ b, dir }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'mock:7b', modelPicked: true, contextLength: 32768, agentMode: true, approvalMode: 'auto', planFirst: false, stopRule: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false, followAgent: false });
    await openWorkspace(dir);
    newChat();
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });
  await shows('Start from scratch', 'the start page before a task');

  // 1. while it runs
  let go;
  hold = new Promise((r) => (go = r));
  await win.evaluate(() => { document.querySelector('#prompt').value = 'look at my purple elephant page'; document.querySelector('#btn-send').onclick(); });
  await shows('Monitor\\s+Live[^]*Thinking[^]*about \\d+ tokens written[^]*Writing speed\\s+\\d+ tok/s\\s+now[^]*RTX 4070\\s+Doing\\s+Thinking · Qwen4 35B A3B\\s+Its part\\s+21 of 41 layers\\s+Holds\\s+0\\.6 GB fixed · 6\\.5 GB cache · 0\\.3 GB context\\s+Load\\s+92%[^]*11\\.0 of 12\\.0 GB\\s+7\\.4 GB model · 3\\.7 GB everything else[^]*61 °C[^]*143 of 200 W[^]*Gen 4 x16\\s+to card 3\\.5 GB/s\\s+from card 21 MB/s[^]*RTX 3060\\s+also runs the screen\\s+Doing[^]*20 of 41 layers[^]*Load\\s+7%[^]*44 °C\\s+PCIe\\s+Gen 3 x4\\s+Processor', 'live figures');
  const cores = await win.evaluate(() => [document.querySelectorAll('.mon-core').length, navigator.hardwareConcurrency]);
  if (!cores[0] || cores[0] !== cores[1]) fail(`one bar per processor thread: ${cores}`);
  await shows('Loaded models\\s+mock:7b', 'the loaded model');
  await shot('live');
  // Freeze holds the figures, Go on lets them run again.
  const press = (t) => win.evaluate((x) => [...document.querySelectorAll('#home button')].find((b) => b.textContent === x).click(), t);
  const clock = () => win.evaluate(() => /running (\d+ s)/.exec(document.querySelector('#home').innerText)?.[1]);
  await press('Freeze');
  const at = await clock();
  await win.waitForTimeout(2300);
  if ((await clock()) !== at || !/Frozen/.test(await home())) fail('Freeze did not hold the figures');
  await press('Steps');
  await press('Overview');
  if ((await clock()) !== at) fail('changing the page moved the frozen figures');
  await press('Go on');
  await win.waitForTimeout(1200);
  if ((await clock()) === at) fail('the figures did not go on');
  await press('Freeze');
  await win.evaluate(() => [...document.querySelectorAll('#home button')].find((b) => b.textContent === 'Start page').click());
  await shows('Start from scratch', 'the start page on request');
  await win.evaluate(() => document.querySelector('#sb-monitor').click());
  await shows('Monitor[^]*RTX 4070', 'the monitor from the bar below');
  await win.evaluate(() => openFile('page.html', { preview: true, focus: false }));
  if (!/RTX 4070/.test(await home())) fail('a file Qwen opened covered the monitor the user opened');
  await win.evaluate(() => openFile('page.html'));
  if ((await home()) !== '(hidden)') fail('a file the user opened should cover the monitor');
  await win.evaluate(() => document.querySelector('#sb-monitor').click());
  go();

  // 2. after it
  await win.waitForFunction(() => !state.conv.busy && state.conv.display.length > 2, null, { timeout: 30_000 }).catch(() => fail('still running'));
  await shows('Finished[^]*took[^]*Where the time went[^]*(Writing|Reading) \\d+ s[^]*Last steps \\(of 7\\)[^]*Done\\s+5,000\\s+4,000\\s+100\\s+50 tok/s', 'the finished task');
  await shot('done');

  await press('Steps');
  if ((await win.evaluate(() => document.querySelectorAll('.mon-table .mon-st').length)) !== 7) fail('the Steps page does not list all steps');
  await press('Log');
  await shows('read again: page\\.html 1-110', 'the Log page');
  await shot('log');
  await press('Overview');

  // Nothing runs: the cards are left alone. And the app's own work is no task.
  const asks = () => fs.readFileSync(path.join(bin, 'asked'), 'utf8').length;
  await win.waitForTimeout(8000); // the cards are looked at a few times more as they calm down
  const before = asks();
  await win.waitForTimeout(4500);
  if (asks() - before > 1) fail(`nvidia-smi was started ${asks() - before} times with nothing running`);
  const kept = await win.evaluate(() => { const c = state.conv; const t = c.task; setBusy(c, true, { task: false }); setBusy(c, false); return t === c.task && !!c.taskEndedAt && serializeConv(c).task === t; });
  if (!kept) fail('summarizing replaced the figures of the task');

  // 3. in circles
  const told = seen.map((s) => /read number (\d+) of lines ([\d-]+) of page\.html/.exec(s)?.slice(1).join(' ')).filter(Boolean);
  if (told.length !== 1 || told[0] !== '3 1-110') fail(`re-read notices: ${JSON.stringify(told)}`);

  // 4. the log and the terminal
  const dir = await app.evaluate(({ app: a }) => a.getPath('userData'));
  const logs = path.join(dir, 'logs');
  await win.waitForTimeout(300);
  const text = fs.readdirSync(logs).map((f) => fs.readFileSync(path.join(logs, f), 'utf8')).join('');
  for (const re of [/\[app\] started · Qwen Workspace \d/, /\[task \w+\] tool read_file page\.html/, /5000 in\/100 out tokens/, /run_command node -e "1" «/, /read again: page\.html 1-110, number 3, not changed/]) if (!re.test(text)) fail(`the log lacks ${re}: ${text.slice(0, 1500)}`);
  if (/purple elephant|<p>line|sk-ant-api03-abc/.test(text)) fail('the log holds a message, a file or a key');
  if (/not a git repository/.test(await win.evaluate(() => document.querySelector('#terminal').innerText + document.querySelector('#terminal').textContent))) fail('the app\'s own git calls print in the terminal');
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
console.log('monitor smoke ok: live cards and speeds during a task, steps and time split after it, both pages a click apart, reading in circles named once, and a log without messages or keys');
