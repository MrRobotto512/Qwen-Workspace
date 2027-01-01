// Detects the machine's memory, CPU and GPUs so the app can suggest models that will run well.
const os = require('os');
const { execFile } = require('child_process');

function run(cmd, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

function vendorOf(name) {
  if (/nvidia|geforce|quadro|rtx|gtx|tesla/i.test(name)) return 'nvidia';
  if (/amd|radeon|ati\b/i.test(name)) return 'amd';
  if (/intel|iris|uhd|arc\b/i.test(name)) return 'intel';
  if (/apple/i.test(name)) return 'apple';
  return 'other';
}

// REG_BINARY values arrive from PowerShell as byte arrays (little-endian).
function bytesValue(v) {
  if (typeof v === 'number') return v;
  if (Array.isArray(v)) return v.reduce((sum, b, i) => sum + b * 2 ** (8 * i), 0);
  return 0;
}

// Dedicated VRAM on Windows. WMI's AdapterRAM caps at 4 GB, so read the 64-bit value the
// display driver writes to the registry instead.
const WINDOWS_GPU_SCRIPT = [
  "$k = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'",
  'Get-ChildItem $k -ErrorAction SilentlyContinue | ForEach-Object {',
  '  $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue',
  "  if ($p.DriverDesc) { [PSCustomObject]@{ name = $p.DriverDesc; qw = $p.'HardwareInformation.qwMemorySize'; legacy = $p.'HardwareInformation.MemorySize' } }",
  '} | ConvertTo-Json -Compress'
].join('\n');

// Memory in use on each NVIDIA card right now: [{ name, usedMB }], empty without nvidia-smi.
async function cardMemory() {
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.used', '--format=csv,noheader,nounits']);
  return String(smi || '').trim().split(/\r?\n/).map((l) => l.split(',').map((x) => x.trim()))
    .filter(([name, used]) => name && used !== '' && Number.isFinite(Number(used)))
    .map(([name, used]) => ({ name, usedMB: Number(used) }));
}

// What this PC is doing right now, for the monitor: each NVIDIA card, the processor since the
// last call, and the memory. nvidia-smi that is missing is not tried again for a minute.
let smiMissingUntil = 0;
let cpuBefore = null;
const field = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0); // "[N/A]" on some cards
async function liveLoad() {
  let cards = [];
  if (Date.now() > smiMissingUntil) {
    const out = await run('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw', '--format=csv,noheader,nounits'], 4000);
    if (out == null) smiMissingUntil = Date.now() + 60_000;
    cards = String(out || '').trim().split(/\r?\n/).filter(Boolean).map((l) => l.split(',').map((x) => x.trim())).filter((x) => x.length >= 6)
      .map(([name, util, used, total, temp, watts]) => ({ name, util: field(util), usedMB: field(used), totalMB: field(total), temp: field(temp), watts: field(watts) }));
  }
  const now = os.cpus().reduce((t, c) => ({ idle: t.idle + c.times.idle, all: t.all + Object.values(c.times).reduce((a, b) => a + b, 0) }), { idle: 0, all: 0 });
  const all = cpuBefore ? now.all - cpuBefore.all : 0;
  const cpuPct = all > 0 ? Math.round(100 * (1 - (now.idle - cpuBefore.idle) / all)) : 0;
  cpuBefore = now;
  const ramGB = os.totalmem() / 1024 ** 3;
  return { cards, cpuPct, threads: os.cpus().length, ramGB, ramUsedGB: ramGB - os.freemem() / 1024 ** 3 };
}

