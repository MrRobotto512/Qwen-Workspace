'use strict';

// Installing programs on Windows (v0.88). A field report: winget had no devkitPro, its own
// installer was run with /S, ended with "success" after seven seconds and had installed nothing.
// So: what the PC already has is looked at first (programs, Docker images); what an installer
// left behind is looked at afterwards, whatever it says itself; and one that cannot run
// silently is opened on the PC for the user to click through.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const UNINSTALL = ['HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'];
const PATHS = ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'];

const { installerIn } = require('./renderer/installhelp.js');

// ---------- names ----------
const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
// "Node.js 22.1" starts with "nodejs", "GitHub Desktop" does not start with "git".
function startsWith(name, key) {
  let s = '';
  for (const w of words(name)) { s += w; if (s === key) return true; if (s.length > key.length) return false; }
  return false;
}
// "Python Launcher" is not Python, "Java Auto Updater" not Java: helpers, unless they are asked for.
const HELPER = /\b(?:launcher|updater|update|add-?in|plug-?in|helper|hub|bridge|redistributable)\b/i;
// What a winget id or a plain name may be called once it is installed: "Python.Python.3.11" → "python311".
function keysOf(target) {
  const t = String(target || '').trim(), dots = t.split('.');
  const keys = [words(t).join('')];
  if (dots.length > 1 && !/\s/.test(t)) keys.push(words(dots.slice(1).join(' ')).join(''));
  return [...new Set(keys)].filter((k) => k.length >= 2);
}
const COMMON = new Set(['latest', 'build', 'builds', 'image', 'library', 'alpine', 'linux', 'ubuntu', 'debian', 'windows', 'server', 'client', 'docker', 'github', 'download', 'downloads', 'release', 'releases', 'installer', 'setup', 'https', 'tools']);
// The Docker images whose name has to do with this name, file or address.
function imagesLike(images, text) {
  const t = words(text).join('');
  return images.filter((i) => words(i.split(':')[0]).some((w) => w.length >= 5 && !COMMON.has(w) && t.includes(w)));
}

// ---------- looking ----------
function parseUninstall(text) {
  const out = new Map();
  let at = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) { out.set(line.trim(), at = { name: '', version: '', where: '' }); continue; }
    const m = at && /^\s+(DisplayName|DisplayVersion|InstallLocation)\s+REG_\w+\s+(.*)$/.exec(line);
    if (m) at[{ DisplayName: 'name', DisplayVersion: 'version', InstallLocation: 'where' }[m[1]]] = m[2].trim().replace(/^"|"$/g, '');
  }
  for (const [k, v] of out) if (!v.name) out.delete(k);
  return out;
}
const pathOf = (text) => (/^\s+Path\s+REG_\w+\s+(.*)$/im.exec(String(text || ''))?.[1] || '').split(';').map((p) => p.trim()).filter(Boolean);

