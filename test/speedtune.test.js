'use strict';
const test = require('node:test');
const assert = require('node:assert');
const T = require('../src/renderer/speedtune.js');

const M = (promptTps, genTps, extra = {}) => ({ promptTps, genTps, tookMs: 1000, ...extra });
const id = (o) => JSON.stringify(o);

test('one key per server and model, however written', () => {
  assert.strictEqual(T.tuneKey('http://127.0.0.1:11434/v1/', 'a'), 'http://localhost:11434|a:latest');
  assert.strictEqual(T.tuneKey('http://localhost:11434', 'a:latest'), 'http://localhost:11434|a:latest');
  assert.strictEqual(T.tuneKey('', 'a'), '');
});

test('only known whole-number options in range reach a request', () => {
  assert.deepStrictEqual(T.cleanOptions({ num_batch: 2048, main_gpu: 0, draft_num_predict: 2, num_ctx: 9, num_gpu: 3 }), { draft_num_predict: 2, main_gpu: 0, num_batch: 2048 });
  assert.deepStrictEqual(T.cleanOptions({ num_batch: '2048', main_gpu: -1, draft_num_predict: 2.5 }), {});
  assert.deepStrictEqual(T.cleanOptions(null), {});
});

test('a tuning applies to its server, model and window, and not when turned off', () => {
  const st = { 'http://localhost:11434|m:latest': { options: { num_batch: 2048 }, numCtx: 32768 } };
  const get = (u, m, c, s = st) => T.optionsFor(s, u, m, c);
  assert.deepStrictEqual(get('http://127.0.0.1:11434/v1', 'm', 32768), { num_batch: 2048 });
  assert.deepStrictEqual(get('http://localhost:11434', 'm', 8192), { num_batch: 2048 });
  assert.deepStrictEqual(get('http://localhost:11434', 'm', 65536), {});
  assert.deepStrictEqual(get('http://localhost:11434', 'm', undefined), {});
  assert.deepStrictEqual(get('http://alien:11434', 'm', 8192), {});
  assert.deepStrictEqual(get('http://localhost:11434', 'other', 8192), {});
  assert.deepStrictEqual(get('http://localhost:11434', 'm', 8192, { 'http://localhost:11434|m:latest': { ...Object.values(st)[0], off: 'oom' } }), {});
  assert.deepStrictEqual(get('http://localhost:11434', 'm', 8192, null), {});
});

test('what is tried depends on the model and the cards', () => {
  const flat = (f) => T.rounds(f).flat().map(id);
  assert.deepStrictEqual(flat({ cards: 1 }), [id({ num_batch: 2048 })]);
  assert.ok(flat({ cards: 2, sizeGB: 6, largestCardGB: 12 }).includes(id({ main_gpu: 1 })));
  assert.ok(flat({ cards: null, sizeGB: 6 }).includes(id({ main_gpu: 1 })), 'a remote node may have a second card');
  assert.ok(!flat({ cards: 2, sizeGB: 14, largestCardGB: 12 }).some((x) => x.includes('main_gpu')), 'a dense model bigger than a card');
  assert.ok(!flat({ cards: null, spilled: true }).some((x) => x.includes('main_gpu')));
  assert.ok(flat({ cards: 2, moe: true, spilled: true, sizeGB: 24, largestCardGB: 12 }).some((x) => x.includes('main_gpu')), 'a MoE model can be faster on the good card alone');
  assert.ok(flat({ draft: true }).includes(id({ draft_num_predict: 2 })));
  assert.ok(T.hasDraftLayer({ 'general.architecture': 'qwen4', 'qwen4.nextn_predict_layers': 1 }));
  assert.ok(!T.hasDraftLayer({ 'general.architecture': 'qwen3' }));
});

const searchWith = (table, facts, more = {}) => {
  const calls = [];
  return T.search({
    facts, first: table['{}'], calls,
    measure: async (o) => { calls.push(id(o)); const v = table[id(o)]; return typeof v === 'function' ? v(calls) : v || { error: 'HTTP 500: no' }; },
    ...more
  }).then((r) => ({ ...r, calls }));
};

