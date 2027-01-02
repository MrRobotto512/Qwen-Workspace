// The app for the Switch between several PCs (v0.85): what was meant for one never reaches another,
// a stranger on the network is never followed by itself, the way home and over Tailscale is found
// again, and a menu row that goes away does not turn a press into something else. The PCs are
// QWS's real link handler without the window. Needs `make -C switch pc`; no Electron.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import L from '../src/devicelink.js';
import S from '../src/monitorshare.js';

const exe = path.resolve('switch/build/qws-monitor');
const failures = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 20_000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(50)) if (await f()) return true; return false; };
let port = 18_990 + (process.pid % 500) * 4;

class Pc {
  constructor(name, device, { port, allowed = true, away = '', snap = {} }) {
    Object.assign(this, { name, port, got: [], polls: 0, asked: 0, servers: [], away });
    this.key = L.newKey();
    this.snap = { phase: 'idle', label: 'Ready', pictures: [], ...snap };
    const dev = { id: L.idOf(device), name: 'Switch', answer: true, chat: true, write: true, control: true, risky: true };
    this.handler = S.createHandler({
      privateKey: () => this.key, devices: () => (allowed ? [dev] : []), name: () => name,
      ask: () => { this.asked++; return new Promise(() => {}); }, addresses: () => ({ home: [], away: this.away }), pcs: () => { this.alls = (this.alls || 0) + 1; return [{ name: 'Other', on: true, busy: true, label: 'Writing', gpus: [{ name: 'RTX 4070', util: 95, temp: 61 }], cpu: { pct: 3, temp: 0 } }, { name: 'Gone', on: false }, { name: 'Odd', on: true, gpus: 'x', cpu: 7, title: 5 }]; },
      snapshot: async () => { this.polls++; return { pc: name, ...this.snap }; },
      chat: async () => ({ id: `c-${name}`, title: name, entries: [] }),
      control: async (m) => {
        if (m.op === 'menu') { this.menus = (this.menus || 0) + 1; return { chats: [{ id: `c-${name}`, title: `chat of ${name}`, open: true }], projects: [], project: name }; }
        this.got.push(m.op);
        return { ok: true };
      },
      message: async (m) => { this.got.push(m.text); return { ok: true }; }, answer: async () => { this.got.push('answer'); return { ok: true }; }
    });
  }
  async up(ip, found = true) {
    const srv = http.createServer(this.handler);
    await new Promise((r, no) => srv.once('error', no).listen(this.port, ip, r));
    this.servers.push(srv);
    if (!found) return this;
    const u = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    u.on('message', (_m, f) => u.send(JSON.stringify({ qws: 1, v: 2, id: this.name.slice(0, 8), name: this.name, port: this.port }), f.port, f.address));
    await new Promise((r) => u.bind(this.port, ip, r));
    this.udp = u;
    return this;
  }
  down() { for (const s of this.servers) { s.close(); s.closeAllConnections(); } this.servers = []; this.udp?.close(); this.udp = null; }
  get pub() { return L.rawPublic(this.key).toString('hex'); }
}
// One console with its own key and settings. `f(c)` gets its key and starts it with the PCs it knows.
async function scene(title, f) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-pcs-'));
  const secret = crypto.randomBytes(32);
  const own = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), secret]), format: 'der', type: 'pkcs8' });
  const p = (port += 1);
  const pcs = [];
  let app;
  const c = {
    port: p, dir,
    pc: (name, o = {}) => { const x = new Pc(name, L.rawPublic(own), { port: p, ...o }); pcs.push(x); return x; },
    start: (known, as = '') => {
      fs.writeFileSync(path.join(dir, `config.json${as}`), JSON.stringify({ secret: secret.toString('hex'), port: p, last: 0, pcs: known.map(([x, ip, away = '']) => ({ pub: x.pub, name: x.name, ip, home: '', away, port: p })) }));
      app = spawn(exe, [], { cwd: dir, stdio: 'ignore', env: { ...process.env, QWS_MONITOR_DIR: dir, QWS_MONITOR_KEYS: path.join(dir, 'keys'), SDL_VIDEODRIVER: 'dummy', SDL_RENDER_DRIVER: 'software' } });
    },
    keys: async (k) => { const at = path.join(dir, 'keys'); fs.writeFileSync(`${at}~`, k); fs.renameSync(`${at}~`, at); if (!(await until(() => !fs.existsSync(at), 5000))) throw new Error('the keys were not read'); },
    config: () => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')),
    ok: (v, what) => { if (!v) throw new Error(what); }
  };
  try { await f(c); } catch (e) { failures.push(`${title}: ${e.message} ${JSON.stringify(pcs.map((x) => [x.name.slice(0, 12), x.polls, x.asked, x.got]))}`); }
  app?.kill('SIGKILL');
  pcs.forEach((x) => x.down());
  fs.rmSync(dir, { recursive: true, force: true });
}

