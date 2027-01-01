// The step limit that grows while the work is moving (v0.67), in the real app:
//  1. with the limit at 10, a task whose every step writes a new file runs past step 10, says
//     once that it kept going, never gets the "last step" reminder, and finishes on its own;
//  2. a task that runs the same command with the same output over and over still stops at 10,
//     with a notice that says its last steps made no new changes;
//  3. write, failing test, write, failing test … (how fixing goes) also runs past 10 and finishes;
//  4. new work for 12 steps, then the same command again and again: kept going past 10, stopped
//     at 20, and the notice says it kept going and then stopped making new changes.
// Run under a display: xvfb-run -a npm run test:e2e:stepbudget
// (The looping commands say "sleep": waiting commands may repeat, others are stopped sooner by cmdrepeat.js.)
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`STEPBUDGET SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=STEPBUDGET smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-stepbudget-'));
const at = (p) => path.join(ws, p);

const sse = (res, events) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
};
const call = (id, name, args) => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
];
const say = (text) => [{ choices: [{ delta: { content: text }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
const WORK_STEPS = 15;
const userText = (b) => (b.messages || []).filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
const bodies = { work: [], loop: [], fix: [], fade: [] };
const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('{"data":[{"id":"stepbudget-mock"}]}');
  }
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const b = JSON.parse(body);
    const u = userText(b);
    if (/write the parts/.test(u)) {
      const n = bodies.work.push(b);
      return sse(res, n <= WORK_STEPS ? call(`w${n}`, 'write_file', { path: `part${n}.txt`, content: `part ${n}\n` }) : say('All parts written.'));
    }
    if (/fix the parts/.test(u)) {
      const n = bodies.fix.push(b);
      if (n > 16) return sse(res, say('All parts fixed.'));
      return sse(res, n % 2 ? call(`f${n}`, 'write_file', { path: `fix${n}.txt`, content: `fix ${n}\n` }) : call(`f${n}`, 'run_command', { command: `node -e "console.error('case ${n} failed');process.exit(1)"` }));
    }
    if (/fade out/.test(u)) {
      const n = bodies.fade.push(b);
      return sse(res, n <= 12 ? call(`d${n}`, 'write_file', { path: `fade${n}.txt`, content: `fade ${n}\n` }) : call(`d${n}`, 'run_command', { command: `node -e "console.log('sleep 8')"` }));
    }
    if (/check the build/.test(u)) {
      const n = bodies.loop.push(b);
      return sse(res, call(`c${n}`, 'run_command', { command: `node -e "console.log('sleep 7')"` }));
    }
    sse(res, say('ok'));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/v1`;

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
let saved = null;

const send = (text) => win.evaluate((t) => { document.querySelector('#prompt').value = t; document.querySelector('#btn-send').onclick(); }, text);
const idle = () => win.waitForFunction(() => !state.conv?.busy, null, { timeout: 120_000 });

