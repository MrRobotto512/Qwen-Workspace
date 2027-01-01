'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const M = require('../src/renderer/monitor.js');
const R = require('../src/renderer/rereads.js');
const A = require('../src/applog.js');
const T = require('../src/renderer/speedtune.js');
const D = require('../src/renderer/debuglog.js');

test('the time of a task is split into writing, reading, loading and the rest', () => {
  const task = M.newTask(1000);
  const add = (e) => M.account(task, { kind: 'response', ok: true, ...e });
  add({ ms: 58_000, loadMs: 5000, promptMs: 10_000 });
  add({ ms: 10_000, firstMs: 8000 }); // a cloud model: only the wait for the first token is known
  add({ ms: 30_000, firstMs: 4000, aborted: true }); // stopped: the time was spent all the same
  M.account(task, { ok: false, ms: 2000 });
  M.account(task, { ok: false });
  assert.deepStrictEqual(task, { at: 1000, steps: 2, all: 5, load: 5000, read: 24_000, write: 71_000 });
  assert.deepStrictEqual(M.timeSplit(task, null, 121_000), { load: 5000, read: 24_000, write: 71_000, other: 20_000 });
  // The running step counts while it runs.
  const fresh = M.newTask(0);
  assert.deepStrictEqual(M.timeSplit(fresh, { startedAt: 1000, firstAt: 4000 }, 184_000), { load: 0, read: 3000, write: 180_000, other: 1000 });
  assert.deepStrictEqual(M.timeSplit(fresh, { startedAt: 0, loading: true }, 9000), { load: 9000, read: 0, write: 0, other: 0 });
  // An old conversation: its last task, not its whole age.
  const log = [{ kind: 'request', step: 0, at: 5 }, { kind: 'response', ok: true, ms: 9, at: 14 }, { kind: 'request', step: 0, at: 1000 }, { kind: 'response', ok: true, at: 5000, ms: 4000, promptMs: 1000 }, { kind: 'request', step: 1, at: 5001 }];
  assert.deepStrictEqual(M.taskFromLog(log), { at: 1000, steps: 1, all: 1, load: 0, read: 1000, write: 3000 });
  assert.strictEqual(M.taskFromLog([]), null);
  const s = M.steps([{ kind: 'response', ok: true, at: 2, cachedTokens: 6, genTokPerSec: 50 }, { kind: 'tool' }, { kind: 'response', ok: true, at: 3 }], 1);
  assert.deepStrictEqual(s.map((x) => [x.at, x.reused, x.rate]), [[3, null, 0], [2, 6, 50]]);
  assert.deepStrictEqual([{ ok: true }, { ok: false }, { ok: true, aborted: true, by: 'user' }, { ok: true, aborted: true, by: 'loop' }].map(M.outcome), ['Done', 'Failed', 'Stopped', 'Cut off']);
  assert.deepStrictEqual(M.steps(undefined), []);
});

test('the live speed is that of the last seconds, and the phase says what is going on', () => {
  const at = (s, tokens) => ({ at: s * 1000, tokens });
  assert.strictEqual(M.liveRate([at(0, 0), at(10, 100), at(12, 200), at(15, 350)]), 50);
  assert.strictEqual(M.liveRate([at(0, 5)]), 0);
  const p = (live, more = {}) => M.phaseOf({ busy: true, live, ...more });
  assert.deepStrictEqual([M.phaseOf({ busy: false }), p(null), p({ loading: true }), p({ phase: 'prompt' }), p({ phase: 'prompt' }, { silent: true }), p({ firstAt: 1, phase: 'thinking' }), p({ firstAt: 1, phase: 'tool' }), p(null, { waiting: true })],
    ['idle', 'tool', 'loading', 'reading', 'silent', 'thinking', 'writing', 'waiting']);
  assert.strictEqual(M.span(137_400), '2 min 17 s');
  assert.strictEqual(M.points([0, 10], 10), '98.3,23.0 100.0,1.0');
  const l = [];
  for (let i = 0; i < 100; i++) M.push(l, i);
  assert.deepStrictEqual([l.length, l[0]], [M.KEEP, 40]);
});

