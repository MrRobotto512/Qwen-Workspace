'use strict';

// This PC's screen on a phone (v0.89): what is on it, and the mouse and keyboard, over the
// encrypted line of the monitor (monitorshare.js). Whoever holds such a device can do what the
// person at the PC can, so it is a right of its own, off until it is ticked here, and a sign stays
// on this screen while it is used. Windows lets no normal program touch its administrator prompts,
// the lock screen or the windows of programs that run as administrator: that is told, not hidden.

const crypto = require('crypto');

const SIGN_MS = 8000; // how long the sign stays after the last request
const HOLD_MS = 4000; // a button that is held and never let go of (the line broke) is let go
const bare = (o) => Object.assign(Object.create(null), o); // "constructor" is no key
const VK = bare({ enter: 13, esc: 27, tab: 9, back: 8, del: 46, left: 37, up: 38, right: 39, down: 40, home: 36, end: 35, pageup: 33, pagedown: 34, space: 32, win: 91, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 112 + i])) });
const EXTENDED = new Set([46, 37, 38, 39, 40, 36, 35, 33, 34, 91]);
const MODS = bare({ ctrl: 17, alt: 18, shift: 16, win: 91 });
const BUTTONS = bare({ l: [2, 4], r: [8, 16], m: [32, 64] });
const CAPTURE_MS = 5000;
const part = (v) => Math.min(1, Math.max(0, Number(v) || 0));

