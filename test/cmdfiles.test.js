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

const project = (files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-cf-'));
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
  for (const [f, t] of Object.entries(files)) put(f, t);
  return { root, put, read: (f) => fs.readFileSync(path.join(root, f)) };
};
const INLINE = "node -e \"fs.writeFileSync('page.html', seg)\"";
// Take a look, change files, take another, settle.
async function after(files, command, change, opts) {
  const p = project(files);
  const a = await F.snapshot(p.root, SKIP);
  change(p);
  const b = await F.snapshot(p.root, SKIP, a.files);
  const r = await F.settle(p.root, a, b, command, opts);
  const out = { ...p, a, b, r, by: Object.fromEntries(r.files.map((f) => [f.path, f])) };
  setTimeout(() => fs.rmSync(p.root, { recursive: true, force: true }), 500).unref();
  return out;
}

test('a file a command wiped is put back byte for byte; other changes stay', async () => {
  const page = `\uFEFF${big.replace(/\n/g, '\r\n')}é`;
  const t = await after({ 'page.html': page, 'src/a.js': 'let a = 1;\n', 'small.txt': 'short\n', 'package-lock.json': big, 'gone.js': 'x', 'pic.png': Buffer.from([1, 0, 2]), 'node_modules/x/y.js': big }, INLINE, (p) => {
    p.put('page.html', 'function x(){}');
    p.put('src/a.js', 'let a = 2;\n');
    p.put('small.txt', '');
    p.put('package-lock.json', '{}');
    p.put('new.js', 'n\n');
    p.put('pic.png', Buffer.from([1, 0, 3, 4]));
    fs.rmSync(path.join(p.root, 'gone.js'));
  });
  assert.deepStrictEqual(Object.keys(t.by).sort(), ['gone.js', 'new.js', 'package-lock.json', 'page.html', 'small.txt', 'src/a.js']);
  assert.ok(t.by['page.html'].restored && t.by['page.html'].left === 1 && t.read('page.html').equals(Buffer.from(page)));
  assert.ok(!t.by['package-lock.json'].restored && !t.by['small.txt'].restored && t.by['gone.js'].after === null && t.by['new.js'].before === null && t.r.touched === 1);
  const again = await F.snapshot(t.root, SKIP, t.b.files);
  assert.strictEqual((await F.settle(t.root, t.b, again, INLINE)).files.length, 0, 'what was put back is the new baseline');
});

test('what PowerShell leaves as UTF-16 is seen too, and git beside an edit does not switch the guard off', async () => {
  const u16 = (x) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(x, 'utf16le')]);
  const ps = await after({ 'big.js': big }, 'powershell -Command "(Get-Content big.js)[10..20] | Out-File big.js"', (p) => p.put('big.js', u16('a line\r\n')));
  assert.ok(ps.by['big.js'].restored && ps.read('big.js').equals(Buffer.from(big)));
  const git = await after({ 'page.html': big }, `${INLINE} && git add -A && git commit -m x`, (p) => p.put('page.html', 'x'));
  assert.ok(git.by['page.html'].restored);
  for (const c of ['git checkout old -- page.html', 'npm run build', 'node tools/generate.js', 'npx prettier --write .']) {
    const t = await after({ 'page.html': big }, c, (p) => p.put('page.html', 'x'));
    assert.ok(!t.by['page.html'].restored && t.by['page.html'].before === big && t.by['page.html'].left === undefined, c);
  }
});

