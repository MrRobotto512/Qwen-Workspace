// The Pictures page (v0.83): test photos and changed images of a task, newest first in view,
// before and after, kept over a restart of the conversation and gone with it.
// Run under a display: xvfb-run -a npm run test:e2e:gallery
import { electron } from './launch.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`GALLERY SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=GALLERY smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-gallery-'));
const page = (color) => `<body style="margin:0;background:${color}"><h1>A street with ${color} houses</h1><p>Enough text that the page is not taken for an empty one.</p></body>`;
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><rect width="200" height="120" fill="teal"/><circle cx="100" cy="60" r="40" fill="gold"/></svg>';
const script = [
  ['write_file', { path: 'city.html', content: page('tomato') }], ['test_app', { command: 'city.html' }],
  ['write_file', { path: 'logo.svg', content: svg }],
  ['edit_file', { path: 'city.html', old_text: 'background:tomato', new_text: 'background:seagreen' }], ['test_app', { command: 'city.html' }]
];
let step = 0;
const server = http.createServer((req, res) => {
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/version') return json({ version: '0.40.26' });
  if (req.url === '/api/tags') return json({ models: [{ name: 'mock:7b', size: 5e9 }] });
  if (req.url === '/api/ps') return json({ models: [] });
  req.resume();
  req.on('end', () => {
    if (req.url !== '/api/chat') return json({});
    const call = script[step++];
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ message: call ? { role: 'assistant', content: '', tool_calls: [{ function: { name: call[0], arguments: call[1] } }] } : { role: 'assistant', content: 'Done.' }, done: false })}\n${JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 500, eval_count: 10, eval_duration: 1e9, prompt_eval_duration: 1e9 })}\n`);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const shot = async (n) => { if (process.env.SHOT) await win.screenshot({ path: process.env.SHOT.replace(/\.png$/, `-${n}.png`) }); };
const press = (t) => win.evaluate((x) => [...document.querySelectorAll('.pic-page button')].find((b) => b.textContent === x).click(), t);
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  await win.evaluate(async ({ b, dir }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'mock:7b', modelPicked: true, contextLength: 32768, agentMode: true, approvalMode: 'auto', planFirst: false, heavy: { enabled: false }, ollamaNodes: [], reviewPass: false, testBeforeDone: false, skillWriter: false, lessonsEnabled: false, checksGate: false, followAgent: false, monitor: true });
    await openWorkspace(dir);
    newChat();
    document.querySelector('#prompt').value = 'build a street page';
    document.querySelector('#btn-send').onclick();
  }, { b: `http://127.0.0.1:${server.address().port}`, dir: ws });
  await win.waitForFunction(() => !state.conv.busy && state.conv.pictures?.length === 3, null, { timeout: 60_000 }).catch(async () => fail(`pictures: ${JSON.stringify(await win.evaluate(() => [state.conv.busy, state.conv.pictures?.map((p) => p.label), state.conv.display.filter((d) => d.t === 'error').map((d) => d.text)]))}`));
  const labels = await win.evaluate(() => state.conv.pictures.map((p) => p.label));
  if (labels.join() !== 'Test of city.html,logo.svg,Test of city.html') fail(`the order: ${labels}`);
  await win.waitForFunction(() => /Newest picture\s+Test of city\.html[^]*3 pictures in all/.test(document.querySelector('.pic-newest')?.innerText || ''), null, { timeout: 15_000 }).catch(() => fail('the newest picture is not in the overview'));
  await shot('overview');
  await win.evaluate(() => document.querySelector('#sb-pictures').click());
  await win.waitForFunction(() => document.querySelector('.pic-stage img')?.naturalWidth > 100 && document.querySelectorAll('.pic-thumb').length === 3, null, { timeout: 15_000 }).catch(() => fail('the page shows no picture'));
  if ((await win.evaluate(() => document.querySelector('#sb-pictures').innerText.trim())) !== 'Pictures (3)') fail('the button below');
  await press('Before / after');
  await win.waitForFunction(() => document.querySelectorAll('.pic-stage img').length === 2 && [...document.querySelectorAll('.pic-stage img')].every((i) => i.naturalWidth > 100), null, { timeout: 15_000 }).catch(() => fail('no comparison'));
  const same = await win.evaluate(async () => { const s = document.querySelector('.pic-slider'); s.value = '30'; s.dispatchEvent(new Event('input')); await new Promise((r) => setTimeout(r, 2500)); return [s.isConnected, document.querySelector('.pic-line').style.left, new Set([...document.querySelectorAll('.pic-stage img')].map((i) => i.src)).size]; });
  if (same.join() !== 'true,30%,2') fail(`the slider: ${same}`);
  await shot('compare');
  await press('Earlier');
  await win.waitForFunction(() => /^logo\.svg/.test(document.querySelector('.pic-title').innerText), null, { timeout: 5000 }).catch(() => fail('Earlier'));
  // Another conversation and back: still there. Deleted: gone.
  const left = await win.evaluate(async () => {
    const c = state.conv;
    newChat();
    const hidden = document.querySelector('#sb-pictures').classList.contains('hidden');
    delete c.pictures;
    switchConv(c);
    for (let i = 0; i < 40 && Pictures.count(c) !== 3; i++) await new Promise((r) => setTimeout(r, 100));
    const back = Pictures.count(c);
    await api.convDelete(c.id);
    return [hidden, back, (await api.picturesList(c.id)).length];
  });
  if (left.join() !== 'true,3,0') fail(`another conversation, back, deleted: ${left}`);
  if (errors.length) fail(errors.join(' | '));
} catch (e) {
  fail(e.stack || e);
} finally {
  await app.close().catch(() => {});
  server.close();
}
if (!process.exitCode) console.log('gallery smoke ok: test photos and a changed image in order, the newest in the overview, before and after with a slider that stays, kept for the conversation and gone with it');