// The helper: reads one line per batch and gives it to Windows. "m x y" moves (real pixels), "b
// flags data" is a button or the wheel, "k code flags" a key, "u code flags" a letter.
const HELPER = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class QScreen {
  [StructLayout(LayoutKind.Sequential)] struct MI { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct U { [FieldOffset(0)] public MI m; [FieldOffset(0)] public KI k; }
  [StructLayout(LayoutKind.Sequential)] struct IN { public uint type; public U u; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, IN[] i, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr OpenInputDesktop(uint f, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr t);
  static string State() {
    IntPtr d = OpenInputDesktop(0, false, 0x0100);
    if (d == IntPtr.Zero) return "locked";
    CloseDesktop(d);
    uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    IntPtr p = pid == 0 ? IntPtr.Zero : OpenProcess(0x1000, false, pid), t;
    if (p == IntPtr.Zero) return "ok";
    bool mine = OpenProcessToken(p, 8, out t);
    if (mine) CloseHandle(t);
    CloseHandle(p);
    return mine ? "ok" : "admin";
  }
  public static void Run() {
    try { SetThreadDpiAwarenessContext((IntPtr)(-4)); } catch (EntryPointNotFoundException) { }
    Console.Out.WriteLine("ready"); Console.Out.Flush();
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      foreach (string one in line.Split(';')) {
        string[] a = one.Trim().Split(' ');
        IN i = new IN();
        if (a[0] == "m") {
          double vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
          i.u.m.dx = (int)Math.Round((int.Parse(a[1]) - vx) * 65535 / Math.Max(1, vw - 1));
          i.u.m.dy = (int)Math.Round((int.Parse(a[2]) - vy) * 65535 / Math.Max(1, vh - 1));
          i.u.m.flags = 0xC001;
        } else if (a[0] == "b") { i.u.m.flags = uint.Parse(a[1]); i.u.m.data = unchecked((uint)int.Parse(a[2])); }
        else if (a[0] == "k") { i.type = 1; i.u.k.vk = ushort.Parse(a[1]); i.u.k.flags = uint.Parse(a[2]); }
        else if (a[0] == "u") { i.type = 1; i.u.k.scan = ushort.Parse(a[1]); i.u.k.flags = 4 | uint.Parse(a[2]); }
        else if (a[0] == "w") { System.Threading.Thread.Sleep(Math.Min(300, int.Parse(a[1]))); continue; }
        else continue;
        SendInput(1, new IN[] { i }, Marshal.SizeOf(typeof(IN)));
      }
      Console.Out.WriteLine(State()); Console.Out.Flush();
    }
  }
}
'@
[QScreen]::Run()`;

// What the device did, as lines for the helper. `rect`: the screen in real pixels. `held`: buttons down now.
function translate(events, rect, held = new Set()) {
  const out = [];
  const at = (e) => { if (e.x !== undefined) out.push(`m ${Math.round(rect.x + part(e.x) * (rect.width - 1))} ${Math.round(rect.y + part(e.y) * (rect.height - 1))}`); };
  const key = (vk, up) => out.push(`k ${vk} ${(EXTENDED.has(vk) ? 1 : 0) | (up ? 2 : 0)}`);
  for (const e of (Array.isArray(events) ? events : []).slice(0, 60)) {
    const b = BUTTONS[e?.b] ? e.b : 'l';
    if (e?.t === 'move') at(e);
    else if (e?.t === 'click') { at(e); out.push(`b ${BUTTONS[b][0]} 0`, `b ${BUTTONS[b][1]} 0`); } else if (e?.t === 'down') { at(e); held.add(b); out.push(`b ${BUTTONS[b][0]} 0`); } else if (e?.t === 'up') { at(e); held.delete(b); out.push(`b ${BUTTONS[b][1]} 0`); } else if (e?.t === 'wheel') {
      at(e);
      const clamp = (v) => Math.round(Math.min(1200, Math.max(-1200, Number(v) || 0)));
      if (clamp(e.dy)) out.push(`b 2048 ${clamp(e.dy)}`);
      if (clamp(e.dx)) out.push(`b 4096 ${clamp(e.dx)}`);
    } else if (e?.t === 'key') {
      const k = String(e.k || '').toLowerCase(), vk = VK[k] || (/^[a-z0-9]$/.test(k) ? k.toUpperCase().charCodeAt(0) : 0);
      if (!vk) continue;
      const mods = [...new Set(Array.isArray(e.mods) ? e.mods : [])].map((m) => MODS[m]).filter(Boolean);
      for (const m of mods) key(m);
      key(vk); key(vk, true);
      for (const m of mods.reverse()) key(m, true);
    } else if (e?.t === 'text') {
      for (const c of String(e.s || '').slice(0, 2000).replace(/\r\n?/g, '\n').split('')) {
        if (c === '\n') { key(13); key(13, true); } else if (c === '\t') { key(9); key(9, true); } else if (c >= ' ') out.push(`u ${c.charCodeAt(0)} 0`, `u ${c.charCodeAt(0)} 2`);
      }
    }
  }
  return out;
}

// deps: displays(): [{ id, label, rect (real pixels), main }]; capture(width, height): Promise<Map id → image>,
// an image as Electron's nativeImage; start(): a child process that runs HELPER, or null where there is none;
// sign(names): shows the sign with these devices, and is true once it can be seen; hide().
function createScreen({ displays, capture, start, sign = async () => true, hide = () => {}, log = () => {}, open = true, now = Date.now }) {
  let helper = null; // { child, answers }
  let round = 0; // counts up at every stop: what was asked for before it gets nothing
  let closed = !open, holdTimer = null, tidyTimer = null, busy = Promise.resolve(), shownFor = '', showing = null;
  const devices = new Map(); // who uses it, until when
  const waiting = new Set(); // requests that wait for the sign: a stop ends them
  const held = new Set();
  const last = new Map(); // device → { ask, print }: the picture it has
  const ENDED = { error: 'The screen was stopped on the PC.', stopped: true };
  const pick = (id) => { const l = displays(); return id ? l.find((d) => d.id === id) : l.find((d) => d.main) || l[0]; };
  const GONE = { error: 'That screen is not there any more.', gone: true };
  // The sign comes first: nothing is seen or done before it is on the screen.
  function signed() {
    const names = [...devices.keys()].sort(), key = names.join('\n');
    if (key !== shownFor) {
      if (names.length > shownFor.split('\n').filter(Boolean).length) log(`the screen is shown on: ${names.join(', ')}`);
      shownFor = key;
      showing = Promise.resolve().then(() => sign(names)).then((ok) => ok !== false, () => false);
    }
    return showing;
  }
  async function enter(device) {
    if (closed) return false;
    const r = round;
    devices.set(device, now() + SIGN_MS);
    if (!tidyTimer) { tidyTimer = setInterval(tidy, 1000); tidyTimer.unref?.(); }
    let end;
    const ended = new Promise((go) => { end = go; waiting.add(end); });
    const ok = await Promise.race([signed(), ended]);
    waiting.delete(end);
    if (!ok) { if (r === round) stop(); return false; }
    return r === round && !closed;
  }
  function tidy() {
    for (const [d, until] of devices) if (until <= now()) { devices.delete(d); last.delete(d); }
    if (!devices.size) return stop();
    signed();
    // In its place, on top and seen, every second; else it ends.
    const r = round;
    Promise.resolve().then(() => sign([...devices.keys()].sort())).catch(() => false).then((ok) => { if (ok === false && r === round) stop(); });
  }
  function stop() {
    round++;
    for (const end of waiting) end(null);
    waiting.clear();
    clearInterval(tidyTimer);
    clearTimeout(holdTimer);
    tidyTimer = null;
    if (shownFor) { hide(); log('the screen is shown no more'); }
    shownFor = '';
    showing = null;
    devices.clear();
    last.clear();
    const h = helper, working = !!h?.answers.length;
    helper = null;
    if (!h) { held.clear(); return; }
    h.child.kill(); // at once: what is still in its pipe is not typed
    for (const a of h.answers.splice(0)) a('stopped');
    if (held.size || working) { // nothing stays pressed
      const c = start();
      if (c) { c.stdin.on('error', () => {}); c.on('error', () => {}); c.stdin.write(`${[...[...held].map((b) => `b ${BUTTONS[b][1]} 0`), ...(working ? ['k 17 2', 'k 18 2', 'k 16 2', 'k 91 3'] : [])].join(';')}\n`); c.stdin.end(); setTimeout(() => c.kill(), 30_000).unref?.(); } // a busy PC needs its time to start it; it ends by itself
    }
    held.clear();
  }
  function release() {
    if (held.size && helper) { helper.answers.push(() => {}); helper.child.stdin.write(`${[...held].map((b) => `b ${BUTTONS[b][1]} 0`).join(';')}\n`); }
    held.clear();
  }
  function begin() {
    if (helper) return helper;
    const child = start();
    if (!child) return null;
    const h = { child, answers: [] }; // answers come in the order of the lines
    let text = '';
    child.stdout.on('data', (d) => { text += d; const l = text.split(/\r?\n/); text = l.pop(); for (const x of l) if (x && x !== 'ready') h.answers.shift()?.(x); });
    child.stdin.on('error', () => {});
    const gone = () => { if (helper === h) helper = null; for (const a of h.answers.splice(0)) a('gone'); };
    child.on('error', gone);
    child.on('close', gone);
    return (helper = h);
  }
  const list = () => displays().map((d) => ({ id: d.id, label: d.label, w: d.rect.width, h: d.rect.height, main: !!d.main }));
  const soon = (p) => { let t; return Promise.race([p, new Promise((ok) => { t = setTimeout(() => ok(null), CAPTURE_MS); })]).finally(() => clearTimeout(t)); };
  // A part of one screen as a JPEG, as many pixels wide as the device shows. { same: true } when it has that picture.
  async function shot(m, device) {
    if (!(await enter(device))) return ENDED;
    const mine = round;
    const go = async () => {
      if (mine !== round) return ENDED;
      const d = pick(m.id);
      if (!d) return GONE;
      const img = (await soon(Promise.resolve(capture(d.rect.width, d.rect.height)).catch(() => null)))?.get(d.id);
      if (mine !== round) return ENDED;
      if (!img || img.isEmpty()) return { error: 'The screen can\'t be seen: it is locked or off, or Windows shows an administrator prompt.' };
      const size = img.getSize(), x = part(m.x), y = part(m.y), w = Math.min(1 - x, part(m.w) || 1), h = Math.min(1 - y, part(m.h) || 1);
      const cut = { x: Math.floor(x * size.width), y: Math.floor(y * size.height) };
      cut.width = Math.max(1, Math.min(size.width - cut.x, Math.ceil(w * size.width)));
      cut.height = Math.max(1, Math.min(size.height - cut.y, Math.ceil(h * size.height)));
      const px = Math.min(1920, Math.max(200, Math.round(Number(m.px) || 800)));
      let out = cut.width === size.width && cut.height === size.height ? img : img.crop(cut);
      if (cut.width > px) out = out.resize({ width: px, quality: 'good' });
      const jpeg = out.toJPEG(px > 1200 ? 58 : 68), print = crypto.createHash('sha1').update(jpeg).digest('hex'), ask = JSON.stringify([d.id, x, y, w, h, px]);
      const had = last.get(device);
      if (!m.fresh && had?.ask === ask && had.print === print) return { same: true };
      last.set(device, { ask, print });
      return jpeg;
    };
    return (busy = busy.catch(() => {}).then(go)); // one at a time: taking a picture is work
  }
  async function input(m, device) {
    if (!(await enter(device))) return ENDED;
    const d = pick(m.id);
    if (!d) return GONE;
    const h = begin();
    if (!h) return { error: 'Mouse and keyboard work on Windows only.' };
    const lines = translate(m.events, d.rect, held);
    clearTimeout(holdTimer);
    if (held.size) { holdTimer = setTimeout(release, HOLD_MS); holdTimer.unref?.(); }
    if (!lines.length) return { ok: true };
    const state = await new Promise((ok) => {
      const t = setTimeout(() => ok('slow'), 8000);
      h.answers.push((x) => { clearTimeout(t); ok(x); });
      h.child.stdin.write(`${lines.join(';')}\n`);
    });
    if (state === 'stopped') return ENDED;
    return { ok: true, ...(state === 'locked' ? { note: 'Windows shows an administrator prompt or the lock screen. That works at the PC only.' } : state === 'admin' ? { note: 'The window in front runs as administrator, so it takes nothing from here.' } : state === 'gone' ? { note: 'It may not have got through. Look what the screen shows.' } : {}) };
  }
  async function act(m, device) {
    if (closed) return ENDED;
    if (m.op === 'list') return { screens: list() };
    if (m.op === 'shot') return shot(m, device);
    if (m.op === 'input') return input(m, device);
    return { error: 'Unknown request' };
  }
  return { act, stop, close() { closed = true; stop(); }, reopen() { closed = false; } };
}

module.exports = { createScreen, translate, HELPER, SIGN_MS, HOLD_MS };