test('which lines a command reads', () => {
  const c = R.commandRead;
  assert.deepStrictEqual(c("powershell -Command \"$c=[System.IO.File]::ReadAllLines('NemoChunk.html'); $out=@(); for($i=63;$i -lt 175;$i++){ $out += ('{0}: {1}' -f ($i+1), $c[$i]) }; [string]::Join(\\\"`n\\\",$out)\""), { path: 'NemoChunk.html', start: 64, end: 175 });
  assert.deepStrictEqual(c('powershell -Command "Get-Content modules\\a.js | Select-Object -Skip 20 -First 10"'), { path: 'modules/a.js', start: 21, end: 30 });
  assert.deepStrictEqual(c('powershell -Command "(Get-Content a.js)[10..20]"'), { path: 'a.js', start: 11, end: 21 });
  assert.deepStrictEqual(c('type src\\a.js'), { path: 'src/a.js', start: 1, end: null });
  assert.deepStrictEqual(c("sed -n '5,9p' a.py"), { path: 'a.py', start: 5, end: 9 });
  assert.deepStrictEqual(c("powershell -Command \"$l=[IO.File]::ReadAllLines('C:\\proj\\page.html'); for($i=62;$i -lt 175;$i++){$l[$i]}\""), { path: 'C:/proj/page.html', start: 63, end: 175 });
  for (const x of ['cat app.js | head -50', 'cat app.js | tail -n +200 | head -50', 'powershell -Command "Get-Content app.js | Select-Object -Index (100..150)"', 'type page.html | findstr /n foo', 'powershell -Command "Get-Content page.html | Select-String foo"', 'powershell -Command "(Get-Content page.html | Measure-Object -Line).Lines"', 'powershell -Command "Get-Content page.html -Tail 50"', 'powershell -Command "(Get-Content page.html -Raw).Length"',
    'dir', 'git status', 'powershell -Command "Get-ChildItem modules"', '']) assert.strictEqual(c(x), null, x);
});

test('the third read of the same lines is noticed, with other bounds too, and a change starts anew', () => {
  const w = { files: {} };
  const n = (start, end, print = 'x') => R.note(w, { path: 'a.html', start, end, lines: 453, print });
  // The field report: 63-175, 175-262, 262-453, then 63-262, 262-380, 380-453 ...
  assert.deepStrictEqual([n(63, 175), n(175, 262), n(262, 453), n(63, 262), n(262, 380), n(380, 453)], [1, 1, 1, 2, 2, 2]);
  assert.strictEqual(n(63, 175), 3);
  assert.strictEqual(n(1, 60), 1, 'lines not read before');
  assert.strictEqual(n(63, 175, 'changed'), 1);
  for (const [a, b] of [[201, 206], [207, 212], [213, 218]]) assert.strictEqual(R.note({ files: w.files }, { path: 'b', start: a, end: b, lines: 300, print: 'y' }), 1, 'small neighbours are not the same lines');
  // Edits of other files in between ease the count but do not hide a circle of several reads.
  const v = { files: {} };
  const m = () => R.note(v, { path: 'page', start: 1, end: 100, lines: 100, print: 'p' });
  m();
  R.worked(v, 'module.js');
  assert.strictEqual(m(), 1);
  m();
  R.worked(v, 'module.js');
  assert.deepStrictEqual([m(), m()], [2, 3]);
  const big = R.notice({ path: 'a.html', start: 63, end: 175, lines: 453, times: 3, tokens: 9000, window: 32000 });
  assert.match(big, /read number 3 of lines 63-175 of a\.html and it has not changed.*9K tokens of your 32K window.*edit_file.*small script/);
  assert.ok(!/window|script/.test(R.notice({ path: 'a.js', start: 1, end: null, lines: 40, times: 4, tokens: 300, window: 32000 })));
});

test('the running log: one line each, secrets masked, old days dropped, shared without the home folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-log-'));
  try {
    fs.writeFileSync(path.join(dir, 'qws-2026-11-01.log'), 'old\n');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine');
    let t = new Date(2027, 0, 1, 9, 5, 3, 7);
    const log = A.createLog({ dir, secrets: () => ['hunter2hunter2'], now: () => t });
    log.write('task ab', 'Run echo hunter2hunter2\nsecond line');
    log.write('app', 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD');
    log.write('app', 'x'.repeat(2000));
    await log.flush();
    const text = fs.readFileSync(path.join(dir, 'qws-2027-01-01.log'), 'utf8');
    assert.match(text, /^2027-01-01 09:05:03\.007 \[task ab\] Run echo «[^»]*» ⏎ second line\n/);
    assert.ok(!/hunter2|sk-ant-api03-abc/.test(text));
    assert.ok(text.split('\n')[2].length < 900);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['notes.txt', 'qws-2027-01-01.log'], 'only old logs go');
    t = new Date(2027, 0, 2, 0, 0, 1);
    log.write('app', `opened ${os.homedir()}/project`);
    fs.writeFileSync(path.join(dir, 'server.log'), `loading ${os.homedir()}/model hunter2hunter2\n`);
    const shared = await log.share({ head: 'HEAD', home: os.homedir(), ollamaLog: path.join(dir, 'server.log') });
    assert.match(shared, /^HEAD\n[^]*second line[^]*opened ~\/project[^]*Ollama[^]*loading ~\/model «/);
    assert.match(await log.share({ ollamaLog: path.join(dir, 'none') }), /not found on this PC/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.strictEqual(A.ollamaLogPath('win32', { LOCALAPPDATA: 'C:\\L' }, ''), 'C:\\L\\Ollama\\server.log');
  assert.strictEqual(A.ollamaLogPath('linux', {}, '/home/a'), '');
});

