// A command that wrecks a file (v0.81), from a field report: Qwen cut one function out of a
// 2,300-line page with node -e and wrote only that piece back, some sixty times. In the real app
// with a scripted model that runs the same kind of command:
//  1. the page is put back, Qwen and the user are told, and the command is not run a fourth time;
//     a model that then uses edit_file finishes the task;
//  2. one that never stops is stopped after a few refusals;
//  3. a command that changes part of a file is shown under Changes and reaches the open tab, and a
//     file changed from outside is read as it is on disk, not as the tab shows it;
//  4. a big open page goes along with its start only.
// Run under a display: xvfb-run -a npm run test:e2e:wiped
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`WIPED SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=WIPED smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-wiped-'));
const page = path.join(ws, 'page.html');
const whole = `${Array.from({ length: 900 }, (_, i) => `<p>line ${i + 1} of the page, with some words on it</p>`).join('\n')}\nfunction place(){\n  queue(name, ()=>({x:1}));\n}\n// ==== END\n`;
fs.writeFileSync(path.join(ws, 'cut.js'), "const fs=require('fs');let s=fs.readFileSync('page.html','utf8');const i=s.indexOf('function place');const j=s.indexOf('// ==== END');fs.writeFileSync('page.html',s.slice(i,j));console.log('ok')\n");
fs.writeFileSync(path.join(ws, 'part.js'), "const fs=require('fs');fs.writeFileSync('page.html',fs.readFileSync('page.html','utf8').replace('<p>line 5 of','<p>line FIVE of'));console.log('ok')\n");
const cut = ['run_command', { command: 'node cut.js' }];
const edit = ['edit_file', { path: 'page.html', old_text: 'queue(name, ()=>({x:1}));', new_text: 'queue(name, {x:1});' }];
const seen = [];
let mode = '';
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
    const last = String(b.messages.at(-1).content || '');
    seen.push({ last, all: JSON.stringify(b.messages), calls: b.messages.filter((m) => m.tool_calls).length });
    const n = seen.length;
    let call = cut;
    if (mode === 'learns') call = seen.some((s) => s.edited) ? null : /in circles/.test(last) ? edit : cut;
    if (mode === 'part') call = [['run_command', { command: 'node part.js' }], ['read_file', { path: 'page.html', start_line: 1, end_line: 8 }], null][n - 1];
    if (mode === 'open') call = null;
    if (call === edit) seen.at(-1).edited = true;
    const m = call ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] } : { role: 'assistant', content: 'It is done.' };
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: m, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 1000, eval_count: 5 })}\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const run = async (m) => {
  mode = m;
  seen.length = 0;
  await win.evaluate(() => { newChat(); document.querySelector('#prompt').value = 'change the call'; document.querySelector('#btn-send').onclick(); });
  await win.waitForFunction(() => state.conv?.display.length > 1 && !state.conv.busy, null, { timeout: 40_000 }).catch(() => fail(`${m}: still running after ${seen.length} steps`));
  return win.evaluate(() => ({ status: state.conv.status, text: document.querySelector('#messages').innerText, errors: state.conv.display.filter((d) => d.t === 'error').map((d) => d.text), changes: [...state.conv.changes.keys()] }));
};
const disk = () => fs.readFileSync(page, 'utf8');
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  fs.writeFileSync(page, whole);
  await win.evaluate(async ({ b, dir }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'mock:7b', modelPicked: true, contextLength: 32000, temperature: 0.2, agentMode: true, approvalMode: 'auto', followAgent: false, planFirst: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false, includeCurrentFile: true });
    await openWorkspace(dir);
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });

  // 1. wrecked, put back, and told
  const ok = await run('learns');
  if (!/replaced page\.html \(904 lines\) with only 3 lines[^]*put the file back[^]*edit_file/.test(seen[1]?.last || '')) fail(`what Qwen was told: ${seen[1]?.last.slice(0, 500)}`);
  const at = seen.findIndex((s) => /same command in circles/.test(s.last));
  if (at !== 4 || seen[at].calls !== 1) fail(`helped at request ${at + 1} with ${seen[at]?.calls} calls left in view`);
  if (disk() !== whole.replace('()=>({x:1})', '{x:1}') || ok.status !== 'done') fail(`the page afterwards: ${disk().length} characters, ${JSON.stringify(ok).slice(0, 400)}`);
  if (!/A command had replaced page\.html with 3 lines; QWS put the file back/.test(ok.text)) fail('the user was not told');

  // 2. never stops
  const before = disk();
  const bad = await run('never stops');
  if (seen.length > 8 || disk() !== before) fail(`${seen.length} steps, page ${disk() === before ? 'kept' : 'wrecked'}`);
  if (!/kept running the same command \(node cut\.js\) with the same outcome/.test(bad.errors.join())) fail(`the message: ${JSON.stringify(bad.errors)}`);

  // 3. a real change, with the page open
  await win.evaluate(() => openFile('page.html'));
  const part = await run('part');
  if (!/files changed by this command: page\.html \(904 → 904 lines\)/.test(seen[1]?.last || '')) fail(`the change was not named: ${seen[1]?.last.slice(0, 300)}`);
  if (!/line FIVE of/.test(seen[2]?.last || '') || !part.changes.includes('page.html')) fail(`read after it: ${seen[2]?.last.slice(0, 300)} ${part.changes}`);
  if (!(await win.evaluate(() => findTab('page.html').model.getValue().includes('line FIVE of')))) fail('the open tab shows the old page');
  fs.writeFileSync(page, disk().replace('line FIVE of', 'line OUTSIDE of'));
  await run('part');
  if (!/line OUTSIDE of/.test(seen[2]?.last || '')) fail(`a change from outside was not seen: ${seen[2]?.last.slice(0, 200)}`);

  // 4. a big open page
  await run('open');
  if (!/File: page\.html/.test(seen[0].all) || !/lines 1-\d+ of 905; find the rest/.test(seen[0].all) || /line 700 of/.test(seen[0].all)) fail('the whole page went along');

  // 5. a command that prints without end
  fs.writeFileSync(path.join(ws, 'flood.js'), "const t='/c/some/long/path/of/a/file\\n'.repeat(400);const go=()=>{while(process.stdout.write(t));process.stdout.once('drain',go)};go();\n");
  const t0 = Date.now();
  const flood = await win.evaluate(() => api.runCommand('node flood.js', 60_000, 'x'));
  if (!/printed more than 50 MB/.test(flood.output) || Date.now() - t0 > 30_000) fail(`the flood: ${Date.now() - t0} ms, ${flood.output.slice(-200)}`);
  const shown = await win.evaluate(() => document.querySelector('#term-out').textContent.length);
  if (shown > 450_000) fail(`the terminal holds ${shown} characters`);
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
}
if (process.exitCode) process.exit(process.exitCode);
console.log('wiped smoke ok: a wrecked page was put back and both were told, the repeats stopped, changes by commands show in Changes and the open tab, files are read from disk, a big page sends its start only, and a flood of output was stopped with the window alive');
