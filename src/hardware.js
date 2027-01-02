// Detects the machine's memory, CPU and GPUs so the app can suggest models that will run well.
const os = require('os');
const fs = require('fs');
const { execFile, spawn } = require('child_process');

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

// What this PC is doing right now, for the monitor: each NVIDIA card, every processor thread since
// the last call, the memory and the disks. nvidia-smi that is missing is not tried for a minute.
let smiMissingUntil = 0;
let cpuBefore = null;
let cpuAt = 0;
let linkAt = 0;
let link = []; // per card: MB/s to and from it
const field = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0); // "[N/A]" on some cards
const CARD_FIELDS = ['name', 'utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu', 'power.draw', 'power.limit', 'pcie.link.gen.current', 'pcie.link.width.current', 'pci.bus_id', 'display_active'];
function parseCards(out) {
  return String(out || '').trim().split(/\r?\n/).filter(Boolean).map((l) => l.split(',').map((x) => x.trim())).filter((x) => x.length >= 6)
    .map(([name, util, used, total, temp, watts, limit, gen, width, pci, screen]) => ({ name, util: field(util), usedMB: field(used), totalMB: field(total), temp: field(temp), watts: field(watts), limitW: field(limit), pcieGen: field(gen), pcieWidth: field(width), pci: pci || '', screen: /^enabled|^yes/i.test(screen || '') }));
}
// "Rx Throughput : 3475000 KB/s" in `nvidia-smi -q`, one pair per card in the same order. Rx is
// what the card receives.
function parseLink(out) {
  return String(out || '').split(/^GPU [0-9A-Fa-f]{4,}:/m).slice(1).map((part) => {
    const of = (k) => { const m = new RegExp(`${k} Throughput\\s*:\\s*([\\d.]+)\\s*([KMG])B/s`).exec(part); return m ? Number(m[1]) * { K: 1 / 1000, M: 1, G: 1000 }[m[2]] : null; };
    return { toCard: of('Rx'), fromCard: of('Tx') };
  });
}
async function liveCards() {
  if (Date.now() <= smiMissingUntil) return [];
  const ask = (fields) => run('nvidia-smi', [`--query-gpu=${fields.join(',')}`, '--format=csv,noheader,nounits'], 4000);
  let out = await ask(CARD_FIELDS);
  if (out == null) out = await ask(CARD_FIELDS.slice(0, 6)); // an old driver refuses fields it does not know
  if (out == null) { smiMissingUntil = Date.now() + 60_000; return []; }
  if (Date.now() - linkAt > 4000) { // slower to ask, so less often
    linkAt = Date.now();
    link = parseLink(await run('nvidia-smi', ['-q'], 4000));
  }
  return parseCards(out).map((c, i) => ({ ...c, toCard: link[i]?.toCard ?? null, fromCard: link[i]?.fromCard ?? null }));
}
// The share of time each thread worked between two looks at os.cpus().
function threadLoad(before, now) {
  return now.map((c, i) => {
    const sum = (t) => Object.values(t).reduce((a, b) => a + b, 0);
    const b = before?.[i];
    const all = b ? sum(c.times) - sum(b.times) : 0;
    return all > 0 ? Math.max(0, Math.min(100, Math.round(100 * (1 - (c.times.idle - b.times.idle) / all)))) : 0;
  });
}