async function detectGpus(ramGB) {
  const gpus = [];
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  if (smi) {
    for (const line of smi.trim().split(/\r?\n/)) {
      const [name, mib] = line.split(',').map((s) => s.trim());
      if (name && Number(mib)) gpus.push({ name, vramGB: Number(mib) / 1024, vendor: 'nvidia', source: 'nvidia-smi' });
    }
  }
  if (process.platform === 'win32') {
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_GPU_SCRIPT], 12000);
    if (out && out.trim()) {
      let list = [];
      try {
        list = JSON.parse(out);
      } catch {
        /* unexpected output */
      }
      for (const g of Array.isArray(list) ? list : [list]) {
        if (!g?.name || gpus.some((x) => x.name === g.name)) continue;
        const bytes = bytesValue(g.qw) || bytesValue(g.legacy);
        gpus.push({ name: g.name, vramGB: bytes / 1024 ** 3, vendor: vendorOf(g.name), source: 'registry' });
      }
    }
  } else if (process.platform === 'darwin' && process.arch === 'arm64') {
    // Apple Silicon shares system memory with the GPU; macOS lets the GPU use roughly 70% of it.
    gpus.push({ name: 'Apple Silicon GPU', vramGB: ramGB * 0.7, vendor: 'apple', unified: true, source: 'unified memory' });
  } else if (process.platform === 'linux' && !gpus.length) {
    const rocm = await run('rocm-smi', ['--showmeminfo', 'vram', '--json']);
    if (rocm) {
      try {
        for (const [card, info] of Object.entries(JSON.parse(rocm))) {
          const total = Number(Object.entries(info).find(([k]) => /total memory/i.test(k))?.[1]);
          if (total) gpus.push({ name: `AMD GPU (${card})`, vramGB: total / 1024 ** 3, vendor: 'amd', source: 'rocm-smi' });
        }
      } catch {
        /* ignore */
      }
    }
  }
  return gpus;
}

let cached = null;

async function detectSpecs(force) {
  if (cached && !force) return cached;
  const ramGB = os.totalmem() / 1024 ** 3;
  const cpus = os.cpus();
  const gpus = await detectGpus(ramGB);
  // Ollama runs on NVIDIA, AMD and Apple GPUs. Small integrated GPUs don't help.
  const usable = gpus.filter((g) => ['nvidia', 'amd', 'apple'].includes(g.vendor) && g.vramGB >= 2).sort((a, b) => b.vramGB - a.vramGB);
  cached = {
    platform: process.platform,
    arch: process.arch,
    ramGB,
    freeRamGB: os.freemem() / 1024 ** 3,
    cpu: cpus[0]?.model?.trim() || 'Unknown CPU',
    threads: cpus.length,
    gpus,
    gpu: usable[0] || null
  };
  return cached;
}

// The GPU memory This PC's Ollama can plan with. Ollama keeps a model on one card when it fits
// and splits its layers across the cards when it does not, so with two or more discrete cards of
// one vendor the plan uses them together (a field report: a 3060 12 GB + a 1660 Ti 6 GB, where
// planning with 12 GB lowered qwen3:14b's window for nothing). Each extra card holds its own CUDA
// context (about 0.5 GB). `use`: 'all' (default), 'largest' (one Ollama per card), or 'custom'
// with `customGB`. Returns a gpu entry like the detected ones, or null.
const PER_CARD_OVERHEAD_GB = 0.5;
function plannedGpu(gpus, { use = 'all', customGB = 0 } = {}) {
  const usable = (gpus || []).filter((g) => ['nvidia', 'amd', 'apple'].includes(g.vendor) && g.vramGB >= 2).sort((a, b) => b.vramGB - a.vramGB);
  const largest = usable[0] || null;
  if (use === 'custom' && Number(customGB) > 0) return { ...(largest || { vendor: 'nvidia' }), name: `${largest ? largest.name : 'GPU'} (set by hand)`, vramGB: Number(customGB), custom: true };
  if (!largest || use === 'largest' || largest.unified) return largest;
  const same = usable.filter((g) => g.vendor === largest.vendor && !g.unified);
  if (same.length < 2) return largest;
  const total = same.reduce((a, g) => a + g.vramGB, 0) - PER_CARD_OVERHEAD_GB * (same.length - 1);
  const short = (n) => String(n).replace(/^NVIDIA\s+(GeForce\s+)?|^AMD\s+(Radeon\s+)?/i, '');
  return { name: `${same.length} GPUs (${same.map((g) => `${short(g.name)} ${Math.round(g.vramGB)} GB`).join(' + ')})`, vramGB: total, vendor: largest.vendor, pooled: true, count: same.length, cards: same.map((g) => ({ name: g.name, vramGB: g.vramGB })) };
}

// The detected specs with the plan's GPU applied (settings: gpuUse, gpuCustomGB).
function withGpuPlan(specs, settings = {}) {
  if (!specs) return specs;
  return { ...specs, gpu: plannedGpu(specs.gpus, { use: settings.gpuUse || 'all', customGB: settings.gpuCustomGB }), gpuLargest: specs.gpu };
}

module.exports = { liveLoad, cardMemory, detectSpecs, plannedGpu, withGpuPlan, PER_CARD_OVERHEAD_GB };
