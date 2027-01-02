'use strict';

// What each graphics card holds of the model that is loaded (v0.81), for the monitor. Ollama's
// API gives one sum for all cards and the driver keeps the memory per program to itself on
// Windows, but Ollama's log on this PC names every buffer and its card. Only those lines are read.

const fs = require('fs');
const os = require('os');
const path = require('path');

const FIRST_LOOK = 48 * 1024 * 1024; // of a long log, its newest part
const CHUNK = 4 * 1024 * 1024;
const WANTED = /starting llama-server|using device CUDA|general\.name\s+str|(?:CUDA\d+|CUDA_Host|CPU\w*) model buffer size|CUDA\d+ (?:KV|RS|compute) buffer size|CUDA\d+ MoE cache size|^impl:\s*\d+ layers,/;

function logFile() {
  if (process.env.QWS_OLLAMA_LOG) return process.env.QWS_OLLAMA_LOG; // for tests
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || '', 'Ollama', 'server.log');
  return path.join(os.homedir(), '.ollama', 'logs', 'server.log');
}

// One entry per model load, in order: { name, hostMB, cards: { 0: { pci, modelMB, cacheMB, cacheOf, layers, contextMB, computeMB } } }.
function addLine(loads, line) {
  if (/starting llama-server/.test(line)) { loads.push({ name: '', hostMB: 0, cards: {}, at: null }); if (loads.length > 8) loads.shift(); return; }
  const load = loads.at(-1);
  if (!load) return;
  const card = (n) => (load.cards[n] ||= { pci: '', modelMB: 0, cacheMB: 0, cacheOf: 0, layers: 0, contextMB: 0, computeMB: 0 });
  let m;
  if ((m = /using device CUDA(\d+) .*\(([0-9a-f]{4,8}:[0-9a-f]{2}:[0-9a-f]{2}\.\d)\)/i.exec(line))) card(m[1]).pci = m[2].toLowerCase();
  else if ((m = /general\.name\s+str\s*=\s*(.+?)\s*$/.exec(line))) load.name ||= m[1];
  else if ((m = /CUDA(\d+) model buffer size =\s*([\d.]+) MiB/.exec(line))) card(m[1]).modelMB += Number(m[2]);
  else if ((m = /(?:CUDA_Host|CPU\w*) model buffer size =\s*([\d.]+) MiB/.exec(line))) load.hostMB += Number(m[1]);
  else if ((m = /CUDA(\d+) MoE cache size =\s*([\d.]+) MiB for ([\d.]+) MiB/.exec(line))) { Object.assign(card(m[1]), { cacheMB: Number(m[2]), cacheOf: Number(m[3]) }); load.at = m[1]; }
  else if ((m = /^impl:\s*(\d+) layers,/.exec(line))) { if (load.at !== null) card(load.at).layers += Number(m[1]); }
  else if ((m = /CUDA(\d+) (?:KV|RS) buffer size =\s*([\d.]+) MiB/.exec(line))) card(m[1]).contextMB += Number(m[2]);
  else if ((m = /CUDA(\d+) compute buffer size =\s*([\d.]+) MiB/.exec(line))) card(m[1]).computeMB = Math.max(card(m[1]).computeMB, Number(m[2])); // shared by the contexts
}
function parse(text, loads = []) {
  for (const line of String(text).split(/\r?\n/)) if (line.length < 4000 && WANTED.test(line)) addLine(loads, line);
  return loads;
}

const samePci = (a, b) => !!a && !!b && String(a).toLowerCase().slice(-10) === String(b).toLowerCase().slice(-10);
// `cards`: [{ pci }] as nvidia-smi lists them; `loaded`: how many models Ollama has loaded now.
// Per card its share of each, newest load last.
function jobs(loads, cards, loaded) {
  const now = loaded > 0 ? loads.slice(-loaded).filter((l) => Object.values(l.cards).some((c) => c.modelMB)) : [];
  return cards.map((g) => now.flatMap((l) => {
    const c = Object.values(l.cards).find((x) => samePci(x.pci, g.pci));
    if (!c?.modelMB) return [];
    const all = Object.values(l.cards);
    const gpuMB = all.reduce((a, x) => a + x.modelMB, 0);
    return [{ ...c, name: l.name, hostMB: l.hostMB, layersAll: all.reduce((a, x) => a + x.layers, 0), share: c.modelMB / Math.max(1, gpuMB + (c.cacheMB ? 0 : l.hostMB)) }];
  }));
}

let seen = { file: '', size: 0, rest: '', loads: [] };
let running = null;
async function look() {
  const file = logFile();
  let handle;
  try {
    handle = await fs.promises.open(file, 'r');
    const { size } = await handle.stat();
    if (file !== seen.file || size < seen.size) seen = { file, size: Math.max(0, size - FIRST_LOOK), rest: '', loads: [] }; // a new log
    const buf = Buffer.alloc(Math.min(CHUNK, Math.max(1, size - seen.size)));
    while (seen.size < size) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, size - seen.size), seen.size);
      if (!bytesRead) break;
      const text = seen.rest + buf.toString('latin1', 0, bytesRead); // the lines wanted are plain ASCII
      const cut = text.lastIndexOf('\n') + 1;
      parse(text.slice(0, cut), seen.loads);
      seen.rest = text.slice(cut).slice(-8000);
      seen.size += bytesRead;
    }
  } catch { /* no log: nothing is said */ } finally { await handle?.close().catch(() => {}); }
  return seen.loads;
}
const loadsNow = () => (running ||= look().finally(() => { running = null; }));

module.exports = { parse, jobs, loadsNow, samePci };
