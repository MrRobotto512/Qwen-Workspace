// A working page is not called broken (a benchmark field report: the planner's counter page had
// a window.selfTest() returning {pass, steps: [{name, pass, detail}]}; test_app judged it as a game
// — "3 of 3 steps failed (move, act, hud)" — and its pixel check said the page "looks empty",
// so QWS escalated twice and the planner went looking for a browser):
//  1. an edit whose new text equals the old one says "Nothing changed" and writes nothing;
//  2. test_app on the counter page reads the page's own steps: every step passed, no failure;
//  3. no "looks empty" pixel line for a plain page, and no "Steps keep failing" push-back.
// Run under a display: xvfb-run -a npm run test:e2e:pagetest
import { electron } from './launch.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`PAGETEST SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=PAGETEST smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-page-'));
const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Counter</title>
  <style>
    body { display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #f4f4f8; font-family: sans-serif; }
    #count { font-size: 96px; }
    button { width: 72px; height: 72px; font-size: 40px; background: #3b6cf6; color: #fff; border: none; border-radius: 12px; }
  </style>
</head>
<body>
  <main><div id="count">0</div><button id="minus" type="button">&minus;</button><button id="plus" type="button">+</button></main>
  <script>
    let count = 0;
    const countEl = document.getElementById('count');
    function render() { countEl.textContent = String(count); }
    document.getElementById('plus').addEventListener('click', () => { count += 1; render(); });
    document.getElementById('minus').addEventListener('click', () => { count -= 1; render(); });
    window.selfTest = function () {
      const steps = [];
      const check = (name, want) => { const got = countEl.textContent.trim(); steps.push({ name, pass: got === want, detail: 'shows ' + got }); };
      check('starts at 0', '0');
      document.getElementById('plus').click(); check('plus adds one', '1');
      document.getElementById('minus').click(); check('minus subtracts one', '0');
      return { pass: steps.every((s) => s.pass), steps };
    };
  </script>
</body>
</html>
`;

const sse = (res, events) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
};
const call = (id, name, args) => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
];
const lastTool = (b, id) => b?.messages?.find((m) => m.role === 'tool' && m.tool_call_id === id)?.content || '';
// A 3D game's most common bug: the renderer's canvas is made and drawn on but never added to
// the page, while a text HUD is (v0.58: that is a blank game, not "it has text, so it drew").
const DETACHED = `<!DOCTYPE html><html><body style="margin:0;background:#000">
<div id="hud" style="position:absolute;top:8px;left:8px;color:#222;font:12px sans-serif">Score: 0</div>
<script>
  const canvas = document.createElement('canvas');
  canvas.width = 800; canvas.height = 600;
  const g = canvas.getContext('2d');
  g.fillStyle = '#4af'; g.fillRect(100, 100, 300, 200);
</script></body></html>`;
const SCRIPT = [
  () => call('w1', 'write_file', { path: 'counter.html', content: PAGE }),
  () => call('e1', 'edit_file', { path: 'counter.html', old_text: '#count { font-size: 96px; }', new_text: '#count { font-size: 96px; }' }),
  () => call('t1', 'test_app', { command: 'counter.html' }),
  () => call('w2', 'write_file', { path: 'detached.html', content: DETACHED }),
  () => call('t2', 'test_app', { command: 'detached.html' }),
  () => [{ choices: [{ delta: { content: 'The counter page passes its self-test.' }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }]
];
let turn = 0;
const bodies = [];
const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('{"data":[{"id":"page-mock"}]}');
  }
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    bodies.push(JSON.parse(body));
    sse(res, (SCRIPT[turn++] || SCRIPT[5])());
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/v1`;

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
let saved = null;

try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  saved = await win.evaluate(() => api.getSettings());
  await win.evaluate((b) => {
    openSettings();
    document.querySelector('#s-provider').value = 'custom';
    document.querySelector('#s-baseUrl').value = b;
    document.querySelector('#s-apiKey').value = '';
    document.querySelector('#s-model').value = 'page-mock';
    document.querySelector('#s-agentMode').checked = true;
    document.querySelector('#s-approvalMode').value = 'auto';
    document.querySelector('#s-heavy-enabled').checked = false;
    document.querySelector('#s-reviewPass').checked = false;
    document.querySelector('#s-planFirst').checked = false;
    document.querySelector('#s-lessonsEnabled').checked = false;
    document.querySelector('#s-skillWriter').checked = false;
    document.querySelector('#s-checksGate').checked = false;
    settingsNodes = settingsNodes.filter((n) => n.id === 'this-pc').map((n) => ({ ...n, enabled: true, highPerf: false }));
    return document.querySelector('#s-save').onclick();
  }, base);
  await win.evaluate(async () => { state.settings = await api.setSettings({ describeScreens: false }); });
  await win.evaluate(async (dir) => { await openWorkspace(dir); newChat(); }, ws);
  await win.evaluate(() => { document.querySelector('#prompt').value = 'Make counter.html: a number in #count starting at 0, a "+" button #plus that adds one and a "−" button #minus that subtracts one.'; document.querySelector('#btn-send').onclick(); });
  await win.waitForFunction(() => [...document.querySelectorAll('.msg.assistant .md')].some((e) => e.textContent.includes('passes its self-test')), null, { timeout: 60_000 })
    .catch(() => fail(`the task never finished (${bodies.length} requests)`));
  const tr = (id) => bodies.map((b) => lastTool(b, id)).find(Boolean) || '';

  const e1 = tr('e1');
  if (!/^Nothing changed: new_text is the same as the text already in counter\.html/.test(e1)) fail(`the identical edit should say nothing changed: ${e1.slice(0, 200)}`);
  if (fs.readFileSync(path.join(ws, 'counter.html'), 'utf8') !== PAGE) fail('the no-op edit changed the file');

  const t2 = tr('t2');
  if (!/Blank screen[\s\S]*No <canvas> is on the page although its scripts draw on one: was it added to the document/.test(t2)) fail(`a game whose canvas never reached the page should be blank: ${t2.slice(0, 500)}`);
  if (/so it did draw/.test(t2)) fail('the HUD text made a blank game pass');
  // Saving Settings the moment they open must not empty USER.md (v0.58: it loads a moment later).
  const kept = await win.evaluate(async () => {
    const before = await api.userMemoryGet();
    await api.userMemorySet('- QWS e2e: keep this line');
    state.userMemory = await api.userMemoryGet();
    openSettings();
    await saveSettingsFromUi();
    const after = await api.userMemoryGet();
    await api.userMemorySet(before || '');
    state.userMemory = before || '';
    return after;
  });
  if (!/keep this line/.test(kept)) fail(`saving Settings at once emptied USER.md: ${JSON.stringify(kept)}`);
  const t1 = tr('t1');
  if (!/Self-test \(measured by the page itself\): every step passed \(3\)/.test(t1)) fail(`the page's own self-test was not read: ${t1.slice(0, 600)}`);
  if (/move|not tested/.test(t1)) fail(`the counter page was judged as a game: ${t1.slice(0, 600)}`);
  if (/looks empty|empty background/.test(t1)) fail(`a plain page got the "looks empty" pixel line: ${t1.slice(0, 600)}`);
  const meta = await win.evaluate(() => [...document.querySelectorAll('.tool-row, .step')].map((r) => r.textContent).join(' | '));
  if (!/self-test passed/.test(meta)) fail(`the test_app row should read "self-test passed": ${meta.slice(0, 400)}`);
  if (!/no change/.test(meta)) fail(`the edit row should read "no change": ${meta.slice(0, 400)}`);
  const pushback = bodies.flatMap((b) => b.messages || []).some((m) => m.role === 'user' && /Steps keep failing/.test(String(m.content)));
  if (pushback) fail('QWS pushed back with "Steps keep failing" on a working page');

  // 4. a three.js page whose meshes are never drawn: three.js says nothing, the test does. (A
  // stand-in that announces itself as three.js does; QWS_THREE: the folder of the real one.)
  const real = process.env.QWS_THREE;
  if (real) for (const f of ['three.module.js', 'three.core.js']) if (fs.existsSync(path.join(real, f))) fs.copyFileSync(path.join(real, f), path.join(ws, f));
  fs.writeFileSync(path.join(ws, 'city.html'), real
    ? `<canvas id="c"></canvas><script type="module">import * as THREE from './three.module.js';
      const r = new THREE.WebGLRenderer({ canvas: document.getElementById('c') }); const s = new THREE.Scene(); const cam = new THREE.PerspectiveCamera(); cam.position.z = 5;
      s.add(new THREE.AmbientLight()); const two = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];
      for (let i = 0; i < 6; i++) { const g = new THREE.BoxGeometry(); g.clearGroups(); const m = new THREE.InstancedMesh(g, two, 1); m.name = 'tower' + i; m.setMatrixAt(0, new THREE.Matrix4()); s.add(m); }
      s.add(new THREE.Mesh(new THREE.BoxGeometry(), two[0])); r.render(s, cam);</script>`
    : `<canvas id="c"></canvas><script>
      const list = Array.from({ length: 6 }, (_, i) => ({ isMesh: true, isInstancedMesh: true, count: 1, instanceMatrix: { count: 1 }, name: 'tower' + i, material: [{}, {}], geometry: { attributes: { position: { count: 1, array: [0, 0, 0] } }, groups: [] }, matrixWorld: { elements: [1, 0, 0] } }));
      for (const detail of [{ isScene: true, traverseVisible: (f) => list.forEach(f) }, { info: { render: { calls: 1, triangles: 12 } }, domElement: {} }]) __THREE_DEVTOOLS__.dispatchEvent(new CustomEvent('observe', { detail }));</script>`);
  const city = await win.evaluate(async () => { const r = await api.guiTestPage({ file: 'city.html' }); return { ...SceneCheck.report(r.scene), errors: r.errors, error: r.error }; });
  if (city.bad !== 6 || !/NEVER DRAWN[^]*6 meshes have an array of materials but a geometry without groups \(tower0/.test(city.text) || !/6 InstancedMesh have room for one copy only/.test(city.text) || city.errors.length) fail(`the three.js page: ${JSON.stringify(city)}`);
  if (real) console.log(city.text);
  // 5. an error names the calls that led to it, with their code
  fs.writeFileSync(path.join(ws, 'calls.html'), '<script>\nfunction tree(rng) {\n  return rng() * 2;\n}\nfunction place(R) { return tree(R); }\nconst R = { range: 1 };\nasync function boot() {\n  await 0;\n  place(R);\n}\nboot();\n</script>\n');
  const calls = await win.evaluate(async () => GuiTest.summarizePage(await api.guiTestPage({ file: 'calls.html' }), false));
  if (!/rng is not a function[^]*How it came to "TypeError: rng is not a function":\n  failed in tree \(calls\.html:3\): return rng\(\) \* 2;\n  called from place \(calls\.html:5\): function place\(R\)[^\n]*\n  called from boot \(calls\.html:9\): place\(R\);/.test(calls)) fail(`the calls before the error: ${calls.slice(0, 700)}`);
  const plain = await win.evaluate(async () => (await api.guiTestPage({ file: 'counter.html' })).scene ?? null);
  if (plain !== null) fail(`a page without three.js: ${JSON.stringify(plain)}`);
} catch (e) {
  fail(String(e).split('\n')[0]);
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  if (saved) await win.evaluate(async (s) => { state.settings = await api.setSettings(s); }, saved).catch(() => {});
  const watchdog = setTimeout(() => {
    console.error('app.close() hung; forcing exit with the recorded result');
    process.exit(process.exitCode || 0);
  }, 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  server.close();
  fs.rmSync(ws, { recursive: true, force: true });
}
if (process.exitCode) process.exit(process.exitCode);
console.log('pagetest smoke ok: an identical edit wrote nothing, the counter page passed its own self-test, no "looks empty" line and no push-back');
