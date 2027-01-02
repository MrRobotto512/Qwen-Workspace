// The screen on a phone (v0.89), in the real app: a device that may not see it gets nothing; one
// that may gets a real picture of this screen, and its clicks reach the helper (a stand-in for
// PowerShell); a sign with Stop is on the screen meanwhile, and Stop takes the right away.
// Run under a display: xvfb-run -a npm run test:e2e:screen
import { electron } from './launch.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import C from './linkclient.js';

const fail = (msg) => {
  console.error(`SCREEN SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=SCREEN smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-scr-')), log = path.join(bin, 'log.txt');
fs.writeFileSync(log, '');
fs.writeFileSync(path.join(bin, 'powershell'), `#!/bin/sh\ncase "$*" in *QScreen*) ;; *) exit 0;; esac\necho ready\nwhile read l; do echo "$l" >> "${log}"; echo ok; done\n`, { mode: 0o755 });
const PORT = 8951;
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', QWS_SHARE_PORT: String(PORT), QWS_TEST_PLATFORM: 'win32', PATH: `${bin}:${process.env.PATH}` } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const until = async (f, what, ms = 10_000) => { for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 100))) if (await f()) return true; fail(`not: ${what}`); return false; };
let before = null;
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  before = await win.evaluate(() => api.getSettings());
  await win.evaluate(async () => { state.settings = await api.setSettings({ monitorShare: { enabled: true } }); });
  const phone = new C.Device(`http://127.0.0.1:${PORT}`);
  await until(() => phone.hello().then(() => true, () => false), 'QWS answers');
  await phone.say({ do: 'pair', name: 'Phone' });
  await win.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Allow everything'), null, { timeout: 10_000 });
  await win.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Allow everything').click());
  await until(async () => (await phone.say({ do: 'monitor' })).phase, 'allowed');
  if ((await phone.say({ do: 'monitor' })).mayScreen) fail('"everything" gives the screen too');
  for (const op of ['list', 'shot', 'input']) if (!/may not see the screen/.test((await phone.say({ do: 'screen', op, events: [{ t: 'click', x: 0, y: 0 }] })).error)) fail(`${op} without the right`);

  const id = (await win.evaluate(() => api.monitorShare())).devices[0].id;
  await win.evaluate((i) => api.monitorShareMay(i, 'screen', true), id);
  if (!(await phone.say({ do: 'monitor' })).mayScreen) fail('the right did not arrive');
  const { screens } = await phone.say({ do: 'screen', op: 'list' });
  if (!screens?.length || !(screens[0].w > 100)) fail(`screens: ${JSON.stringify(screens)}`);
  const shot = await phone.say({ do: 'screen', op: 'shot', w: 1, h: 1, px: 800, fresh: true });
  if (!Buffer.isBuffer(shot) || shot.readUInt16BE(0) !== 0xffd8 || shot.length < 2000) fail(`no picture: ${Buffer.isBuffer(shot) ? shot.length : JSON.stringify(shot)}`);
  else if (process.env.SHOT) fs.writeFileSync(process.env.SHOT, shot);
  const sign = () => app.windows().find((w) => w.url().startsWith('data:text/html'));
  await until(() => sign(), 'the sign');
  const text = await sign()?.evaluate(() => document.body.innerText);
  if (!/Phone \(.{4}\) sees and controls this screen/.test(text || '')) fail(`the sign says: ${text}`);
  const r = await phone.say({ do: 'screen', op: 'input', id: screens[0].id, events: [{ t: 'click', x: 0.5, y: 0.5 }, { t: 'text', s: 'hi' }] });
  const want = `m ${Math.round(0.5 * (screens[0].w - 1))} ${Math.round(0.5 * (screens[0].h - 1))};b 2 0;b 4 0;u 104 0;u 104 2;u 105 0;u 105 2`;
  if (!r.ok || fs.readFileSync(log, 'utf8').trim() !== want) fail(`the click: ${JSON.stringify(r)} ${fs.readFileSync(log, 'utf8')}`);

  const size = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().startsWith('data:text/html')).map((w) => [w.isVisible(), w.isAlwaysOnTop()]));
  if (JSON.stringify(size) !== '[[true,true]]') fail(`the sign's window: ${JSON.stringify(size)}`);
  // Moved away, it comes back.
  const where = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('data:text/html'))?.getBounds().x);
  const place = await where();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('data:text/html')).setPosition(3, 300));
  await until(async () => (await where()) === place, 'the sign back in its place', 4000);
  await sign()?.evaluate(() => document.querySelector('a').click()).catch(() => {});
  await until(async () => /may not see the screen/.test((await phone.say({ do: 'screen', op: 'shot' })).error || ''), 'Stop takes the right away');
  await until(() => !sign(), 'the sign is gone');
  if (!(await phone.say({ do: 'monitor' })).phase) fail('Stop took the monitor too');
  // The sign's window goes: so does the sharing, and the next picture brings a new sign first.
  await win.evaluate((i) => api.monitorShareMay(i, 'screen', true), id);
  await phone.say({ do: 'screen', op: 'shot', fresh: true });
  await until(() => sign(), 'the sign again');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('data:text/html')).destroy());
  const next = await phone.say({ do: 'screen', op: 'shot', fresh: true });
  if (Buffer.isBuffer(next) && !(await until(() => sign(), 'a picture without a sign', 1500))) fail('a picture without a sign');
  // QWS's own window goes while the phone looks: nothing more, and QWS ends.
  await phone.say({ do: 'screen', op: 'shot', fresh: true });
} catch (e) {
  fail(String(e).split('\n').slice(0, 3).join(' '));
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  if (before) await win.evaluate(async (s) => { for (const d of (await api.monitorShare()).devices) await api.monitorShareForget(d.id); await api.setSettings({ monitorShare: { enabled: !!s.monitorShare?.enabled } }); }, before).catch(() => {});
  const watchdog = setTimeout(() => process.exit(process.exitCode || 0), 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  fs.rmSync(bin, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log('screen smoke ok: nothing without the right, a real picture with it, clicks and letters reach the helper, and Stop on the sign ends it');
