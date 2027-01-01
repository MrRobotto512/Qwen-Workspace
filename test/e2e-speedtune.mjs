// Tune for speed (v0.68), in the real app against a scripted Ollama whose speed depends on the
// load settings it is given:
//  1. tuning a mixture-of-experts model that does not fit tries draft decoding, one card and
//     bigger batches, keeps the fastest mix, survives a setting that does not load, and offers
//     the expert-cache command;
//  2. a chat, the model check and the keep-alive call then all carry the same settings;
//  3. when the tuned settings stop loading, the chat still answers and the tuning is turned off;
//  4. when one card wins it is named by the memory that filled up, with the reason, and another
//     result can be put to use, which the next chat carries;
//  5. Stop ends a run and saves nothing.
// Run under a display: xvfb-run -a npm run test:e2e:speedtune
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`SPEEDTUNE SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=SPEEDTUNE smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-speedtune-'));
const MODEL = 'qwen-moe:35b';
const log = []; // { url, options, prompt }
let refuseTuned = false;
let hang = false;
let oneWins = false; // the first card alone is the fastest, the second loads too
const memFile = path.join(ws, 'cards.csv');
// nvidia-smi as on a PC where the slots are the other way round than Ollama's numbers.
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-smi-'));
fs.writeFileSync(path.join(bin, 'nvidia-smi'), `#!/bin/sh\ncase "$1" in *memory.used*) cat '${memFile}';; *) echo 'NVIDIA GeForce RTX 3060, 12288'; echo 'NVIDIA GeForce RTX 4070, 12282';; esac\n`, { mode: 0o755 });
const cardsUse = (a, b) => fs.writeFileSync(memFile, `NVIDIA GeForce RTX 3060, ${a}\nNVIDIA GeForce RTX 4070, ${b}\n`);
cardsUse(0, 0);
let cacheOn = false; // llama.cpp's expert cache: everything reads as on the cards
const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const server = http.createServer((req, res) => {
  if (req.url === '/api/version') return json(res, { version: '0.40.26' });
  if (req.url === '/api/tags') return json(res, { models: [{ name: 'other:1b', size: 1e9 }, { name: MODEL, size: 24e9 }] });
  if (req.url === '/api/ps') return json(res, { models: [{ name: MODEL, model: MODEL, size: cacheOn ? 15e9 : 26e9, size_vram: cacheOn ? 15e9 : 16e9, context_length: 32768 }] });
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const b = JSON.parse(body || '{}');
    if (req.url === '/api/show') return json(res, { model_info: { 'general.architecture': 'qwen35moe', 'qwen35moe.expert_count': 128, 'qwen35moe.nextn_predict_layers': 1 } });
    const o = b.options || {};
    log.push({ url: req.url, options: o, prompt: b.prompt, keep: b.keep_alive });
    const tuned = o.num_batch || o.main_gpu != null || o.draft_num_predict;
    if (refuseTuned && tuned) return json(res, { error: 'llama-server process has terminated: exit status 1: out of memory' }, 500);
    if (req.url === '/api/generate') {
      if (o.main_gpu === 1 && !oneWins) return json(res, { error: 'llama-server process has terminated: invalid value for main_gpu: 1' }, 500);
      if (!b.prompt) return json(res, { done: true, done_reason: 'load' });
      if (hang) return undefined;
      cardsUse(o.main_gpu === 0 ? 0 : 11300, o.main_gpu === 1 ? 400 : 11800);
      const gen = 12 * ({ 2: 1.5, 3: 1.4, 4: 1.3 }[o.draft_num_predict] || 1) * (o.main_gpu === 0 ? (oneWins ? 1.2 : 0.6) : o.main_gpu === 1 ? 0.5 : 1) * (cacheOn ? 1.2 : 1);
      const read = 250 * ({ 1024: 1.4, 2048: 1.9 }[o.num_batch] || 1);
      return json(res, { done: true, prompt_eval_count: 3000, prompt_eval_duration: (3000 / read) * 1e9, eval_count: 200, eval_duration: (200 / gen) * 1e9 });
    }
    if (b.stream === false) return json(res, { message: { role: 'assistant', content: 'pong' }, done: true });
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: { role: 'assistant', content: 'Hello from the mock.' }, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 100, eval_count: 5, eval_duration: 1e9, prompt_eval_duration: 1e9 })}\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const root = `http://127.0.0.1:${server.address().port}`;

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', PATH: `${bin}:${process.env.PATH}` } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
let saved = null;
const text = (sel) => win.evaluate((s) => document.querySelector(s)?.textContent || '', sel);
const startTune = async () => {
  await win.evaluate(() => document.querySelector('#nodes-list .tune-btn').click());
  await win.waitForFunction((m) => !document.querySelector('#ctx-menu').classList.contains('hidden') && [...document.querySelectorAll('#ctx-menu .mi')].some((e) => e.textContent.includes(m)), MODEL, { timeout: 10_000 });
  const first = await win.evaluate(() => document.querySelector('#ctx-menu .mi')?.textContent || '');
  if (!first.includes(MODEL)) fail(`the everyday model should lead the menu: ${first}`);
  await win.evaluate(() => document.querySelector('#ctx-menu .mi').click());
};
const press = (label) => win.evaluate((t) => [...document.querySelectorAll('#speed-tune button')].find((b) => b.textContent === t).click(), label);
const ended = () => win.waitForFunction(() => [...document.querySelectorAll('#speed-tune-actions button')].some((b) => b.textContent === 'Close'), null, { timeout: 60_000 });
const same = (a, b) => ['num_batch', 'main_gpu', 'draft_num_predict'].every((k) => a?.[k] === b[k]);
const WIN = { draft_num_predict: 2, num_batch: 2048 };