test('a script Qwen wrote in this task is one-off; splitting a file is no loss', async () => {
  const cut = (p) => p.put('page.html', 'x');
  const fix = "const s=fs.readFileSync('page.html','utf8');fs.writeFileSync('page.html',s.slice(1,2))";
  assert.ok((await after({ 'page.html': big, 'fix.js': fix }, 'node fix.js', cut, { own: ['fix.js'] })).by['page.html'].restored);
  assert.ok((await after({ 'page.html': big, 'tools/fix.js': fix }, 'cd . && node "tools\\fix.js"', cut, { own: ['tools/fix.js'] })).by['page.html'].restored);
  assert.ok(!(await after({ 'page.html': big }, 'node prefix.js', cut, { own: ['fix.js'] })).by['page.html'].restored);
  assert.ok((await after({ 'page.html': big, 'tools/fix.js': fix }, 'cd tools && node fix.js', cut, { own: ['tools/fix.js'] })).by['page.html'].restored);
  assert.ok(F.oneOff('.\\fix.bat', ['fix.bat']) && !F.oneOff('npm run build', ['build.js']));
  const gen = await after({ 'page.html': big, 'gen.js': "fs.writeFileSync('page.html', make())" }, 'node gen.js', cut, { own: ['gen.js'] });
  assert.ok(!gen.by['page.html'].restored && gen.by['page.html'].left === 1, 'a generator: shown with a warning');
  assert.ok(!(await after({ 'data.json': big, 'app.js': fix.replace(/page\.html/g, 'data.json') }, 'node app.js', (p) => p.put('data.json', '[]'), { own: ['app.js'] })).by['data.json'].restored);
  const talks = await after({ 'src/app.js': big, 'fix.js': "const s=fs.readFileSync('src/app.js','utf8');fs.writeFileSync('./src/app.js', '');console.log('app.js updated')" }, 'node fix.js', (p) => p.put('src/app.js', ''), { own: ['fix.js'] });
  assert.ok(talks.by['src/app.js'].restored, 'its bare name in a message is the same file');
  const build = await after({ 'public/index.html': big, 'build.js': "const s=fs.readFileSync('src/index.html','utf8');fs.writeFileSync('public/index.html', min(s))" }, 'node build.js', (p) => p.put('public/index.html', 'x'), { own: ['build.js'] });
  assert.ok(!build.by['public/index.html'].restored, 'from one folder into another');
  for (const c of ["git checkout v1 -- page.html && node -e \"fs.writeFileSync('v.txt', '1')\"", 'powershell -Command "git show HEAD~1:page.html | Set-Content page.html"']) assert.ok(!(await after({ 'page.html': big }, c, cut)).by['page.html'].restored, c);
  for (const c of [`copy page.html page.html.bak && ${INLINE}`, `git stash && ${INLINE}`, 'py -3 -c "open(\\"page.html\\",\\"w\\").write(s)"', 'powershell -Command "(gc page.html)[1..20] | sc page.html"', 'node --input-type=module -e "writeFileSync(\'page.html\', s)"']) {
    const t = await after({ 'page.html': big }, c, (p) => { p.put('page.html', 'x'); if (/copy/.test(c)) p.put('page.html.bak', big); });
    assert.ok(t.by['page.html'].restored && t.r.oneOff, c);
  }
  const many = Array.from({ length: 300 }, (_, i) => `const value${i} = ${i};`).join('\n');
  const split = await after({ 'big.js': many }, INLINE, (p) => { p.put('big.js', "export * from './a.js';\n"); p.put('a.js', many); });
  assert.ok(!split.by['big.js'].restored && split.by['a.js'].before === null);
});

test('what others saved meanwhile is left alone, and other encodings are not offered for revert', async () => {
  const cut = (p) => p.put('page.html', 'x');
  assert.strictEqual((await after({ 'page.html': big }, INLINE, cut, { mine: (f) => f === 'page.html' })).r.files.length, 0);
  assert.ok(!(await after({ 'page.html': big }, INLINE, cut, { restore: false })).by['page.html'].restored);
  const ansi = Buffer.concat([Buffer.from('caf'), Buffer.from([0xe9]), Buffer.from('\n')]);
  const t = await after({ 'a.ini': ansi, 'b.ini': 'x\n' }, 'x', (p) => { p.put('a.ini', Buffer.concat([ansi, ansi])); p.put('b.ini', 'y\n'); });
  assert.deepStrictEqual([t.by['a.ini'].plain, t.by['b.ini'].plain], [false, true]);
});

