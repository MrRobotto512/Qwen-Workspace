'use strict';

const test = require('node:test');
const assert = require('node:assert');
const G = require('../src/gpujobs.js');
const M = require('../src/renderer/monitor.js');
const R = require('../src/renderer/rereads.js');

const LOG = `time=x level=INFO source=llama_server.go:580 msg="starting llama-server" cmd="old"
load_tensors:        CUDA0 model buffer size =  4000.00 MiB
time=x level=INFO source=llama_server.go:580 msg="starting llama-server" cmd="llama-server.exe --model x"
llama_model_loader: - kv   5:                               general.name str              = Qwen4 35B A3B
llama_prepare_model_devices: using device CUDA0 (NVIDIA GeForce RTX 4070) (0000:0b:00.0) - 11106 MiB free
llama_prepare_model_devices: using device CUDA1 (NVIDIA GeForce RTX 3060) (0000:0c:00.0) - 11253 MiB free
load_tensors:        CUDA0 model buffer size =   614.25 MiB
load_tensors:        CUDA1 model buffer size =   983.28 MiB
load_tensors:    CUDA_Host model buffer size = 19370.81 MiB
load_tensors:   CPU_Mapped model buffer size = 13428.04 MiB
llama_kv_cache:      CUDA0 KV buffer size =   312.50 MiB
llama_kv_cache:      CUDA1 KV buffer size =   312.50 MiB
llama_memory_recurrent:      CUDA0 RS buffer size =    38.33 MiB
impl:      CUDA0 MoE cache size =  6607.89 MiB for 9732.00 MiB of host experts, 0% of the misses on the CPU
impl: 10 layers, q6_K:  1737 slots (67.9%, 21.7 tokens worth)
impl: 11 layers, q4_K:  1911 slots (67.9%, 21.7 tokens worth)
impl:      CUDA1 MoE cache size =  6465.25 MiB for 9366.00 MiB of host experts, 0% of the misses on the CPU
impl:  9 layers, q4_K:  1589 slots (69.0%, 22.1 tokens worth)
impl: 11 layers, q6_K:  1943 slots (69.0%, 22.1 tokens worth)
sched_reserve:      CUDA0 compute buffer size =   358.50 MiB
sched_reserve:      CUDA0 compute buffer size =   358.50 MiB
sched_reserve:      CUDA1 compute buffer size =   105.36 MiB
`;

test('what each card holds, from the log of a real PC with two cards', () => {
  const loads = G.parse(LOG);
  const per = G.jobs(loads, [{ pci: '00000000:0B:00.0' }, { pci: '00000000:0C:00.0' }], 1);
  assert.deepStrictEqual(per.map((x) => x.map((j) => [j.name, j.layers, j.layersAll, Math.round(j.modelMB), Math.round(j.cacheMB), Math.round(j.computeMB)])),
    [[['Qwen4 35B A3B', 21, 41, 614, 6608, 359]], [['Qwen4 35B A3B', 20, 41, 983, 6465, 105]]]);
  const h = M.cardHolds(per[0][0]);
  assert.strictEqual(h.part, '21 of 41 layers');
  assert.strictEqual(h.mem, '0.6 GB fixed · 6.5 GB cache · 0.7 GB context');
  assert.match(h.tip, /32\.0 GB of it is in normal memory[^]*68% of the experts/);
  assert.deepStrictEqual(G.jobs(loads, [{ pci: '00000000:0B:00.0' }], 0), [[]], 'nothing is loaded');
  assert.deepStrictEqual(G.jobs(loads, [{ pci: '' }], 1), [[]], 'a card that is not known');
});

test('what a card is doing', () => {
  const job = [{ name: 'Qwen4 35B A3B' }];
  assert.strictEqual(M.cardDoing({ util: 49 }, job, 'writing'), 'Writing · Qwen4 35B A3B');
  assert.strictEqual(M.cardDoing({ util: 80 }, job, 'reading'), 'Reading the prompt · Qwen4 35B A3B');
  assert.strictEqual(M.cardDoing({ util: 0 }, job, 'writing'), 'Waiting, model ready');
  assert.strictEqual(M.cardDoing({ util: 40 }, job, 'idle'), 'Busy with another program');
  assert.strictEqual(M.cardDoing({ util: 1 }, [], 'writing'), 'Not used by the model');
});

test('a small program that prints lines of a file is a read', () => {
  const cmd = `node -e "const fs=require('fs');const s=fs.readFileSync('modules/vehicles.js','utf8');const L=s.split('\\n');for(let i=126;i<252;i++)console.log((i+1)+'|'+L[i]);"`;
  assert.deepStrictEqual(R.scriptRead(cmd), { path: 'modules/vehicles.js', start: 127, end: 252 });
  assert.deepStrictEqual(R.scriptRead(`node -e "console.log(require('fs').readFileSync('a.js','utf8').split('\\n').slice(10,20).join('\\n'))"`), { path: 'a.js', start: 11, end: 20 });
  assert.deepStrictEqual(R.scriptRead(`node -e "console.log(require('fs').readFileSync('a.js','utf8'))"`), { path: 'a.js', start: 1, end: null });
  assert.ok(R.scriptLooks(`node -e "const s=require('fs').readFileSync('a.js','utf8');console.log(s.indexOf('x'))"`));
  for (const no of [`node -e "const fs=require('fs');const s=fs.readFileSync('a.js','utf8');fs.writeFileSync('a.js',s);console.log('ok')"`, 'node merge.js', `node -e "const s=require('fs').readFileSync('a.js','utf8');console.log(s.indexOf('x'))"`]) assert.strictEqual(R.scriptRead(no), null, no);
});

test('how the memory of a card is shared', () => {
  const j = { modelMB: 614, cacheMB: 5222, contextMB: 1000, computeMB: 536 };
  assert.deepStrictEqual(M.cardShare({ usedMB: 10854 }, [j]), [7372, 3482]);
  assert.strictEqual(M.cardShare({ usedMB: 3000 }, [j]), null, 'the log is of another load: nothing is claimed');
  assert.strictEqual(M.cardShare({ usedMB: 3000 }, []), null);
});