try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  saved = await win.evaluate(() => api.getSettings());
  await win.evaluate(async ({ b, m }) => {
    // Two cards on this PC, whatever this machine has.
    state.specs = { ...(state.specs || {}), gpus: [{ name: 'RTX 4070', vramGB: 12, vendor: 'nvidia' }, { name: 'RTX 3060', vramGB: 12, vendor: 'nvidia' }], gpu: { name: 'both', vramGB: 23.5, vendor: 'nvidia' } };
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: m, contextLength: 32768, agentMode: false, ollamaNodes: [], speedTune: {}, heavy: { enabled: false } });
    openSettings();
  }, { b: root, m: MODEL });

  // 1. tune
  await startTune();
  await ended();
  const status = await text('#speed-tune-status');
  if (!/^Kept: drafts 2 tokens ahead \+ reads 2048 tokens at a time\./.test(status)) fail(`result: ${status}`);
  const rows = await text('#speed-tune-rows');
  if (!/invalid value for main_gpu/.test(rows)) fail(`the setting that did not load should be shown: ${rows}`);
  if (!/setx LLAMA_ARG_MOE_CACHE_FIT 1|LLAMA_ARG_MOE_CACHE_FIT/.test(rows)) fail(`no expert-cache command: ${rows}`);
  const prompts = log.filter((l) => l.prompt).map((l) => l.prompt.slice(0, 40));
  if (new Set(prompts).size !== prompts.length) fail('two timed runs shared a prompt start');
  if (log.some((l) => l.options.num_ctx !== 32768)) fail('a timed run used another window');
  const st = await win.evaluate(() => api.getSettings().then((s) => s.speedTune));
  const entry = Object.values(st)[0];
  if (!same(entry?.options, WIN) || !(entry.after.genTps > entry.before.genTps)) fail(`saved: ${JSON.stringify(st)}`);
  if (!/tuned: qwen-moe:35b/.test(await text('#nodes-list'))) fail('the node row does not say what is tuned');
  if (process.env.SHOT) {
    await win.evaluate(() => { [...document.querySelectorAll('.modal *, #settings *')].find((e) => e.children.length === 0 && e.textContent.trim() === 'Ollama nodes' && e.closest('button, a, .nav, [data-tab]'))?.click(); document.querySelector('#speed-tune').scrollIntoView(); });
    await win.waitForTimeout(300);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(process.env.SHOT, Buffer.from(png, 'base64'));
  }

  // 2. every sender agrees
  log.length = 0;
  await win.evaluate(async ({ b, m, dir }) => {
    await api.modelProbe(b, m, { numCtx: 32768 });
    await api.ollamaKeepAlive(b, m, '5m', 32768);
    document.querySelector('#settings-close, #btn-settings-close, .modal .close')?.click();
    await openWorkspace(dir);
    newChat();
    document.querySelector('#prompt').value = 'hello';
    document.querySelector('#btn-send').onclick();
  }, { b: root, m: MODEL, dir: ws });
  const answered = (n) => win.waitForFunction((k) => [...document.querySelectorAll('.msg.assistant .md')].filter((e) => e.textContent.includes('Hello from the mock.')).length >= k && !state.conv?.busy, n, { timeout: 30_000 });
  await answered(1);
  if (log.length < 4 || !log.every((l) => same(l.options, WIN))) fail(`senders disagree: ${JSON.stringify(log.map((l) => [l.url, l.options]))}`);

  // 3. the settings stop loading
  refuseTuned = true;
  log.length = 0;
  await win.evaluate(() => { document.querySelector('#prompt').value = 'again'; document.querySelector('#btn-send').onclick(); });
  await answered(2).catch(() => fail('the chat did not recover from tuned settings that no longer load'));
  if (!/no longer load/.test(await win.evaluate(() => document.body.innerText))) fail('no note about the tuning being turned off');
  const off = await win.evaluate(() => api.getSettings().then((s) => Object.values(s.speedTune)[0]?.off));
  if (!/out of memory/.test(off || '')) fail(`the tuning is still on: ${off}`);
  if (!same(log.at(-1).options, {})) fail('the retry still carried the tuned settings');

  // ... and so does a model check: it must not mark the model as bad at tool calls
  await win.evaluate(async () => {
    const all = (await api.getSettings()).speedTune;
    state.settings = await api.setSettings({ speedTune: Object.fromEntries(Object.entries(all).map(([k, e]) => [k, { ...e, off: undefined }])) });
  });
  const probe = await win.evaluate(({ b, m }) => api.modelProbe(b, m, { numCtx: 32768 }), { b: root, m: MODEL });
  if (probe.error) fail(`the model check failed on the tuning: ${probe.error}`);
  if (!(await win.evaluate(() => Object.values(state.settings.speedTune)[0]?.off))) fail('the renderer did not hear that the tuning was turned off');

  // 3b. tuned again with the expert cache on: the way back is still shown
  refuseTuned = false;
  cacheOn = true;
  await win.evaluate(() => openSettings());
  await startTune();
  if (!/^In use: drafts 2 tokens ahead|^Turned off/.test(await text('#speed-tune-status'))) fail(`a tuned model should show its results first: ${await text('#speed-tune-status')}`);
  await press('Tune again');
  await ended();
  const second = await text('#speed-tune-rows');
  if (!/pays off here/.test(second) || !/Leave it on/.test(second) || !/Compared with last time, a typical agent step takes/.test(second)) fail(`second run: ${second}`);
  if (!(await win.evaluate(() => [...document.querySelectorAll('#speed-tune-actions button')].some((b) => b.textContent === 'Copy command')))) fail('no copy button for a known system');
  cacheOn = false;

  // 4. one card wins
  oneWins = true;
  await win.evaluate(async () => { state.settings = await api.setSettings({ speedTune: {} }); openSettings(); });
  await startTune();
  await ended();
  const won = await text('#speed-tune-status');
  if (!/^Kept: drafts 2 tokens ahead \+ RTX 4070 only \+ reads 2048/.test(won)) fail(`one card: ${won}`);
  const listed = await text('#speed-tune-rows');
  if (!/Why only the RTX 4070: with Ollama's own choice of cards, a typical agent step takes .* slower/.test(listed) || !/RTX 3060 only/.test(listed)) fail(`reason: ${listed}`);
  if (process.env.SHOT) {
    await win.evaluate(() => { document.querySelector('#speed-tune').scrollIntoView(); });
    await win.waitForTimeout(300);
    await win.screenshot({ path: process.env.SHOT.replace(/\.png$/, '-one.png') });
  }
  const pickedRow = await win.evaluate(() => {
    const row = [...document.querySelectorAll('#speed-tune-rows .tune-row')].find((r) => r.firstChild.textContent === 'drafts 2 tokens ahead + reads 2048 tokens at a time');
    row?.querySelector('button')?.click();
    return !!row;
  });
  if (!pickedRow) fail(`all cards with the same settings are not offered: ${listed}`);
  await win.waitForFunction(() => /now uses: drafts 2 tokens ahead \+ reads 2048/.test(document.querySelector('#speed-tune-status').textContent), null, { timeout: 5000 }).catch(() => fail('the choice was not confirmed'));
  log.length = 0;
  await win.evaluate(() => { document.querySelector('#prompt').value = 'once more'; document.querySelector('#btn-send').onclick(); });
  await answered(3);
  if (!log.length || !log.every((l) => same(l.options, WIN))) fail(`the chat does not carry the choice: ${JSON.stringify(log.map((l) => l.options))}`);
  oneWins = false;

  // 5. stop
  await win.evaluate(async () => { state.settings = await api.setSettings({ speedTune: {} }); openSettings(); });
  hang = true;
  await startTune();
  await win.waitForFunction(() => /Timing/.test(document.querySelector('#speed-tune-status').textContent), null, { timeout: 10_000 });
  await win.waitForTimeout(500);
  await win.evaluate(() => [...document.querySelectorAll('#speed-tune-actions button')].find((b) => b.textContent === 'Stop').click());
  await ended().catch(() => fail('Stop did not end the run'));
  if (!/Stopped\. Nothing was changed/.test(await text('#speed-tune-status'))) fail(`after Stop: ${await text('#speed-tune-status')}`);
  if (Object.keys(await win.evaluate(() => api.getSettings().then((s) => s.speedTune))).length) fail('a stopped run saved something');
} catch (e) {
  fail(String(e).split('\n').slice(0, 3).join(' '));
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  if (saved) await win.evaluate(async (s) => { state.settings = await api.setSettings(s); }, saved).catch(() => {});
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
console.log('speedtune smoke ok: the fastest mix was found and kept, chat, check and keep-alive carry it, settings that stop loading are dropped without failing the chat, and Stop saves nothing');
