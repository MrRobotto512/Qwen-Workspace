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

test('the time of a task is split into writing, reading, loading and the rest', () => {
  const log = [{ kind: 'response', ok: true, at: 500, completionTokens: 999, genTokPerSec: 1 }, { kind: 'response', ok: true, at: 60_000, loadMs: 5000, promptMs: 10_000, completionTokens: 2000, genTokPerSec: 50, ms: 55_000, promptTokens: 8000, cachedTokens: 6000 },
    { kind: 'tool' }, { kind: 'response', ok: false, at: 61_000 }, { kind: 'response', ok: true, at: 70_000, promptMs: 1000, ms: 4000, completionTokens: 30 }];
  assert.deepStrictEqual(M.timeSplit(log, 1000, 101_000), { load: 5000, read: 11_000, write: 43_000, other: 41_000 });
  const s = M.steps(log, 1000);
  assert.deepStrictEqual(s.map((x) => [x.at, x.reused, x.rate]), [[70_000, null, 0], [60_000, 6000, 50]]);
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
  for (const x of ['dir', 'git status', 'powershell -Command "Get-ChildItem modules"', '']) assert.strictEqual(c(x), null, x);
});

test('the third read of the same lines is noticed, with other bounds too, and a change starts anew', () => {
  const w = { files: {} };
  const n = (start, end, print = 'x') => R.note(w, { path: 'a.html', start, end, lines: 453, print });
  // The field report: 63-175, 175-262, 262-453, then 63-262, 262-380, 380-453 ...
  assert.deepStrictEqual([n(63, 175), n(175, 262), n(262, 453), n(63, 262), n(262, 380), n(380, 453)], [1, 1, 1, 2, 2, 2]);
  assert.strictEqual(n(63, 175), 3);
  assert.strictEqual(n(1, 60), 1, 'lines not read before');
  assert.strictEqual(n(63, 175, 'changed'), 1);
  R.clear(w);
  assert.strictEqual(n(63, 175), 1);
  const big = R.notice({ path: 'a.html', start: 63, end: 175, lines: 453, times: 3, tokens: 9000, window: 32000 });
  assert.match(big, /read number 3 of lines 63-175 of a\.html with nothing changed.*9K tokens of your 32K window.*edit_file.*small script/);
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