test('with a helper, the winner for all cards is also timed on the everyday model\'s card', async () => {
  const sp = (o) => { const g = 60 * (o.draft_num_predict === 2 ? 1.25 : 1); return { promptTps: o.num_batch === 2048 ? 700 : 350, genTps: o.main_gpu != null ? g * 1.01 : g, tookMs: 1 }; };
  const calls = [];
  const run = (keepCard) => T.search({ keepCard, facts: { moe: true, draft: true, spilled: true, cards: 2 }, first: sp({}), measure: async (o) => { calls.push(JSON.stringify(o)); return sp(o); } });
  const r = await run(0);
  assert.strictEqual(r.best.options.main_gpu, undefined);
  assert.ok(r.rows.some((x) => x.options.main_gpu === 0 && x.options.num_batch === 2048));
  const plain = calls.length;
  calls.length = 0;
  await run(null);
  assert.strictEqual(calls.length, plain - 1);
});

test('keys and passwords handed over on a command line are hidden in the log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-log-'));
  try {
    const log = A.createLog({ dir });
    const S = 'Zx81kQpp02LmA7';
    const lines = [`curl "https://x.com/v1?api_key=${S}&page=2"`, `curl -u bob:${S} https://x`, `mysql --password ${S}`, `mysql -u root -p${S} db`, `setx API_KEY ${S}`, `powershell -c "$env:API_KEY='${S}'; node a.js"`, `tool --token=${S}`, `export GH_TOKEN=${S}`, `${'x '.repeat(120)}ghp_${'a1B2'.repeat(10)}`];
    for (const l of lines) log.write('task', l);
    log.write('task', 'npm run build --prefix app && git commit -m done && setx PATH_X C:/tools && node a.js --port 80');
    await log.flush();
    const text = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
    assert.ok(!text.includes(S) && !/ghp_a1/.test(text), text);
    assert.match(text, /\?api_key=«hidden»&page=2/);
    assert.match(text, /npm run build --prefix app && git commit -m done && setx PATH_X C:\/tools && node a\.js --port 80\n/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('what a command writes is not in the log, and the user\'s words have another line there', () => {
  const b = D.briefCommand;
  const letter = 'Dear Anna, thank you for the lovely evening last week.';
  for (const c of [`powershell -Command "Set-Content notes.txt '${letter}'"`, `powershell -Command "Set-Content notes.txt \\"${letter}\\""`, `echo "${letter}" > notes.txt`, `cat > notes.txt <<'EOF'\n${letter}\nEOF`, `python -c "open('n.txt','w').write('${letter}')"`]) assert.ok(!/Anna/.test(b(c)) && /characters\]/.test(b(c)), `${c} -> ${b(c)}`);
  assert.strictEqual(b('npm test -- --grep "roads"'), 'npm test -- --grep "roads"');
  assert.match(b("powershell -Command \"$c=[System.IO.File]::ReadAllLines('NemoChunk.html'); for($i=63;$i -lt 175;$i++){ $c[$i] }\""), /ReadAllLines\('NemoChunk\.html'\); for\(\$i=63/);
  const heard = [];
  D.setSink((c, t) => heard.push(t));
  const c = {};
  D.add(c, 'notice', { text: 'steer queued: make it purple' }, { text: 'steer queued (14 characters)' });
  D.add(c, 'response', { ok: true, aborted: true, by: 'loop', thinkTail: 'the user wants purple' });
  D.setSink(null);
  assert.ok(!/purple/.test(heard.join()) && heard[0].includes('14 characters'));
  assert.match(c.log[0].text, /purple/, 'the conversation keeps its own');
});

test('a prune waits until it is worth reading the prompt again', () => {
  const TB = require('../src/renderer/toolbudget.js');
  // The field report: 32,000-token window, 147 to 3,847 tokens saved, about 20,000 read again each time.
  for (const saved of [147, 990, 1738, 2742, 3800]) assert.ok(!TB.worthIt(saved * 3.5, 32000), String(saved));
  assert.ok(TB.worthIt(4000 * 3.5, 32000));
  assert.ok(TB.worthIt(500 * 3.5, 32000, { nearlyFull: true }));
});

test('the fifth read of the same lines is refused, and the row of copies leaves the conversation', () => {
  const w = { files: {} };
  const read = { path: 'a.html', start: 256, end: 262, lines: 453, print: 'x' };
  for (let i = 1; i < 5; i++) { assert.strictEqual(R.next(w, read), i); assert.ok(R.next(w, read) < R.REFUSE); R.note(w, read); }
  assert.strictEqual(R.next(w, read), R.REFUSE);
  assert.strictEqual(R.next(w, { ...read, print: 'changed' }), 1);
  assert.match(R.refusal({ ...read, times: 5 }), /^Not run: you have read lines 256-262 of a\.html 4 times/);
  const call = (id, args) => ({ role: 'assistant', content: '', tool_calls: [{ id, function: { name: 'read_file', arguments: args } }] });
  const res = (id, content) => ({ role: 'tool', tool_call_id: id, content });
  const h = [{ role: 'user', content: 'go' }, call('1', 'A'), res('1', 'text A'), call('2', 'B'), res('2', 'text B'), { role: 'user', content: '<system-reminder>x</system-reminder>' }, call('3', 'B'), res('3', 'text B'), call('4', 'B'), res('4', R.refusal({ ...read, times: 5 })),
    { ...call('5', 'B'), content: 'I will look once more.' }, res('5', 'text B')];
  const kept = R.collapse(h, () => 'a.html');
  assert.deepStrictEqual(kept.filter((m) => m.role === 'tool').map((m) => m.tool_call_id), ['1', '3', '5'], 'one real copy of each, and turns that say something');
  for (const m of kept) for (const tc of m.tool_calls || []) assert.ok(kept.some((x) => x.tool_call_id === tc.id));
  assert.strictEqual(kept.filter((m) => m.role === 'user').length, 2);
  // The copy that stays is one with the text, not a later stub.
  for (const stub of ['You already ran this exact call at step 3; the result has not changed.', '[Earlier result of read_file a.html: 9 lines — shortened to save room.]', 'Error: gone']) {
    const two = R.collapse([h[0], call('1', 'A'), res('1', 'text A'), call('2', 'A'), res('2', stub)], () => 'a.html');
    assert.deepStrictEqual(two.filter((m) => m.role === 'tool').map((m) => m.content), ['text A'], stub);
  }
  // Shortened results, a missed edit: the text may be needed once more.
  R.ease(w, 'other.html');
  assert.strictEqual(R.next(w, read), R.REFUSE);
  R.ease(w);
  assert.strictEqual(R.next(w, read), R.WARN);
  R.ease(w, 'a.html', 0);
  assert.strictEqual(R.next(w, read), 1);
  assert.strictEqual(R.collapse(h.slice(0, 5), () => 'a.html'), null);
  assert.strictEqual(R.collapse(h, () => null), null, 'other calls stay');
});

test('the log shortens long texts only, not the code between two short ones', () => {
  const c = "powershell -Command \"$c=[System.IO.File]::ReadAllLines('NemoChunk.html'); $out=@(); for($i=255;$i -lt 262;$i++){ $out += ('{0}: {1}' -f ($i+1), $c[$i]) }\"";
  assert.strictEqual(D.briefCommand(c), c);
});

test('the running step says how far it is, as far as anyone can know', () => {
  const live = { startedAt: 0, promptTokens: 20000, newTokens: 2000, readRate: 500, tokens: 0 };
  assert.deepStrictEqual(M.progressOf(live, 'reading', 2000), { text: 'about 1.0K of 2.0K tokens', share: 0.5 });
  assert.strictEqual(M.progressOf(live, 'reading', 60_000).share, 0.99, 'never past the end');
  assert.deepStrictEqual(M.progressOf({ ...live, readRate: 0, newTokens: null }, 'reading', 9), { text: '20K tokens to read', share: null });
  assert.deepStrictEqual(M.progressOf({ ...live, tokens: 3197 }, 'writing', 9), { text: 'about 3.2K tokens written', share: null });
  assert.strictEqual(M.progressOf(null, 'tool', 9), null);
  assert.strictEqual(M.progressOf({ ...live, mayGuess: false }, 'reading', 60_000).share, null, 'it may be waiting behind another conversation');
  const all = M.newTask(0);
  for (const e of [{ ok: true, ms: 5 }, { ok: false, ms: 5 }, { ok: true, aborted: true, ms: 5 }]) M.account(all, e);
  assert.deepStrictEqual([all.steps, all.all], [1, 3]);
  assert.deepStrictEqual([null, 0.4, 21.3, 3475].map(M.speed), ['–', '0.4 MB/s', '21 MB/s', '3.5 GB/s']);
});

test('hardware figures: cards with and without power and link, and every processor thread', () => {
  const H = require('../src/hardware.js');
  const c = H.parseCards('NVIDIA GeForce RTX 4070, 92, 11302, 12282, 61, 143.20, 200.00, 4, 16\r\nNVIDIA GeForce RTX 3060, 7, 5900, 12288, 44, [N/A], [N/A], 3, 4\r\n');
  assert.deepStrictEqual(c.map((x) => [x.util, x.watts, x.limitW, x.pcieGen, x.pcieWidth]), [[92, 143.2, 200, 4, 16], [7, 0, 0, 3, 4]]);
  assert.strictEqual(H.parseCards('Old Card, 1, 2, 3, 4, 5')[0].pcieGen, 0, 'an old driver gives six fields');
  const q = 'GPU 00000000:01:00.0\n  Tx Throughput  : 21000 KB/s\n  Rx Throughput  : 3475000 KB/s\nGPU 00000000:0C:00.0\n  Tx Throughput : N/A\n  Rx Throughput : 2 MB/s\n';
  assert.deepStrictEqual(H.parseLink(q), [{ toCard: 3475, fromCard: 21 }, { toCard: 2, fromCard: null }]);
  assert.deepStrictEqual(H.parseLink(''), []);
  const th = (idle, user) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });
  assert.deepStrictEqual(H.threadLoad([th(100, 0), th(100, 0)], [th(125, 75), th(200, 0)]), [75, 0]);
  assert.deepStrictEqual(H.threadLoad(null, [th(1, 1)]), [0]);
});