test('each round builds on the best so far; the winner is checked against the default again', async () => {
  const d2 = { draft_num_predict: 2 };
  const r = await searchWith({ '{}': M(200, 10), [id(d2)]: M(200, 16), [id({ draft_num_predict: 4 })]: M(200, 15), [id({ ...d2, num_batch: 1024 })]: M(400, 16), [id({ ...d2, num_batch: 2048 })]: M(600, 16) }, { moe: true, draft: true, spilled: true, cards: 1 });
  assert.deepStrictEqual(r.best.options, { ...d2, num_batch: 2048 });
  assert.strictEqual(r.calls.at(-1), '{}');
  assert.ok(Math.abs(r.faster - (1500 / 200 + 40) / (1500 / 600 + 25)) < 1e-9);
  assert.match(T.resultText(r), /^Kept: drafts 2 tokens ahead \+ reads 2048 tokens at a time\..*instead of 47\.5 s/);
});

test('noise, failures and a default that was only slow the first time change nothing', async () => {
  const near = await searchWith({ '{}': M(200, 10), [id({ num_batch: 2048 })]: M(210, 10.2) }, { cards: 1 });
  assert.deepStrictEqual(near.best.options, {});
  assert.strictEqual(near.calls.length, 1, 'no second check without a winner');
  const failed = await searchWith({ '{}': M(200, 10) }, { cards: 2, sizeGB: 5, largestCardGB: 12 });
  assert.deepStrictEqual(failed.best.options, {});
  assert.match(T.resultText(failed), /No setting was clearly faster.*noise\): writes 10 tok\/s.*Nothing was changed/);
  const table = { '{}': () => M(200, 13), [id({ num_batch: 2048 })]: M(200, 13) };
  const cold = await T.search({ facts: { cards: 1 }, first: M(200, 10), measure: async (o) => (typeof table[id(o)] === 'function' ? table[id(o)]() : table[id(o)]) });
  assert.deepStrictEqual(cold.best.options, {});
  assert.strictEqual(cold.base.genTps, 13);
});

test('a stop or a lost server ends the search without a result', async () => {
  let n = 0;
  const s = await searchWith({ '{}': M(200, 10) }, { cards: 2 }, { stopped: () => ++n > 1 });
  assert.ok(s.stopped && !s.best);
  const f = await T.search({ facts: { cards: 1 }, first: M(1, 1), measure: async () => ({ error: 'ECONNREFUSED', fatal: true }) });
  assert.strictEqual(f.error, 'ECONNREFUSED');
  assert.ok(!f.best);
});

test('speeds count only tokens that were read, and refuse an answer too short to time', () => {
  const j = { prompt_eval_count: 3000, prompt_eval_cached_count: 1000, prompt_eval_duration: 4e9, eval_count: 200, eval_duration: 10e9 };
  assert.deepStrictEqual(T.speeds(j), { promptTps: 500, genTps: 20 });
  assert.ok(T.speeds({ ...j, eval_count: 5 }).error);
  assert.ok(T.speeds({ ...j, prompt_eval_cached_count: 3000 }).error);
  assert.ok(T.speeds({}).error);
});

