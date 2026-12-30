// A wrong Ollama address (v0.71), in the real app:
//  1. set to a dead port on this PC while Ollama answers at 11434, QWS offers the usual address,
//     and one click connects it; "Fetch models" in Settings offers it too;
//  2. a dead address on another computer is not replaced by this PC's Ollama;
//  3. an offer left on screen after switching to a cloud provider changes nothing, and a server
//     that answers with an error keeps its error;
//  4. the tests' settings folder is not the user's (test/launch.mjs).
// Run under a display: xvfb-run -a npm run test:e2e:usualollama
import { electron } from './launch.mjs';
import http from 'node:http';
import os from 'node:os';

const fail = (msg) => {
  console.error(`USUALOLLAMA SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=USUALOLLAMA smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(req.url === '/api/version' ? '{"version":"0.40.26"}' : req.url === '/api/tags' ? '{"models":[{"name":"qwen3:8b","size":5000000000}]}' : '{}');
});
// A real Ollama on this PC does as well.
await new Promise((r) => { server.once('error', r); server.listen(11434, '127.0.0.1', r); });
const angry = http.createServer((_req, res) => { res.writeHead(401); res.end('no'); });
await new Promise((r) => angry.listen(0, '127.0.0.1', r));
const dead = 'http://127.0.0.1:9';
const USUAL = 'http://localhost:11434/v1';

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const until = (fn, arg, what) => win.waitForFunction(fn, arg, { timeout: 20_000 }).catch(() => fail(what));
const press = (sel, label) => win.evaluate(([s, l]) => [...document.querySelectorAll(`${s} button`)].find((b) => b.textContent === l)?.click(), [sel, label]);
const setTo = (url) => win.evaluate(async (u) => { document.querySelector('#toasts').replaceChildren(); state.settings = await api.setSettings({ provider: 'ollama', baseUrl: u, model: 'fake-model:latest' }); await checkConnection(); }, url);
const saved = () => win.evaluate(() => api.getSettings().then((s) => s.baseUrl));

try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  const dir = await app.evaluate(({ app: a }) => a.getPath('userData'));
  if (!dir.includes('qw-userdata-')) fail(`the test runs on real settings: ${dir} (home ${os.homedir()})`);

  await setTo(dead);
  await until(() => /Ollama is running, but at another address/.test(document.querySelector('#toasts').textContent), null, 'no offer of the usual address');
  await press('#toasts', 'Use the usual address');
  await until(() => state.settings.baseUrl === 'http://localhost:11434/v1' && !/another address/.test(document.querySelector('#toasts').textContent), null, 'the click did not switch');
  if ((await saved()) !== USUAL) fail(`saved: ${await saved()}`);

  await win.evaluate((u) => { openSettings(); document.querySelector('#s-baseUrl').value = u; return fetchModels(); }, 'http://127.0.0.1:19');
  await until(() => /Ollama is running at its usual one/.test(document.querySelector('#s-test-result').textContent), null, 'Fetch models did not offer the usual address');
  await press('#s-test-result', 'Use the usual address');
  await until(() => /Connected ✓/.test(document.querySelector('#s-test-result').textContent), null, 'Fetch models did not connect after the switch');
  if ((await win.evaluate(() => document.querySelector('#s-baseUrl').value)) !== USUAL) fail('the form still shows the wrong address');

  await setTo('http://127.0.0.2:9'); // stands for another computer
  await until(() => /Can't reach Ollama/.test(document.querySelector('#toasts').textContent), null, 'no message for another computer');
  if (/another address/.test(await win.evaluate(() => document.querySelector('#toasts').textContent))) fail('another computer\'s address was called wrong');

  await setTo('http://127.0.0.1:29');
  await until(() => /another address/.test(document.querySelector('#toasts').textContent), null, 'no second offer');
  await win.evaluate(async () => { state.settings = await api.setSettings({ provider: 'gemini', baseUrl: 'https://example.invalid/v1' }); });
  await press('#toasts', 'Use the usual address');
  await win.waitForTimeout(500);
  if ((await saved()) !== 'https://example.invalid/v1') fail('an old offer overwrote the cloud provider\'s address');

  await win.evaluate((u) => { document.querySelector('#s-provider').value = 'ollama'; document.querySelector('#s-baseUrl').value = u; return fetchModels(); }, `http://127.0.0.1:${angry.address().port}`);
  const shown = await win.evaluate(() => document.querySelector('#s-test-result').textContent);
  if (!/HTTP 401/.test(shown) || /usual/.test(shown)) fail(`a server's own error was hidden: ${shown}`);
} catch (e) {
  fail(String(e).split('\n').slice(0, 2).join(' '));
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  const watchdog = setTimeout(() => process.exit(process.exitCode || 0), 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  server.close();
  angry.close();
}
if (process.exitCode) process.exit(process.exitCode);
console.log('usualollama smoke ok: a dead port on this PC was swapped for Ollama\'s usual address with one click, another computer\'s address was left alone, and the test ran on its own settings');