test('a look that runs out of time is kept, and says nothing about files it did not see', async () => {
  const p = project(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}.js`, `${i}\n`])));
  let t = 0;
  const part = await F.snapshot(p.root, SKIP, null, () => (t += 500));
  assert.ok(!part.complete && part.files.size > 0 && part.files.size < 60);
  const r = await F.settle(p.root, part, await F.snapshot(p.root, SKIP, part.files), INLINE);
  assert.deepStrictEqual(r.files, []);
  fs.rmSync(p.root, { recursive: true });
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
  C.note(w, 'gh run view 12', 'x', false);
  C.note(w, 'npm test', 'fail 2', false);
  C.note(w, 'timeout /t 60', '', false);
  assert.strictEqual(C.next(w, 'npm test'), 1, 'time has passed');
  C.note(w, 'npm test', 'fail 2', false);
  C.note(w, 'node fix.js', 'done', true);
  assert.strictEqual(C.next(w, 'npm test'), 1, 'another command changed a file');
});

test('an outcome is the same only if nothing but times and addresses differs', () => {
  const o = C.outcome;
  assert.strictEqual(o(0, 'done in 1.2s at 12:01:02, port http://localhost:3000'), o(0, 'done in 3 s at 12:05:44,  port http://localhost:4123'));
  assert.notStrictEqual(o(0, 'Imported 1-500, 1500 left'), o(0, 'Imported 501-1000, 1000 left'));
  assert.notStrictEqual(o(1, 'x'), o(0, 'x'));
  assert.strictEqual(o(0, '(node:12) Warning: x'), o(0, '(node:3456) Warning: x'));
});

test('a command that should have changed a file says when it did not', () => {
  const none = { files: [], more: 0 };
  assert.match(C.filesNote("node -e \"fs.writeFileSync('a.js', s)\"", none), /no project file was changed/);
  assert.strictEqual(C.filesNote('npm test', none), '');
  for (const c of ['node -e "console.log(a.filter(x=>x.price).length)"', "python -c \"sys.stdout.write('hi')\"", "node -e \"fs.writeFileSync('dist/a.js', s)\""]) assert.strictEqual(C.filesNote(c, none), '', c);
  assert.strictEqual(C.filesNote("node -e \"fs.writeFileSync('a.js', s)\"", { files: [], more: 0, touched: 1 }), '');
  assert.strictEqual(C.filesNote("node -e \"fs.writeFileSync('a.js', s)\"", { files: [], more: 0, complete: false }), '');
  assert.strictEqual(C.filesNote('npm test', undefined), '');
  assert.match(C.filesNote('x', { files: [{ path: 'a', before: null, after: 'x\n' }, { path: 'b', before: 'x', after: null }], more: 9 }), /a \(new, 1 lines\), b \(deleted\) and 3 more/);
});

test('editing by script is not kept as a lesson', () => {
  const got = L.parseLessons('- This project\'s page is edited via `node -e` read/replace/write one-liners\n- Build with npm run build before testing\n- Run node -e "require(\'./x\')" to check the module loads');
  assert.deepStrictEqual(got.map((x) => x.slice(0, 7)), ['- Build', '- Run n']);
  assert.strictEqual(L.parseLessons('- Never edit files with node -e scripts; use edit_file\n- After changing the schema, run python -c "import app" to check it loads').length, 2);
  assert.strictEqual(L.parseLessons('- Use `sed -i` to replace text in index.html\n- Use node -e to edit files').length, 0);
  assert.strictEqual(L.parseLessons('- Replace `&&` with `;` in PowerShell commands; 5.1 does not support it\n- Change directories with cd /d; PowerShell needs Set-Location').length, 2);
  assert.strictEqual(L.parseLessons('- The page is edited via node -e one-liners', 9, { all: true }).length, 1, 'what the user keeps already');
});

test('output is shown in full up to a limit; of a flood, the newest part', () => {
  const { outflow, PER_SEND, FREE } = require('../src/outflow.js');
  const sent = [];
  let due = null;
  const o = outflow((t) => sent.push(t), { later: (f) => { due = f; } });
  o.add('a');
  o.add('b'.repeat(40_000));
  due();
  assert.strictEqual(sent[0].length, 40_001);
  for (let i = 0; i < 20_000; i++) o.add(`${'x'.repeat(99)}\n`);
  due();
  for (let i = 0; i < 2000; i++) o.add(`${'y'.repeat(99)}\n`);
  o.add('end');
  due();
  assert.ok(sent[1].length < FREE * 2 + 100 && /characters not shown/.test(sent[1]));
  assert.ok(sent[2].length < PER_SEND * 2 + 100 && sent[2].endsWith('end'));
  o.flush();
  assert.strictEqual(sent.length, 3, 'nothing left');
});

test('no single piece of a flood is larger than what is shown', () => {
  const { outflow, FREE, PER_SEND } = require('../src/outflow.js');
  const sent = [];
  let run;
  const o = outflow((t) => sent.push(t), { later: (f) => { run = f; } });
  o.add('x'.repeat(FREE + 190_000)); // one burst, less than twice the limit
  run();
  assert.ok(sent[0].length <= FREE + 60 && /190,000 characters not shown/.test(sent[0]), String(sent[0].length));
  o.add('y'.repeat(PER_SEND * 1.5));
  run();
  assert.ok(sent[1].length <= PER_SEND + 60);
  o.add('end');
  run();
  assert.strictEqual(sent[2], 'end');
});
