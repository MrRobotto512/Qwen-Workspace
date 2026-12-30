// A planner that cannot be reached must not end the task (v0.69). In the real app, with a mock
// planner that drops its connections or answers "busy" on request:
//  1. gone when asked for the first version: tried twice, then the everyday model builds it from
//     the plan, with all its tools and without the architect's instructions;
//  2. gone when asked for the plan: the everyday model plans and works on its own;
//  3. busy when asked for the first version: asked again as the architect, then as in 1;
//     malformed tool calls every time: asked twice more, then as in 1;
//  4. gone for a step handed off because commands keep failing: the task goes on;
//  5. Stop during the wait before the second try stops, and nothing else runs;
//  6. a planner the user picked for the conversation is not replaced: its error is shown;
//  7. an older task's finished list is not taken for the plan that never came;
//  8. "⚡ node, else the planner": a node gone or busy while planning hands the plan to the planner;
//  9. a step handed to a planner that is gone goes back to the model picked for the conversation,
//     and the planner is not announced again when that model keeps getting stuck.
// Run under a display: xvfb-run -a npm run test:e2e:plannerdown
import { _electron as electron } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let flow = '';
const fail = (msg) => {
  console.error(`PLANNERDOWN SMOKE FAIL: ${flow}${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=PLANNERDOWN smoke::${String(flow + msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-plannerdown-'));
const D = 'Use the names given, keep the exact values, connect it to the earlier steps and finish with the check named in the step. Print the total on one line.';
const PLAN = { todos: [
  { content: 'sum.py: add the numbers 1 to 10 — done when `python3 sum.py` prints 55', status: 'in_progress', details: D },
  { content: 'sum.py: read the upper limit from the command line — done when `python3 sum.py 4` prints 10', status: 'pending', details: D }
] };
const sse = (res, events) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`);
  res.end('data: [DONE]\n\n');
};
let callNo = 0;
const tool = (name, args) => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id: `t${++callNo}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
];
const say = (t) => [{ choices: [{ delta: { content: t }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
const serve = async (onPost, id) => {
  const s = http.createServer((req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id }] }));
    }
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => onPost(JSON.parse(body), res, req));
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return s;
};
let plannerDoes = []; // what the planner does with each request: 'plan', 'drop', 'busy' or 'malformed'; the last repeats
let execDoes = [];
let planner = [];
let exec = [];
const plannerServer = await serve((b, res, req) => {
  const what = plannerDoes[Math.min(planner.length, plannerDoes.length - 1)];
  planner.push(b);
  if (what === 'plan') return sse(res, tool('todo_write', PLAN));
  if (what === 'busy') {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    return res.end('{"error":{"message":"The model is overloaded."}}');
  }
  if (what === 'malformed') {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: { message: 'Failed to call a function.', type: 'invalid_request_error', code: 'tool_use_failed', failed_generation: '<function=write_file>{"path"' } }));
  }
  req.socket.destroy();
}, 'planner-mock');
const execServer = await serve((b, res) => {
  const what = execDoes[Math.min(exec.length, execDoes.length - 1)];
  exec.push(b);
  sse(res, what);
}, 'exec-mock');
// An Ollama server: the ⚡ node (drops or refuses its chats) and the everyday server of flow 9.
let nodeDoes = 'drop';
let nodeChats = [];
const nodeServer = http.createServer((req, res) => {
  const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: ['qwen3-coder:30b', 'main:1b', 'picked:8b'].map((name) => ({ name, size: 1e9 })) });
  if (req.url === '/api/ps') return json({ models: [] });
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.url !== '/api/chat') return json({});
    const b = JSON.parse(body);
    nodeChats.push(b);
    if (nodeDoes === 'drop') return req.socket.destroy();
    if (nodeDoes === 'busy') return json({ error: 'server busy, please try again. maximum pending requests exceeded' }, 503);
    const message = nodeChats.length <= nodeDoes ? { role: 'assistant', content: '', tool_calls: [{ function: { name: 'run_command', arguments: { command: 'exit 7' } } }] } : { role: 'assistant', content: 'All done.' };
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 50, eval_count: 5 })}\n`);
  });
});
await new Promise((r) => nodeServer.listen(0, '127.0.0.1', r));
const url = (s) => `http://127.0.0.1:${s.address().port}/v1`;
const said = (b) => JSON.stringify(b?.messages || []);
const tools = (b) => (b?.tools || []).map((t) => t.function.name);

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
let saved = null;
const start = (name, p, e, settings = {}, conv = {}) => {
  nodeChats = [];
  flow = `${name}: `;
  plannerDoes = p;
  execDoes = e;
  planner = [];
  exec = [];
  return win.evaluate(async ({ s, conv }) => {
    state.settings = await api.setSettings({ planFirst: true, planWith: 'planner', architect: true, escalation: { failStreak: false }, ...s });
    newChat();
    Object.assign(state.conv, conv);
    document.querySelector('#prompt').value = 'write sum.py that adds the numbers 1 to 10';
    document.querySelector('#btn-send').onclick();
  }, { s: settings, conv });
};
const idle = () => win.waitForFunction(() => state.conv?.display.length > 1 && !state.conv.busy, null, { timeout: 45_000 }).catch(() => fail(`still running (${planner.length} planner, ${exec.length} everyday requests)`));
const shown = (t) => win.evaluate((k) => state.conv.display.filter((d) => d.t === k).map((d) => d.text), t);
const finished = async () => {
  await idle();
  const errs = await shown('error');
  if (errs.length) fail(`the task ended with an error: ${errs.join(' | ')}`);
  if (!(await win.evaluate(() => [...document.querySelectorAll('.msg.assistant .md')].some((e) => e.textContent.includes('All done.'))))) fail('the everyday model did not finish the task');
};
const DONE = say('All done.');
const WRITE = tool('write_file', { path: 'sum.py', content: 'print(sum(range(1, 11)))\n' });