test('thread bars stand in even rows', () => {
  assert.deepStrictEqual([4, 12, 16, 24, 32, 64, 0].map((n) => M.perRow(n, 24)), [4, 12, 16, 24, 16, 22, 1]);
  assert.deepStrictEqual([12, 16, 24, 32].map((n) => M.perRow(n, 12)), [12, 8, 12, 11]);
});

test('average and highest speeds of a task', () => {
  const step = (prompt, reused, promptMs, output, rate) => ({ kind: 'response', ok: true, at: 5, promptTokens: prompt, cachedTokens: reused, promptMs, completionTokens: output, genTokPerSec: rate });
  const s = M.speedStats(M.steps([step(10_000, 0, 10_000, 100, 50), step(12_000, 10_000, 1000, 300, 100), step(12_100, 12_000, 20, 30, 400), step(12_200, null, 900, 5, 999)]));
  assert.deepStrictEqual([Math.round(s.write.avg), s.write.max, Math.round(s.read.avg), s.read.max], [85, 100, 1091, 2000]);
  assert.deepStrictEqual(M.speedStats([]), { write: null, read: null });
});

test('disk speeds and the processor temperature, where someone shares it', () => {
  const H = require('../src/hardware.js');
  const fs = require('fs');
  const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'qw-hwmon-'));
  assert.deepStrictEqual(H.parseSensors('1 2 3\r\n2200000 0 63\r\n'), { read: 2.2, write: 0, cpuTemp: 63 });
  assert.deepStrictEqual(H.parseSensors('5000000 1000000 -'), { read: 5, write: 1, cpuTemp: null });
  assert.strictEqual(H.parseSensors('error'), null);
  for (const [i, name, temp] of [[0, 'nvme', '41000'], [1, 'k10temp', '62750']]) { fs.mkdirSync(`${dir}/hwmon${i}`); fs.writeFileSync(`${dir}/hwmon${i}/name`, `${name}\n`); fs.writeFileSync(`${dir}/hwmon${i}/temp1_input`, temp); }
  assert.strictEqual(H.linuxCpuTemp(dir), 63);
  assert.strictEqual(H.linuxCpuTemp('/nowhere'), null);
  fs.rmSync(dir, { recursive: true });
});