test('the expert cache is offered only where it can matter', () => {
  assert.strictEqual(T.moeCacheAdvice({ cache: T.cacheState({ moe: false, spilled: true }) }), null);
  assert.strictEqual(T.moeCacheAdvice({ cache: T.cacheState({ moe: true, spilled: false }) }), null);
  const a = T.moeCacheAdvice({ cache: 'off', versionOk: true, where: 'Alien' });
  assert.ok(/^setx LLAMA_ARG_MOE_CACHE_FIT 1$/m.test(a.command) && /# Linux/.test(a.command) && !a.known, 'an unknown system gets every command, and no copy button');
  assert.match(a.text, /slower/);
  assert.match(a.undo, /setx LLAMA_ARG_MOE_CACHE_FIT 0/);
  const win = T.moeCacheAdvice({ cache: 'off', versionOk: true, platform: T.platformOf('windows') });
  assert.ok(win.known && win.command === 'setx LLAMA_ARG_MOE_CACHE_FIT 1');
  assert.deepStrictEqual([T.platformOf('macOS'), T.platformOf('linux'), T.platformOf(''), T.platformOf(undefined)], ['darwin', 'linux', undefined, undefined]);
  const old = T.moeCacheAdvice({ cache: 'off', versionOk: false, where: 'Alien' });
  assert.ok(!old.command && /Update Ollama/.test(old.text));
});

// Measured on an RTX 4070 + RTX 3060 with qwen4:35b-a3b.
const OFF = { ...M(817, 65), numCtx: 32768 };
const ON = { ...M(732, 73), numCtx: 32768 };

test('two results are compared for a typical step, with the point where long reads turn it', () => {
  const c = T.compare(ON, OFF);
  assert.strictEqual(c.verdict, 'faster');
  assert.match(c.text, /takes 7\.5 s instead of 8\.0 s \(6% faster\)/);
  assert.match(c.longReads, /more than about 4,500 new tokens|more than about 5,000 new tokens/);
  const back = T.compare(OFF, ON);
  assert.ok(back.verdict === 'slower' && !back.longReads && /6% slower/.test(back.text));
  assert.strictEqual(T.compare(M(800, 65), OFF).verdict, 'same');
  assert.strictEqual(T.compare(M(900, 80), OFF).longReads, '');
  assert.strictEqual(T.compare(M(0, 0), OFF), null);
});

test('once tried both ways, the cache advice is about this model on these cards', () => {
  const ask = (o) => T.moeCacheAdvice({ versionOk: true, numCtx: 32768, where: 'Alien', platform: 'win32', ...o });
  const good = ask({ cache: 'on', runs: { on: ON, off: OFF } });
  assert.ok(/pays off here/.test(good.text) && /Leave it on/.test(good.text) && /reads more slowly/.test(good.text) && good.undo === 'setx LLAMA_ARG_MOE_CACHE_FIT 0' && !good.command);
  assert.match(ask({ cache: 'on', runs: { on: OFF, off: ON } }).text, /makes this model slower.*Turn it off/);
  assert.match(ask({ cache: 'on', runs: { on: OFF, off: OFF } }).text, /no real difference/);
  const missed = ask({ cache: 'off', runs: { on: ON, off: OFF } });
  assert.ok(/was faster/.test(missed.text) && missed.command === 'setx LLAMA_ARG_MOE_CACHE_FIT 1');
  const right = ask({ cache: 'off', runs: { on: OFF, off: ON } });
  assert.ok(/did not help/.test(right.text) && !right.command);
  // A result for another window, or none with the cache off, is no basis for a verdict.
  for (const runs of [{ on: ON }, undefined, { on: ON, off: { ...OFF, numCtx: 8192 } }]) assert.match(ask({ cache: 'on', runs }).text, /the figures above are worse/);
  const maybe = ask({ cache: 'maybe', runs: { on: ON, off: OFF } }).text;
  assert.ok(/More free memory/.test(maybe) && !/pays off/.test(maybe), 'no verdict when it may simply fit now');
});

test('the cache is told from a model that simply fits now by the size Ollama reports', () => {
  const GB = 1e9;
  const s = (o) => T.cacheState({ moe: true, spilledBefore: true, spilled: false, fileSize: 24 * GB, versionOk: true, ...o });
  assert.strictEqual(s({ size: 15 * GB }), 'on');
  assert.strictEqual(s({ size: 26 * GB }), 'maybe'); // weights and context all on the cards: a card was added
  assert.strictEqual(s({ size: 15 * GB, fileSize: 0 }), 'maybe');
  assert.strictEqual(s({ size: 26 * GB, spilled: true }), 'off');
  assert.strictEqual(s({ size: 15 * GB, versionOk: false }), null);
  assert.strictEqual(s({ size: 15 * GB, spilledBefore: false }), null);
  assert.strictEqual(s({ moe: false, spilled: true }), null);
});

test('the results with and without the cache are both kept from run to run', () => {
  const first = { runs: T.remember(undefined, { cache: 'off', after: M(817, 65), numCtx: 32768 }) };
  const second = { runs: T.remember(first, { cache: 'on', after: M(732, 73), numCtx: 32768 }) };
  const third = T.remember(second, { cache: 'on', after: M(740, 74), numCtx: 32768 });
  assert.strictEqual(third.off.genTps, 65);
  assert.strictEqual(third.on.genTps, 74);
  assert.deepStrictEqual(T.remember({ runs: third }, { cache: 'maybe', after: M(1, 1), numCtx: 1 }), third);
});

test('the test prompt starts differently each time and is long enough to time', () => {
  assert.notStrictEqual(T.testPrompt('1').slice(0, 10), T.testPrompt('2').slice(0, 10));
  assert.ok(T.testPrompt('1').length > 7000 && T.testPrompt('1').length < 14000);
});

test('a dense model that spilled still gets its window fitted; other tunings settle the fit', () => {
  const st = (e) => ({ 'http://a|m:latest': { options: { num_batch: 2048 }, numCtx: 8192, ...e } });
  assert.ok(!T.settlesFit(st({ spilled: true, moe: false }), 'http://a', 'm', 8192));
  assert.ok(T.settlesFit(st({ spilled: true, moe: true }), 'http://a', 'm', 8192));
  assert.ok(T.settlesFit(st({ spilled: false }), 'http://a', 'm', 8192));
  assert.ok(!T.settlesFit(st({}), 'http://a', 'm', 16384));
});

test('a run without a winner says when it removes settings kept before', () => {
  const r = { best: { options: {} }, base: M(200, 10) };
  assert.match(T.resultText(r, { num_batch: 2048 }), /kept before \(reads 2048 tokens at a time\) no longer win/);
  assert.match(T.resultText(r, {}), /Nothing was changed/);
});

test('a failed try reads as a sentence', () => {
  assert.strictEqual(T.errorText('HTTP 500: {"error":"llama-server process has terminated: invalid value for main_gpu: 1"}'), 'did not load (invalid value for main_gpu: 1)');
  assert.strictEqual(T.errorText('the answer was too short to time'), 'the answer was too short to time');
});

test('load failures are told apart from other errors', () => {
  for (const t of ['llama-server process has terminated: exit status 1', 'llama-server reported out-of-memory during startup: x', 'CUDA error: out of memory', 'error loading model']) assert.ok(T.LOAD_FAILED.test(t), t);
  for (const t of ['invalid tool call', 'an error was encountered while running the model: EOF']) assert.ok(!T.LOAD_FAILED.test(t), t);
});

test('a card is named by the memory that fills up, whatever its number', () => {
  // nvidia-smi lists the 3060 first here; Ollama's card 0 is the 4070. A game holds 900 MB throughout.
  const c = (a, b) => [{ name: 'NVIDIA GeForce RTX 3060', usedMB: a }, { name: 'NVIDIA GeForce RTX 4070', usedMB: b }];
  const rows = [{ options: {}, cards: c(11000, 11900) }, { options: { main_gpu: 0 }, cards: c(0, 12100) }, { options: { main_gpu: 1 }, cards: c(11300, 900) }];
  assert.deepStrictEqual(T.nameCards(rows), { 0: 'RTX 4070', 1: 'RTX 3060' });
  assert.strictEqual(T.describeOptions({ draft_num_predict: 2, main_gpu: 0 }, T.nameCards(rows)), 'drafts 2 tokens ahead + RTX 4070 only');
  assert.strictEqual(T.describeOptions({ main_gpu: 0 }), 'one card only (#0)');
  assert.deepStrictEqual(T.nameCards(rows.slice(0, 2)), {}, 'unclear when the other card was never used alone');
  assert.deepStrictEqual(T.nameCards([{ options: { main_gpu: 0 } }]), {}, 'another computer reports no cards');
  const twins = rows.map((r) => ({ ...r, cards: r.cards.map((x) => ({ ...x, name: 'NVIDIA GeForce RTX 3060' })) }));
  assert.deepStrictEqual(T.nameCards(twins), { 0: 'RTX 3060 (card 2)', 1: 'RTX 3060 (card 1)' });
});

test('when one card wins with bigger batches, all cards are timed with them too', async () => {
  const [one, both] = [{ main_gpu: 0, num_batch: 2048 }, { num_batch: 2048 }];
  const table = { '{}': M(350, 60), [id({ main_gpu: 0 })]: M(350, 70), [id(one)]: M(600, 70), [id(both)]: M(620, 62) };
  const r = await searchWith(table, { cards: 2, moe: true, spilled: true });
  assert.deepStrictEqual(r.best.options, one);
  assert.ok(r.calls.includes(id(both)));
  const tries = T.triesOf(r.rows);
  assert.strictEqual(tries.filter((t) => !Object.keys(t.options).length).length, 1, 'the default is listed once');
  assert.ok(tries.some((t) => t.error));
  assert.match(T.whyOneCard(tries, one, { 0: 'RTX 4070' }), /^Why only the RTX 4070: with Ollama's own choice of cards, a typical agent step takes 8\.9 s instead of 8\.2 s \(7% slower\)\.$/);
  assert.strictEqual(T.whyOneCard(tries, both), '');
  const other = await searchWith({ ...table, [id(both)]: M(1500, 70) }, { cards: 2, moe: true, spilled: true });
  assert.deepStrictEqual(other.best.options, both, 'and win when they are clearly faster');
});
