// Remove-models smoke test (v0.66). A scripted Ollama on "this PC" with three models (one the
// catalog does not list, one the everyday model) and a scripted remote node with one:
//  1. Models lists everything downloaded on this PC, with sizes and the total;
//  2. cancelling the question removes nothing;
//  3. confirming unloads the model (keep_alive 0) and removes it (DELETE /api/delete), and the
//     list updates; a catalog row's remove button works the same;
//  4. removing the everyday model says so in the question;
//  5. a remote node's model is removed on that node;
//  6. a failure is reported, not swallowed.
// Run under a display: xvfb-run -a npm run test:e2e:rmmodel
import { _electron as electron } from 'playwright-core';
import http from 'node:http';

const fail = (msg) => {
  console.error(`RMMODEL SMOKE FAIL: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=RMMODEL smoke::${String(msg).replace(/\n/g, ' ').slice(0, 800)}`);
  process.exitCode = 1;
};

const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
function makeOllama(models, loaded = []) {
  const log = [];
  let failNext = false;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/version') return json(res, { version: '0.40.21' });
    if (req.method === 'GET' && req.url === '/api/tags') return json(res, { models: models.map(([name, size]) => ({ name, size, details: { parameter_size: '', quantization_level: 'Q4_K_M' } })) });
    if (req.method === 'GET' && req.url === '/api/ps') return json(res, { models: loaded.filter((n) => models.some(([m]) => m === n)).map((name) => ({ name, model: name })) });
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const b = JSON.parse(body || '{}');
      if (req.url === '/api/generate') {
        log.push(`unload ${b.model} ${b.keep_alive}`);
        return json(res, { done: true, done_reason: 'unload' });
      }
      if (req.method === 'DELETE' && req.url === '/api/delete') {
        if (failNext) {
          failNext = false;
          return json(res, { error: 'disk is read-only' }, 500);
        }
        log.push(`delete ${b.model}`);
        const i = models.findIndex(([n]) => n === b.model);
        if (i < 0) return json(res, { error: 'not found' }, 404);
        models.splice(i, 1);
        return json(res, {});
      }
      json(res, {});
    });
  });
  return { server, log, failOnce: () => { failNext = true; } };
}
const pc = makeOllama([['qwen3:8b', 5.2e9], ['qwen3:14b', 9.3e9], ['llama-custom:7b', 4.1e9]], ['llama-custom:7b']);
const alien = makeOllama([['gemma4:26b', 18e9]]);
await Promise.all([pc.server, alien.server].map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));
const pcBase = `http://127.0.0.1:${pc.server.address().port}`;
const alienBase = `http://127.0.0.1:${alien.server.address().port}`;

