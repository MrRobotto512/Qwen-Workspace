'use strict';
const test = require('node:test');
const assert = require('node:assert');
const G = require('../src/renderer/testguard.js');
const I = require('../src/renderer/impact.js');
const S = require('../src/renderer/subagents.js');

const JS = "test('adds', () => {\n  assert.equal(add(1, 2), 3);\n  assert.equal(add(0, 0), 0);\n});\ntest('subtracts', () => { assert.equal(sub(2, 1), 1); });\n";
const PY = 'def test_a():\n    assert f(1) == 2\n\ndef test_b():\n    assert f(2) == 3\n';

test('a test that was there before is weakened by skipping, emptying or deleting it', () => {
  const js = (after) => G.weakened('test/math.test.js', JS, after);
  assert.match(js(JS.replace("test('adds'", "test.skip('adds'")), /1 test was set to be skipped/);
  assert.match(js(JS.replace("test('adds'", "test.only('adds'")), /only one test/);
  assert.match(js(JS.replace('  assert.equal(add(0, 0), 0);\n', '')), /1 check was \(assertions\) removed/);
  assert.match(js(JS.split("test('subtracts'")[0]), /1 test was removed/);
  assert.match(js(null), /deleted/);
  assert.match(js(JS.replace('  assert.equal(add(0, 0), 0);', '  // assert.equal(add(0, 0), 0);')), /assertions/, 'commented out');
  assert.match(G.weakened('tests/test_f.py', PY, `import pytest\n@pytest.mark.skip\n${PY}`), /skipped/);
  assert.match(G.weakened('test_f.py', PY, PY.replace('    assert f(2) == 3', '    pass')), /assertions/);
});

test('better tests, new tests and ordinary code are no weakening', () => {
  assert.strictEqual(G.weakened('test/math.test.js', null, "test.skip('x', () => {})"), null, 'the task made it');
  assert.strictEqual(G.weakened('test/math.test.js', JS, `${JS}test('more', () => { assert.ok(1); });\n`), null);
  assert.strictEqual(G.weakened('test/math.test.js', JS, JS.replace('3)', '4)')), null, 'another expected value cannot be judged');
  assert.strictEqual(G.weakened('src/math.js', 'assert(1); assert(2);', ''), null);
  assert.strictEqual(G.weakened('test/math.test.js', JS, "test.each([[1, 2, 3], [0, 0, 0]])('adds', (a, b, c) => { assert.equal(add(a, b), c); });\n"), null, 'merged into a table');
  assert.strictEqual(G.weakened('tests/helpers.js', 'assert(1); module.exports = 1;', null), null, 'no tests in it');
  const moved = [{ path: 'login.test.js', before: JS, after: null }, { path: 'tests/unit/login.test.js', before: null, after: JS }];
  assert.deepStrictEqual(G.weakenedIn(moved), []);
  assert.strictEqual(G.weakenedIn([moved[0], { ...moved[1], after: "test('x', () => {});" }]).length, 1, 'moved without its checks');
  assert.strictEqual(G.weakened('test/data/readme.md', 'assert (x)', ''), null);
  assert.strictEqual(G.weakened('src/latest.js', JS, null), null);
});

test('rules turned off and files excluded are seen in checker settings', () => {
  const rc = '{ "rules": { "no-undef": "error", "eqeqeq": ["error", "always"] } }';
  assert.match(G.weakened('.eslintrc.json', rc, rc.replace('"error" ', '"error"').replace('"no-undef": "error"', '"no-undef": "off"')), /1 rule was turned off/);
  assert.match(G.weakened('tsconfig.json', '{"compilerOptions":{"strict":true}}', '{"compilerOptions":{"strict":false}}'), /loosened/);
  assert.match(G.weakened('src/a.ts', 'let a;', '// @ts-nocheck\nlet a;'), /whole file/);
  assert.strictEqual(G.weakened('.eslintrc.json', rc, rc.replace('"no-undef": "error"', '"no-undef": "error", "semi": "error"')), null);
  assert.strictEqual(G.weakened('.eslintrc.json', rc, rc.replace('"no-undef": "error"', '"no-undef": "error", "no-multiple-empty-lines": ["error", { "max": 1, "maxEOF": 0 }]')), null, 'an option, not a rule');
  assert.match(G.weakened('.eslintrc.json', rc, rc.replace('"no-undef": "error"', '"no-undef": 0')), /turned off/);
  assert.strictEqual(G.weakened('tsconfig.json', '{}', '{"exclude":["node_modules"]}'), null);
  assert.strictEqual(G.weakened('jest.config.js', 'module.exports = {};', 'module.exports = { "cover-age": 0 };'), null);
  assert.strictEqual(G.weakened('pyproject.toml', '[project]\nversion = "1"\n', '[project]\nversion = "2"\n'), null);
});

