// "Use this computer" (v0.73), in the real app with no Ollama on this PC and a scripted one on
// "Alien":
//  1. one click on Alien's row and a model: tasks, commit messages and summaries run there, the
//     top bar and status bar say so, and nothing complains about this PC's missing Ollama;
//  2. it survives a restart and Settings → Save;
//  3. the model menu lists Alien's models and switches between them;
//  4. Alien gone: QWS says so and offers this PC; back again, it is used again;
//  5. a model that is not there ends the task with its error, not a loop;
//  6. from a cloud provider: its API key does not go to Alien, and going back restores it;
//  7. "Use this PC again" brings back the provider, address and model from before.
// Run under a display: xvfb-run -a npm run test:e2e:usecomputer
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`USECOMPUTER SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=USECOMPUTER smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-usecomputer-'));
const chats = [];
const keys = [];
let gone = false;
const alien = http.createServer((req, res) => {
  if (gone) return void req.socket.destroy();
  if (req.headers.authorization) keys.push(req.headers.authorization);
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: [{ name: 'zz-other:1b', size: 1e9 }, { name: 'qwen4:35b-a3b', size: 24e9 }] });
  if (req.url === '/api/ps') return json({ models: [] });
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.url !== '/api/chat') return json({});
    const b = JSON.parse(body);
    chats.push(b);
    if (b.model === 'missing:1b') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end('{"error":"model \'missing:1b\' not found"}');
    }
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: { role: 'assistant', content: 'Answer from Alien.' }, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 50, eval_count: 5 })}\n`);
  });
});
await new Promise((r) => alien.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${alien.address().port}`;
const DEAD = 'http://127.0.0.2:9/v1'; // this PC's Ollama: none
const errors = [];
let app;
let win;
const start = async () => {
  app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', QWS_TAILSCALE: path.join(ws, 'none') } });
  win = await app.firstWindow();
  win.on('pageerror', (e) => errors.push(String(e)));
  win.on('dialog', (d) => d.accept().catch(() => {}));
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
};
const until = (fn, arg, what) => win.waitForFunction(fn, arg, { timeout: 20_000 }).catch(() => fail(what));
const text = (sel) => win.evaluate((s) => document.querySelector(s)?.textContent || '', sel);
const row = (label) => win.evaluate((l) => [...[...document.querySelectorAll('#nodes-list .mcp-item')].find((r) => r.textContent.includes('Alien')).querySelectorAll('button')].find((b) => b.textContent === l).click(), label);
const menu = (label) => win.evaluate((l) => { const m = [...document.querySelectorAll('#ctx-menu .mi')].find((x) => x.textContent.includes(l)); m?.click(); return !!m; }, label);
const menuOpen = (label) => until((l) => !document.querySelector('#ctx-menu').classList.contains('hidden') && document.querySelector('#ctx-menu').textContent.includes(l), label, `no "${label}" in the menu`);
const say = async (t) => {
  const n = chats.length;
  await win.evaluate((x) => { newChat(); document.querySelector('#prompt').value = x; document.querySelector('#btn-send').onclick(); }, t);
  await until(() => state.conv?.display.length > 1 && !state.conv.busy, null, 'the task did not end');
  return chats.slice(n);
};
const complaints = () => win.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).filter((t) => /Can't reach Ollama|isn't downloaded/.test(t)));

try {
  await start();
  await win.evaluate(async ({ dead, dir }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: dead, model: 'local:7b', modelPicked: true, agentMode: false, contextLength: 32768 });
    await openWorkspace(dir);
    openSettings();
    selectSettingsPage('Ollama nodes');
  }, { dead: DEAD, dir: ws });

  // 1. add it, then one click (without Save)
  await win.evaluate((u) => { document.querySelector('#node-new-name').value = 'Alien'; document.querySelector('#node-new-url').value = u; document.querySelector('#node-add-btn').onclick(); }, url);
  await row('Use this computer');
  await menuOpen('qwen4:35b-a3b');
  if (!(await win.evaluate(() => document.querySelector('#ctx-menu .mi').textContent.includes('qwen4:35b-a3b')))) fail('the best model should lead');
  await menu('qwen4:35b-a3b');
  await until(() => document.querySelector('#model-name').textContent === 'qwen4:35b-a3b · Alien' && /Working on Alien/.test(document.querySelector('#sb-nodes').textContent), null, `the bars do not name Alien: ${await text('#model-name')}`);
  await until(() => document.querySelector('#conn-dot').classList.contains('ok'), null, 'the connection dot is not green');
  if (!/does the work/.test(await text('#nodes-list'))) fail('the row does not say it does the work');
  if (process.env.SHOT) {
    await win.waitForTimeout(300);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    fs.writeFileSync(process.env.SHOT, Buffer.from(png, 'base64'));
  }
  await win.evaluate(() => document.querySelector('#s-save').onclick()); // 2. Save keeps it
  const got = await say('hello');
  if (got.length !== 1 || got[0].model !== 'qwen4:35b-a3b') fail(`the task did not run on Alien: ${JSON.stringify(got.map((g) => g.model))}`);
  const n = chats.length;
  const draft = await win.evaluate(() => draftText('s', 'u', 'FALLBACK'));
  await win.evaluate(() => generateCommitMessage('diff', 'M a').catch(() => {}));
  if (draft !== 'Answer from Alien.' || chats.length !== n + 2) fail(`drafts and commit messages should run there too: ${draft}, ${chats.length - n}`);
  if ((await complaints()).length) fail(`complaints about this PC: ${await complaints()}`);

  // 2. restart
  await app.close();
  await start();
  await until(() => document.querySelector('#model-name').textContent === 'qwen4:35b-a3b · Alien' && document.querySelector('#conn-dot').classList.contains('ok'), null, 'forgotten after a restart');
  await win.waitForTimeout(500);
  if ((await complaints()).length) fail(`complaints after a restart: ${await complaints()}`);

  // 3. the model menu
  await win.evaluate(() => document.querySelector('#btn-model').onclick({ currentTarget: document.querySelector('#btn-model') }));
  await menuOpen('on Alien');
  await menu('zz-other:1b');
  await until(() => document.querySelector('#model-name').textContent === 'zz-other:1b · Alien', null, 'the menu did not switch the model');
  if ((await say('again'))[0]?.model !== 'zz-other:1b') fail('the switched model was not used');

  // 4. gone, and back
  gone = true;
  await win.evaluate(() => checkConnection());
  await until(() => /Alien can't be reached/.test(document.querySelector('#toasts').textContent) && /Alien can't be reached/.test(document.querySelector('#sb-nodes').textContent), null, 'nothing said about Alien being gone');
  gone = false;
  await win.evaluate(() => [...document.querySelectorAll('#toasts button')].find((b) => b.textContent === 'Try again').click());
  await until(() => /Working on Alien/.test(document.querySelector('#sb-nodes').textContent) && !/can't be reached/.test(document.querySelector('#toasts').textContent), null, 'Alien back was not noticed');

  // 5. a model Alien does not have
  await win.evaluate(async () => { state.settings = await api.setSettings({ model: 'missing:1b' }); });
  const tries = await say('with a model that is gone');
  if (tries.length > 2) fail(`asked ${tries.length} times for a model that is not there`);
  if (!(await win.evaluate(() => state.conv.display.some((d) => d.t === 'error' && /not found/.test(d.text))))) fail('the missing model\'s error was not shown');
  await win.evaluate(async () => { state.settings = await api.setSettings({ model: 'zz-other:1b' }); });

  // 7. back to this PC
  await win.evaluate(() => { openSettings(); selectSettingsPage('Ollama nodes'); });
  await row('Use this PC again');
  await until(() => document.querySelector('#model-name').textContent === 'local:7b', null, 'the old model did not come back');
  const s = await win.evaluate(() => api.getSettings());
  if (s.workOn || s.baseUrl !== DEAD || s.provider !== 'ollama' || s.workPrev) fail(`after going back: ${JSON.stringify([s.workOn, s.baseUrl, s.provider, s.workPrev])}`);
  if (await win.evaluate(() => document.querySelector('#s-model').value) !== 'local:7b') fail('the open form still holds Alien\'s model');

  // 6. from a cloud provider
  await win.evaluate(async () => {
    state.settings = await api.setSettings({ provider: 'gemini', baseUrl: 'http://127.0.0.2:9/gemini', model: 'gemini-x', apiKey: 'cloud-secret' });
    await useComputer(Nodes.normalizeNodes(state.settings).find((n) => n.name === 'Alien'), 'zz-other:1b');
  });
  if ((await say('from the cloud'))[0]?.model !== 'zz-other:1b') fail('Alien did not take over from the cloud provider');
  if (keys.length) fail(`the cloud key went to Alien: ${keys[0]}`);
  await win.evaluate(() => useThisPc());
  const g = await win.evaluate(() => api.getSettings());
  if (g.provider !== 'gemini' || g.model !== 'gemini-x' || g.apiKey !== 'cloud-secret' || g.baseUrl !== 'http://127.0.0.2:9/gemini') fail(`the cloud setup did not come back: ${g.provider} ${g.model} ${g.baseUrl}`);
} catch (e) {
  fail(String(e).split('\n').slice(0, 2).join(' '));
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  const watchdog = setTimeout(() => process.exit(process.exitCode || 0), 20_000);
  watchdog.unref();
  await app?.close().catch(() => {});
  clearTimeout(watchdog);
  alien.close();
  fs.rmSync(ws, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log('usecomputer smoke ok: one click put Alien to work for tasks, drafts and commit messages, it survived Save and a restart, its models are in the menu, its absence was explained, and this PC came back as it was');