const app = await electron.launch({ args: ['.'], env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', OLLAMA_REGISTRY: 'http://127.0.0.1:9', HF_ENDPOINT: 'http://127.0.0.1:9' } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const questions = [];
let answer = true;
win.on('dialog', (d) => {
  questions.push(d.message());
  (answer ? d.accept() : d.dismiss()).catch(() => {});
});
const installed = () => win.evaluate(() => [...document.querySelectorAll('#m-installed [data-installed]')].map((r) => r.dataset.installed));
const clickRemove = (name) => win.evaluate((n) => document.querySelector(`#m-installed [data-installed="${CSS.escape(n)}"] button`).click(), name);
const waitGone = (name) => win.waitForFunction((n) => !document.querySelector(`#m-installed [data-installed="${CSS.escape(n)}"]`), name, { timeout: 10_000 });

let saved = null;
try {
  await win.waitForFunction(() => document.querySelector('#btn-settings')?.onclick && document.querySelector('#model-name')?.textContent, null, { timeout: 25_000 });
  saved = await win.evaluate(() => JSON.parse(JSON.stringify({ provider: state.settings.provider, baseUrl: state.settings.baseUrl, model: state.settings.model, ollamaNodes: state.settings.ollamaNodes || [] })));
  await win.evaluate(async ({ pcBase, alienBase }) => {
    state.settings = await api.setSettings({ provider: 'ollama', baseUrl: `${pcBase}/v1`, model: 'qwen3:8b', ollamaNodes: [{ id: 'this-pc', enabled: true }, { id: 'alien', name: 'Alien', baseUrl: alienBase, enabled: true }] });
  }, { pcBase, alienBase });

  // 1. the list
  await win.evaluate(() => openModels('standard'));
  await win.waitForFunction(() => document.querySelectorAll('#m-installed [data-installed]').length === 3, null, { timeout: 15_000 })
    .catch(async () => fail(`installed list: ${JSON.stringify(await installed())}`));
  const head = await win.evaluate(() => document.querySelector('#m-installed .section-title')?.textContent || '');
  if (!/Downloaded on this PC · 19 GB/.test(head)) fail(`list heading: ${head}`);
  if ((await installed())[0] !== 'qwen3:14b') fail('the list is not ordered by size');

  // 2. cancel
  answer = false;
  await clickRemove('llama-custom:7b');
  await new Promise((r) => setTimeout(r, 800));
  if (pc.log.some((l) => l.startsWith('delete'))) fail(`cancelling still removed: ${pc.log.join(' | ')}`);
  if (!/Remove llama-custom:7b from this PC\? This frees about 4\.1 GB/.test(questions.at(-1) || '')) fail(`question: ${questions.at(-1)}`);

  // 3. confirm (a model the catalog does not list), then a catalog row's button
  answer = true;
  await clickRemove('llama-custom:7b');
  await waitGone('llama-custom:7b').catch(() => fail('llama-custom:7b stayed in the list'));
  if (pc.log.join(' | ') !== 'unload llama-custom:7b 0 | delete llama-custom:7b') fail(`requests: ${pc.log.join(' | ')}`);
  await win.evaluate(() => [...document.querySelector('#m-list .m-row[data-model="qwen3:14b"]').querySelectorAll('button')].find((b) => /Remove/.test(b.title)).click());
  await waitGone('qwen3:14b').catch(() => fail('qwen3:14b (catalog row) was not removed'));
  const row14 = await win.evaluate(() => document.querySelector('#m-list .m-row[data-model="qwen3:14b"]')?.textContent || '');
  if (/Downloaded/.test(row14)) fail('the catalog row still says Downloaded');

  // 6. a failure is reported (before the last local model goes)
  pc.failOnce();
  await clickRemove('qwen3:8b');
  await win.waitForFunction(() => /Couldn't remove qwen3:8b: Ollama answered HTTP 500/.test(document.body.textContent), null, { timeout: 10_000 })
    .catch(() => fail('a failed removal was not reported'));
  if (!(await installed()).includes('qwen3:8b')) fail('a failed removal took the model off the list');

  // 4. the everyday model: the question says so
  await clickRemove('qwen3:8b');
  await waitGone('qwen3:8b').catch(() => fail('qwen3:8b was not removed'));
  // qwen3:14b and qwen3:8b were not loaded: removed without an unload request (which would load them)
  if (pc.log.some((l) => /^unload qwen3:/.test(l))) fail(`an idle model got an unload request: ${pc.log.join(' | ')}`);
  if (!/QWS uses it as the everyday model/.test(questions.at(-1) || '')) fail(`the question for the model in use: ${questions.at(-1)}`);

  // 5. a remote node: This PC's only node is disabled meanwhile (refreshNodeHealth then skips),
  // so the list must still update from a direct check of that node
  await win.evaluate(async () => { await refreshNodeHealth(true); state.settings = await api.setSettings({ ollamaNodes: state.settings.ollamaNodes.map((n) => (n.id === 'alien' ? { ...n, enabled: false } : n)) }); renderOtherNodes(); });
  await win.waitForFunction(() => !!document.querySelector('#m-nodes [data-node="alien"] [data-model="gemma4:26b"] button'), null, { timeout: 10_000 })
    .catch(async () => fail(`no remove button on the node's model: ${await win.evaluate(() => document.querySelector('#m-nodes')?.textContent)}`));
  if (!/gemma4:26b · 18 GB/.test(await win.evaluate(() => document.querySelector('#m-nodes')?.textContent || ''))) fail('the node model has no size');
  await win.evaluate(() => document.querySelector('#m-nodes [data-node="alien"] [data-model="gemma4:26b"] button').click());
  await win.waitForFunction(() => !document.querySelector('#m-nodes [data-model="gemma4:26b"]'), null, { timeout: 10_000 })
    .catch(() => fail('gemma4:26b stayed on the node list'));
  if (!alien.log.includes('delete gemma4:26b')) fail(`node requests: ${alien.log.join(' | ')}`);
  if (!/Remove gemma4:26b from Alien\?/.test(questions.at(-1) || '')) fail(`node question: ${questions.at(-1)}`);
  if (pc.log.some((l) => l.includes('gemma4'))) fail('the node removal went to this PC');
} catch (e) {
  fail(String(e).split('\n')[0]);
} finally {
  if (errors.length) fail(`renderer errors: ${errors.join(' || ').slice(0, 500)}`);
  if (saved) await win.evaluate(async (s) => { state.settings = await api.setSettings({ provider: s.provider || 'custom', baseUrl: s.baseUrl, model: s.model, ollamaNodes: s.ollamaNodes }); }, saved).catch(() => {});
  const watchdog = setTimeout(() => {
    console.error('app.close() hung; forcing exit with the recorded result');
    process.exit(process.exitCode || 0);
  }, 20_000);
  watchdog.unref();
  await app.close().catch(() => {});
  clearTimeout(watchdog);
  pc.server.close();
  alien.server.close();
}
if (process.exitCode) process.exit(process.exitCode);
console.log('rmmodel smoke ok: downloaded list with sizes, cancel keeps the model, confirm unloads then removes, catalog row button, in-use warning, node removal, failure reported');