// Disk speeds. Windows has no cheap call for them: one PowerShell stays open while the monitor is
// on screen and prints a line every two seconds; it ends by itself when QWS does, or when nobody
// has asked for ten seconds. Linux has them in /proc. Null elsewhere.
let disk = { proc: null, askedAt: 0, last: null, before: null };
let diskRetryAt = 0; // its PowerShell ended by itself or would not start: left alone for a minute
function stopDisk() {
  disk.proc?.kill();
  disk = { proc: null, askedAt: 0, last: null, before: null };
}
// Windows gives the processor's temperature to administrators only, if at all. LibreHardwareMonitor
// and MSI Afterburner share theirs with every program while they run: whichever is there is read
// (0x80 is Afterburner's number for the processor's temperature), and looked for again now and then.
const TEMP_SCRIPT = [
  'function LhmTemp { $t = Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Sensor -Filter "SensorType=\'Temperature\'" -ErrorAction Stop | Where-Object { $_.Identifier -match \'cpu\' -and $_.Name -match \'Package|Tctl|Tdie|CPU\' } | Sort-Object { $_.Name -notmatch \'Package|Tctl\' } | Select-Object -First 1; if ($t) { [double]$t.Value } }',
  'function MahmTemp { $m = [IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting(\'MAHMSharedMemory\', \'Read\'); try { $v = $m.CreateViewAccessor(0, 0, \'Read\'); $h = $v.ReadUInt32(8); $n = $v.ReadUInt32(12); $z = $v.ReadUInt32(16); for ($i = 0; $i -lt $n; $i++) { if ($v.ReadUInt32($h + $i * $z + 1320) -eq 128) { [double]$v.ReadSingle($h + $i * $z + 1300); break } }; $v.Dispose() } finally { $m.Dispose() } }',
  // Its newer versions have no WMI, but a small web server on this PC.
  'function WebTemp { $r = Invoke-RestMethod -Uri http://127.0.0.1:8085/data.json -TimeoutSec 1 -ErrorAction Stop; $todo = New-Object Collections.Stack; $todo.Push($r); $best = $null; while ($todo.Count) { $x = $todo.Pop(); if ("$($x.SensorId)" -match \'^/(amd|intel)?cpu/.*temperature/\' -and $x.Text -match \'Package|Tctl|Tdie|CPU\' -and "$($x.Value)" -match \'(\\d+)\') { $n = [double]$Matches[1]; if ($null -eq $best -or $x.Text -match \'Package|Tctl\') { $best = $n } }; foreach ($k in $x.Children) { $todo.Push($k) } }; if ($best) { $best } }',
  '$from = $null; $wait = 0'
].join('; ');
const TEMP_READ = '$t = $null; if (-not $from -and $wait-- -le 0) { $wait = 30; foreach ($f in \'LhmTemp\', \'MahmTemp\', \'WebTemp\') { try { $x = & $f; if ($x -gt 1 -and $x -lt 130) { $from = $f; break } } catch {} } }; if ($from) { try { $t = & $from } catch { $from = $null } }; $c = if ($t -gt 1 -and $t -lt 130) { [int]$t } else { \'-\' }';
const DISK_SCRIPT = (pid) => `${TEMP_SCRIPT}; while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { $d = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"; ${TEMP_READ}; [Console]::WriteLine("$($d.DiskReadBytesPersec) $($d.DiskWriteBytesPersec) $c"); Start-Sleep -Seconds 2 }`;
// "2200000 0 63" -> speeds in MB/s and the temperature, null where nobody shares one.
function parseSensors(text) {
  const m = /(\d+) (\d+) (\d+|-)\s*$/.exec(String(text).trim());
  return m ? { read: Number(m[1]) / 1e6, write: Number(m[2]) / 1e6, cpuTemp: m[3] === '-' ? null : Number(m[3]) } : null;
}
// Linux: the processor's own sensor (k10temp: AMD, coretemp: Intel).
function linuxCpuTemp(root = '/sys/class/hwmon') {
  try {
    for (const d of fs.readdirSync(root)) {
      const name = fs.readFileSync(`${root}/${d}/name`, 'utf8').trim();
      if (!/^(?:k10temp|zenpower|coretemp|cpu_thermal)$/.test(name)) continue;
      const t = Number(fs.readFileSync(`${root}/${d}/temp1_input`, 'utf8')) / 1000;
      if (t > 1 && t < 130) return Math.round(t);
    }
  } catch {
    /* no such sensor */
  }
  return null;
}
function diskNow(platform = process.platform) {
  disk.askedAt = Date.now();
  if (platform === 'win32') {
    if (!disk.proc && Date.now() > diskRetryAt) {
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DISK_SCRIPT(process.pid)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      disk.proc = p;
      const gone = () => { if (disk.proc === p) { disk.proc = null; disk.last = null; diskRetryAt = Date.now() + 60_000; } };
      p.on('error', gone);
      p.on('exit', gone);
      p.stdout.on('data', (d) => {
        const got = parseSensors(d);
        if (got) disk.last = got;
        if (Date.now() - disk.askedAt > 10_000) stopDisk();
      });
    }
    return disk.last;
  }
  if (platform !== 'linux') return null;
  try {
    const now = { at: Date.now(), read: 0, write: 0 };
    for (const l of fs.readFileSync('/proc/diskstats', 'utf8').split('\n')) {
      const f = l.trim().split(/\s+/);
      if (/^(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|mmcblk\d+)$/.test(f[2] || '')) { now.read += Number(f[5]) * 512; now.write += Number(f[9]) * 512; }
    }
    const b = disk.before;
    disk.before = now;
    const dt = b ? (now.at - b.at) / 1000 : 0;
    return dt > 0 ? { read: Math.max(0, now.read - b.read) / 1e6 / dt, write: Math.max(0, now.write - b.write) / 1e6 / dt } : null;
  } catch {
    return null;
  }
}

// `withCards` false leaves the cards out (null): asking them starts a program, the rest is cheap.
async function liveLoad({ withCards = true } = {}) {
  const cards = withCards ? await liveCards() : null;
  if (!cpuBefore || Date.now() - cpuAt > 15_000) { // nothing recent to compare with
    cpuBefore = os.cpus();
    await new Promise((r) => setTimeout(r, 500));
  }
  const now = os.cpus();
  const cores = threadLoad(cpuBefore, now);
  cpuBefore = now;
  cpuAt = Date.now();
  const ramGB = os.totalmem() / 1024 ** 3;
  const io = diskNow();
  const cpuTemp = process.platform === 'linux' ? linuxCpuTemp() : io?.cpuTemp ?? null;
  return { cards, cores, cpuPct: cores.length ? Math.round(cores.reduce((a, b) => a + b, 0) / cores.length) : 0, threads: cores.length, ramGB, ramUsedGB: ramGB - os.freemem() / 1024 ** 3, disk: io, cpuTemp, tempNote: process.platform === 'win32' && !!io && cpuTemp == null };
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

module.exports = { parseSensors, linuxCpuTemp, liveLoad, parseCards, parseLink, threadLoad, stopDisk, cardMemory, detectSpecs, plannedGpu, withGpuPlan, PER_CARD_OVERHEAD_GB };
