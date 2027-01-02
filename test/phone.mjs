// The phone app (android/, v0.87): its real connection code (Java) and its real screens, in a
// browser as large as a phone, with QWS's real link handler. Needs java and javac; no Electron.
import { execFileSync, spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import L from '../src/devicelink.js';
import S from '../src/monitorshare.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('playwright-core')); }
const SHOT = process.env.SHOT;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15_000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(60)) if (await f()) return; throw new Error(`not: ${what}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-phone-'));
const PORT = 21_500 + (process.pid % 400) * 2;
const assets = path.resolve('android/assets');

class Pc {
  constructor(name, o = {}) {
    Object.assign(this, { name, got: [], asked: [], devices: [], polls: 0, may: 'answer', away: '', servers: [], entries: [], ...o });
    this.key = L.newKey();
    this.snap = { phase: 'writing', label: 'Writing', busy: true, model: 'qwen4:35b-a3b', seconds: 754, steps: 28, plan: { done: 2, total: 5, step: 'Model the harbor', steps: [{ text: 'Read the project', state: 2 }, { text: 'Plan the scene', state: 2 }, { text: 'Model the harbor', state: 1 }, { text: 'Test it', state: 0 }, { text: 'Write NOTES.md', state: 0 }] }, activity: '', ask: null, pictures: [{ name: 'a.jpg', label: 'First look', at: '' }, { name: 'b.jpg', label: 'After the lights', at: '' }], write: { now: 61, last: 60, avg: 58, max: 67, line: Array.from({ length: 50 }, (_, i) => 50 + 12 * Math.sin(i / 4)) }, read: { last: 812, avg: 640, max: 1490 }, context: { used: 41_000, size: 131_072 }, gpus: [['RTX 4070', 92, 11_302, 12_282, 61, 143, 200], ['RTX 3060', 47, 9000, 12_288, 54, 83, 170]].map(([n, util, used, total, temp, watts, limit], k) => ({ name: n, util, used, total, temp, watts, limit, toCard: 3475, doing: k ? 'Experts, layers 21–41' : 'Experts, layers 0–20', part: `${k ? 20 : 21} layers`, model: 7000, line: Array.from({ length: 50 }, (_, i) => util - 20 + 20 * Math.sin(i / 3 + k)) })), cpu: { pct: 38, temp: 66, cores: Array.from({ length: 24 }, (_, i) => (i * 37) % 100) }, memory: { used: 41.2, total: 48 }, disk: { read: 120.5, write: 3 } };
    const make = () => S.createHandler({
      privateKey: () => this.key, devices: () => this.devices, name: () => name,
      allow: (d) => this.devices.push({ ...d, chat: d.answer, write: d.answer, risky: d.answer, control: d.answer }),
      ask: async (who) => { this.asked.push(who); await until(() => this.decide !== undefined, 'decided', 60_000); return this.decide; },
      addresses: () => ({ home: ['127.0.0.1'], away: this.away }), snapshot: async () => { this.polls++; return { pc: name, ...this.snap }; },
      picture: async () => JPEG, chat: async () => ({ id: `c-${name}`, title: name, entries: this.entries }),
      control: async (m) => {
        if (m.op === 'menu') return { project: 'Harbor', busy: true, chats: [{ id: `c-${name}`, title: 'Build "Harbor Night"', open: true, busy: true, when: '' }, { id: 'c2', title: 'Fix the lamp', open: false, when: '1/1/2027' }], projects: this.projects || [{ id: 'p1', name: 'Harbor', in: 'QWS Projects', open: true }, { id: 'p2', name: 'City', in: 'Games', open: false }] };
        this.got.push(m); return { ok: true, note: 'Done' };
      },
      message: async (m) => { this.got.push(m); this.entries.push({ w: 'user', t: m.text }); return { ok: true }; },
      answer: async (m) => { this.got.push(m); this.snap = { ...this.snap, ask: null }; return { ok: true }; }
    });
    (this.renew = () => { this.handler = make(); })(); // QWS forgets its sessions: the phone needs a new line
  }
  async up(ip, found = true) {
    const s = http.createServer((q, a) => this.handler(q, a));
    await new Promise((r, no) => s.once('error', no).listen(PORT, ip, r));
    this.servers.push(s);
    if (found) { const u = dgram.createSocket('udp4'); u.on('message', (_m, f) => u.send(JSON.stringify({ qws: 1, v: 2, id: this.name, name: this.name, port: PORT }), f.port, f.address)); await new Promise((r) => u.bind(PORT, ip, r)); this.udp = u; }
    return this;
  }
  down() { for (const s of this.servers) { s.close(); s.closeAllConnections(); } this.servers = []; this.udp?.close(); this.udp = null; }
}
let JPEG;
let java, browser;
try {
  execFileSync('javac', ['-d', path.join(dir, 'classes'), 'Link.java', 'Core.java'].map((f) => (f.endsWith('.java') ? `android/java/app/qws/monitor/${f}` : f)).concat('android/test/Pipe.java'), { stdio: ['ignore', 'ignore', 'pipe'] });
  fs.mkdirSync(path.join(dir, 'data'));
  java = spawn('java', ['-cp', path.join(dir, 'classes'), 'app.qws.monitor.Pipe', path.join(dir, 'data')], { stdio: ['pipe', 'pipe', 'ignore'] });
  const open = new Map();
  let calls = 0;
  readline.createInterface({ input: java.stdout }).on('line', (l) => { const i = l.indexOf(' '); open.get(l.slice(0, i))?.(l.slice(i + 1)); open.delete(l.slice(0, i)); });
  const ask = (what, ...args) => new Promise((r) => { const id = String(++calls); open.set(id, r); java.stdin.write(`${[id, what, ...args.map((a) => Buffer.from(String(a)).toString('base64'))].join(' ')}\n`); });

  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(m.text()); });
  await page.route('**/*', (r) => { const f = path.join(assets, path.basename(new URL(r.request().url()).pathname)); return fs.existsSync(f) ? r.fulfill({ path: f }) : r.fulfill({ status: 404, body: '' }); });
  await page.exposeFunction('pipe', ask);
  await page.addInitScript((port) => {
    window.QWS_PORT = port;
    window.Native = Object.fromEntries(['find', 'hello', 'say', 'load', 'save'].map((w) => [w, (id, ...a) => window.pipe(w, ...a).then((t) => window.App.done(id, t))]));
  }, PORT);
  await page.setContent('<body style="margin:0;background:linear-gradient(#123,#456);height:600px"><h1 style="color:#fc8;font:60px sans-serif;padding:200px 40px">Harbor</h1>');
  JPEG = await page.screenshot({ type: 'jpeg', quality: 70 });
  const shot = async (n) => { if (SHOT) { await wait(250); await page.screenshot({ path: `${SHOT}-${n}.png` }); } };
  const text = (s) => page.locator(s).innerText();
  const has = (s, re, ms) => until(async () => re.test(await text(s).catch(() => '')), `${re} in ${s}: ${''}`, ms);
  const tap = (name) => page.getByRole('button', { name }).first().tap();
  const load = () => page.goto('https://qws.invalid/index.html');

  const robot = await new Pc('Robot', { away: '127.0.0.3' }).up('127.0.0.1');
  const alien = await new Pc('Alien').up('127.0.0.2');
  await load();
  await tap('Find my PC');
  await has('#sheet', /Robot[^]*127\.0\.0\.1/);
  await has('#sheet', /Alien/);
  await shot('find');
  await tap(/Robot/);
  await until(() => robot.asked.length, 'QWS asks');
  const pin = robot.asked[0].pin;
  await has('#sheet', new RegExp(`${pin.slice(0, 3)} ${pin.slice(3)}`));
  ok(robot.asked[0].name === 'Phone', 'its name');
  await shot('pin');
  robot.decide = 'answer';
  await has('#sheet', /Yes, the same/);
  ok(!/Robot/.test(fs.existsSync(path.join(dir, 'data/pcs.json')) ? fs.readFileSync(path.join(dir, 'data/pcs.json'), 'utf8') : ''), 'a PC was trusted without the user');
  await wait(800);
  await tap('Yes, the same');
  await has('#page', /61 tok\/s[^]*RTX 4070[^]*92%/);
  await shot('monitor');
  await until(() => /127\.0\.0\.3/.test(fs.readFileSync(path.join(dir, 'data/pcs.json'), 'utf8')), 'the Tailscale address is kept');
  ok(!fs.readFileSync(path.join(dir, 'data/pcs.json'), 'utf8').includes(fs.readFileSync(path.join(dir, 'data/key')).toString('hex')), 'the key is in the list');

  await tap('Progress');
  await until(() => page.evaluate(() => document.querySelector('img.pic')?.naturalWidth > 100), 'the picture');
  await shot('progress');

  // The chat: text stays text; a message arrives once.
  robot.entries = [{ w: 'user', t: 'Build a harbor at night' }, { w: 'step', t: 'Edit index.html', m: '+120 −4', s: 1 }, { w: 'step', t: 'Run npm test', m: 'exit 1', s: 2 }, { w: 'qwen', t: 'The harbor is there.\n\n• 14 warehouses\n• 20 lamps\n<img src=x onerror="document.title=1"><script>document.title=2</script>' }];
  await tap('Chat');
  await has('#page', /<img src=x onerror/);
  ok(!(await page.locator('#page img').count()) && !/^[12]$/.test(await page.title()), 'text became a page');
  await page.locator('#draft').fill('Make the lamps warmer');
  await shot('chat');
  await tap('Send');
  await has('#page', /Make the lamps warmer/);
  ok(robot.got.filter((m) => m.text === 'Make the lamps warmer').length === 1 && !(await page.locator('#draft').inputValue()), 'one message');

  // A long step: Allow comes at the end; a risky one asks twice.
  const code = Array.from({ length: 120 }, (_, i) => `  bmesh.ops.create_cube(bm, size=${i})  # a comment that is long enough to go on in a second row`).join('\n');
  const first = { id: 'a1', kind: 'approval', title: 'Run this script in Blender?', text: code, warn: 'Careful: this could delete, overwrite or start something.' };
  robot.snap = { ...robot.snap, ask: first };
  await has('#sheet', /Scroll to the end/);
  const allow = page.getByRole('button', { name: /^(Allow|Press again)/ });
  ok(await allow.isDisabled(), 'Allow before the end');
  await shot('ask');
  await page.evaluate(() => { const c = document.querySelector('.code'); c.scrollTop = c.scrollHeight; });
  await wait(300);
  ok(await allow.isDisabled(), 'a jump to the end counts as read');
  await page.evaluate(() => { document.querySelector('.code').scrollTop = 0; });
  const down = () => page.evaluate(() => { const c = document.querySelector('.code'); c.scrollTop += c.clientHeight - 30; return (c.scrollTop + c.clientHeight) / c.scrollHeight; });
  while ((await down()) < 0.6) await wait(60);
  // Turned, more fits into a row: what was not read yet does not count as read.
  const unread = await page.evaluate(() => { const c = document.querySelector('.code'), low = c.getBoundingClientRect().bottom; return [...c.children].findIndex((l) => l.getBoundingClientRect().bottom > low + 1); });
  await page.setViewportSize({ width: 1400, height: 700 });
  await wait(300);
  await down();
  await wait(200);
  const met = await page.evaluate((k) => { const c = document.querySelector('.code'); return c.children[k].getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop; }, unread);
  ok(await allow.isDisabled() && unread > 50 && unread < 119, 'turning the phone counted as reading');
  await page.evaluate((y) => { document.querySelector('.code').scrollTop = y - 40; }, met);
  for (let i = 0; i < 60 && (await allow.isDisabled()); i++) { await wait(60); await down(); }
  ok(await allow.isEnabled(), 'read after turning, and no Allow');
  await page.setViewportSize({ width: 393, height: 852 });
  robot.renew(); // the line breaks meanwhile: what was read stays read, and the answer gets through
  await allow.tap();
  await wait(700);
  ok(!robot.got.some((m) => m.id === 'a1'), 'the last scroll ran into Allow');
  await allow.tap();
  await has('#sheet', /Press again to allow/);
  await shot('sure');
  await wait(600);
  await allow.tap();
  await until(() => robot.got.some((m) => m.id === 'a1' && m.value === true && JSON.stringify(m.shown) === JSON.stringify(first) && m.risky), 'allowed, with what was shown');

  robot.snap = { ...robot.snap, ask: { id: 'q1', kind: 'question', title: 'Qwen has 2 questions', questions: [{ text: 'Which color should the towers have?', options: ['Blue glass', 'Red brick'] }, { text: 'What is the city called?', options: [] }] } };
  await has('#sheet', /Red brick/);
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('#sheet .item > span')).whiteSpace) === 'normal', 'a long answer is cut off');
  await page.getByRole('button', { name: 'Red brick' }).tap();
  ok(await page.getByRole('button', { name: 'Send', exact: true }).last().isDisabled(), 'sent with one answer missing');
  await page.locator('#sheet input').nth(1).fill('Nemo');
  await shot('question');
  await page.locator('#sheet').getByRole('button', { name: 'Send' }).tap();
  await until(() => robot.got.some((m) => m.id === 'q1' && JSON.stringify(m.value) === '["Red brick","Nemo"]'), 'the answers');
  robot.snap = { ...robot.snap, ask: { id: 'a2', kind: 'approval', title: 'Run this command?', text: 'rm x', onPC: 'Decide on the PC.' } };
  await has('#sheet', /Decide on the PC/);
  ok(!(await allow.count()), 'Allow for what stays on the PC');
  await page.evaluate(() => App.back());
  await has('#banner', /waiting for your answer/);
  await tap(/waiting for your answer/);
  await has('#sheet', /rm x/);
  await tap('Reject');
  await wait(300);
  ok(!robot.got.some((m) => m.id === 'a2'), 'a tap the moment the sheet came rejected it');
  await wait(500);
  await tap('Reject');
  await until(() => robot.got.some((m) => m.id === 'a2' && m.value === false), 'rejected');

  await tap('Projects');
  await has('#page', /Fix the lamp[^]*City/);
  await shot('projects');
  // Two that look the same change places; and the line breaks: the buttons still mean what they show.
  robot.projects = [{ id: 't1', name: 'Twin', in: 'Games' }, { id: 't2', name: 'Twin', in: 'Games' }];
  await has('#page', /Twin/);
  robot.projects = [...robot.projects].reverse();
  const polls = robot.polls;
  await until(() => robot.polls > polls + 2, 'polled');
  await tap(/Twin/);
  await until(() => robot.got.some((m) => m.op === 'openproject'), 'the twin');
  ok(robot.got.find((m) => m.op === 'openproject').id === 't2', 'the other twin was opened');
  robot.projects = null;
  await has('#page', /City/);
  robot.renew(); // two taps on the same while the phone comes back: one order
  await wait(1100);
  await page.evaluate(() => { const b = [...document.querySelectorAll('.item')].find((x) => /New chat/.test(x.textContent)); b.click(); b.click(); });
  await until(() => robot.got.some((m) => m.op === 'newchat'), 'the new chat');
  await wait(500);
  ok(robot.got.filter((m) => m.op === 'newchat').length === 1, 'two taps, two orders');
  robot.renew();
  const then = robot.polls;
  await until(() => robot.polls > then + 1, 'a new line');
  await tap(/City/);
  await until(() => robot.got.some((m) => m.op === 'openproject' && m.id === 'p2'), 'the project');
  await wait(300);
  await tap('+ New project');
  await page.locator('#sheet input').fill('Nemo');
  await shot('newproject');
  await tap('GitHub, private');
  await until(() => robot.got.some((m) => m.op === 'newproject' && m.name === 'Nemo' && m.github === 'private'), 'the new project');
  await tap('Stop');
  await page.locator('#sheet').getByRole('button', { name: 'Stop' }).tap();
  await until(() => robot.got.some((m) => m.op === 'stop' && m.id === 'c-Robot'), 'stopped');

  // Another PC is there; an order for the one that is gone does not go to it. Then over Tailscale.
  const n = robot.got.length;
  robot.down();
  await has('#page', /Robot is not there/, 20_000);
  await shot('lost');
  ok(!alien.polls && !alien.asked.length && !alien.got.length, 'another PC was used');
  await robot.up('127.0.0.3', false);
  await has('#phase', /Writing/, 20_000);
  ok(robot.got.length === n, 'something was sent by itself');

  // A second PC, back to the first; what it is asked stays with each.
  await page.locator('#pc').tap();
  await tap('+ Another PC');
  await tap(/Alien/);
  await until(() => alien.asked.length, 'Alien asks');
  alien.decide = 'look';
  await has('#sheet', /Yes, the same/);
  await wait(800);
  await tap('Yes, the same');
  await has('#pcname', /Alien/);
  await until(() => alien.polls > 1, 'Alien is followed');
  await has('#page', /Not allowed for this phone/);
  ok(await page.locator('#stop').isHidden(), 'Stop where it may not');
  alien.devices = [];
  await has('#page', /does not know the phone any more/);
  await page.locator('#pc').tap();
  await shot('pcs');
  await tap(/Robot/);
  await has('#pcname', /Robot/);
  await has('#phase', /Writing/, 20_000);

  // Somebody else at a known address is not taken for it, also after a new start.
  robot.down();
  const stranger = await new Pc('Robot').up('127.0.0.3');
  await load();
  await has('#page', /Robot is not there/, 20_000);
  await wait(2500);
  ok(!stranger.asked.length && !stranger.polls, 'a stranger was asked to pair');
  stranger.down();
  alien.down();
  ok(!errors.length, `errors on the page: ${errors.join(' | ').slice(0, 600)}`);
  console.log('phone smoke ok: found and paired with the same digits, figures, pictures and chat shown, a long and risky step allowed only when read, questions answered, projects steered, back over Tailscale, two PCs kept apart, strangers left alone');
} catch (e) {
  console.error(`PHONE SMOKE FAIL: ${e.stack?.split('\n').slice(0, 4).join(' ') || e}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=PHONE smoke::${String(e.message).slice(0, 800)}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  java?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit();
