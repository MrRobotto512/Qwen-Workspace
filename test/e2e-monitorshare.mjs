// The monitor on another device (v0.82, v0.83). The app for the Switch, built for this PC
// (make -C switch pc), finds the real QWS by broadcast, is allowed once after the same digits on
// both screens, shows figures, plan and pictures, and answers questions where it may. Without
// that build only QWS's side is tested, with a device in JavaScript.
// Run under a display: xvfb-run -a npm run test:e2e:monitorshare
import { electron } from './launch.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import dgram from 'node:dgram';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import link from './linkclient.js';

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
const script = [
  ['write_file', { path: 'city.html', content: '<body style="margin:0;background:teal;color:white"><h1>A teal city</h1><p>Enough text that the page is not taken for an empty one.</p></body>' }],
  ['test_app', { command: 'city.html' }],
  ['ask_user', { questions: [{ question: 'Which color should the towers have?', options: ['Blue glass', 'Red brick'] }, { question: 'What is the city called?', options: [] }] }],
  ['run_command', { command: `${Array.from({ length: 400 }, (_, i) => `echo step ${i}`).join(' && ')} && echo built > done.txt` }],
  ['run_command', { command: 'rm -rf old' }],
  ['run_command', { command: 'rm -rf older' }]
];
const newApp = Buffer.concat([Buffer.alloc(16), Buffer.from('NRO0'), crypto.randomBytes(1_300_000)]); // stands for the release's file
let step = 0;
const told = [];
const made = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-made-'));
const ghLog = path.join(bin, 'gh.log');
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
echo "$PWD: $*" >> '${ghLog}'
[ "$1" = repo ] && echo https://github.com/me/Nemo
exit 0
`, { mode: 0o755 });
let release;
const held = new Promise((r) => (release = r));
const server = http.createServer((req, res) => {
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (/\/releases\/tags\/v[\d.]+$/.test(req.url)) return json({ assets: [{ name: 'qws-monitor.nro', size: newApp.length, digest: `sha256:${crypto.createHash('sha256').update(newApp).digest('hex')}`, browser_download_url: `http://127.0.0.1:${server.address().port}/new.nro` }] });
  if (req.url === '/new.nro') return res.end(newApp);
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: [{ name: 'mock:7b', size: 5e9 }] });
  if (req.url === '/api/ps') return json({ models: [{ name: 'mock:7b', size: 6e9, size_vram: 6e9, context_length: 32768 }] });
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    if (req.url !== '/api/chat') return json({});
    told.push(String(JSON.parse(body).messages.at(-1).content || ''));
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    const first = !step;
    let on = first;
    held.then(() => { on = false; });
    while (on) { res.write(`${JSON.stringify({ message: { role: 'assistant', content: 'word ' }, done: false })}\n`); await new Promise((r) => setTimeout(r, 40)); }
    const call = script[step++];
    res.end(`${JSON.stringify({ message: call ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] } : { role: 'assistant', content: 'All done.' }, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 5000, prompt_eval_duration: 2e9, eval_count: 100, eval_duration: 2e9 })}\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = Number(process.env.QWS_SHARE_PORT) || 8932;
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', QWS_OLLAMA_LOG: ollamaLog, QWS_PROJECTS: made, QWS_GITHUB_API: `http://127.0.0.1:${server.address().port}`, PATH: `${bin}:${process.env.PATH}` } });
const win = await app.firstWindow();
win.on('dialog', (d) => d.accept().catch(() => {}));
const base = `http://127.0.0.1:${PORT}`;
const until = async (f, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await f().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 250)); } return null; };
let device;
let twin;
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ b, dir }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'mock:7b', modelPicked: true, contextLength: 32768, agentMode: true, approvalMode: 'ask', planFirst: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false, monitor: false });
    await openWorkspace(dir);
    newChat();
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });
  const listens = () => fetch(`${base}/v2/msg`, { method: 'POST', body: 'x' }).then((r) => r.status === 400, () => false);
  if (await listens()) fail('it listens although it is off');
  await win.evaluate(() => { openSettings(); document.querySelector('#s-share-enabled').checked = true; document.querySelector('#s-save').click(); });
  if (!(await until(listens))) fail('it does not listen after it was switched on');

  // QWS's side: one question, then figures, with the monitor not even on screen here.
  const pad = await new link.Device(base).hello();
  const pair = await pad.say({ do: 'pair', name: 'Test pad' });
  const cardText = () => win.evaluate(() => document.querySelector('#toasts .toast[data-key="pair-monitor"]')?.innerText);
  const card = await until(cardText);
  if (pair.state !== 'waiting' || !card?.includes('Test pad') || !card.includes(`${pad.pin.slice(0, 3)} ${pad.pin.slice(3)}`)) fail(`the question: ${JSON.stringify(pair)} ${pad.pin} / ${card}`);
  const press = (t) => win.evaluate((x) => [...document.querySelectorAll('#toasts .toast[data-key="pair-monitor"] button')].find((b) => b.textContent === x).click(), t);
  await press('Allow, only look');
  await win.evaluate(() => { document.querySelector('#prompt').value = 'write a secret placeholder page'; document.querySelector('#btn-send').onclick(); });
  await win.evaluate(() => { state.conv.todos = [{ content: 'Read the page', status: 'completed' }, { content: 'Replace the placeholder boxes with the real towers, trees and cars of the modules', status: 'in_progress' }, { content: 'Test it', status: 'pending' }]; });
  const got = await until(async () => { const j = await pad.say({ do: 'monitor' }); return j.write?.now > 0 && j.gpus?.length === 2 && j.gpus[0].part && j; }, 25000);
  if (!got || got.phase !== 'writing' || got.gpus[0].util !== 92 || got.gpus[0].part !== '21 of 41 layers' || got.gpus[0].model < 7000 || got.plan.done !== 1 || got.plan.steps.map((x) => x.state).join() !== '2,1,0' || !got.cpu.cores.length || got.mayAnswer) fail(`the figures: ${JSON.stringify(got || (await pad.say({ do: 'monitor' })))}`);
  if (/secret placeholder|"display"|"history"/.test(JSON.stringify(got))) fail('more than figures and the plan was sent');
  // A page saved in Settings does not lose the allowed device, and the key is in no setting.
  await win.evaluate(() => { openSettings(); document.querySelector('#s-save').click(); });
  if (!(await until(async () => (await pad.say({ do: 'monitor' })).phase))) fail('the device was forgotten with a saved page');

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
    const keysFile = path.join(home, 'keys');
    const keys = async (k) => { fs.writeFileSync(`${keysFile}.new`, k); fs.renameSync(`${keysFile}.new`, keysFile); await until(async () => !fs.existsSync(keysFile)); await new Promise((r) => setTimeout(r, 900)); };
    const self = path.join(home, 'qws-monitor.nro');
    fs.writeFileSync(self, 'the old app');
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: PORT }));
    device = spawn(exe, [], { env: { ...process.env, QWS_MONITOR_DIR: home, QWS_MONITOR_SHOT: shot, QWS_MONITOR_KEYS: keysFile, QWS_MONITOR_TYPES: 'Nemo', QWS_MONITOR_SELF: self, QWS_MONITOR_VERSION: '0.82.0', ASAN_OPTIONS: 'detect_leaks=0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    device.stderr.on('data', (d) => (said += d));
    let out = '';
    device.stdout.on('data', (d) => (out += d));
    const second = await until(cardText, 20000);
    if (!second?.includes('Nintendo Switch')) fail(`the app was not found by itself or did not ask: ${second} ${said.slice(0, 600)}`);
    await new Promise((r) => setTimeout(r, 1500));
    keep('pair');
    await press('Allow everything');
    await new Promise((r) => setTimeout(r, 2500));
    keep('confirm');
    if (fs.existsSync(path.join(home, 'config.json')) && JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).pcs?.length) fail('a PC was trusted without a press on the device');
    await keys('a'); // not the button for it
    if (JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).pcs?.length) fail('A confirmed a PC');
    await keys('m'); // yes, the same number
    const conf = await until(async () => { const j = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')); return j.pcs?.[0]?.ip && j; }, 15000);
    if (!conf) fail(`the app did not get figures: ${said.slice(0, 600)}`);
    await new Promise((r) => setTimeout(r, 3000));
    keep('live');
    // The chat page, and a message typed on a real keyboard while Qwen works: it is read at the next step.
    const messages = () => win.evaluate(() => state.conv.display.filter((d) => d.t === 'user').map((d) => d.text));
    await keys('tt');
    await new Promise((r) => setTimeout(r, 2500));
    await keys('"Use warm lights!<.'); // (the line's end is a key of its own)
    keep('typing');
    await keys('"\n');
    await new Promise((r) => setTimeout(r, 2500));
    keep('chat');
    await keys('pp');
    // The work goes on: a picture, then two questions, answered on the device.
    release();
    const asks = (re) => win.waitForFunction((x) => new RegExp(x).test(DeviceAsk.open()?.title || ''), re, { timeout: 40_000 }).then(() => new Promise((r) => setTimeout(r, 2500)));
    // Ask mode: the page itself is the first thing to approve. The edit is shown in full.
    await asks('city\\.html');
    keep('edit');
    await keys('dda'); // down to Allow, confirm
    await asks('2 questions');
    await keys('b'); // later
    await keys('t'); // the Progress page
    await new Promise((r) => setTimeout(r, 2500));
    keep('progress');
    await keys('p');
    await keys('a'); // show the question again
    keep('question');
    await keys('da'); // Red brick
    await keys('a'); // the second one: write an answer
    await asks('Run this command');
    if (!told.some((t) => /Red brick[^]*Nemo/.test(t))) fail(`the answers: ${told.at(-1)?.slice(0, 300)}`);
    keep('approve');
    // Longer than the screen: Allow comes when its end was seen, and nothing is chosen before.
    await keys('a');
    keep('approve2');
    await keys('dda');
    await new Promise((r) => setTimeout(r, 900));
    if (fs.existsSync(path.join(ws, 'done.txt')) || !(await win.evaluate(() => DeviceAsk.open()))) fail('a long command was decided before its end was seen');
    for (let i = 0; i < 6; i++) { await keys('a'); await new Promise((r) => setTimeout(r, 700)); if (!i) keep('approve3'); }
    keep('approve4');
    if (fs.existsSync(path.join(ws, 'done.txt')) || !(await win.evaluate(() => DeviceAsk.open()))) fail('turning the pages with A ran into Allow');
    await keys('ua');
    if (!(await until(async () => fs.existsSync(path.join(ws, 'done.txt'))))) fail('the allowed command did not run');
    fs.mkdirSync(path.join(ws, 'old'));
    fs.mkdirSync(path.join(ws, 'older'));
    await until(() => win.evaluate(() => DeviceAsk.open()?.warn));
    await new Promise((r) => setTimeout(r, 2500));
    keep('risky');
    const risky = (await pad.say({ do: 'monitor' })).ask;
    if (!risky?.id || Object.keys(risky).length !== 1 || (await pad.say({ do: 'answer', id: risky.id, value: true })).error !== 'This device may only look') fail(`the risky one: ${JSON.stringify(risky)}`);
    await keys('dda'); // Allow: a risky step asks once more
    if (!fs.existsSync(path.join(ws, 'old'))) fail('a risky step ran after one press');
    keep('sure');
    await keys('a');
    if (!(await until(async () => !fs.existsSync(path.join(ws, 'old'))))) fail('the risky step did not run after the second press');
    await until(() => win.evaluate(() => /older/.test(DeviceAsk.open()?.text || '')));
    await new Promise((r) => setTimeout(r, 2500));
    await keys('a'); // the next one: nothing is chosen yet
    await new Promise((r) => setTimeout(r, 600));
    if (!(await win.evaluate(() => DeviceAsk.open()))) fail('a press with nothing chosen decided');
    await keys('da'); // Reject
    await win.waitForFunction(() => !state.conv.busy, null, { timeout: 20_000 }).catch(() => fail('still busy after the last answer'));
    if (!told.some((t) => /declined to run this command/.test(t))) fail(`the rejection: ${told.at(-1)?.slice(0, 200)}`);
    if (!told.some((t) => /Use warm lights\./.test(t))) fail(`the message typed on the device: ${JSON.stringify(told.map((t) => t.slice(0, 120)))}`);
    // And one with the keyboard on the screen, when nothing runs: it starts the next turn. Once.
    await keys('tt');
    await new Promise((r) => setTimeout(r, 2500));
    await keys('a');
    if (!(await until(async () => (await messages()).at(-1) === 'Nemo'))) fail(`the message from the screen's keyboard: ${JSON.stringify(await messages())}`);
    await win.waitForFunction(() => !state.conv.busy, null, { timeout: 20_000 });
    await new Promise((r) => setTimeout(r, 2500));
    keep('chatend');
    if ((await messages()).filter((t) => t === 'Nemo').length !== 1) fail('the message counted twice');
    if ((await pad.say({ do: 'chat' })).error !== 'This device may not show the chat' || !(await pad.say({ do: 'message', id: await win.evaluate(() => state.conv.id), mid: '1', text: 'x' })).error) fail('the other device sees the chat');
    await keys('pp');
    // The menu: a new project here and on GitHub, which asks with a card; then back to the old one.
    await keys('p');
    await new Promise((r) => setTimeout(r, 2500));
    keep('allpcs');
    await keys('p');
    await new Promise((r) => setTimeout(r, 2500));
    keep('menu');
    await keys('dd'); // New chat, this chat, New project
    await keys('a'); // its name: Nemo
    keep('where');
    await keys('d'); // on GitHub, private
    await keys('a');
    if (!(await until(() => win.evaluate((d) => state.ws?.root === d, path.join(made, 'Nemo')), 20_000))) fail(`the new project: ${await win.evaluate(() => state.ws?.root)} ${fs.readdirSync(made)}`);
    await until(() => win.evaluate(() => /private repository "Nemo"/.test(DeviceAsk.open()?.title || '')));
    await new Promise((r) => setTimeout(r, 2500));
    keep('github');
    if (/repo create/.test(fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8') : '')) fail('GitHub was used before it was allowed');
    await new Promise((r) => setTimeout(r, 700));
    await keys('dda');
    if (!(await until(async () => /Nemo: repo create Nemo --private --source \. --remote origin/.test(fs.readFileSync(ghLog, 'utf8'))))) fail(`GitHub: ${fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8') : 'not asked'}`);
    if (!fs.existsSync(path.join(made, 'Nemo', '.git'))) fail('the new project has no git');
    await new Promise((r) => setTimeout(r, 2500));
    for (let i = 0; i < 12 && (await win.evaluate(() => state.ws?.root)) !== ws; i++) { // down to the old project
      const names = await win.evaluate(async () => { const m = await DeviceControl.run({ op: 'menu' }); return { id: m.projects.find((x) => !x.open)?.id, n: m.projects.length }; });
      if (!names.id) fail('the old project is not in the list');
      await keys('d');
      if (i >= 2) await keys('a');
      await new Promise((r) => setTimeout(r, 1200));
    }
    if ((await win.evaluate(() => state.ws?.root)) !== ws) fail('the old project was not opened again');
    await new Promise((r) => setTimeout(r, 2500));
    keep('back');
    if ((await pad.say({ do: 'control', op: 'newchat' })).error !== 'This device may not steer QWS') fail('the other device steers');
    await keys('t');
    // The app updates itself from the PC: the release's file, in place of its own, and starts anew.
    const ended = new Promise((r) => device.once('exit', r));
    fs.writeFileSync(`${keysFile}.new`, 'm');
    fs.renameSync(`${keysFile}.new`, keysFile);
    const code = await Promise.race([ended, new Promise((r) => setTimeout(() => r('still running'), 25_000).unref())]);
    if (code !== 0 || !/RESTART/.test(out) || !fs.readFileSync(self).equals(newApp) || fs.readdirSync(home).some((f) => /\.(?:old|new)$/.test(f))) fail(`the update: ${code} ${out} ${fs.readdirSync(home)} ${said.slice(0, 800)}`);
    if (/ERROR|runtime error/.test(said)) fail(`the app: ${said.slice(0, 1500)}`);
  } else { release(); console.log('(the app is not built here: make -C switch pc)'); }
  // Removed in Settings: out at once.
  await win.evaluate(async () => { for (const d of (await api.monitorShare()).devices) await api.monitorShareForget(d.id); });
  if ((await pad.say({ do: 'monitor' })).error !== 'pair') fail('a removed device still sees the monitor');
  await win.evaluate(() => api.setSettings({ monitorShare: { enabled: false } }));
  if (!(await until(async () => !(await listens()), 5000))) fail('it listens after it was switched off');
} catch (e) {
  fail(e.stack || e);
} finally {
  release();
  device?.kill();
  twin?.close();
  await app.close().catch(() => {});
  server.close();
}
if (!process.exitCode) console.log('monitorshare smoke ok: found by broadcast, the same six digits on both screens, figures, plan and picture shown, the chat shown and written to with both keyboards, a project made and put on GitHub from it, questions and a command answered on the device, a risky one after a second press, updated itself, and out when removed');
