'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/renderer/models.js');
const Nodes = require('../src/renderer/nodes.js');

const specs = { gpu: { name: 'RTX 3060', vramGB: 12 }, gpus: [{ name: 'RTX 3060', vramGB: 12 }], ramGB: 48, threads: 24 };

test('Qwen4 is not listed until QWS has found it', () => {
  assert.equal(M.discoveredModels({}, []).length, 0);
  assert.ok(!M.recommendModels(specs).models.some((m) => /qwen4/.test(m.id)));
  assert.equal(M.discoveredModels({ 'qwen4:35b-a3b': { status: 'missing' } }, []).length, 0);
});

test('found in Ollama\'s library: listed under the tag found, with the real size', () => {
  const extra = M.discoveredModels({ 'qwen4:35b-a3b': { status: 'ok', id: 'qwen4:35b', sizeGB: 22.43, source: 'ollama' } }, []);
  assert.equal(extra.length, 1);
  assert.equal(extra[0].id, 'qwen4:35b');
  assert.equal(extra[0].sizeGB, 22.4);
  const { models } = M.recommendModels(specs, extra);
  const q4 = models.find((m) => m.id === 'qwen4:35b');
  assert.ok(q4);
  assert.equal(q4.fit, 'mixed'); // 22 GB on a 12 GB card with 48 GB RAM: MoE, partly on CPU
});

test('found as a Hugging Face GGUF, or already downloaded under any Qwen4 name', () => {
  const hf = M.discoveredModels({ 'qwen4:35b-a3b': { status: 'ok', id: 'hf.co/unsloth/Qwen4-35B-A3B-GGUF:Q4_K_M', sizeGB: 21, source: 'huggingface' } }, []);
  assert.equal(hf[0].id, 'hf.co/unsloth/Qwen4-35B-A3B-GGUF:Q4_K_M');
  assert.equal(hf[0].discoveredFrom, 'huggingface');
  const inst = M.discoveredModels({}, ['qwen3:8b', 'qwen4:35b-a3b-q8_0']);
  assert.equal(inst[0].id, 'qwen4:35b-a3b-q8_0');
  assert.equal(inst[0].discoveredFrom, 'installed');
  // the tag the library check found counts when installed, whatever its name
  assert.equal(M.discoveredModels({ 'qwen4:35b-a3b': { status: 'ok', id: 'qwen4:35b', sizeGB: 22 } }, ['qwen4:35b'])[0].discoveredFrom, 'installed');
  // other Qwen4 sizes and look-alikes are not this entry
  for (const n of ['qwen4:latest', 'qwen4:0.6b', 'qwen4-coder:30b', 'Qwen4.1:8b', 'myqwen4-x:1b', 'deepseek-r1-distill-qwen4-7b', 'hf.co/unsloth/Qwen4-0.6B-GGUF:Q4_K_M', 'qwen4:350b']) {
    assert.equal(M.discoveredModels({}, [n]).length, 0, n);
  }
  // an installed small Qwen4 does not hide the real 35B-A3B row
  const both = M.discoveredModels({ 'qwen4:35b-a3b': { status: 'ok', id: 'qwen4:35b-a3b', sizeGB: 22 } }, ['qwen4:0.6b']);
  assert.equal(both[0].id, 'qwen4:35b-a3b');
  assert.equal(M.discoveredModels({}, ['hf.co/unsloth/Qwen4-35B-A3B-GGUF:Q4_K_M'])[0].discoveredFrom, 'installed');
  // Qwen3.x and other names are not Qwen4
  assert.equal(M.discoveredModels({}, ['qwen3.6:35b-a3b', 'qwen3:4b', 'myqwen40:1b']).length, 0);
});

test('catalogEntryFor and KNOWN_MODELS know Qwen4 (for routing and the ⚡ node pick)', () => {
  assert.equal(M.catalogEntryFor('qwen4:35b-a3b').name, 'Qwen4 35B-A3B');
  assert.equal(M.catalogEntryFor('hf.co/unsloth/Qwen4-35B-A3B-GGUF:Q4_K_M').name, 'Qwen4 35B-A3B');
  assert.ok(M.KNOWN_MODELS.some((m) => m.id === 'qwen4:35b-a3b'));
  const nodes = [{ id: 'alien', enabled: true, highPerf: true, baseUrl: 'http://a:11434' }];
  const pick = Nodes.pickHighPerf(nodes, { alien: { up: true, models: ['qwen3:8b', 'qwen4:35b-a3b'] } }, 'qwen3:8b', M.KNOWN_MODELS);
  assert.equal(pick.model, 'qwen4:35b-a3b');
});

test('Qwen4 needs Ollama 0.40.21 and its cache is not estimated with the dense formula', () => {
  assert.equal(M.DISCOVER_CATALOG[0].minOllama, '0.40.21');
  assert.ok(!M.DISCOVER_CATALOG[0].discover.tags.includes('qwen4:latest'), ':latest may be another size');
  assert.equal(Nodes.kvBytesPerToken({ 'general.architecture': 'qwen4exp', 'qwen4exp.block_count': 48, 'qwen4exp.attention.head_count': 32, 'qwen4exp.attention.head_count_kv': 4 }), null);
  assert.ok(Nodes.kvBytesPerToken({ 'general.architecture': 'qwen3', 'qwen3.block_count': 36, 'qwen3.attention.head_count': 32, 'qwen3.attention.head_count_kv': 8, 'qwen3.attention.key_length': 128 }) > 0);
});

test('long-context view lists a found Qwen4 at its native 1M window', () => {
  const extra = M.discoveredModels({ 'qwen4:35b-a3b': { status: 'ok', id: 'qwen4:35b-a3b', sizeGB: 22, source: 'ollama' } }, []);
  const { models } = M.recommendLongContext({ ...specs, gpu: { name: 'x', vramGB: 24 } }, extra);
  const q4 = models.find((m) => m.id === 'qwen4:35b-a3b');
  assert.ok(q4 && q4.maxCtx === 1048576 && !q4.needsYarn);
});

test('removeQuestion: size, where, and what in QWS uses the model', () => {
  assert.equal(M.removeQuestion('qwen3:8b', { sizeGB: 5.2 }), 'Remove qwen3:8b from this PC? This frees about 5.2 GB of disk. You can download it again later.');
  assert.match(M.removeQuestion('gemma4:26b', { where: 'Alien', uses: ['the everyday model'] }), /from Alien\?.*QWS uses it as the everyday model: pick another model afterwards/s);
  assert.doesNotMatch(M.removeQuestion('x:1b'), /frees/);
});