// What is there now that was not before: programs (a new version counts), PATH entries, folders.
function added(before, after) {
  const programs = [...after.programs].filter(([k, v]) => { const b = before.programs.get(k); return !b || b.version !== v.version || b.name !== v.name; }).map(([, v]) => `${v.name}${v.version && !v.name.includes(v.version) ? ` ${v.version}` : ''}${v.where ? ` in ${v.where}` : ''}`);
  return { programs: [...new Set(programs)], paths: [...after.paths].filter((p) => !before.paths.has(p)), folders: [...after.folders].filter((f) => !before.folders.has(f)) };
}
const nothing = (a) => !a.programs.length && !a.paths.length && !a.folders.length;
function describe(a) {
  const part = (title, list) => (list.length ? `${title}: ${list.slice(0, 12).join('; ')}${list.length > 12 ? ` and ${list.length - 12} more` : ''}` : '');
  return [part('New programs', a.programs), part('New in PATH', a.paths), part('New folders', a.folders)].filter(Boolean).join('\n');
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MINUTES = 30;
const MAX_GET = 6 * 1024 ** 3;

// `env`: the environment commands get; `dir`: where downloads are kept; the rest for tests.
function createInstalls({ env = () => process.env, dir, platform = process.platform, fetcher = fetch, run = null, pause = 3000 }) {
  const exec = run || ((cmd, args, { ms = 10_000, extra = {} } = {}) => new Promise((resolve) => {
    let out = '', child;
    try { child = spawn(cmd, args, { windowsHide: true, env: { ...env(), ...extra } }); } catch { return resolve({ code: -1, out: '' }); }
    const timer = ms ? setTimeout(() => child.kill(), ms) : null;
    child.stdin?.on('error', () => {});
    child.stdin?.end();
    child.stdout.on('data', (d) => { if (out.length < 8e6) out += d; });
    child.stderr.on('data', () => {});
    child.on('error', () => { clearTimeout(timer); resolve({ code: -1, out }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  }));
  const reg = async (key, sub) => (await exec('reg', ['query', key, ...(sub ? ['/s'] : ['/v', 'Path'])])).out;
  const folders = async () => {
    const e = env(), get = (n) => e[Object.keys(e).find((k) => k.toUpperCase() === n)] || '';
    const roots = [`${get('SYSTEMDRIVE') || 'C:'}\\`, get('PROGRAMFILES'), get('PROGRAMFILES(X86)'), get('LOCALAPPDATA'), get('LOCALAPPDATA') && path.win32.join(get('LOCALAPPDATA'), 'Programs'), get('APPDATA'), get('USERPROFILE')].filter(Boolean);
    const all = await Promise.all([...new Set(roots)].map(async (r) => { try { return (await fs.promises.readdir(r, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => path.win32.join(r, d.name)); } catch { return []; } }));
    return new Set(all.flat());
  };
  async function look() {
    if (platform !== 'win32') return null;
    const [un, pa, fo] = await Promise.all([Promise.all(UNINSTALL.map((k) => reg(k, true))), Promise.all(PATHS.map((k) => reg(k, false))), folders()]);
    const programs = new Map(un.flatMap((t) => [...parseUninstall(t)]));
    return programs.size ? { programs, paths: new Set(pa.flatMap(pathOf)), folders: fo } : null; // no list at all: nothing can be told
  }
  // After an installer ended. Some hand over to a second one: nothing yet is looked at again.
  async function compare(before, times = 3) {
    if (!before) return null;
    for (let i = 0; ; i++) {
      const now = await look();
      if (!now) return null;
      const a = added(before, now);
      if (!nothing(a) || i >= times) return { ...a, nothing: nothing(a), text: describe(a) };
      await wait(pause);
    }
  }
  async function images() {
    const r = await exec('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], { ms: 6000 });
    return r.code === 0 ? r.out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.includes('<none>')) : [];
  }
  // What the PC already has of `target` (an id, a name, a file or an address).
  async function have(target) {
    const keys = keysOf(target), [now, docker] = await Promise.all([look(), images()]);
    const programs = now ? [...now.programs.values()].filter((p) => keys.some((k) => startsWith(p.name, k)) && (!HELPER.test(p.name) || HELPER.test(target))) : [];
    return { programs: programs.slice(0, 5), images: imagesLike(docker, target).slice(0, 5), docker: docker.length > 0 };
  }

  // ---------- opening an installer for the user ----------
  let stop = null;
  function local(file, cwd) {
    const e = env(), full = String(file).replace(/%([^%]+)%/g, (all, n) => e[Object.keys(e).find((k) => k.toUpperCase() === n.toUpperCase())] ?? all);
    return path.resolve(cwd, full);
  }
  async function download(url, signal) {
    let u;
    try { u = new URL(url); } catch { throw new Error('That is not an address.'); }
    if (u.protocol !== 'https:') throw new Error('Only https:// addresses are downloaded.');
    const r = await fetcher(u.href, { headers: { 'User-Agent': 'Qwen-Workspace' }, signal });
    if (!r.ok || !r.body) throw new Error(`The download failed (HTTP ${r.status}).`);
    if (new URL(r.url || u.href).protocol !== 'https:') throw new Error('The download left https://.');
    const named = /filename="?([^";]+)"?/i.exec(r.headers.get('content-disposition') || '')?.[1];
    const name = [named, decodeURIComponent(new URL(r.url || u.href).pathname), decodeURIComponent(u.pathname)].map((n) => String(n || '').split(/[\\/]/).pop().replace(/[^\w.() -]/g, '_')).find((n) => /\.(?:exe|msi)$/i.test(n));
    if (!name) throw new Error('That address is not an .exe or .msi file. Give the address of the installer itself, not of its page.');
    await fs.promises.mkdir(dir, { recursive: true });
    // A folder of its own: two of one name do not meet, and no other file is beside it (a .dll it would load).
    const own = await fs.promises.mkdtemp(path.join(dir, 'get-')), file = path.join(own, name);
    const h = await fs.promises.open(file, 'wx');
    let size = 0;
    try {
      for await (const part of r.body) {
        size += part.length;
        if (size > MAX_GET) throw new Error('The download is larger than 6 GB.');
        await h.write(Buffer.from(part));
      }
    } catch (e) { await h.close(); await fs.promises.rm(own, { recursive: true, force: true }).catch(() => {}); throw e; }
    await h.close();
    // Windows is told where it came from, so its own check (SmartScreen) looks at it too.
    if (platform === 'win32') await fs.promises.writeFile(`${file}:Zone.Identifier`, `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${u.href}\r\n`).catch(() => {});
    return { file, from: new URL(r.url || u.href).host };
  }
  const OPEN = "$ErrorActionPreference='Stop'; $f=$env:QWS_INSTALLER; try { if ($f -like '*.msi') { $p=Start-Process msiexec.exe -ArgumentList '/i',('\"'+$f+'\"') -PassThru -Wait } else { $p=Start-Process -FilePath $f -WorkingDirectory (Split-Path -LiteralPath $f) -PassThru -Wait }; 'CODE '+$p.ExitCode } catch { 'ERR '+$_.Exception.Message }";
  const hash = (file) => new Promise((ok, no) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', no).on('end', () => ok(h.digest('hex'))); });
  const mine = (file) => { const rel = path.relative(dir, file); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
  const ready = new Map(); // what the cards show, by a number of their own: each may be opened once
  let cards = 0;
  let swept = false;
  const sweep = async () => { // downloads that an earlier run of QWS left
    if (swept) return;
    swept = true;
    for (const d of await fs.promises.readdir(dir).catch(() => [])) if (d.startsWith('get-')) await fs.promises.rm(path.join(dir, d), { recursive: true, force: true }).catch(() => {});
  };
  // Before the question: what exactly would be opened. { file, name, size, from } or { error } | { stopped }.
  async function prepare(target, cwd) {
    if (platform !== 'win32') return { error: 'Installers are opened on Windows only.' };
    if (stop) return { error: 'Another installer is open already.' };
    const ctl = new AbortController();
    stop = () => ctl.abort();
    let got = null, kept = false;
    try {
      await sweep();
      if (ctl.signal.aborted) return { stopped: true };
      got = /^https?:/i.test(target) ? await download(target, ctl.signal) : { file: local(target, cwd), from: '' };
      if (!/\.(?:exe|msi)$/i.test(got.file)) return { error: 'An installer is an .exe or .msi file.' };
      if (/^[\\/]{2}/.test(got.file)) return { error: 'An installer on another computer is not opened. Copy it to this PC first.' };
      const st = await fs.promises.stat(got.file).catch(() => null);
      if (!st?.isFile()) return { error: `There is no file ${got.file}.` };
      if (ctl.signal.aborted) return { stopped: true };
      const it = { id: String(++cards), file: got.file, name: path.basename(got.file), size: st.size, from: got.from, sha256: await hash(got.file) };
      if (ctl.signal.aborted) return { stopped: true };
      ready.set(it.id, it);
      kept = true;
      return { ...it };
    } catch (e) { return ctl.signal.aborted ? { stopped: true } : { error: e.message }; } finally {
      stop = null;
      if (got && !kept) await clear(got.file);
    }
  }
  // Not wanted, or used: a download does not stay.
  async function drop(id) {
    const it = ready.get(id);
    ready.delete(id);
    if (it) await clear(it.file);
  }
  async function clear(file) {
    if (mine(file) && /^get-/.test(path.basename(path.dirname(file))) && path.dirname(path.dirname(file)) === path.resolve(dir)) await fs.promises.rm(path.dirname(file), { recursive: true, force: true }).catch(() => {});
  }
  // Opens what prepare() showed, unless it is another file by now. Waits until its window is closed,
  // and says what it left: { code, added } or { error } | { declined } | { open: true } (after half an hour) | { stopped }.
  async function open(id) {
    const it = ready.get(id), file = it?.file;
    if (!it) return { error: 'This installer was not shown to the user.' };
    if (stop) { await drop(id); return { error: 'Another installer is open already.' }; }
    ready.delete(id);
    let half = null;
    let halted = false;
    const stopped = new Promise((r) => { stop = () => { halted = true; r({ stopped: true }); }; });
    try {
      const go = async () => {
        const before = await look();
        if (await hash(file).catch(() => '') !== it.sha256) { await clear(file); return { error: 'The file changed after the user saw it, so it was not opened.' }; }
        if (halted) { await clear(file); return { stopped: true }; } // before its window opens, Stop still counts
        const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', OPEN], { ms: 0, extra: { QWS_INSTALLER: file } });
        const err = /^ERR (.*)$/m.exec(r.out)?.[1]?.trim(), code = Number(/^CODE (-?\d+)/m.exec(r.out)?.[1]);
        if (err) await clear(file);
        if (err) return /cancell?ed by the user/i.test(err) ? { declined: true } : { error: err };
        const added = await compare(before);
        await clear(file);
        return { code: Number.isFinite(code) ? code : null, added };
      };
      return await Promise.race([go(), stopped, new Promise((r) => { half = setTimeout(() => r({ open: true }), MINUTES * 60_000); })]);
    } finally { stop = null; clearTimeout(half); }
  }
  return { look, compare, have, prepare, open, drop, images, stop: () => stop?.() };
}

module.exports = { createInstalls, installerIn, imagesLike, keysOf, startsWith, parseUninstall, pathOf, added, describe, MINUTES };
