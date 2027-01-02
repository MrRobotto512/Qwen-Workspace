// Working on another PC (v0.90), with two real QWS: one is paired with the other by the same six
// digits; then, from its window, a message starts a task there, an approval and a question are
// answered, a file is made there and not here, a project is made and a chat opened; the switch
// tells when a PC waits; the keys of the window below do nothing; and what was paired with a code
// before (v0.89) is offered to be paired anew, without the code.
// Run under a display: xvfb-run -a npm run test:e2e:peers
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`PEERS SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=PEERS smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const dirs = ['here', 'there', 'made'].map((n) => fs.mkdtempSync(path.join(os.tmpdir(), `qw-${n}-`)));
const [wsHere, wsThere, made] = dirs;
fs.mkdirSync(path.join(wsThere, 'src'));
fs.writeFileSync(path.join(wsThere, 'src', 'lamp.js'), 'const lamp = 1;\n');
fs.writeFileSync(path.join(wsThere, '.env'), 'TOKEN=abc\n');
fs.writeFileSync(path.join(wsHere, 'here.js'), 'const here = 1;\n');
const sse = (res, events) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`); res.write('data: [DONE]\n\n'); res.end(); };
const call = (id, name, args) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }];
const say = (t) => [{ choices: [{ delta: { content: t }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
const long = `${Array.from({ length: 120 }, (_, i) => `echo line ${i}`).join(' && ')} && echo made > made-there.txt`;
const SCRIPT = [() => call('c1', 'run_command', { command: long }), () => call('c2', 'ask_user', { questions: [{ question: 'Which color?', options: ['Teal', 'Red'] }] }), () => call('c3', 'write_file', { path: 'src/new.js', content: 'const teal = 1;\n' }), () => say('**All done** <img src=x onerror="document.title=1"> on the other PC.\n```js path=evil.js\nalert(1)\n```\n')];
let turn = 0;
const bodies = [];
const model = http.createServer((req, res) => {
  if (req.method !== 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"data":[{"id":"peer-mock"}]}'); }
  let b = '';
  req.on('data', (d) => (b += d));
  req.on('end', () => { bodies.push(JSON.parse(b)); sse(res, (SCRIPT[turn++] || (() => say('More.')))()); });
});
await new Promise((r) => model.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${model.address().port}/v1`;
const errors = [];
const start = async (as, port) => {
  const app = await electron.launch({ as, args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', QWS_SHARE_PORT: String(port), QWS_PROJECTS: made } });
  const win = await app.firstWindow();
  win.on('pageerror', (e) => errors.push(`${as}: ${e}`));
  win.on('dialog', (d) => d.accept().catch(() => {}));
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  return { app, win };
};
const set = (win, b, dir) => win.evaluate(async ({ b, dir }) => {
  state.settings = await api.setSettings({ provider: 'custom', baseUrl: b, model: 'peer-mock', modelPicked: true, contextLength: 32768, agentMode: true, approvalMode: 'ask', planFirst: false, reviewPass: false, lessonsEnabled: false, skillWriter: false, heavy: { enabled: false }, monitorShare: { enabled: true } });
  await openWorkspace(dir, true);
}, { b, dir });
const button = (win, re, root = 'body') => win.evaluate(([src, r]) => { const b = [...document.querySelectorAll(`${r} button`)].find((x) => new RegExp(src).test(x.textContent) && !x.disabled && x.getClientRects().length); if (b) b.click(); return !!b; }, [re.source, root]);
const press = async (win, re, root, ms = 12_000) => { for (const t = Date.now(); Date.now() - t < ms; await win.waitForTimeout(120)) if (await button(win, re, root)) return; throw new Error(`no button ${re} in ${root || 'the window'}: ${(await win.evaluate((r) => document.querySelector(r || 'body')?.innerText || '', root)).slice(0, 400)}`); };
const shows = (win, re, root = 'body', ms = 12_000) => win.waitForFunction(([src, r]) => new RegExp(src).test(document.querySelector(r)?.innerText || ''), [re.source, root], { timeout: ms }).catch(async () => { throw new Error(`not shown: ${re} in ${root}: ${(await win.evaluate((r) => document.querySelector(r)?.innerText || '', root)).slice(-600)}`); });
const shot = async (win, n) => { if (process.env.SHOT) { await win.waitForTimeout(300); await win.screenshot({ path: `${process.env.SHOT}-${n}.png` }); } };
let a, b;
try {
  [a, b] = await Promise.all([start('robot', 8961), start('alien', 8962)]);
  await Promise.all([set(a.win, base, wsHere), set(b.win, base, wsThere)]);
  await a.win.evaluate(async () => { state.settings = await api.setSettings({ pairAgain: [{ name: 'Alien', host: '127.0.0.1' }] }); });

  await a.win.evaluate(() => document.querySelector('#btn-pc').click());
  await shows(a.win, /Alien[^]*pair again/, '#pc-menu');
  await press(a.win, /Alien/, '#pc-menu');
  await a.win.evaluate(() => { const i = document.querySelector('.toast[data-key="peer-add"] input'); if (i.value !== '127.0.0.1') throw new Error(`address: ${i.value}`); i.value = '127.0.0.1:8962'; });
  await press(a.win, /Connect/, '.toast[data-key="peer-add"]');
  await shows(b.win, /wants to show your QWS monitor/, '#toasts');
  await shows(a.win, /is asking[^]*\d{3} \d{3}/, '#toasts');
  const pin = async (w) => /(\d{3} \d{3})/.exec(await w.evaluate(() => document.querySelector('#toasts').innerText))?.[1];
  if ((await pin(a.win)) !== (await pin(b.win))) fail(`different digits: ${await pin(a.win)} and ${await pin(b.win)}`);
  await shot(a.win, 'pair');
  await press(b.win, /Allow everything/);
  await shows(a.win, /Did .* show this same number/, '#toasts');
  await a.win.waitForTimeout(700);
  await press(a.win, /Yes, the same/);
  await shows(a.win, /You are working on/, '#peer-bar');
  await shows(a.win, new RegExp(path.basename(wsThere)), '.pv-side');
  if (await a.win.evaluate(() => document.querySelector('#layout').getClientRects().length)) fail('this PC\'s own window is still shown');

  // A message there starts a task there.
  await a.win.evaluate(() => { const t = document.querySelector('.pv-in textarea'); t.value = 'make it'; t.dispatchEvent(new Event('input')); });
  await press(a.win, /^Send$/, '.pv-in');
  await shows(a.win, /Run this command\?[^]*echo line 0/, '.pv-ask');
  await shows(a.win, /make it/, '.pv-log');
  if (!/Scroll to the end first/.test(await a.win.evaluate(() => document.querySelector('.pv-ask').innerText))) fail('a long command can be run without being read');
  await shot(a.win, 'ask');
  await a.win.evaluate(() => { const p = document.querySelector('.pv-ask pre'); p.scrollTop = p.scrollHeight; });
  await a.win.waitForTimeout(700);
  await press(a.win, /^Run on /, '.pv-ask');
  await a.win.waitForTimeout(600);
  await button(a.win, /^Press again: run on/, '.pv-ask'); // only with a warning
  await shows(a.win, /Which color\?/, '.pv-ask', 20_000);
  if (!fs.existsSync(path.join(wsThere, 'made-there.txt')) || fs.existsSync(path.join(wsHere, 'made-there.txt'))) fail('the command did not run there, or it ran here');

  // Back here: the switch says that the other PC waits.
  await press(a.win, /Back to this PC/);
  await a.win.waitForFunction(() => document.querySelector('#pc-badge').textContent === '1', null, { timeout: 15_000 }).catch(() => fail('nothing says that the other PC waits'));
  if (!(await a.win.evaluate(() => document.querySelector('#layout').getClientRects().length))) fail('this PC\'s window did not come back');
  await a.win.evaluate(() => document.querySelector('#btn-pc').click());
  await shows(a.win, /waiting for your answer/, '#pc-menu');
  await shot(a.win, 'menu');
  const name = os.hostname().replace(/[^\p{L}\p{N} ._'()-]/gu, '');
  await press(a.win, new RegExp(name.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '#pc-menu');
  await shows(a.win, /Which color\?/, '.pv-ask');
  await a.win.waitForTimeout(600);
  await press(a.win, /^Teal$/, '.pv-ask');
  await press(a.win, /^Send$/, '.pv-ask');
  await shows(a.win, /Create|new\.js/, '.pv-ask', 20_000);
  await a.win.waitForTimeout(600);
  await press(a.win, /^(Allow|Run) on|^Press again/, '.pv-ask');
  await shows(a.win, /All done/, '.pv-log', 20_000);
  if (!bodies.some((x) => JSON.stringify(x.messages).includes('Teal'))) fail('the answer did not arrive');
  if (await a.win.evaluate(() => !!document.querySelector('.pv-log [onerror], .pv-log script') || document.title === '1' || !document.querySelector('.pv-log strong'))) fail('the text of the other PC became a page, or no Markdown');
  const tools = await a.win.evaluate(() => document.querySelector('.pv-log .codeblock')?.innerText || '');
  if (!/Copy/.test(tools) || /Insert|Apply/.test(tools)) fail(`code of the other PC: ${tools}`);
  await shot(a.win, 'done');

  // Its files: the folders, one of them read in an editor that only shows, what changed, a search.
  await press(a.win, /^Files$/, '.pv-seg');
  await shows(a.win, /src[^]*made-there\.txt/, '.pv-list');
  if (/here\.js/.test(await a.win.evaluate(() => document.querySelector('.pv-list').innerText))) fail('files of this PC are shown as its own');
  await press(a.win, /src/, '.pv-list');
  await press(a.win, /lamp\.js/, '.pv-list');
  await a.win.waitForFunction(() => monaco.editor.getEditors().some((e) => e.getModel()?.getValue() === 'const lamp = 1;\n' && e.getOption(monaco.editor.EditorOption.readOnly)), null, { timeout: 12_000 });
  fs.writeFileSync(path.join(wsThere, 'src', 'lamp.js'), 'const lamp = 2;\n');
  await a.win.waitForFunction(() => monaco.editor.getEditors().some((e) => e.getModel()?.getValue() === 'const lamp = 2;\n'), null, { timeout: 15_000 }).catch(() => fail('a file that changes there does not change here'));
  await shot(a.win, 'file');
  // An open folder gets another name there: it goes, the rest of the tree stays.
  fs.mkdirSync(path.join(wsThere, 'old'));
  await press(a.win, /old/, '.pv-list', 15_000);
  await a.win.waitForTimeout(800);
  fs.renameSync(path.join(wsThere, 'old'), path.join(wsThere, 'renamed'));
  await shows(a.win, /renamed[^]*src/, '.pv-list', 15_000);
  if (/\bold\b|not in the project/.test(await a.win.evaluate(() => document.querySelector('.pv-list').innerText))) fail('a renamed folder spoils the tree');
  await press(a.win, /^\.env$/, '.pv-list');
  await shows(a.win, /holds secrets/, '.pv-middle');
  await press(a.win, /^Changes$/, '.pv-seg');
  await press(a.win, /new\.js/, '.pv-list');
  await a.win.waitForFunction(() => monaco.editor.getDiffEditors().some((e) => e.getModel()?.modified.getValue() === 'const teal = 1;\n' && e.getModel().original.getValue() === ''), null, { timeout: 12_000 });
  await shot(a.win, 'changes');
  await a.win.keyboard.press('Control+p');
  await a.win.keyboard.type('lamp');
  await shows(a.win, /lamp\.js\s+src/, '.pv-list');
  if (await a.win.evaluate(() => state.tabs.length)) fail('a file was opened in this PC\'s own editor');
  await press(a.win, /^Chats$/, '.pv-seg');

  // The keys of the window below do nothing here; a new project and a new chat are there.
  const before = await a.win.evaluate(() => state.conv.id);
  await a.win.keyboard.press('Control+n');
  if ((await a.win.evaluate(() => state.conv.id)) !== before) fail('Ctrl+N made a chat on this PC');
  await press(a.win, /\+ New/, '.pv-side .pv-h:nth-of-type(1)');
  await shows(a.win, /Nothing was written here yet/, '.pv-log');
  await a.win.evaluate(() => [...document.querySelectorAll('.pv-side .pv-h button')].at(-1).click());
  await a.win.evaluate(() => { document.querySelector('.toast[data-key="peer-project"] input').value = 'Nemo'; });
  await press(a.win, /^Only on/, '.toast[data-key="peer-project"]');
  await shows(a.win, /Nemo\s+open/, '.pv-side');
  await a.win.waitForFunction(() => document.querySelectorAll('.pv-tab').length === 1, null, { timeout: 12_000 }).catch(() => fail('files of the old project stay open'));
  if (!fs.existsSync(path.join(made, 'Nemo'))) fail('the project was not made there');
  if ((await a.win.evaluate(() => state.ws.root)) !== wsHere) fail('the project was opened here');

  // Removed there: nothing more, and it says so. Gone: it says that, too.
  await b.win.evaluate(async () => { for (const d of (await api.monitorShare()).devices) await api.monitorShareForget(d.id); });
  await shows(a.win, /does not know this PC any more/, '#peer-bar');
  await press(a.win, /Back to this PC/);
  await a.win.evaluate(() => document.querySelector('#btn-pc').click());
  await shows(a.win, /Pair it again/, '#pc-menu');
  const saved = JSON.parse(fs.readFileSync(path.join(await a.app.evaluate(({ app }) => app.getPath('userData')), 'settings.json'), 'utf8'));
  if (saved.pairAgain?.length) fail('a PC that was paired again is still offered');
} catch (e) {
  fail(String(e).split('\n').slice(0, 3).join(' '));
  await a?.win && shot(a.win, 'fail');
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  const watchdog = setTimeout(() => process.exit(process.exitCode || 0), 20_000);
  watchdog.unref();
  await Promise.all([a?.app.close().catch(() => {}), b?.app.close().catch(() => {})]);
  clearTimeout(watchdog);
  model.closeAllConnections?.();
  model.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log('peers smoke ok: paired by the same digits, a task, an approval and a question on the other PC from this one, a project made there, the switch tells who waits, and this PC stayed as it was');
