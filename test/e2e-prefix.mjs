// Nothing already sent may change (v0.74): a hybrid model (Qwen3.5-Qwen4) reads the whole
// conversation again when a request differs from the last one before its end. A task of a dozen
// steps with a detailed plan, edits and open files, in the real app against a scripted Ollama:
// every request must start with exactly the messages, tools and options of the one before it,
// and the plan and the current step's details must still reach the model.
// Run under a display: xvfb-run -a npm run test:e2e:prefix
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`PREFIX SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=PREFIX smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-prefix-'));
for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(ws, `in${i}.txt`), `line ${i}\n`.repeat(40));
const details = (n) => `Details of step ${n}: ${'write the lines in order and check them. '.repeat(20)}`;
const plan = (done) => ({ todos: [0, 1, 2].map((n) => ({ content: `out${n}.txt: write the lines - done when it exists`, status: n < done ? 'completed' : n === done ? 'in_progress' : 'pending', details: details(n) })) });
const call = (name, args) => ({ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] });
const steps = [
  call('todo_write', plan(0)), call('read_file', { path: 'in0.txt' }), call('write_file', { path: 'out0.txt', content: 'a\n' }),
  call('todo_write', plan(1)), call('read_file', { path: 'in1.txt' }), call('read_file', { path: 'in2.txt' }), call('write_file', { path: 'out1.txt', content: 'b\n' }),
  call('todo_write', plan(2)), call('read_file', { path: 'in3.txt' }), call('read_file', { path: 'in4.txt' }), call('write_file', { path: 'out2.txt', content: 'c\n' }),
  { role: 'assistant', content: 'All three files are written.' }
];
const bodies = [];
const server = http.createServer((req, res) => {
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: [{ name: 'mock:35b', size: 1e9 }] });
  if (req.url === '/api/ps') return json({ models: [{ name: 'mock:35b', size: 1e9, size_vram: 1e9, context_length: 65536 }] });
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.url !== '/api/chat') return json({});
    const message = steps[Math.min(bodies.length, steps.length - 1)];
    bodies.push(JSON.parse(body));
    setTimeout(() => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 5000, prompt_eval_cached_count: 4000, prompt_eval_duration: 2e9, eval_count: 50, eval_duration: 1e9 })}\n`);
    }, 350); // long enough to see the progress line
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ u, dir }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: u, model: 'mock:35b', modelPicked: true, agentMode: true, approvalMode: 'auto', contextLength: 65536, followAgent: true, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false, maxSteps: 40 });
    await openWorkspace(dir);
    newChat();
    window.__lines = [];
    setInterval(() => { const t = document.querySelector('#activity-text').textContent; if (t && window.__lines.at(-1) !== t) window.__lines.push(t); }, 40);
    document.querySelector('#prompt').value = 'write out0.txt, out1.txt and out2.txt';
    document.querySelector('#btn-send').onclick();
  }, { u: `http://127.0.0.1:${server.address().port}/v1`, dir: ws });
  await win.waitForFunction(() => state.conv?.display.length > 1 && !state.conv.busy, null, { timeout: 60_000 }).catch(() => fail('the task did not end'));

  if (bodies.length < steps.length) fail(`only ${bodies.length} requests`);
  for (let i = 1; i < bodies.length; i++) {
    const [a, b] = [bodies[i - 1], bodies[i]];
    const at = a.messages.findIndex((m, k) => JSON.stringify(m) !== JSON.stringify(b.messages[k]));
    if (at >= 0) { fail(`request ${i + 1} changed message ${at + 1} of ${a.messages.length} (${a.messages[at].role}): …${JSON.stringify(a.messages[at]).slice(-160)}`); break; }
    if (JSON.stringify(a.tools) !== JSON.stringify(b.tools)) { fail(`request ${i + 1} changed the tools`); break; }
    if (JSON.stringify(a.options) !== JSON.stringify(b.options)) { fail(`request ${i + 1} changed the options`); break; }
  }
  // The progress line: how much is new, and the speeds measured on the step before (v0.75).
  const lines = await win.evaluate(() => window.__lines);
  if (!lines.some((l) => /^Reading the prompt \(~[\d.]+K? new of ~[\d.]+K tokens\) \(mock:35b\) · 0:00 · last measured: read 500, wrote 50 tok\/s$/.test(l))) fail(`no speeds on the progress line: ${JSON.stringify(lines.filter((l) => /Reading/.test(l)).slice(0, 4))}`);
  // A long line wraps, so nothing is cut off.
  const cut = await win.evaluate(() => {
    const box = document.querySelector('#activity');
    const t = document.querySelector('#activity-text');
    box.classList.remove('hidden');
    t.textContent = window.__lines.find((l) => /last measured/.test(l));
    box.style.width = '260px';
    return t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1;
  });
  if (cut) fail('a long progress line is cut off');
  const all = JSON.stringify(bodies.at(-1).messages);
  for (let n = 0; n < 3; n++) if (!all.includes(`Current step: out${n}.txt`)) fail(`step ${n}'s details never reached the model`);
  if (bodies.some((b) => b.messages.some((m) => 'reminder' in m))) fail('an internal field was sent');
  const full = all.split('Details of step 1:').length - 1;
  if (full > 6) fail(`step 1's details were sent ${full} times`);
} catch (e) {
  fail(String(e).split('\n').slice(0, 2).join(' '));
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  const watchdog = setTimeout(() => process.exit(process.exitCode || 0), 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  server.close();
  fs.rmSync(ws, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log(`prefix smoke ok: ${bodies.length} requests, each starting with exactly what the one before it sent, and every step's details reached the model`);
