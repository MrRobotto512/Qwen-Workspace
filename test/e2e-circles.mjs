// Reading in circles (v0.79), after a shared log: Qwen read lines 256-262 of a page 43 times with
// PowerShell, was told each time, and went on. In the real app, told it runs on Windows, with a
// scripted model that repeats itself:
//  1. the fifth read is not run, the copies leave the conversation, the next steps are freer, and
//     a model that then makes the change finishes the task;
//  2. one that never stops is stopped after a few refusals, with a message that says where;
//  3. a long conversation is not shortened for a small gain;
//  5. two searches in turn are helped like the same read, and the work goes on while the plan
//     has open steps, but not without end;
//  6. so are two edits that undo each other;
//  7. and an edit that is done and sent again;
//  8. a nearly full conversation is summarized, not trimmed a little at every step;
//  4. before several files it read leave the window, the model takes notes, and works from them.
// Run under a display: xvfb-run -a npm run test:e2e:circles
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`CIRCLES SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=CIRCLES smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-circles-'));
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-psbin-'));
fs.writeFileSync(path.join(bin, 'powershell'), '#!/bin/sh\necho "256: const a = 1;"\n', { mode: 0o755 });
const reset = () => fs.writeFileSync(path.join(ws, 'page.html'), Array.from({ length: 453 }, (_, i) => `<p>line ${i + 1}</p>`).join('\n'));
const look = ['run_command', { command: "powershell -Command \"$c=[System.IO.File]::ReadAllLines('page.html'); for($i=255;$i -lt 262;$i++){ $c[$i] }\"" }];
const edit = ['edit_file', { path: 'page.html', old_text: '<p>line 256</p>', new_text: '<p>// MODULES:BEGIN</p>' }];
const seen = [];
let mode = '';
let prompts = 1000;
let looks = 1;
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
    seen.push({ last, temperature: b.options.temperature, looks: b.messages.filter((m) => m.tool_calls).length });
    let call = look;
    if (mode === 'learns' && seen.some((s) => /reading page\.html in circles/.test(s.last))) call = seen.some((s) => s.edited) ? null : edit;
    if (call === edit) seen.at(-1).edited = true;
    // Refused once, then work that is no edit: no second lecture, no escalation, no stop.
    if (mode === 'moves on' && seen.length > 5) call = [['run_command', { command: 'node -e "1"' }], ['read_file', { path: 'other.txt' }], ['run_command', { command: 'node -e "2"' }], null][seen.length - 6];
    // Four parallel reads of lines already read four times: helped first, not stopped at once.
    if (mode === 'parallel' && seen.length === 5) return answer(res, [look, look, look, look].map((c, i) => [c[0], { command: c[1].command.replace('255', String(252 + i)) }]));
    if (mode === 'parallel' && seen.length > 5) call = seen.length === 6 ? edit : null;
    if (mode === 'notes') {
      prompts = Math.round(body.length / 3.5);
      seen.at(-1).tools = (b.tools || []).length;
      seen.at(-1).brief = b.think === false && b.options.num_predict > 0;
      seen.at(-1).roles = b.messages.length;
      if (/Write the notes the agent needs/.test(last)) return send(res, { role: 'assistant', content: `f1.js provides helperOne(a, b). ${'It matters for the page. '.repeat(14)}Next: change line 256 of page.html.` });
      const took = b.messages.some((m) => /These are working notes on them/.test(String(m.content)));
      call = took ? (seen.some((s) => s.edited) ? null : !seen.some((s) => /your notes cover f1\.js/.test(s.last)) ? ['read_file', { path: 'f1.js' }] : /Your next call must change a file/.test(last) ? edit : ['read_file', { path: `f${2 + Math.floor((looks += 1) / 2)}.js`, start_line: 1 + 125 * (looks % 2), end_line: 125 + 125 * (looks % 2) }]) : seen.length === 2 ? ['edit_file', { path: 'f1.js', old_text: 'function helper1(a, b) {}', new_text: 'function helper1(a, b, EDITED) {}' }] : ['read_file', { path: `f${seen.length}.js` }];
      if (call === edit) seen.at(-1).edited = true;
      seen.at(-1).all = JSON.stringify(b.messages);
    }
    if (mode === 'plan') {
      const plan = (a) => ['todo_write', { todos: ['add the marker', 'check the page'].map((content, i) => ({ content, status: i < a ? 'completed' : 'pending' })) }];
      const find = (regex) => ['search_code', { query: 'line 25[0-9]', regex }];
      const n = seen.length;
      const helped = seen.findIndex((s) => /same lookups in circles/.test(s.last));
      const again = seen.filter((s) => /your plan has open steps/.test(s.last)).length;
      if (n === 1) call = plan(0);
      else if (helped < 0) call = find(n % 2 === 0);
      else if (!seen.some((s) => s.edited)) { call = edit; seen.at(-1).edited = true; }
      else if (again === 0) call = null;
      else call = again === 1 && !seen.some((s) => s.planned) ? plan(1) : null;
      if (call && call[0] === 'todo_write' && n > 1) seen.at(-1).planned = true;
    }
    if (mode === 'plan only') call = seen.length === 1 ? ['todo_write', { todos: [{ content: 'add the marker', status: 'pending' }] }] : null;
    if (mode === 'done already') call = seen.some((s) => /edit you keep sending is in the file already/.test(s.last)) ? null : edit;
    if (mode === 'nearly full') {
      // Much said and few results: trimming gives little, so it is summarized, once.
      if (/compress coding-agent transcripts/.test(b.messages[0].content)) return send(res, { role: 'assistant', content: 'Summary: the marker goes to line 256.' });
      prompts = Math.round(body.length / 3.5);
      const said = Array.from({ length: 600 }, (_, i) => `w${seen.length}x${(i * 7919 * seen.length) % 9973}`).join(' ');
      if (seen.length < 26) return send(res, { role: 'assistant', content: said, tool_calls: [{ function: { name: 'read_file', arguments: { path: 'other.txt', start_line: seen.length, end_line: seen.length + 12 } } }] });
      call = null;
    }
    if (mode === 'scene') {
      const page = `<p>city</p><script>const o = { isMesh: true, name: 'road', material: { side: 0 }, geometry: { attributes: { position: { count: 3, itemSize: 3, array: [0, 0, 0, 1, 0, 0, 0, 0, 1] }, normal: { count: 3, array: [0, -1, 0, 0, -1, 0, 0, -1, 0] } } }, matrixWorld: { elements: [1, 0, 0, 0, 0, 1] } };for (const detail of [{ isScene: true, traverseVisible: (f) => f(o) }, { info: { render: { calls: 1, triangles: 1 } }, domElement: {} }]) __THREE_DEVTOOLS__.dispatchEvent(new CustomEvent('observe', { detail }));</script>`;
      call = [['write_file', { path: 'city.html', content: page }], ['test_app', { command: 'city.html' }], null, null][seen.length - 1] || null;
    }
    if (mode === 'almost') {
      call = [
        ['edit_file', { path: 'page.html', old_text: '<p>line 200</p>', new_text: '// ===== MODULES:BEGIN' }],
        ['run_command', { command: 'node merge.js' }],
        ['test_app', { command: 'dot.png' }],
        ['ask_user', { questions: [{ question: 'Is something rewriting the file?' }] }]
      ][seen.length - 1] || null;
    }
    if (mode === 'again') call = seen.some((s) => /is in the file already/.test(s.last)) ? null : ['edit_file', { path: 'page.html', old_text: '<p>line 300</p>', new_text: '<p>line 300</p>\n<p>a helper beside it</p>' }];
    if (mode === 'single') call = seen.some((s) => /Search once for/.test(s.last)) ? null : ['search_code', { query: `<p>line ${seen.length + 10}</p>` }];
    if (mode === 'undo') {
      const swap = (x, y) => ['edit_file', { path: 'page.html', old_text: `<p>line ${x}</p>`, new_text: `<p>line ${y}</p>` }];
      call = seen.some((s) => /changing the same lines back and forth/.test(s.last)) ? null : seen.length % 2 ? swap(200, 'two') : swap('two', 200);
    }
    if (mode === 'long') call = seen.length <= 6 ? ['read_file', { path: 'page.html', start_line: seen.length * 50, end_line: seen.length * 50 + 45 }] : null;
    const m = call ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] } : { role: 'assistant', content: 'The marker is in.' };
    send(res, m);
  });
});
const answer = (res, calls) => send(res, { role: 'assistant', content: '', tool_calls: calls.map(([name, args]) => ({ function: { name, arguments: args } })) });
const send = (res, m) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: m, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: prompts, eval_count: 5 })}\n`);
};
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', PATH: `${bin}:${process.env.PATH}` } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const run = async (m, ask = 'put the marker in') => {
  mode = m;
  seen.length = 0;
  reset();
  await win.evaluate((text) => { newChat(); document.querySelector('#prompt').value = text; document.querySelector('#btn-send').onclick(); }, ask);
  await win.waitForFunction(() => state.conv?.display.length > 1 && !state.conv.busy, null, { timeout: 40_000 }).catch(() => fail(`${m}: still running after ${seen.length} steps`));
  return win.evaluate(() => ({ status: state.conv.status, errors: state.conv.display.filter((d) => d.t === 'error').map((d) => d.text), log: state.conv.log.filter((e) => e.kind === 'notice').map((e) => e.text) }));
};
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  reset();
  await win.evaluate(async ({ b, dir }) => {
    state.appInfo = { ...(state.appInfo || {}), platform: 'win32' };
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'mock:7b', modelPicked: true, contextLength: 32000, temperature: 0.2, agentMode: true, approvalMode: 'auto', planFirst: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false });
    await openWorkspace(dir);
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });

  // 1. a model that can be helped
  const ok = await run('learns');
  const at = seen.findIndex((s) => /in circles/.test(s.last));
  if (at !== 5) fail(`helped at request ${at + 1}, not after the fifth read`);
  else if (seen[at].looks !== 1 || seen[at].temperature !== 0.8 || seen[at - 1].temperature !== 0.2) fail(`the request after it: ${JSON.stringify({ ...seen[at], last: '' })}`);
  if (!/MODULES:BEGIN/.test(fs.readFileSync(path.join(ws, 'page.html'), 'utf8')) || ok.status !== 'done' || ok.errors.length) fail(`the task did not finish: ${JSON.stringify(ok)}`);

  // 2. one that cannot
  const bad = await run('never stops');
  if (seen.length > 9) fail(`it took ${seen.length} steps to stop it`);
  if (!/kept reading the same part of page\.html without changing anything.*exact next change/.test(bad.errors.join())) fail(`the message: ${JSON.stringify(bad)}`);

  fs.writeFileSync(path.join(ws, 'other.txt'), 'hello');
  const on = await run('moves on');
  if (on.status !== 'done' || seen.filter((s) => /in circles/.test(s.last)).length !== 1 || seen.at(-1).temperature !== 0.2) fail(`after the matter was over: ${JSON.stringify(on)} ${seen.map((s) => s.temperature)}`);
  const side = await run('parallel');
  if (side.status !== 'done' || !seen.some((s) => /in circles/.test(s.last))) fail(`parallel reads: ${JSON.stringify(side)}`);

  // 3. 70% full, little to gain: nothing is shortened
  prompts = 22_500;
  const long = await run('long');
  if (long.log.some((t) => /shortened/.test(t))) fail(`shortened for a small gain: ${long.log.join(' | ')}`);

  // 5. two searches in turn, then a plan with open steps
  const plan = await run('plan');
  const help = seen.findIndex((s) => /same lookups in circles[^]*Go on with the plan: add the marker/.test(s.last));
  if (help < 0 || help > 7) fail(`two searches in turn: helped at request ${help + 1}; ${JSON.stringify(plan).slice(0, 300)}`);
  const open = seen.filter((s) => /your plan has open steps/.test(s.last));
  if (open.length !== 1 || !/- add the marker\n- check the page/.test(open[0].last)) fail(`asked to go on ${open.length} times: ${open.map((s) => s.last.slice(0, 200)).join(' | ')}`);
  if (!/MODULES:BEGIN/.test(fs.readFileSync(path.join(ws, 'page.html'), 'utf8'))) fail(`the plan's change was not made: ${JSON.stringify(plan).slice(0, 300)}`);

  // A plan that was asked for, and nothing more, is an answer.
  const only = await run('plan only');
  if (seen.length !== 2 || only.status !== 'done') fail(`a plan only: ${seen.length} requests, ${JSON.stringify(only).slice(0, 200)}`);

  // 9. remarks about a 3D scene are held up once before the end
  const scene = await run('scene');
  if (seen.length !== 4 || scene.status !== 'done' || !/Before you finish[^]*1 mesh faces straight down \(road\)/.test(seen[3]?.last || '')) fail(`remarks about the scene: ${seen.length} requests, ${seen.at(-1).last.slice(0, 300)}`);

  // 11. a saved debug report is no part of the project: a search does not find the old conversation in it
  fs.mkdirSync(path.join(ws, '.qwen', 'debug'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.qwen', 'debug', 'old.md'), 'zebrafish');
  fs.writeFileSync(path.join(ws, 'fish.txt'), 'zebrafish');
  const found = JSON.stringify(await win.evaluate(() => api.search('zebrafish')));
  if (!/fish\.txt/.test(found) || /old\.md/.test(found)) fail(`search in debug reports: ${found.slice(0, 300)}`);

  // 10. a text that is only almost there is named; a picture is shown, not started; no question when none is wanted
  fs.writeFileSync(path.join(ws, 'merge.js'), "const s=require('fs').readFileSync(require('path').join(__dirname,'page.html'),'utf8');if(s.indexOf('// MODULES:BEGIN')<0){console.error('markers not found');process.exit(1)}");
  fs.writeFileSync(path.join(ws, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  const almost = await run('almost', 'Add the marker. Do not ask questions: decide.');
  if (seen.length !== 5 || almost.status !== 'done') fail(`almost: ${seen.length} requests, ${almost.status}`);
  if (!/merge\.js looks for exactly `\/\/ MODULES:BEGIN`, which is not in page\.html\. Line 200/.test(seen[2]?.last || '')) fail(`the near text is not named: ${seen[2]?.last}`);
  if (!/dot\.png is a picture/.test(seen[3]?.last || '')) fail(`the picture: ${seen[3]?.last.slice(0, 300)}`);
  if (!/said to ask no questions/.test(seen[4]?.last || '')) fail(`the question: ${seen[4]?.last.slice(0, 300)}`);

  // 13. things looked up one at a time: one search is asked for instead
  const single = await run('single');
  if (seen.length !== 8 || single.status !== 'done') fail(`one by one: ${seen.length} requests, ${single.status}, ${seen.at(-1).last.slice(0, 200)}`);

  // 12. an edit that adds something beside a line, sent again and again, is made once
  await run('again');
  const copies = fs.readFileSync(path.join(ws, 'page.html'), 'utf8').split('a helper beside it').length - 1;
  if (copies !== 1 || seen.length > 6) fail(`an added line: ${copies} copies, ${seen.length} requests`);

  // 7. an edit that is done, again and again
  const again = await run('done already');
  if (seen.length > 5 || again.status !== 'done') fail(`an edit that is done: ${seen.length} requests, ${JSON.stringify(again).slice(0, 300)}`);

  // 8. nearly full with little to shorten: one summary, not a little less every step
  fs.writeFileSync(path.join(ws, 'other.txt'), Array.from({ length: 60 }, (_, i) => `row ${i} of the other file, which has some words on every line`).join('\n'));
  const full = await run('nearly full');
  const cuts = full.log.filter((x) => /shortened/.test(x)).length;
  const sums = seen.filter((s) => /<transcript>/.test(s.last)).length;
  if (cuts > 1 || sums < 1 || sums > 2) fail(`nearly full: shortened ${cuts} times, summarized ${sums} times; ${full.log.join(' | ').slice(0, 400)}`);

  // 6. two edits that undo each other
  const undo = await run('undo');
  if (seen.length > 8 || undo.status !== 'done' || !/back and forth/.test(seen.at(-1).last)) fail(`edits back and forth: ${seen.length} requests, ${JSON.stringify(undo).slice(0, 300)}`);

  // 4. more files than fit
  for (let i = 1; i <= 12; i++) fs.writeFileSync(path.join(ws, `f${i}.js`), `function helper${i}(a, b) {}\n${`// some text of file ${i} that fills it\n`.repeat(330)}`);
  fs.writeFileSync(path.join(ws, 'page.html'), 'x');
  const notes = await run('notes');
  const asked = seen.findIndex((s) => /Write the notes the agent needs/.test(s.last));
  const next = seen[asked + 1];
  if (asked < 3 || seen.filter((s) => /Write the notes the agent needs/.test(s.last)).length !== 1) fail(`notes asked at request ${asked + 1}`);
  else if (!/some text of file 1 that/.test(seen[asked].last) || !/some text of file 3 that/.test(seen[asked].last) || !/<task>\nput the marker in/.test(seen[asked].last) || seen[asked].tools || seen[asked].roles !== 2 || !seen[asked].brief) fail(`the question for notes: ${seen[asked].last.slice(0, 300)} ${seen[asked].tools} tools`);
  else if (!/helper1\(a, b, EDITED\)/.test(seen[asked].last) || /helper1\(a, b\)/.test(seen[asked].last) || !/Files changed so far: f1\.js/.test(seen[asked].last)) fail('the notes were made from the old text of a changed file');
  else if (!/helperOne\(a, b\)[^]*Work from these notes/.test(next.last) || !/It has \(name and line\): helper1 1/.test(next.all) || /some text of file \d that/.test(next.all) || next.brief) fail(`the request after the notes: ${next.last.slice(0, 300)}`);
  else if (!/your notes cover f1\.js \(332 lines\)[^]*helper1 1/.test(seen[asked + 2].last)) fail(`a whole file again: ${seen[asked + 2].last.slice(0, 300)}`);
  if (looks < 6 || looks > 13 || !seen.some((s) => s.edited)) fail(`${looks} lookups before the change`);
  if (notes.status !== 'done' || !/MODULES:BEGIN/.test(fs.readFileSync(path.join(ws, 'page.html'), 'utf8'))) fail(`after the notes: ${JSON.stringify(notes).slice(0, 400)}`);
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
console.log('circles smoke ok: the fifth read was not run and the copies left the conversation, the change was made then, a model that never stops was stopped with a reason, a small gain shortened nothing, and notes were taken before the files left the window');