if (!fs.existsSync(exe)) { console.log('switchpcs smoke skipped: no switch/build/qws-monitor (make -C switch pc)'); process.exit(0); }
await Promise.all([
  scene('an order stays with its PC', async (c) => {
    const alien = await c.pc('alien').up('127.0.0.1'), laptop = await c.pc('laptop').up('127.0.0.2');
    c.start([[alien, '127.0.0.1'], [laptop, '127.0.0.2']]);
    c.ok(await until(() => alien.polls > 1), 'alien was not followed');
    await c.keys('pp');
    c.ok(await until(() => alien.menus > 1), 'no menu');
    alien.down();
    await c.keys('a'); // a new chat, on alien
    await wait(12_000);
    c.ok(!laptop.got.length, 'an order for alien reached laptop');
    c.ok(!laptop.polls, 'laptop was followed without being chosen');
    await c.keys('r');
    c.ok(await until(() => laptop.menus > 1), 'laptop was not followed after it was chosen');
    await wait(500);
    c.ok(!laptop.got.length, 'an old order reached laptop');
    await c.keys('a');
    c.ok(await until(() => laptop.got.length), 'laptop did not get its own order');
    c.ok(await until(() => c.config().last === 1, 3000), 'the last used PC was not saved');
  }),
  scene('all PCs', async (c) => {
    const alien = await c.pc('alien').up('127.0.0.1');
    c.start([[alien, '127.0.0.1']]);
    c.ok(await until(() => alien.polls > 1), 'alien was not followed');
    await c.keys('p');
    c.ok(await until(() => alien.alls > 2), 'nobody asked for all PCs');
    await c.keys('t'); // round to the monitor: it is not asked for any more
    await wait(1500);
    const was = alien.alls, polls = alien.polls;
    c.ok(await until(() => alien.polls > polls + 3), 'the app ended on that page');
    c.ok(alien.alls === was, 'it goes on asking');
  }),
  scene('a stranger', async (c) => {
    const alien = c.pc('alien'), stranger = await c.pc('alien', { allowed: false }).up('127.0.0.2');
    c.start([[alien, '127.0.0.1']]);
    await wait(9000);
    c.ok(!stranger.asked, 'a stranger was asked to pair');
    await alien.up('127.0.0.1', false);
    c.ok(await until(() => alien.polls > 1), 'the known PC was not found again');
    alien.down(); // and now the stranger sits at its very address
    stranger.down();
    await stranger.up('127.0.0.1');
    await wait(8000);
    c.ok(!stranger.asked, 'a stranger at the address of a known PC was asked to pair');
  }),
  scene('from home to Tailscale', async (c) => {
    const alien = await c.pc('alien', { away: '127.0.0.3' }).up('127.0.0.1');
    c.start([[alien, '127.0.0.9']]); // found by broadcast, at a new address
    c.ok(await until(() => alien.polls > 1), 'not found at home');
    c.ok(await until(() => c.config().pcs[0].away === '127.0.0.3', 3000), 'the Tailscale address was not kept');
    alien.down();
    await alien.up('127.0.0.3', false);
    const n = alien.polls;
    c.ok(await until(() => alien.polls > n + 1, 25_000), 'not found over Tailscale');
  }),
  scene('a name that is cut, and a row that goes away', async (c) => {
    const pc = await c.pc('a' + 'ж'.repeat(40), { snap: { busy: true } }).up('127.0.0.1');
    c.start([[pc, '127.0.0.1']], '.new'); // as after an interrupted save
    c.ok(await until(() => pc.polls > 1), 'not followed');
    c.ok(c.config().pcs.length === 1 && /^aж+$/.test(c.config().pcs[0].name), `the PC was lost: ${JSON.stringify(c.config().pcs)}`);
    await c.keys('pp');
    c.ok(await until(() => pc.menus > 1), 'no menu');
    await wait(1400);
    await c.keys('u'); // up to "Stop Qwen"
    pc.snap.busy = false;
    const n = pc.polls;
    c.ok(await until(() => pc.polls > n), 'no figures');
    await wait(150);
    await c.keys('a');
    await wait(1600);
    c.ok(!pc.got.length, 'a press for a row that is gone did something else');
    await c.keys('a');
    c.ok(await until(() => pc.got[0] === 'newchat', 5000), 'the next press did nothing');
  })
]);
if (failures.length) {
  for (const f of failures) { console.error(`SWITCHPCS SMOKE FAIL: ${f}`); if (process.env.GITHUB_ACTIONS) console.log(`::error title=SWITCHPCS smoke::${f.slice(0, 800)}`); }
  process.exit(1);
}
console.log('switchpcs smoke ok: orders stay with their PC, strangers are not followed, home and Tailscale are found again, a name and a menu row that go away do no harm');
process.exit(0);
