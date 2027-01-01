// The helper model (v0.76), in the real app against one scripted Ollama with two cards that
// unloads models the way the real one does:
//  1. the test refuses the everyday model's card, lowers the window until both models stay
//     loaded, names the card and turns the helper on;
//  2. a "light" subtask runs on the helper AT THE SAME TIME as a "mid" one on the everyday
//     model, each always with its own window and card, and the parent is told to check it;
//  3. when the helper stops loading it is turned off and the everyday model stays loaded.
// Run under a display: xvfb-run -a npm run test:e2e:helper
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`HELPER SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=HELPER smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-helper-'));
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-smi-'));
const memFile = path.join(bin, 'cards.csv');
fs.writeFileSync(path.join(bin, 'nvidia-smi'), `#!/bin/sh\ncase "$1" in *memory.used*) cat '${memFile}';; *) echo 'NVIDIA GeForce RTX 3060, 12288'; echo 'NVIDIA GeForce RTX 4070, 12282';; esac\n`, { mode: 0o755 });
const BIG = 'qwen4:35b';
const SMALL = 'qwen3:8b';
const loaded = new Map(); // model -> card
const showMem = () => fs.writeFileSync(memFile, `NVIDIA GeForce RTX 3060, ${[...loaded.values()].includes(1) ? 9000 : 0}\nNVIDIA GeForce RTX 4070, ${[...loaded.values()].includes(0) ? 11300 : 0}\n`);
showMem();
const log = []; // { model, options, who }
let reloads = 0;
let refuseHelper = false;
const opts = new Map();
let release;
const both = new Promise((r) => (release = r));
const started = new Set();
let together = false;
const say = (content) => ({ role: 'assistant', content });
const call = (name, args) => ({ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] });
const server = http.createServer((req, res) => {
  const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: [{ name: BIG, size: 24e9 }, { name: SMALL, size: 5.2e9 }] });
  if (req.url === '/api/ps') return json({ models: [...loaded.keys()].map((name) => ({ name, model: name, size: 6e9, size_vram: 6e9, context_length: opts.get(name).num_ctx })) });
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    const b = JSON.parse(body || '{}');
    if (req.url === '/api/show') return json({ model_info: { 'general.architecture': 'mystery' } });
    if (!['/api/generate', '/api/chat'].includes(req.url)) return json({});
    const o = b.options || {};
    const sys = String(b.messages?.[0]?.content || '');
    const sub = sys.includes('<subagent>');
    log.push({ url: req.url, model: b.model, ctx: o.num_ctx, card: o.main_gpu, sub });
    if (refuseHelper && b.model === SMALL) return json({ error: 'llama-server process has terminated: exit status 1: out of memory' }, 500);
    const load = JSON.stringify([o.num_ctx, o.main_gpu]);
    if (!loaded.has(b.model) || JSON.stringify([opts.get(b.model).num_ctx, opts.get(b.model).main_gpu]) !== load) {
      if (loaded.has(b.model)) reloads++;
      // The helper takes more than 80% of its card with a window above 16384: others go first.
      if (b.model === SMALL && o.num_ctx > 16384) loaded.clear();
      loaded.set(b.model, o.main_gpu ?? 0);
      opts.set(b.model, o);
      showMem();
    }
    if (req.url === '/api/generate') {
      return json(b.prompt ? { done: true, prompt_eval_count: 3000, prompt_eval_duration: 5e9, eval_count: 200, eval_duration: 5e9 } : { done: true, done_reason: 'load' });
    }
    const results = b.messages.filter((m) => m.role === 'tool').length;
    const user = b.messages.filter((m) => m.role === 'user').at(-1)?.content || '';
    let m;
    if (sub) {
      if (!results) {
        started.add(b.model);
        if (started.size === 2) { together = true; release(); }
        if (!refuseHelper) await Promise.race([both, new Promise((r) => setTimeout(r, 8000))]);
        m = call('write_file', { path: b.model === SMALL ? 'small.txt' : 'big.txt', content: b.model });
      } else m = say(`Done by ${b.model}.`);
    } else if (!results || /once more/.test(user) && b.messages.at(-1).role !== 'tool') {
      m = call('delegate_tasks', { tasks: [{ task: 'Write big.txt.', tier: 'mid' }, { task: 'Write small.txt.', tier: 'light' }] });
    } else m = say(/once more/.test(user) ? 'Second round done.' : 'All parts are in.');
    log.at(-1).messages = b.messages;
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: m, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 50, eval_count: 5 })}\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const root = `http://127.0.0.1:${server.address().port}`;

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', PATH: `${bin}:${process.env.PATH}` } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const text = (sel) => win.evaluate((s) => document.querySelector(s)?.textContent || '', sel);
const said = (t) => win.waitForFunction((x) => !state.conv?.busy && [...document.querySelectorAll('.msg.assistant .md')].some((e) => e.textContent.includes(x)), t, { timeout: 45_000 }).catch(() => fail(`never finished: ${t}`));
const send = (t) => win.evaluate((x) => { document.querySelector('#prompt').value = x; document.querySelector('#btn-send').onclick(); }, t);
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ b, m, dir }) => {
    state.specs = { ...(state.specs || {}), gpus: [{ name: 'NVIDIA GeForce RTX 3060', vramGB: 12, vendor: 'nvidia' }, { name: 'NVIDIA GeForce RTX 4070', vramGB: 12, vendor: 'nvidia' }], gpu: { name: 'both', vramGB: 24, vendor: 'nvidia' } };
    state.settings = await api.setSettings({
      provider: 'ollama', baseUrl: `${b}/v1`, model: m, modelPicked: true, contextLength: 32768, agentMode: true, approvalMode: 'auto', planFirst: false, stopRule: false, heavy: { enabled: false }, ollamaNodes: [],
      reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false, subagents: true,
      speedTune: { [SpeedTune.tuneKey(b, m)]: { options: { main_gpu: 0 }, numCtx: 32768, moe: true, spilled: true, at: Date.now() } }
    });
    await openWorkspace(dir);
    newChat();
    openSettings();
    document.querySelector('#helper-box').open = true;
  }, { b: root, m: BIG, dir: ws });

  // 1. test and turn on
  if (await win.evaluate(() => !!subagentsAvailable(state.conv))) fail('subtasks are offered before the helper is on');
  await win.waitForFunction((m) => document.querySelector('#helper-model').value === m, SMALL, { timeout: 10_000 }).catch(async () => { throw new Error(`the form did not fill: ${JSON.stringify(await win.evaluate(() => ({ status: document.querySelector('#helper-status').textContent, models: document.querySelector('#helper-model').textContent, node: document.querySelector('#helper-node').textContent, open: document.querySelector('#helper-box').open, provider: state.settings.provider, base: state.settings.baseUrl, model: state.settings.model })))}`); });
  const form = await win.evaluate(() => ({ models: [...document.querySelectorAll('#helper-model option')].map((o) => o.value), card: document.querySelector('#helper-card').value, cards: document.querySelector('#helper-card').textContent }));
  if (form.models.includes(BIG) || form.card !== '1' || !/used by qwen4:35b/.test(form.cards)) fail(`form: ${JSON.stringify(form)}`);
  await win.evaluate(() => { document.querySelector('#helper-card').value = '0'; document.querySelector('#helper-test').click(); });
  await win.waitForFunction(() => /already uses that card/.test(document.querySelector('#helper-status').textContent), null, { timeout: 5000 }).catch(() => fail('the same card was not refused'));
  await win.evaluate(() => { document.querySelector('#helper-card').value = '1'; document.querySelector('#helper-test').click(); });
  await win.waitForFunction(() => /^On:|Nothing was changed/.test(document.querySelector('#helper-status').textContent), null, { timeout: 30_000 });
  const on = await text('#helper-status');
  if (!/^On: qwen3:8b on RTX 3060, next to qwen4:35b: both stayed loaded\. .* window of 16384\.$/.test(on)) fail(`test result: ${on}`);
  if (process.env.SHOT) {
    await win.evaluate(() => { [...document.querySelectorAll('.modal *')].find((e) => !e.children.length && e.textContent.trim() === 'Ollama nodes')?.click(); document.querySelector('#helper-box').scrollIntoView({ block: 'center' }); });
    await win.waitForTimeout(300);
    await win.screenshot({ path: process.env.SHOT });
  }

  // 2. both at once
  log.length = 0;
  reloads = 0;
  await send('do both parts');
  await said('All parts are in.');
  if (!together) fail('the two subtasks did not run at the same time');
  for (const l of log) {
    const want = l.model === SMALL ? [16384, 1] : [32768, 0];
    if (l.ctx !== want[0] || l.card !== want[1]) fail(`${l.url} for ${l.model} with window ${l.ctx} on card ${l.card}`);
  }
  if (reloads || loaded.size !== 2) fail(`models were loaded again (${reloads}) or unloaded (${[...loaded.keys()]})`);
  const told = log.filter((l) => !l.sub && l.messages).at(-1)?.messages.filter((m) => m.role === 'tool').at(-1)?.content || '';
  if (!/2 of 2 subtasks finished/.test(told) || !/smaller helper model: check its work/.test(told)) fail(`told the parent: ${told.slice(0, 400)}`);
  if (!/What it really changed[^]*--- small\.txt\n[^]*\+qwen3:8b/.test(told) || /--- big\.txt/.test(told)) fail(`the helper's changes should be shown, and only its: ${told.slice(0, 900)}`);
  if (fs.readFileSync(path.join(ws, 'small.txt'), 'utf8') !== SMALL || fs.readFileSync(path.join(ws, 'big.txt'), 'utf8') !== BIG) fail('the files are not by the right models');

  // 3. it stops loading
  refuseHelper = true;
  loaded.delete(SMALL);
  await send('once more');
  await said('Second round done.');
  const h = await win.evaluate(() => api.getSettings().then((s) => s.helper));
  if (!/out of memory/.test(h.off || '')) fail(`the helper is still on: ${JSON.stringify(h)}`);
  if (!loaded.has(BIG)) fail('the everyday model was unloaded');
  if (log.some((l) => l.model === SMALL && l.card !== 1)) fail('the helper was sent to another card');
  if (!/helper model qwen3:8b no longer loads/.test(await win.evaluate(() => document.body.innerText))) fail('nothing said about the helper being turned off');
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
console.log('helper smoke ok: turned on with a window that keeps both models loaded, a light subtask ran beside a mid one with its own window and card, and a helper that stops loading is turned off without touching the everyday model');