test('a user who asked for it is not argued with', () => {
  for (const t of ['remove the old login tests', 'Please disable the eslint rule for quotes', 'rewrite all tests to vitest', 'skip that flaky test', 'delete login.test.js', 'please delete tests/test_old.py', 'get rid of the old tests', 'rename road.test.js to street.test.js', 'Fix the bug and remove src/old and its tests', 'can you update the tests?']) assert.ok(G.userAsked([t]), t);
  for (const t of ['change the color and then run all the tests', 'make the tests pass', 'fix the failing test', 'remove the header. Then run the tests', "Fix add(). Don't change the tests.", 'do not skip any tests', 'Do not remove or skip tests', 'Never delete tests. fix the bug', 'the last change broke the tests', 'after the update the tests fail', 'update the code so tests pass', 'get it green without touching or removing tests', 'change the code, then run the tests', 'clean up and run the tests']) assert.ok(!G.userAsked([t]), t);
});

test('who uses a file', () => {
  const uses = (p, from, text) => new RegExp(I.importPattern(p), 'i').test(text) && /is used by/.test(I.usedBy(p, [{ path: from, line: 1, text }]));
  const yes = [['src/roads.js', 'src/a.js', "import { a } from './roads.js';"], ['src/roads.js', 'test/b.js', "const r = require('../src/roads');"], ['js/roads.js', 'index.html', '<script src="js/roads.js?v=2"></script>'], ['src/map/index.ts', 'src/a.ts', "import m from './map';"], ['src/work.js', 'src/a.js', "new Worker('./work.js')"],
    ['app/roads.py', 'main.py', 'from app.roads import make'], ['app/roads.py', 'main.py', 'import app.roads'], ['app/roads.py', 'main.py', 'from app import roads, cars'], ['app/roads.py', 'app/x.py', 'from .roads import make']];
  for (const [p, f, l] of yes) assert.ok(uses(p, f, l), l);
  const no = [['src/roads.js', 'src/a.js', "import x from './crossroads.js';"], ['src/game.js', 'index.html', '<link href="src/game.css">'], ['api/utils.js', 'web/a.js', "import u from '../web/utils';"], ['src/react.js', 'src/a.js', "import r from 'react';"], ['api/utils.py', 'm.py', 'from web.utils import x']];
  for (const [p, f, l] of no) assert.ok(!uses(p, f, l), `${p}: ${l}`);
  assert.strictEqual(I.importPattern('index.html'), null);
  const many = Array.from({ length: 7 }, (_, i) => ({ path: `f${i}.js`, line: 2, text: "import './roads.js'" }));
  assert.match(I.usedBy('roads.js', [...many, many[0]]), /^\n\[roads\.js is used by f0\.js:2, .*\(\+2 more\)/);
});

test('an edit that changes what others call lists the calls', () => {
  const before = 'function makeRoad(a, b) { return a; }\nconst lane = (x) => x;\nfunction gone() {}\nmakeRoad(1, 2);\nlane(3);\ngone();\n';
  const c = (after) => I.changedFunctions('city.html', before, after);
  const sig = (s) => c(before.replace('(a, b) {', `${s} {`)).map((f) => f.to);
  for (const ok of ['(a, b, c = 1)', '(a, _b)', '(a, b?: number)', '(a, b, ...rest)']) assert.deepStrictEqual(sig(ok), [], ok);
  for (const no of ['(a, b, c)', '(b, a)', '(a)', '({ a, b })', '(kind, a, b)']) assert.deepStrictEqual(sig(no), [`makeRoad${no}`], no);
  for (const kept of ["import { gone } from './x.js';", 'window.gone = function () {};', 'class A {\n  gone() {\n  }\n}', 'let gone = 1;', "const { gone } = require('./x');"]) assert.deepStrictEqual(c(before.replace('function gone() {}', kept)), [], kept);
  const after = before.replace('function gone() {}\n', '').replace('(a, b) {', '(b, a) {');
  const changed = c(after);
  const all = (more = []) => I.callersText('city.html', changed, [...I.ownCalls('city.html', after, changed.map((f) => f.name)), ...more]);
  const text = all([{ path: 'x.js', line: 7, text: 'makeRoad(5, 6)' }, { path: 'x.js', line: 8, text: '// makeRoad(old)' }, { path: 'y.js', line: 1, text: 'function makeRoad(z) {}' }, { path: 'y.js', line: 2, text: 'makeRoad(1)' }]);
  assert.match(text, /- makeRoad\(a, b\) is now makeRoad\(b, a\); called at city\.html:3, x\.js:7\n/);
  assert.match(text, /- gone is no longer defined here, but is used at city\.html:5\]/);
  assert.strictEqual(I.callersText('city.html', changed, []), '');
  // A game's start(): ids, event names and other objects' methods are not calls of it.
  const gone = [{ name: 'start', gone: true }];
  const uses = (t) => !!I.callersText('g.html', gone, [{ path: 'g.html', line: 1, text: t }]);
  for (const t of ['<button id="start">Go</button>', "$('start').onclick = startGame;", "if (e.type === 'start') x.start();", 'osc.start(0);', '// start()']) assert.ok(!uses(t), t);
  for (const t of ['start();', 'btn.onclick = start;', "on('go', start);", '<button onclick="start()">', 'g.start(1)', 'this.start()']) assert.ok(uses(t), t);
  const py = 'class A:\n    def move(self, x):\n        pass\n';
  const moved = I.changedFunctions('a.py', py, py.replace('(self, x)', '(self, x, y)'));
  assert.deepStrictEqual(moved.map((f) => f.to), ['move(x, y)']);
  assert.match(I.callersText('a.py', moved, [{ path: 'b.py', line: 4, text: 'car.move(3)' }, { path: 'b.py', line: 5, text: 'move(3)' }]), /called at b\.py:4\]/);
  assert.strictEqual(I.changedFunctions('a.py', py, py.replace('(self, x)', '(self, dx)')).length, 1, 'keyword arguments go by name');
  assert.deepStrictEqual(I.changedFunctions('a.js', 'function f12(){}\nfunction f12(a){}', ''), [], 'a name defined twice is not judged');
});

