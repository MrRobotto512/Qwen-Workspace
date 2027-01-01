'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/renderer/progress.js');
const N = require('../src/renderer/nodes.js');

test('clock and token formatting', () => {
  assert.equal(P.fmtClock(0), '0:00');
  assert.equal(P.fmtClock(102_400), '1:42');
  assert.equal(P.fmtClock(3_725_000), '1:02:05');
  assert.equal(P.fmtTokens(840), '840');
  assert.equal(P.fmtTokens(5291), '5.3K');
});

test('estimateTokens counts text, tool calls and images', () => {
  assert.equal(P.estimateTokens([{ role: 'user', content: 'x'.repeat(400) }]), 100);
  assert.equal(P.estimateTokens([{ role: 'user', content: 'abcd', images: [{}, {}] }]), 1601);
  assert.ok(P.estimateTokens([{ role: 'assistant', content: '', tool_calls: [{ function: { name: 'run_command', arguments: '{"command":"dir"}' } }] }]) > 5);
});

test('statusLine: reading the prompt, then thinking with speed, slow hint only with a spill', () => {
  const t0 = 1_000_000;
  assert.equal(P.statusLine({ startedAt: t0, tokens: 0, phase: 'prompt', promptTokens: 5291, model: 'qwen3:14b' }, t0 + 102_000), 'Reading the prompt (~5.3K tokens) (qwen3:14b) · 1:42');
  const thinking = { startedAt: t0, firstAt: t0 + 60_000, tokens: 400, phase: 'thinking' };
  assert.equal(P.statusLine({ startedAt: t0, tokens: 0, phase: 'prompt', promptTokens: 5291, model: 'qwen4:35b', loading: true }, t0 + 5_000), 'Loading the model, then reading the prompt (~5.3K tokens) (qwen4:35b) · 0:05');
  assert.equal(P.statusLine(thinking, t0 + 160_000), 'Thinking · ~400 tokens · 4.0 tok/s · 2:40');
  assert.equal(P.statusLine({ ...thinking, spill: { pct: 69 } }, t0 + 160_000), 'Thinking · ~400 tokens · 4.0 tok/s · slow: the model is partly on the CPU · 2:40');
  assert.equal(P.statusLine({ startedAt: t0, firstAt: t0 + 1000, tokens: 300, phase: 'writing' }, t0 + 11_000), 'Writing · ~300 tokens · 30 tok/s · 0:11');
  assert.equal(P.statusLine({ startedAt: t0, firstAt: t0 + 1000, tokens: 1, phase: 'tool' }, t0 + 1200), 'Writing a tool call · ~1 tokens · 0:01');
});

test('ollamaStats and timingText describe where the time went', () => {
  const s = P.ollamaStats({ prompt_eval_count: 5047, prompt_eval_duration: 84_200_000_000, eval_count: 312, eval_duration: 97_500_000_000, load_duration: 12_000_000 });
  assert.deepEqual(s, { promptTokens: 5047, completionTokens: 312, promptMs: 84200, loadMs: 12, genTokPerSec: 3.2 });
  assert.equal(P.timingText({ ...s, ms: 182_000 }), ' · prompt 84.2s · 3.2 tok/s · total 182.0s');
  assert.equal(P.timingText({ firstMs: 2500, ms: 9000 }), ' · first token 2.5s · total 9.0s');
  assert.equal(P.timingText({ loadMs: 15_000, promptMs: 1000 }), ' · load 15.0s · prompt 1.0s');
  assert.deepEqual(P.ollamaStats(null), {});
});

test('fitContext: the largest context that fits the GPU, or none', () => {
  const GB = 1e9;
  // 9 GB of weights, 32K context → 15 GB loaded, 12 GB on the GPU: KV ≈ 183 KB/token.
  const fit = N.fitContext({ size: 15 * GB, size_vram: 12 * GB, file_size: 9 * GB }, 32768);
  assert.ok(fit.ctx >= 8192 && fit.ctx < 32768 && fit.ctx % 1024 === 0, JSON.stringify(fit));
  // The field report: qwen3:14b, 14.9 GB loaded, 10.3 on the GPU — not even 4K fits.
  assert.deepEqual(N.fitContext({ size: 14.9 * GB, size_vram: 10.3 * GB, file_size: 9.3 * GB }, 32768), { tooSmall: true });
  assert.equal(N.fitContext({ size: 10 * GB, size_vram: 10 * GB, file_size: 9 * GB }, 8192), null, 'already fits');
  assert.equal(N.fitContext({ size: 10 * GB, size_vram: 5 * GB }, 8192), null, 'no file size: cannot tell');
});

