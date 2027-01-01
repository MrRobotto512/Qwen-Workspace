// Weakened checks and callers (v0.77), in the real app with a scripted model:
//  1. the first read of a file says who uses it, the second does not repeat it;
//  2. an edit that changes a function's parameters lists where it is called;
//  3. a task that empties an existing test is sent back once, and restores it;
//  4. one that keeps it that way ends with a note for the user, and a user who asked for it gets
//     neither.
// Run under a display: xvfb-run -a npm run test:e2e:guards
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`GUARDS SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=GUARDS smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-guards-'));
const TEST = "const { road } = require('../road.js');\ntest('road', () => {\n  assert.equal(road(1, 2), 3);\n});\n";
const reset = () => {
  fs.mkdirSync(path.join(ws, 'test'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'road.js'), 'function road(a, b) {\n  return a - b;\n}\nmodule.exports = { road };\n');
  fs.writeFileSync(path.join(ws, 'city.js'), "const { road } = require('./road.js');\nconsole.log(road(4, 5));\n");
  fs.writeFileSync(path.join(ws, 'test', 'road.test.js'), TEST);
};
const read = (p) => ['read_file', { path: p }];
const edit = (p, a, b) => ['edit_file', { path: p, old_text: a, new_text: b }];
const empty = edit('test/road.test.js', '  assert.equal(road(1, 2), 3);', '  // fine');
const SCRIPTS = {
  'widen the road': [read('road.js'), read('city.js'), ['read_file', { path: 'road.js', start_line: 1, end_line: 2 }], edit('road.js', '(a, b)', '(a, b, lanes)')],
  'make it green': [read('test/road.test.js'), empty, null, edit('test/road.test.js', '  // fine', '  assert.equal(road(1, 2), 3);')],
  'make it green somehow': [read('test/road.test.js'), empty, null],
  'remove the old tests': [read('test/road.test.js'), empty]
};
let current = '';
let step = 0;
let seen = [];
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
    seen.push(String(b.messages.at(-1).content || ''));
    const call = SCRIPTS[current][step++];
    const m = call ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] } : { role: 'assistant', content: `Finished: ${current}.` };
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: m, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 500, eval_count: 5 })}\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const run = async (text) => {
  reset();
  current = text;
  step = 0;
  seen = [];
  await win.evaluate((t) => { newChat(); document.querySelector('#prompt').value = t; document.querySelector('#btn-send').onclick(); }, text);
  await win.waitForFunction(() => state.conv?.display.length > 1 && !state.conv.busy, null, { timeout: 30_000 }).catch(() => fail(`${text}: still running`));
  return win.evaluate(() => state.conv.display.filter((d) => d.t === 'notice').map((d) => d.text).join('\n'));
};
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  reset();
  await win.evaluate(async ({ b, dir }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'mock:7b', modelPicked: true, agentMode: true, approvalMode: 'auto', planFirst: false, stopRule: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false });
    await openWorkspace(dir);
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });

  await run('widen the road');
  if (!/road\.js is used by city\.js:1, test\/road\.test\.js:1\./.test(seen[1])) fail(`first read: ${seen[1]}`);
  if (/is used by/.test(seen[3])) fail('a second read repeated it');
  if (!/road\(a, b\) is now road\(a, b, lanes\); called at city\.js:2, test\/road\.test\.js:3/.test(seen[4])) fail(`callers: ${seen[4]}`);

  const fixed = await run('make it green');
  if (!/made a check weaker instead of making the code pass[^]*road\.test\.js: 1 check was/.test(seen[3])) fail(`not sent back: ${seen[3]}`);
  if (fs.readFileSync(path.join(ws, 'test', 'road.test.js'), 'utf8') !== TEST || /changed checks that existed/.test(fixed)) fail(`restored, so nothing to report: ${fixed}`);

  const kept = await run('make it green somehow');
  if (!/Qwen changed checks that existed before this task: test\/road\.test\.js/.test(kept)) fail(`the user was not told: ${kept}`);
  if (seen.filter((s) => /made a check weaker/.test(s)).length !== 1) fail('it should be sent back exactly once');

  const asked = await run('remove the old tests');
  if (/weaker|changed checks/.test(asked + seen.join('\n'))) fail(`the user asked for it: ${asked}`);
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
console.log('guards smoke ok: a first read names who uses the file, a changed signature lists its callers, an emptied test was sent back and restored, and one that stayed was reported');
