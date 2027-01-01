'use strict';

// The running log of the whole app (v0.78): model steps and their speeds, tools and commands,
// notices, errors, start and settings that matter. A debug report covers one conversation and
// has to be saved in time; this is always there. One file a day in the app's own folder, never
// sent anywhere. What the user wrote and what files contain is not logged; keys and passwords are
// masked before a line is written. "Save log for sharing" joins the last lines with the end of
// Ollama's own log, without the name of the user's folder. No Electron here: paths come in.

const fs = require('fs');
const path = require('path');
const Redact = require('./redact');

const KEEP_DAYS = 14;
const MAX_BYTES = 10 * 1024 * 1024; // a day's file; beyond it the day goes on in a second one
const MAX_LINE = 800;
const FILE = /^qws-\d{4}-\d{2}-\d{2}(?:\.\d)?\.log$/;

// How secrets are handed over on a command line or in an address; redact.js looks for them in
// files and settings. Group 1 stays, the value after it goes.
const SECRET_NAME = String.raw`[\w.-]*(?:key|token|secret|passw(?:or)?d|pwd|credential)[\w.-]*`;
const HANDED = [
  new RegExp(String.raw`([?&]${SECRET_NAME}=)[^&\s"'#]+`, 'gi'),
  new RegExp(String.raw`((?:^|\s)--?${SECRET_NAME}(?:\s+|=)["']?)[^\s"']+`, 'gi'),
  new RegExp(String.raw`(\b(?:setx|set|export)\s+(?:\/\w\s+)?["']?${SECRET_NAME}["']?[\s=]+["']?)[^\s"']+`, 'gi'),
  new RegExp(String.raw`(\$(?:env:|\{env:)?${SECRET_NAME}\}?\s*=\s*["']?)[^\s"';]+`, 'gi'),
  /((?:^|\s)(?:-u|--user|--proxy-user)\s+["']?[^\s:"']+:)[^\s"']+/gi,
  /(\b(?:mysql|mysqldump|mariadb)\b[^|;&]*?\s-p)[^\s"']+/gi
];

const two = (n) => String(n).padStart(2, '0');
const day = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const stamp = (d) => `${day(d)} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;

// `secrets`: () => known secret values from the settings, masked wherever they turn up.
function createLog({ dir, secrets = () => [], now = () => new Date() }) {
  const vault = Redact.createVault();
  let queue = Promise.resolve();
  let cleaned = '';
  const clean = (text) => {
    try {
      const r = Redact.redactText(String(text ?? ''), vault, secrets());
      return HANDED.reduce((s, re) => s.replace(re, '$1«hidden»'), r.text);
    } catch {
      return '[a line that could not be checked for secrets]';
    }
  };
  async function fileFor(d) {
    for (let i = 0; i < 9; i++) {
      const f = path.join(dir, `qws-${day(d)}${i ? `.${i}` : ''}.log`);
      const size = await fs.promises.stat(f).then((s) => s.size, () => 0);
      if (size < MAX_BYTES) return f;
    }
    return null; // ninety megabytes in a day: enough is known
  }
  async function dropOld(d) {
    if (cleaned === day(d)) return;
    cleaned = day(d);
    const oldest = new Date(d.getTime() - KEEP_DAYS * 86_400_000);
    for (const name of await fs.promises.readdir(dir).catch(() => [])) if (FILE.test(name) && name.slice(4, 14) < day(oldest)) await fs.promises.rm(path.join(dir, name), { force: true }).catch(() => {});
  }
  function write(where, text) {
    const d = now();
    const one = clean(text).replace(/\s*\r?\n\s*/g, ' ⏎ ');
    const line = `${stamp(d)} [${where}] ${one.length > MAX_LINE ? `${one.slice(0, MAX_LINE)}… (${one.length} characters)` : one}\n`;
    // One after the other, and never in the way of the app: a full disk only costs the log.
    queue = queue.then(async () => {
      await fs.promises.mkdir(dir, { recursive: true });
      await dropOld(d);
      const f = await fileFor(d);
      if (f) await fs.promises.appendFile(f, line, 'utf8');
    }).catch(() => {});
    return queue;
  }
  const names = async () => (await fs.promises.readdir(dir).catch(() => [])).filter((n) => FILE.test(n)).sort((a, b) => a.replace(/\.log$/, '').localeCompare(b.replace(/\.log$/, '')));
  async function tail(file, bytes) {
    const h = await fs.promises.open(file, 'r').catch(() => null);
    if (!h) return '';
    try {
      const { size } = await h.stat();
      const from = Math.max(0, size - bytes);
      const buf = Buffer.alloc(size - from);
      await h.read(buf, 0, buf.length, from);
      const s = buf.toString('utf8');
      return from ? s.slice(s.indexOf('\n') + 1) : s;
    } finally {
      await h.close();
    }
  }
  // One text to hand on: `head` (lines about the PC), the last of this log, the end of Ollama's.
  async function share({ head = '', ollamaLog = '', home = '' } = {}) {
    await queue;
    let text = '';
    for (const n of (await names()).reverse()) {
      if (text.length > 600_000) break;
      text = (await tail(path.join(dir, n), 600_000)) + text;
    }
    const engine = ollamaLog ? await tail(ollamaLog, 60_000) : '';
    let out = `${head}\n\n===== Qwen Workspace =====\n${text || '(empty)\n'}\n===== Ollama (the end of its own log) =====\n${engine ? clean(engine) : '(not found on this PC)\n'}`;
    if (home.length > 3) for (const h of new Set([home, home.replace(/\\/g, '/'), home.replace(/\\/g, '\\\\')])) out = out.split(h).join('~');
    return out;
  }
  return { dir, write, share, flush: () => queue };
}

// Where Ollama writes its own log on this system; '' where it has no file (Linux: the journal).
function ollamaLogPath(platform, env, home) {
  if (platform === 'win32') return env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'Ollama', 'server.log') : '';
  return platform === 'darwin' ? path.posix.join(home, '.ollama', 'logs', 'server.log') : '';
}

module.exports = { createLog, ollamaLogPath, KEEP_DAYS, MAX_BYTES, MAX_LINE };