test('kvBytesPerToken reads Ollama model_info; predictFit says whether it fits before loading', () => {
  // qwen3:14b-like: 40 layers, 8 KV heads, 128-dim keys and values → 160 KiB per token.
  const info = { 'general.architecture': 'qwen3', 'qwen3.block_count': 40, 'qwen3.attention.head_count': 40, 'qwen3.attention.head_count_kv': 8, 'qwen3.attention.key_length': 128, 'qwen3.attention.value_length': 128 };
  assert.equal(N.kvBytesPerToken(info), 40 * 8 * 256 * 2);
  assert.equal(N.kvBytesPerToken({ 'general.architecture': 'llama', 'llama.block_count': 32, 'llama.attention.head_count': 32, 'llama.attention.head_count_kv': [8, 8], 'llama.embedding_length': 4096 }), 32 * 8 * 256 * 2);
  assert.equal(N.kvBytesPerToken({ 'general.architecture': 'gemma3', 'gemma3.attention.sliding_window': 1024, 'gemma3.block_count': 34 }), null);
  assert.equal(N.kvBytesPerToken({}), null);
  const GB = 1e9;
  const kv = N.kvBytesPerToken(info);
  // The field report: 9.3 GB of weights, 32K context, a 12 GB card.
  const p = N.predictFit({ weights: 9.3 * GB, kvPerToken: kv, ctx: 32768, vram: 12 * GB });
  assert.equal(p.fits, false);
  assert.equal(p.neededGB, 15.2);
  assert.ok(p.fitCtx >= 8192 && p.fitCtx <= 12288 && p.fitCtx % 1024 === 0, JSON.stringify(p));
  assert.equal(N.predictFit({ weights: 5 * GB, kvPerToken: kv, ctx: 16384, vram: 12 * GB }).fits, true);
  assert.deepEqual(N.predictFit({ weights: 11.5 * GB, kvPerToken: kv, ctx: 32768, vram: 12 * GB }), { fits: false, neededGB: 17.4, vramGB: 12, tooSmall: true });
  assert.equal(N.predictFit({ weights: 0, kvPerToken: kv, ctx: 1, vram: 1 }), null);
});

test('timingText shows the draft model and how much of its guessing was kept', () => {
  assert.equal(P.timingText({ genTokPerSec: 42.5, draftModel: 'qwen/qwen3-1.7b', draftAccepted: 62, ms: 3000 }), ' · 42.5 tok/s · draft qwen/qwen3-1.7b kept 62% · total 3.0s');
});

test('isMoE spots mixture-of-experts models from model_info', () => {
  assert.equal(N.isMoE({ 'general.architecture': 'qwen3moe', 'qwen3moe.expert_count': 128, 'qwen3moe.expert_used_count': 8 }), true);
  assert.equal(N.isMoE({ 'general.architecture': 'qwen3', 'qwen3.block_count': 40 }), false);
  assert.equal(N.isMoE(null), false);
});

test('statusLine: past the time reading can take, a silent step is probably writing a tool call', () => {
  // The field report: 8,445 tokens at 530 tokens a second, then 115 s of silence for a 654-line file.
  const p = { startedAt: 0, tokens: 0, phase: 'prompt', promptTokens: 8445, model: 'qwen4:35b-a3b', readRate: 530 };
  assert.match(P.statusLine(p, 15_000), /^Reading the prompt/);
  assert.match(P.statusLine(p, 64_000), /^Probably writing a file or another tool call .* · 1:04 · last measured: read 530 tok\/s$/);
  assert.match(P.statusLine({ ...p, readRate: undefined }, 64_000), /^Reading the prompt/, 'no earlier step to go by');
  assert.match(P.statusLine({ ...p, loading: true }, 64_000), /^Loading the model/);
});

test('statusLine: what is new and the last measured speeds, once there are any', () => {
  const p = { startedAt: 0, tokens: 0, phase: 'prompt', promptTokens: 8300, model: 'qwen4:35b-a3b', newTokens: 1200, readRate: 389.6, writeRate: 73.3 };
  assert.equal(P.statusLine(p, 1_000), 'Reading the prompt (~1.2K new of ~8.3K tokens) (qwen4:35b-a3b) · 0:01 · last measured: read 390, wrote 73 tok/s');
  assert.match(P.statusLine(p, 60_000), /^Probably writing .* · 1:00 · last measured: read 390, wrote 73 tok\/s$/);
  assert.equal(P.statusLine({ ...p, readRate: undefined, writeRate: 4.25, newTokens: null }, 1_000), 'Reading the prompt (~8.3K tokens) (qwen4:35b-a3b) · 0:01 · last measured: wrote 4.3 tok/s');
  assert.ok(!/new of/.test(P.statusLine({ ...p, loading: true }, 1_000)), 'a model being loaded has read nothing yet');
  assert.equal(P.lastSpeeds({ readRate: 4583, writeRate: 0 }), ' · last measured: read 4,583 tok/s');
  assert.equal(P.lastSpeeds({}), '');
});

test('newTokens: from the first message that differs from the last request', () => {
  const m = (content) => ({ role: 'user', content });
  const sent = [m('a'.repeat(400)), m('b'.repeat(400))].map((x) => JSON.stringify(x));
  assert.equal(P.newTokens(sent, [m('a'.repeat(400)), m('b'.repeat(400)), m('c'.repeat(400))]), 100);
  assert.equal(P.newTokens(sent, [m('a'.repeat(400)), m('changed'), m('c'.repeat(400))]), Math.round(407 / 4));
  assert.equal(P.newTokens(sent, [m('other')]), null);
  assert.equal(P.newTokens(null, [m('a')]), null);
});

test('no guess about writing before this conversation has read anything here', () => {
  const p = { startedAt: 0, tokens: 0, phase: 'prompt', promptTokens: 8000, readRate: 400, mayGuess: false };
  assert.match(P.statusLine(p, 90_000), /^Reading the prompt/, 'it may be waiting behind another conversation');
  assert.match(P.statusLine({ ...p, mayGuess: true }, 90_000), /^Probably writing/);
});
