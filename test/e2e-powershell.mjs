// PowerShell approvals and re-reading (v0.76), after a field report: in Full auto every look at
// a few lines of a file with PowerShell asked, and Qwen used PowerShell because a normal read was
// refused as a repeat. In the real app, told it runs on Windows, with a stand-in `powershell`:
//  1. a command that only reads runs without a card;
//  2. a script that may write asks, and offers "Don't ask again for PowerShell in this project";
//  3. after that the next one runs, a deleting one still asks without the offer, and Settings
//     can take the choice back;
//  4. a file can be read again once its old result was shortened, but not before.
// Run under a display: xvfb-run -a npm run test:e2e:powershell
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`POWERSHELL SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=POWERSHELL smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-ps-'));
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-psbin-'));
fs.writeFileSync(path.join(bin, 'powershell'), '#!/bin/sh\necho "RAN"\n', { mode: 0o755 });
for (const n of ['a', 'b', 'c', 'd', 'e']) fs.writeFileSync(path.join(ws, `${n}.txt`), Array.from({ length: 120 }, (_, i) => `${n} line ${i} ${'text '.repeat(14)}`).join('\n'));
const ps = (s) => ['run_command', { command: `powershell -Command "${s}"` }];
const SCRIPTS = {
  'look at it': [ps("Get-Content a.txt | Select-Object -First 5")],
  'change it': [ps("Set-Content a2.txt 'x'")],
  'change it again': [ps("Set-Content a3.txt 'y'")],
  'delete it': [ps('Remove-Item a2.txt')],
  'read around': ['a', 'a', 'b', 'c', 'd', 'e', 'a'].map((n) => ['read_file', { path: `${n}.txt` }])
};
let results = [];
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
    const last = b.messages.at(-1);
    if (last.role === 'tool') results.push(last.content);
    const script = SCRIPTS[Object.keys(SCRIPTS).filter((k) => current === k)[0]];
    const call = script[results.length];
    const m = call ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] } : { role: 'assistant', content: `Finished: ${current}.` };
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: m, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: Math.ceil(body.length / 3.5), eval_count: 5 })}\n`);
  });
});
let current = '';
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', PATH: `${bin}:${process.env.PATH}` } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const ask = async (text) => {
  current = text;
  results = [];
  await win.evaluate((t) => { newChat(); document.querySelector('#prompt').value = t; document.querySelector('#btn-send').onclick(); }, text);
};
// Waits for the end of the task or a card; the card's text and buttons when there is one.
const outcome = async () => {
  await win.waitForFunction((t) => [...document.querySelectorAll('.msg.assistant .md')].some((e) => e.textContent.includes(`Finished: ${t}.`)) || document.querySelector('#messages .cmd-details'), current, { timeout: 30_000 });
  return win.evaluate(() => { const d = document.querySelector('#messages .cmd-details'); return d ? { text: d.parentElement.querySelector('.q').textContent, buttons: [...d.parentElement.querySelectorAll('button')].map((b) => b.textContent.trim()) } : null; });
};
const click = (label) => win.evaluate((l) => [...document.querySelectorAll('#messages button')].find((b) => b.textContent.trim().startsWith(l)).click(), label);
const finished = () => win.waitForFunction((t) => !state.conv?.busy && [...document.querySelectorAll('.msg.assistant .md')].some((e) => e.textContent.includes(`Finished: ${t}.`)), current, { timeout: 30_000 });
const OFFER = "Don't ask again for PowerShell";
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ b, dir }) => {
    state.appInfo = { ...(state.appInfo || {}), platform: 'win32' };
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'mock:7b', modelPicked: true, contextLength: 16384, agentMode: true, approvalMode: 'auto', planFirst: false, stopRule: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false });
    await openWorkspace(dir);
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });

  await ask('look at it');
  if (await outcome()) fail('a command that only reads asked');
  await finished();
  if (!/RAN/.test(results[0] || '')) fail(`it did not run: ${results[0]}`);

  await ask('change it');
  let card = await outcome();
  if (!card?.buttons.some((b) => b.startsWith(OFFER)) || !/can't tell whether/.test(card.text)) fail(`the card for a script: ${JSON.stringify(card)}`);
  if (process.env.SHOT) await win.screenshot({ path: process.env.SHOT });
  await click(OFFER);
  await finished();

  await ask('change it again');
  if (await outcome()) fail('it asked again');
  await finished();

  await ask('delete it');
  card = await outcome();
  if (!card || card.buttons.some((b) => b.startsWith(OFFER))) fail(`deleting: ${JSON.stringify(card)}`);
  await click('Reject');
  await finished();

  await win.evaluate(() => openSettings());
  const listed = await win.evaluate(() => { const t = document.querySelector('#ps-projects').textContent; document.querySelector('#ps-projects button')?.click(); return t; });
  if (!listed.includes(path.basename(ws))) fail(`Settings does not list the project: ${listed}`);
  await win.waitForFunction(() => !Object.keys(state.settings.powershellProjects).length, null, { timeout: 5000 }).catch(() => fail('the choice could not be taken back'));

  await ask('read around');
  await finished();
  if (!/already ran this exact call/.test(results[1] || '')) fail(`a plain repeat should still be refused: ${String(results[1]).slice(0, 120)}`);
  const shortened = await win.evaluate(() => state.conv.log.some((e) => /shortened \d+ old tool result/.test(e.text || '')));
  if (!shortened) fail('the test did not reach the point where old results are shortened');
  if (!/a line 1 /.test(results[6] || '')) fail(`the file could not be read again: ${String(results[6]).slice(0, 160)}`);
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
console.log('powershell smoke ok: reading never asked, a script asked once and then not in that project, deleting still asked, Settings took it back, and a file whose old result was shortened could be read again');
