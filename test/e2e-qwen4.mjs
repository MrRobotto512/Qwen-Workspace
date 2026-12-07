// Qwen4 discovery smoke test (v0.65). QWS lists an announced model (Qwen4 35B-A3B) only once it
// has found it. A scripted Ollama ("This PC"), a scripted Ollama library (OLLAMA_REGISTRY) and a
// scripted Hugging Face (HF_ENDPOINT):
//  1. not in the library and no GGUF on Hugging Face: no Qwen4 row, a notice says so;
//  2. "Check again" after it appears in the library: a Qwen4 row with the tag found and the
//     download size read from the library's manifest;
//  3. this PC's Ollama is 0.40.20: Download explains it needs 0.40.21 and pulls nothing;
//  4. after updating to 0.40.21: Download pulls qwen4:35b-a3b.
// Run under a display: xvfb-run -a npm run test:e2e:qwen4
import { _electron as electron } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (msg) => {
  console.error(`QWEN4 SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=QWEN4 smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};

const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
let version = '0.40.20';
let published = false;
const libraryAsks = [];
const pulls = [];
const server = http.createServer((req, res) => {
  // Ollama ("This PC")
  if (req.method === 'GET' && req.url === '/api/version') return json(res, { version });
  if (req.method === 'GET' && req.url === '/api/tags') return json(res, { models: [{ name: 'qwen3:8b', size: 5.2e9, details: { parameter_size: '8B', quantization_level: 'Q4_K_M' } }] });
  if (req.method === 'GET' && req.url === '/api/ps') return json(res, { models: [] });
  // Ollama's library (registry)
  const lib = /^\/v2\/library\/([^/]+)\/manifests\/([^/]+)$/.exec(req.url);
  if (req.method === 'GET' && lib) {
    libraryAsks.push(`${lib[1]}:${lib[2]}`);
    if (published && lib[1] === 'qwen4' && lib[2] === '35b-a3b') {
      return json(res, { schemaVersion: 2, config: { size: 500 }, layers: [{ mediaType: 'application/vnd.ollama.image.model', size: 22_000_000_000 }, { mediaType: 'application/vnd.ollama.image.projector', size: 430_000_000 }, { mediaType: 'application/vnd.ollama.image.template', size: 1_500 }] });
    }
    // a qwen4:35b that answers with a page that is not a manifest must not count as found
    if (published && lib[1] === 'qwen4' && lib[2] === '35b') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<html>proxy login</html>');
    }
    return json(res, { errors: [{ code: 'MANIFEST_UNKNOWN' }] }, 404);
  }
  // Hugging Face
  if (req.method === 'GET' && req.url.startsWith('/api/models/')) return json(res, { error: 'Repository not found' }, 404);
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.url === '/api/pull') {
      pulls.push(JSON.parse(body || '{}').model);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n');
      res.write(JSON.stringify({ status: 'success' }) + '\n');
      return res.end();
    }
    json(res, {});
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', OLLAMA_REGISTRY: base, HF_ENDPOINT: base } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
win.on('dialog', (d) => d.accept().catch(() => {}));
const rows = () => win.evaluate(() => [...document.querySelectorAll('#m-list .m-row')].map((r) => ({ id: r.dataset.model, text: r.textContent })));

let saved = null;
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  saved = await win.evaluate(() => ({ provider: state.settings.provider, baseUrl: state.settings.baseUrl, model: state.settings.model }));
  await win.evaluate(async (b) => { state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${b}/v1`, model: 'qwen3:8b' }); }, base);

  // 1. not published yet
  await win.evaluate(() => openModels('standard'));
  await win.waitForFunction(() => /not in Ollama's library yet/.test(document.querySelector('#m-ollama')?.textContent || ''), null, { timeout: 15_000 })
    .catch(async () => fail(`no "not in the library yet" notice: ${await win.evaluate(() => document.querySelector('#m-ollama')?.textContent)}`));
  if ((await rows()).some((r) => /qwen4/i.test(r.id))) fail('a Qwen4 row was shown before it was found');
  if (!libraryAsks.includes('qwen4:35b-a3b')) fail(`the library was not asked for qwen4:35b-a3b: ${libraryAsks.join(', ')}`);
  if (libraryAsks.includes('qwen4:latest')) fail('qwen4:latest was asked for (it may be another size)');

  // 2. published: Check again finds it, with the manifest's size
  published = true;
  await win.evaluate(() => [...document.querySelectorAll('#m-ollama button')].find((b) => /Check again/.test(b.textContent)).click());
  await win.waitForFunction(() => [...document.querySelectorAll('#m-list .m-row')].some((r) => r.dataset.model === 'qwen4:35b-a3b'), null, { timeout: 15_000 })
    .catch(async () => fail(`Qwen4 did not appear after it was published: ${JSON.stringify(await rows()).slice(0, 400)}`));
  const row = (await rows()).find((r) => r.id === 'qwen4:35b-a3b');
  if (row && !/Qwen4 35B-A3B/.test(row.text)) fail(`row text: ${row.text}`);
  if (row && !/22 GB download/.test(row.text)) fail(`the size from the manifest was not used: ${row.text}`);
  if (/not in Ollama's library yet/.test(await win.evaluate(() => document.querySelector('#m-ollama').textContent))) fail('the notice stayed after Qwen4 was found');

  // 3. Ollama too old: no pull
  const clickDownload = () => win.evaluate(() => [...document.querySelector('#m-list .m-row[data-model="qwen4:35b-a3b"]').querySelectorAll('button')].find((b) => /Download/.test(b.textContent)).click());
  await clickDownload();
  await win.waitForFunction(() => /needs Ollama 0\.40\.21 or newer; this PC has 0\.40\.20/.test(document.body.textContent), null, { timeout: 10_000 })
    .catch(() => fail('no "update Ollama" message for 0.40.20'));
  await new Promise((r) => setTimeout(r, 500));
  if (pulls.length) fail(`a pull started on an old Ollama: ${pulls.join(', ')}`);

  // 4. Ollama updated: the pull goes out
  version = '0.40.21';
  await win.evaluate(async () => { state.tags = await api.ollamaTags(); renderModels(); });
  await clickDownload();
  for (let i = 0; i < 50 && !pulls.length; i++) await new Promise((r) => setTimeout(r, 100));
  if (pulls[0] !== 'qwen4:35b-a3b') fail(`expected a pull of qwen4:35b-a3b, got ${JSON.stringify(pulls)}`);
} catch (e) {
  fail(String(e).split('\n')[0]);
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  if (saved) await win.evaluate(async (s) => { state.settings = await api.setSettings({ provider: s.provider || 'custom', baseUrl: s.baseUrl, model: s.model }); }, saved).catch(() => {});
  const watchdog = setTimeout(() => {
    console.error('app.close() hung; forcing exit with the recorded result');
    process.exit(process.exitCode || 0);
  }, 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  server.close();
}
if (process.exitCode) process.exit(process.exitCode);
console.log('qwen4 smoke ok: hidden until found, found in the library with its real size after Check again, blocked on Ollama 0.40.20, pulled on 0.40.21');