try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  saved = await win.evaluate(() => api.getSettings());
  await win.evaluate(async ({ e, p, dir }) => {
    state.settings = await api.setSettings({
      provider: 'custom', baseUrl: e, apiKey: '', model: 'exec-mock', agentMode: true, approvalMode: 'auto', ollamaNodes: [],
      heavy: { enabled: true, provider: 'custom', baseUrl: p, apiKey: 'k', model: 'planner-mock' },
      reviewPass: false, lessonsEnabled: false, skillWriter: false, describeScreens: false, testBeforeDone: false, checksGate: false, monthlyCapUSD: 0, spend: {}
    });
    await openWorkspace(dir);
  }, { e: url(execServer), p: url(plannerServer), dir: ws });

  await start('gone for the first version', ['plan', 'drop'], [WRITE, DONE]);
  await finished();
  if (planner.length !== 3) fail(`expected the plan and two tries, saw ${planner.length} planner requests`);
  if (!said(planner[1]).includes('You are the architect for this task')) fail('the planner was not asked as the architect');
  if (said(exec[0]).includes('You are the architect for this task')) fail('the everyday model was told it is the architect');
  if (!said(exec[0]).includes('execute the todo list step by step')) fail('the everyday model was not told to execute the plan');
  if (!tools(exec[0]).includes('run_command')) fail(`the everyday model did not get its tools: ${tools(exec[0])}`);
  if (!(await shown('notice')).some((t) => /^planner-mock can't be reached, so exec-mock writes sum\.py from the plan\./.test(t))) fail(`notices: ${(await shown('notice')).join(' | ')}`);

  fs.rmSync(path.join(ws, 'sum.py'), { force: true });
  await start('gone for the plan', ['drop'], [WRITE, DONE]);
  await finished();
  if (planner.length !== 2) fail(`expected two tries, saw ${planner.length}`);
  if (said(exec[0]).includes('You are the planning model for this task')) fail('the everyday model was told it is the planner');
  if (!said(exec[0]).includes('make a short plan yourself')) fail('the everyday model was not told to plan');

  fs.rmSync(path.join(ws, 'sum.py'), { force: true });
  await start('busy for the first version', ['plan', 'busy'], [WRITE, DONE]);
  await finished();
  if (planner.length !== 3) fail(`expected the plan and two tries, saw ${planner.length}`);
  if (!said(planner[2]).includes('You are the architect for this task') || tools(planner[2]).includes('run_command')) fail('the second try was not an architect turn');
  if (said(exec[0]).includes('You are the architect for this task')) fail('the everyday model was told it is the architect');

  fs.rmSync(path.join(ws, 'sum.py'), { force: true });
  await start('malformed first version', ['plan', 'malformed'], [WRITE, DONE]);
  await finished();
  if (planner.length !== 4) fail(`expected the plan and three tries, saw ${planner.length}`);
  if (/You are the architect for this task|Your last tool call was malformed/.test(said(exec[0]))) fail('the planner\'s instructions reached the everyday model');

  const bad = tool('run_command', { command: 'exit 7' });
  await start('gone for a failing step', ['drop'], [bad, bad, DONE], { planFirst: false, escalation: { failStreak: true, failStreakN: 2 } });
  await finished();
  if (planner.length !== 2) fail(`expected two tries, saw ${planner.length}`);

  await start('Stop during the wait', ['drop'], [DONE]);
  for (let i = 0; i < 100 && !planner.length; i++) await new Promise((r) => setTimeout(r, 50));
  await win.evaluate(() => { stopChat(state.conv); });
  await idle();
  await new Promise((r) => setTimeout(r, 2500));
  if (planner.length !== 1 || exec.length) fail(`${planner.length} planner and ${exec.length} everyday requests after Stop`);

  await start('picked by the user', ['drop'], [DONE], { planFirst: false });
  await idle(); // the everyday model answers this one
  flow = 'picked by the user: ';
  exec = [];
  await win.evaluate(() => {
    state.conv.modelChoice = 'heavy';
    document.querySelector('#prompt').value = 'and now?';
    document.querySelector('#btn-send').onclick();
  });
  await win.waitForFunction(() => state.conv.display.some((d) => d.t === 'error'), null, { timeout: 20_000 }).catch(() => fail('no error shown'));
  if (exec.length) fail('the everyday model answered instead of the picked one');

  await start('older list', ['drop'], [WRITE, DONE], {}, { todos: [{ content: 'old.py: something else', status: 'completed' }] });
  await finished();
  if (!said(exec[0]).includes('make a short plan yourself') || said(exec[0]).includes('Do not re-plan')) fail('the everyday model was sent to an older task\'s list');

  const node = { ollamaNodes: [{ id: 'hp', name: 'Big PC', baseUrl: url(nodeServer).replace('/v1', ''), enabled: true, highPerf: true }], planWith: 'auto', architect: false };
  for (const how of ['drop', 'busy']) {
    nodeDoes = how;
    await start(`node ${how}`, ['plan'], [WRITE, DONE], node);
    await finished();
    if (!nodeChats.length) fail('the node was never asked for the plan');
    if (planner.length !== 1 || !said(planner[0]).includes('You are the planning model for this task')) fail(`the planner should write the plan, saw ${planner.length} requests`);
    if (!said(exec[0]).includes('execute the todo list step by step')) fail('the plan did not reach the everyday model');
  }

  nodeDoes = 6; // six failing commands, then done
  await start('picked model', ['drop'], [DONE], { provider: 'ollama', baseUrl: url(nodeServer), model: 'main:1b', ollamaNodes: [], planFirst: false, stopRule: false, escalation: { failStreak: true, failStreakN: 2 } }, { modelChoice: { provider: 'ollama', model: 'picked:8b' } });
  await finished();
  if (planner.length !== 2) fail(`expected two tries at the planner, saw ${planner.length}`);
  const wrong = nodeChats.filter((b) => b.model !== 'picked:8b').map((b) => b.model);
  if (wrong.length) fail(`the picked model was dropped for ${wrong[0]}`);
  const n = await shown('notice');
  if (!n.some((x) => /planner-mock can't be reached, so picked:8b carries on/.test(x))) fail(`notices: ${n.join(' | ')}`);
  const after = n.slice(n.findIndex((x) => /can't be reached/.test(x)) + 1);
  if (after.some((x) => /planner-mock/.test(x))) fail(`the planner was announced again: ${after.join(' | ')}`);
} catch (e) {
  fail(String(e).split('\n').slice(0, 2).join(' '));
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  if (saved) await win.evaluate(async (s) => { state.settings = await api.setSettings(s); }, saved).catch(() => {});
  const watchdog = setTimeout(() => process.exit(process.exitCode || 0), 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  plannerServer.close();
  execServer.close();
  nodeServer.close();
  fs.rmSync(ws, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log('plannerdown smoke ok: with the planner gone or busy the everyday model finished the task without its instructions, Stop stopped, a planner the user picked showed its error, the plan went from the node to the planner, and the picked model stayed');
