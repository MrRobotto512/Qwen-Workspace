'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../src/devicefiles.js');
const F = require('../src/renderer/peerfiles.js');

function project() {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-df-')), root = path.join(top, 'proj'), w = (p, t) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), t); };
  w('src/main.c', 'int main(void) { return 0; }\n'); w('src/deep/Main Menu.js', 'x'); w('README.md', 'key=sk-12345'); w('.env', 'TOKEN=abc'); w('.env.example', 'TOKEN='); w('.git/config', 'url=https://token@github.com/x'); w('node_modules/a/main.js', 'x'); w('logo.bin', Buffer.from([1, 0, 2])); w('p.png', 'PNG'); w('big.txt', 'x'.repeat(D.MAX_TEXT + 1));
  fs.writeFileSync(path.join(top, 'outside.txt'), 'secret of another project');
  return { top, root, w };
}
const files = (root, more = {}) => D.createFiles({ root: () => root, ignored: new Set(['node_modules']), safe: (t) => t.replaceAll('sk-12345', '«redacted»'), picture: () => Buffer.from('JPEG'), ...more });
const ask = async () => ({});

test('folders, files, pictures, and what is not shown', async () => {
  const { root, top } = project(), f = files(root), say = (m) => f.act(m, ask);
  const l = await say({ op: 'list', path: '' });
  assert.deepStrictEqual(l.entries.map((e) => e.name + (e.dir ? '/' : '')), ['src/', '.env', '.env.example', 'big.txt', 'logo.bin', 'p.png', 'README.md']);
  const r = await say({ op: 'read', path: 'src/main.c', in: l.in });
  assert.strictEqual(r.text, 'int main(void) { return 0; }\n');
  assert.ok((await say({ op: 'read', path: 'src/main.c', rev: r.rev })).same);
  const md = await say({ op: 'read', path: 'README.md' });
  assert.deepStrictEqual([md.text, md.hidden], ['key=«redacted»', true]);
  const pic = await say({ op: 'read', path: 'p.png' });
  assert.strictEqual(Buffer.from(pic.picture, 'base64').toString(), 'JPEG');
  assert.ok((await say({ op: 'read', path: 'p.png', rev: pic.rev })).same, 'a picture is sent again and again');
  for (const [p, why] of [['.env', /holds secrets/], ['logo.bin', /not a text/], ['big.txt', /too large/], ['gone.c', /not there/], ['src', /not a file/]]) assert.match((await say({ op: 'read', path: p })).error, why, p);
  assert.ok((await say({ op: 'read', path: '.env.example' })).text);
  fs.rmSync(top, { recursive: true, force: true });
});
test('never out of the project, whatever the path says', async () => {
  const { root, top } = project(), f = files(root), say = (m) => f.act(m, ask);
  fs.symlinkSync(path.join(top, 'outside.txt'), path.join(root, 'link.txt'));
  fs.symlinkSync(top, path.join(root, 'up'));
  fs.symlinkSync(path.join(root, '.env'), path.join(root, 'harmless.txt'));
  fs.symlinkSync(path.join(root, '.git'), path.join(root, 'g'));
  for (const p of ['../outside.txt', 'src/../../outside.txt', path.join(top, 'outside.txt'), 'link.txt', 'up/outside.txt', 'C:\\Windows\\win.ini', 'src/main.c\0.txt', '.git/config', 'g/config', '.GIT/config', 'harmless.txt']) {
    const r = await say({ op: 'read', path: p });
    assert.ok(r.error && r.text === undefined, p);
  }
  for (const p of ['..', 'up', '.git', '/']) assert.ok((await say({ op: 'list', path: p })).error, p);
  const names = (await say({ op: 'list', path: '' })).entries.map((e) => e.name);
  assert.ok(!names.includes('up') && !names.includes('link.txt'));
  assert.ok(!(await say({ op: 'find', q: 'outside' })).files.length);
  fs.rmSync(top, { recursive: true, force: true });
});
test('other names of a secret file', async () => {
  const { root, top, w } = project(), f = files(root, { platform: 'win32' });
  w('.env::$DATA', 'TOKEN=abc'); // as if Windows gave the file itself
  for (const p of ['.env::$DATA', '.git::$INDEX_ALLOCATION/config', 'src/main.c:x']) assert.ok((await f.act({ op: 'read', path: p }, ask)).error, p);
  for (const n of ['.env', '.envrc', '.env.local', 'credentials.toml', '.htpasswd', 'secrets.json', 'server.KEY', 'id_ed25519']) assert.ok(D.isSecret(n), n);
  for (const n of ['.env.example', 'environment.js', 'secretary.md', 'keyboard.c', 'monkey.ts']) assert.ok(!D.isSecret(n), n);
  fs.rmSync(top, { recursive: true, force: true });
});
test('a strange long text does not hold up the cleaning', () => {
  const R = require('../src/redact.js'), t0 = Date.now();
  R.redactText('a.'.repeat(300_000), R.createVault(), []);
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
  assert.ok(!R.redactText(`${'x'.repeat(40)}postgres://me:hunter2secret@db.example/x`, R.createVault(), []).text.includes('hunter2secret'));
  assert.ok(!R.redactText('postgres://me:hunter2secret@db.example/x', R.createVault(), []).text.includes('hunter2secret'));
});
test('found by name, the best first', async () => {
  const { root, top } = project(), f = files(root);
  const q = async (x) => (await f.act({ op: 'find', q: x }, ask)).files;
  assert.deepStrictEqual(await q('main'), ['src/main.c', 'src/deep/Main Menu.js']);
  assert.deepStrictEqual(await q('deep/ menu'), ['src/deep/Main Menu.js']);
  assert.deepStrictEqual(await q(' '), []);
  fs.rmSync(top, { recursive: true, force: true });
});
test('another project is open by now: nothing of it, and nothing of the old one', async () => {
  const a = project(), b = project();
  let root = a.root;
  const f = D.createFiles({ root: () => root });
  const l = await f.act({ op: 'list', path: '' }, ask);
  root = b.root;
  const r = await f.act({ op: 'read', path: 'src/main.c', in: l.in }, ask);
  assert.deepStrictEqual([r.moved, r.text, r.in], [true, undefined, D.idOf(b.root)]);
  const during = await f.act({ op: 'changes' }, async () => { root = a.root; return { files: [{ path: 'x' }] }; });
  assert.ok(during.moved && !during.files);
  root = '';
  assert.match((await f.act({ op: 'list' }, ask)).error, /No project/);
  for (const x of [a, b]) fs.rmSync(x.top, { recursive: true, force: true });
});
test('changes: without secrets, and none of a file that is one', async () => {
  const { root, top } = project(), f = files(root), diff = async () => ({ before: 'sk-12345', after: null });
  assert.deepStrictEqual((({ before, after }) => [before, after])(await f.act({ op: 'diff', path: 'a.c' }, diff)), ['«redacted»', null]);
  assert.match((await f.act({ op: 'diff', path: 'x/.env.local' }, diff)).error, /secrets/);
  assert.match((await f.act({ op: 'diff', path: 'a.c' }, async () => ({ before: '', after: 'x'.repeat(D.MAX_TEXT + 1) }))).error, /too large/);
  assert.ok((await f.act({ op: 'diff', path: 'a.c', rev: '7' }, async (_o, _p, rev) => ({ same: rev === '7' }))).same);
  fs.rmSync(top, { recursive: true, force: true });
});
test('closing a tab shows the one beside it', () => {
  const t = ['a', 'b', 'c'].map((key) => ({ key }));
  assert.strictEqual(F.afterClose(t, 'b', 'b').at, 'c');
  assert.strictEqual(F.afterClose(t, 'c', 'c').at, 'b');
  assert.strictEqual(F.afterClose(t, 'a', 'c').at, 'a');
  assert.strictEqual(F.afterClose([{ key: 'a' }], 'a', 'a').at, '');
  assert.deepStrictEqual(['x/Makefile', 'a.PY', 'b.weird'].map(F.langOf2), ['plaintext', 'python', 'plaintext']);
});