try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  saved = await win.evaluate(() => api.getSettings());
  await win.evaluate((b) => {
    openSettings();
    document.querySelector('#s-provider').value = 'custom';
    document.querySelector('#s-baseUrl').value = b;
    document.querySelector('#s-apiKey').value = '';
    document.querySelector('#s-model').value = 'stepbudget-mock';
    document.querySelector('#s-agentMode').checked = true;
    document.querySelector('#s-approvalMode').value = 'auto';
    document.querySelector('#s-maxSteps').value = '10';
    document.querySelector('#s-heavy-enabled').checked = false;
    document.querySelector('#s-reviewPass').checked = false;
    document.querySelector('#s-planFirst').checked = false;
    document.querySelector('#s-lessonsEnabled').checked = false;
    document.querySelector('#s-skillWriter').checked = false;
    document.querySelector('#s-checksGate').checked = false;
    settingsNodes = settingsNodes.filter((n) => n.id === 'this-pc').map((n) => ({ ...n, enabled: true, highPerf: false }));
    return document.querySelector('#s-save').onclick();
  }, base);
  await win.evaluate(async () => { state.settings = await api.setSettings({ escalation: { failStreak: false } }); });
  const max = await win.evaluate(() => state.settings.maxSteps);
  if (Number(max) !== 10) fail(`the step limit did not save as 10: ${max}`);
  await win.evaluate(async (dir) => { await openWorkspace(dir); newChat(); }, ws);

  // 1. new work every step: past the limit, finishes
  await send('write the parts');
  await win.waitForFunction(() => [...document.querySelectorAll('.msg.assistant .md')].some((e) => e.textContent.includes('All parts written.')), null, { timeout: 120_000 })
    .catch(() => fail(`the moving task never finished (${bodies.work.length} requests)`));
  await idle().catch(() => {});
  for (let i = 1; i <= WORK_STEPS; i++) if (!fs.existsSync(at(`part${i}.txt`))) fail(`part${i}.txt was not written`);
  const one = await win.evaluate(() => document.querySelector('#chat')?.innerText || document.body.innerText);
  if (/stopped after/.test(one)) fail('the moving task got a stop notice');
  const kept = (one.match(/Still making changes — Qwen keeps going past the 10-step limit \(up to 100 steps/g) || []).length;
  if (kept !== 1) fail(`the keep-going note should show once, saw ${kept}`);
  if (bodies.work.some((b) => /This is your last step/.test(userText(b)))) fail('the moving task was told to finish now');

  // 2. the same command, the same output: stops at 10
  await win.evaluate(() => newChat());
  await send('check the build');
  await win.waitForFunction(() => document.querySelector('.stop-notice'), null, { timeout: 120_000 })
    .catch(() => fail(`the looping task never stopped (${bodies.loop.length} requests)`));
  await idle().catch(() => {});
  if (bodies.loop.length !== 10) fail(`the looping task should take 10 steps, took ${bodies.loop.length}`);
  const notice = await win.evaluate(() => document.querySelector('.stop-notice')?.textContent || '');
  if (!/Qwen stopped after 10 steps without finishing\. Its last steps made no new changes — it may be stuck in a loop\./.test(notice)) fail(`stop notice: ${notice}`);
  if (!/Continue/.test(notice) || !/Raise the step limit/.test(notice)) fail(`stop notice buttons: ${notice}`);
  if (!/This is your last step/.test(userText(bodies.loop.at(-1)))) fail('the looping task was not told its last step');

  // 3. edit, failing test, edit, failing test: past the limit, finishes
  await win.evaluate(() => newChat());
  await send('fix the parts');
  await win.waitForFunction(() => [...document.querySelectorAll('.msg.assistant .md')].some((e) => e.textContent.includes('All parts fixed.')), null, { timeout: 120_000 })
    .catch(() => fail(`the fix-and-test task never finished (${bodies.fix.length} requests)`));
  await idle().catch(() => {});
  if (await win.evaluate(() => !!document.querySelector('.stop-notice'))) fail('the fix-and-test task got a stop notice');
  if (bodies.fix.length !== 17) fail(`the fix-and-test task should take 17 requests, took ${bodies.fix.length}`);

  // 4. new work, then repeats: kept going, stopped at 20
  await win.evaluate(() => newChat());
  await send('fade out');
  await win.waitForFunction(() => document.querySelector('.stop-notice'), null, { timeout: 120_000 })
    .catch(() => fail(`the fading task never stopped (${bodies.fade.length} requests)`));
  await idle().catch(() => {});
  if (bodies.fade.length !== 20) fail(`the fading task should stop at 20 steps, took ${bodies.fade.length}`);
  const fadeNotice = await win.evaluate(() => document.querySelector('.stop-notice')?.textContent || '');
  if (!/Qwen stopped after 20 steps: it kept going past the 10-step limit while it was making changes, then its recent steps stopped making new changes\./.test(fadeNotice)) fail(`fading stop notice: ${fadeNotice}`);
} catch (e) {
  fail(String(e).split('\n')[0]);
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  if (saved) await win.evaluate(async (s) => { state.settings = await api.setSettings(s); }, saved).catch(() => {});
  const watchdog = setTimeout(() => {
    console.error('app.close() hung; forcing exit with the recorded result');
    process.exit(process.exitCode || 0);
  }, 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  server.close();
  fs.rmSync(ws, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log('stepbudget smoke ok: a task making new changes ran past the 10-step limit and finished, so did an edit/failing-test cycle; a task repeating the same command stopped at 10 with a loop notice, and one whose work faded stopped at 20 saying it had kept going');