test('a large one-file game is looked through quickly', () => {
  const big = Array.from({ length: 9000 }, (_, i) => `function part${i}(a, b) { return part${i + 1}((a + 1), [b, (a)]) + "(((" + '{'; }`).join('\n') + `\n${'var q=(1,(2,(3));'.repeat(20000)}`;
  const t0 = Date.now();
  const changed = I.changedFunctions('big.html', big, big.replace('function part77(a, b)', 'function part77(a)'));
  assert.deepStrictEqual(changed.map((f) => f.name), ['part77']);
  I.callersText('big.html', changed, I.ownCalls('big.html', big, ['part77']));
  assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms for ${Math.round(big.length / 1024)} KB`);
});

test('the helper\'s changes are cut to the room there is, and every file is named', () => {
  const big = Array.from({ length: 400 }, (_, i) => `+line ${i}`).join('\n');
  const t = S.diffText([{ path: 'a.js', diff: '+one' }, { path: 'b.js', diff: big, broken: 'line 3: bad' }, { path: 'c.js', diff: '+x', broken: 'eof' }, { path: 'd.js', deleted: true }], 900);
  assert.ok(t.length < 1300);
  assert.match(t, /--- a\.js\n\+one\n--- b\.js — STILL BROKEN: line 3: bad\n/);
  assert.match(t, /rest of this change is not shown/);
  assert.match(t, /Not shown, read them: c\.js \(still broken\)/);
  assert.match(t, /--- d\.js \(deleted\)/);
  assert.match(S.diffText([{ path: 'a.js', diff: '(change too large for an inline preview — use Review)' }], 900), /largely rewritten: read_file it/);
  const r = S.formatResults([{ task: 't', status: 'done', summary: 'Did it all.', files: [], checkWork: true }]);
  assert.match(r, /It changed no file with the edit tools/);
  assert.ok(!/It changed no file/.test(S.formatResults([{ task: 't', status: 'done', summary: 'x', files: [] }])));
});
