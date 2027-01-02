'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const A = require('../src/switchapp.js');

const nro = Buffer.concat([Buffer.alloc(16), Buffer.from('NRO0'), crypto.randomBytes(700_000)]);
const github = (over = {}, file = nro) => {
  const calls = [];
  return { calls, fetcher: async (url) => {
    calls.push(url);
    if (/releases\/tags\/v0\.83\.0$/.test(url)) return new Response(JSON.stringify({ assets: [{ name: 'latest.yml' }, { name: A.NAME, size: nro.length, digest: `sha256:${crypto.createHash('sha256').update(nro).digest('hex')}`, browser_download_url: 'https://x/nro', ...over }] }));
    if (url === 'https://x/nro') return new Response(file);
    return new Response('', { status: 404 });
  } };
};
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qw-nro-'));

test('the app of this very release, checked, kept and handed out in pieces', async () => {
  const d = dir();
  fs.writeFileSync(path.join(d, '0.82.0.nro'), 'old');
  const g = github();
  const s = A.createStore({ dir: d, version: '0.83.0', fetcher: g.fetcher });
  assert.strictEqual(s.chunk(0), null, 'nothing before it is offered');
  const o = await s.offer();
  assert.deepStrictEqual([o.version, o.size], ['0.83.0', nro.length]);
  const parts = [];
  for (let at = 0; at < o.size; at += parts.at(-1).length) parts.push(s.chunk(at));
  assert.ok(Buffer.concat(parts).equals(nro) && parts.length === 2);
  for (const bad of [-1, o.size, 1.5, '0', NaN]) assert.strictEqual(s.chunk(bad), null);
  assert.deepStrictEqual(fs.readdirSync(d).sort(), ['0.83.0.nro', '0.83.0.nro.sha256']);
  const again = A.createStore({ dir: d, version: '0.83.0', fetcher: async () => { throw new Error('offline'); } });
  assert.strictEqual((await again.offer()).sha256, o.sha256, 'from the folder');
});

test('what does not fit is not handed out', async () => {
  const offer = (g, version = '0.83.0') => A.createStore({ dir: dir(), version, fetcher: g.fetcher }).offer();
  assert.match((await offer(github(), '0.84.0')).error, /no release of version 0\.84\.0/);
  assert.match((await offer(github({ digest: null }))).error, /no app for the Switch/);
  assert.match((await offer(github({}, Buffer.concat([nro.subarray(0, -1), Buffer.from([nro.at(-1) ^ 1])])))).error, /checksum/);
  assert.match((await offer({ fetcher: async () => { throw new Error('offline'); } })).error, /download failed/);
});

test('a download that fails while nobody asks is still told', async () => {
  let fail;
  const s = A.createStore({ dir: dir(), version: '0.83.0', fetcher: () => new Promise((_r, no) => { fail = no; }) });
  assert.deepStrictEqual(await s.offer(), { wait: true });
  fail(new Error('cable out'));
  await new Promise((r) => setTimeout(r, 20));
  assert.match((await s.offer()).error, /cable out/);
});
