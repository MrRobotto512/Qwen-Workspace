'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../src/cmdfiles.js');
const C = require('../src/renderer/cmdrepeat.js');
const L = require('../src/renderer/lessons.js');

const SKIP = new Set(['node_modules', '.git']);
const big = 'a line of text that is long enough\n'.repeat(200);

test('a file a command wiped is put back byte for byte; other changes stay', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-cf-'));
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
  put('page.html', `\uFEFF${big.replace(/\n/g, '\r\n')}é`);
  put('src/a.js', 'let a = 1;\n');
  put('small.txt', 'short\n');
  put('package-lock.json', big);
  put('gone.js', 'x');
  put('pic.png', Buffer.from([1, 0, 2]));
  put('node_modules/x/y.js', big);
  const was = fs.readFileSync(path.join(root, 'page.html'));
  const a = await F.snapshot(root, SKIP);
  assert.deepStrictEqual([...a.keys()].sort(), ['gone.js', 'package-lock.json', 'page.html', 'pic.png', 'small.txt', 'src/a.js']);
  put('page.html', 'function x(){}');
  put('src/a.js', 'let a = 2;\n');
  put('small.txt', '');
  put('package-lock.json', '{}');
  put('new.js', 'n\n');
  put('pic.png', Buffer.from([1, 0, 3, 4]));
  fs.rmSync(path.join(root, 'gone.js'));
  const b = await F.snapshot(root, SKIP, a);
  const r = await F.settle(root, a, b, 'node -e "..."');
  const by = Object.fromEntries(r.files.map((f) => [f.path, f]));
  assert.deepStrictEqual(Object.keys(by).sort(), ['gone.js', 'new.js', 'package-lock.json', 'page.html', 'small.txt', 'src/a.js']);
  assert.ok(by['page.html'].restored && by['page.html'].left === 1 && fs.readFileSync(path.join(root, 'page.html')).equals(was));
  assert.ok(!by['package-lock.json'].restored && !by['small.txt'].restored && by['gone.js'].after === null && by['new.js'].before === null);
  assert.strictEqual((await F.settle(root, b, await F.snapshot(root, SKIP, b), 'x')).files.length, 0, 'what was put back is the new baseline');
  assert.strictEqual(F.wiped('a.js', big, 'x', 'git checkout old'), false);
  assert.strictEqual(F.wiped('a.js', big, big.slice(0, big.length / 2), 'node x'), false);
  let t = 0;
  assert.strictEqual(await F.snapshot(root, SKIP, null, () => (t += 1000)), null, 'too slow to look through');
  fs.rmSync(root, { recursive: true });
});

test('the same command with the same outcome is refused the fourth time, unless a file changed', () => {
  const w = {};
  const cmd = 'node  -e "x"';
  for (const n of [1, 2, 3]) { assert.strictEqual(C.next(w, cmd), n); C.note(w, cmd, 'ok', true); } // it changes a little each time
  assert.strictEqual(C.next(w, 'node -e "x"'), C.REFUSE);
  C.note(w, 'npm test', 'fail', false);
  C.worked(w);
  assert.strictEqual(C.next(w, cmd), 1, 'an edit in between');
  for (let i = 0; i < 3; i++) C.note(w, 'npm test', `fail ${i}`, false);
  assert.strictEqual(C.next(w, 'npm test'), 2, 'another outcome each time');
  for (let i = 0; i < 5; i++) C.note(w, 'curl localhost:3000', 'no', false);
  assert.strictEqual(C.next(w, 'curl localhost:3000'), 1, 'waiting for something');
  C.note(w, 'npm test', 'fail 2', false);
  C.note(w, 'node fix.js', 'done', true);
  assert.strictEqual(C.next(w, 'npm test'), 1, 'another command changed a file');
});

test('a command that should have changed a file says when it did not', () => {
  const none = { files: [], more: 0 };
  assert.match(C.filesNote("node -e \"fs.writeFileSync('a.js', s)\"", none), /no project file was changed/);
  assert.strictEqual(C.filesNote('npm test', none), '');
  assert.strictEqual(C.filesNote('npm test', undefined), '');
  assert.match(C.filesNote('x', { files: [{ path: 'a', before: null, after: 'x\n' }, { path: 'b', before: 'x', after: null }], more: 9 }), /a \(new, 1 lines\), b \(deleted\) and 3 more/);
});

test('editing by script is not kept as a lesson', () => {
  const got = L.parseLessons('- This project\'s page is edited via `node -e` read/replace/write one-liners\n- Build with npm run build before testing\n- Run node -e "require(\'./x\')" to check the module loads');
  assert.deepStrictEqual(got.map((x) => x.slice(0, 7)), ['- Build', '- Run n']);
});

test('a flood of output reaches the terminal in small pieces, the newest part of it', () => {
  const { outflow, PER_SEND } = require('../src/outflow.js');
  const sent = [];
  let due = null;
  const o = outflow((t) => sent.push(t), { later: (f) => { due = f; } });
  o.add('a');
  o.add('b');
  due();
  assert.deepStrictEqual(sent, ['ab']);
  for (let i = 0; i < 2000; i++) o.add(`${'x'.repeat(99)}\n`);
  o.add('end');
  due();
  assert.ok(sent.length === 2 && sent[1].length < PER_SEND * 2 + 100 && /characters not shown/.test(sent[1]) && sent[1].endsWith('end'));
  o.flush();
  assert.strictEqual(sent.length, 2, 'nothing left');
});
