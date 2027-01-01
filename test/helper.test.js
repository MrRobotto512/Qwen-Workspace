'use strict';
const test = require('node:test');
const assert = require('node:assert');
const H = require('../src/renderer/helper.js');
const N = require('../src/renderer/nodes.js');

const GB = 1024 ** 3;
// qwen3:8b: 36 layers, 32 heads, 8 KV heads, 4096 wide.
const INFO = { 'general.architecture': 'qwen3', 'qwen3.block_count': 36, 'qwen3.attention.head_count': 32, 'qwen3.attention.head_count_kv': 8, 'qwen3.embedding_length': 4096 };

test('the window leaves the helper under Ollama\'s 80% of its card', () => {
  assert.strictEqual(H.kvPerToken(INFO), 4 * 36 * 8 * 128);
  const [first, ...rest] = H.windows({ fileSize: 5.2e9, info: INFO, cardGB: 12, want: 65536 });
  assert.ok(5.2e9 + first * H.kvPerToken(INFO) <= 12 * GB * 0.8);
  assert.ok(first >= 24000 && first < 65536, String(first));
  assert.deepStrictEqual(rest, [16384, 8192]);
  assert.strictEqual(H.windows({ fileSize: 5.2e9, info: INFO, cardGB: 12, want: 16384 })[0], 16384, 'never above the everyday window');
  assert.deepStrictEqual(H.windows({ fileSize: 24e9, info: INFO, cardGB: 12, want: 32768 }), [], 'too big');
  assert.deepStrictEqual(H.windows({ fileSize: 9e9, info: INFO, cardGB: 12, want: 32768 }), [], 'no room for an agent\'s window');
  assert.deepStrictEqual(H.windows({ want: 32768 }), [32768, 16384, 8192], 'unknown card: the test decides');
});

test('the test passes only when both models stayed loaded and the helper is wholly on its card', () => {
  const v = (result, more = {}) => H.verdict({ result: { size: 6, sizeVram: 6, loaded: ['qwen4:35b-a3b', 'qwen3:8b'], ...result }, everyday: 'qwen4:35b-a3b', wasLoaded: true, everydayCard: 0, sameModel: N.sameModel, ...more });
  assert.ok(v({}).ok);
  assert.match(v({ loaded: ['qwen3:8b'] }).text, /Ollama unloaded qwen4:35b-a3b.*smaller helper/);
  assert.match(v({ loaded: ['qwen3:8b'] }, { everydayCard: undefined }).text, /uses all cards: tune it/);
  assert.ok(v({ loaded: ['qwen3:8b'] }, { wasLoaded: false }).ok, 'the everyday model runs on another computer');
  assert.match(v({ sizeVram: 3 }).text, /does not fit that card/);
  assert.ok(!v({ error: 'ECONNREFUSED', fatal: true }).retry);
});

test('the helper applies to its server, model and window only, and not when off', () => {
  const h = { on: true, nodeId: 'this-pc', baseUrl: 'http://localhost:11434', model: 'qwen3:8b', numCtx: 24576, options: { main_gpu: 1, num_gpu: 9 }, everyday: { model: 'qwen4:35b-a3b', shared: false } };
  assert.deepStrictEqual(H.optionsFor(h, 'http://127.0.0.1:11434/v1', 'qwen3:8b', 24576), { main_gpu: 1 });
  assert.strictEqual(H.optionsFor(h, 'http://localhost:11434', 'qwen3:8b', 32768), null, 'not the tested window');
  assert.strictEqual(H.optionsFor(h, 'http://localhost:11434', 'qwen4:35b-a3b', 24576), null);
  assert.strictEqual(H.optionsFor({ ...h, off: 'oom' }, 'http://localhost:11434', 'qwen3:8b', 24576), null);
  assert.strictEqual(H.optionsFor(null, 'http://localhost:11434', 'qwen3:8b', 24576), null);
  const nodes = [{ id: 'this-pc', enabled: true, baseUrl: 'http://localhost:11434/v1' }];
  assert.strictEqual(H.active({ model: 'qwen4:35b-a3b', helper: h }, nodes).node, nodes[0]);
  assert.strictEqual(H.active({ model: 'qwen4:35b-a3b', helper: h }, [{ ...nodes[0], baseUrl: 'http://other:11434' }]), null, 'tested at another address');
  assert.strictEqual(H.active({ model: 'qwen4:35b-a3b', helper: { ...h, on: false } }, nodes), null);
  assert.strictEqual(H.active({ model: 'qwen4:35b-a3b', helper: h }, [{ ...nodes[0], enabled: false }]), null);
  assert.strictEqual(H.describe(h), 'qwen3:8b on card #1');
  assert.strictEqual(H.describe(null), 'off');
});

test('the helper pauses when what it was tested next to has changed', () => {
  const key = 'http://localhost:11434|qwen4:35b-a3b';
  const tuned = { [key]: { options: { main_gpu: 0 }, numCtx: 32000 } };
  const helper = { on: true, nodeId: 'this-pc', baseUrl: 'http://localhost:11434', model: 'qwen3:8b', numCtx: 16384, options: { main_gpu: 1 }, everyday: { model: 'qwen4:35b-a3b', shared: true, card: 0, numCtx: 32000 } };
  const s = { helper, model: 'qwen4:35b-a3b', contextLength: 32000, speedTune: tuned };
  const nodes = [{ id: 'this-pc', enabled: true, baseUrl: 'http://localhost:11434' }];
  assert.ok(H.active(s, nodes));
  assert.ok(H.active({ ...s, contextLength: 16000 }, nodes), 'a smaller window takes less');
  for (const change of [{ model: 'qwen3:8b' }, { model: 'qwen3-coder:30b' }, { contextLength: 64000 }, { speedTune: {} }]) {
    assert.strictEqual(H.active({ ...s, ...change }, nodes), null, JSON.stringify(change));
    assert.match(H.describe(helper, { ...s, ...change }), /^paused \(/);
  }
  const elsewhere = { ...s, helper: { ...helper, everyday: { model: 'other:70b', shared: false } }, model: 'other:70b', contextLength: 64000 };
  assert.ok(H.active(elsewhere, nodes), 'the everyday model is on another computer');
  assert.strictEqual(H.active({ ...elsewhere, model: 'qwen4:35b-a3b' }, nodes), null, 'this one may be here too');
  assert.strictEqual(H.active({ ...elsewhere, model: 'qwen3:8b' }, nodes), null);
});
