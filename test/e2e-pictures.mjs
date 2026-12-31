// Pictures and handoffs (v0.74), after a field report: a stuck Qwen4 step went with its
// screenshots to a model that cannot read them, and the 400 answer ended the task. In the real
// app against scripted Ollama servers:
//  1. a conversation with a picture is not handed to a ⚡ model that cannot see; without a
//     picture the same handoff happens;
//  2. a step planned by a stand-in that cannot see goes out without the picture;
//  3. a model that refuses pictures gets the step again without them, and the task finishes.
// Run under a display: xvfb-run -a npm run test:e2e:pictures
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let flow = '';
const fail = (msg) => {
  console.error(`PICTURES SMOKE FAIL: ${flow}${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=PICTURES smoke::${String(flow + msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-pictures-'));
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const bad = { role: 'assistant', content: '', tool_calls: [{ function: { name: 'run_command', arguments: { command: 'exit 7' } } }] };
const done = { role: 'assistant', content: 'All done.' };
const ollama = async (models, answer) => {
  const chats = [];
  const s = http.createServer((req, res) => {
    const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/api/version') return json({ version: '0.40.26' });
    if (req.url === '/api/tags') return json({ models: models.map((name) => ({ name, size: 1e9 })) });
    if (req.url === '/api/ps') return json({ models: [] });
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url !== '/api/chat') return json({});
      const b = JSON.parse(body);
      chats.push({ model: b.model, pictures: b.messages.filter((m) => m.images?.length).length, text: JSON.stringify(b.messages) });
      const m = answer(chats.length, chats.at(-1));
      if (m.error) return json({ error: m.error }, 400);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.end(`${JSON.stringify({ message: m, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 50, eval_count: 5 })}\n`);
    });
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { chats, close: () => s.close(), url: `http://127.0.0.1:${s.address().port}` };
};
const REFUSAL = 'Multimodal data provided, but model does not support multimodal requests.';
const refuse = (n, c) => (c.pictures ? { error: REFUSAL } : done);
let everydayDoes = () => done;
const pc = await ollama(['qwen4:4b', 'qwen4:blind'], (n, c) => everydayDoes(n, c));
const big = await ollama(['qwen3-coder:30b'], refuse);

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const run = async (name, does, { picture = true, settings = {} } = {}) => {
  flow = `${name}: `;
  everydayDoes = does;
  pc.chats.length = 0;
  big.chats.length = 0;
  await win.evaluate(async ({ s, png }) => {
    state.settings = await api.setSettings({ planFirst: false, escalation: { failStreak: true, failStreakN: 2 }, model: 'qwen4:4b', ...s });
    newChat();
    if (png) state.conv.history.push({ role: 'user', content: 'this is how it looks', images: [{ mime: 'image/png', data: png }] }, { role: 'assistant', content: 'I see it.' });
    document.querySelector('#prompt').value = 'make it better';
    document.querySelector('#btn-send').onclick();
  }, { s: settings, png: picture ? PNG : null });
  await win.waitForFunction(() => state.conv?.display.length > 1 && !state.conv.busy, null, { timeout: 45_000 }).catch(() => fail('still running'));
  const errs = await win.evaluate(() => state.conv.display.filter((d) => d.t === 'error').map((d) => d.text));
  if (errs.length) fail(`the task ended with: ${errs.join(' | ')}`);
};
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ a, b, dir }) => {
    state.settings = await api.setSettings({
      provider: 'ollama', baseUrl: `${a}/v1`, modelPicked: true, agentMode: true, approvalMode: 'auto', stopRule: false, heavy: { enabled: false }, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false,
      ollamaNodes: [{ id: 'big', name: 'Big PC', baseUrl: b, enabled: true, highPerf: true }]
    });
    await openWorkspace(dir);
  }, { a: pc.url, b: big.url, dir: ws });

  const stuck = (n) => (n <= 2 ? bad : done);
  await run('stuck with a picture', stuck);
  if (big.chats.length) fail('the step went to a model that cannot see');
  if (pc.chats.length < 3 || !pc.chats.at(-1).pictures) fail(`the everyday model should go on with its picture: ${JSON.stringify(pc.chats.map((c) => c.pictures))}`);

  await run('stuck without a picture', stuck, { picture: false });
  if (!big.chats.length) fail('the handoff did not happen');

  await run('planned by a blind model', () => done, { settings: { planFirst: true, planWith: 'node', model: 'mystery-everyday:1b' } });
  if (!big.chats.length) fail('the node was not asked for the plan');
  if (big.chats.some((c) => c.pictures) || !/which you cannot see/.test(big.chats[0]?.text || '')) fail('the planner got the picture, or was not told about it');

  await run('refused pictures', refuse, { settings: { model: 'qwen4:blind' } });
  if (pc.chats.length !== 2 || pc.chats[0].pictures !== 1 || pc.chats[1].pictures) fail(`expected one refusal and one try without: ${JSON.stringify(pc.chats.map((c) => c.pictures))}`);
  if (!(await win.evaluate(() => state.conv.display.some((d) => d.t === 'notice' && /can't read pictures/.test(d.text))))) fail('nothing said about it');
} catch (e) {
  fail(String(e).split('\n').slice(0, 2).join(' '));
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  const watchdog = setTimeout(() => process.exit(process.exitCode || 0), 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  pc.close();
  big.close();
  fs.rmSync(ws, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log('pictures smoke ok: a step with a picture stayed with the model that sees, one without was handed off, a blind planner got words instead, and a refusal was repeated without the picture');
