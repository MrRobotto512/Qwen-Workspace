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
  assert.match(G.weakened('tests/test_f.py', PY, `import pytest\n@pytest.mark.skip\n${PY}`), /skipped/);
  assert.match(G.weakened('test_f.py', PY, PY.replace('    assert f(2) == 3', '    pass')), /assertions/);
});

test('better tests, new tests and ordinary code are no weakening', () => {
  assert.strictEqual(G.weakened('test/math.test.js', null, "test.skip('x', () => {})"), null, 'the task made it');
  assert.strictEqual(G.weakened('test/math.test.js', JS, `${JS}test('more', () => { assert.ok(1); });\n`), null);
  assert.strictEqual(G.weakened('test/math.test.js', JS, JS.replace('3)', '4)')), null, 'another expected value cannot be judged');
  assert.strictEqual(G.weakened('src/math.js', 'assert(1); assert(2);', ''), null);
  assert.strictEqual(G.weakened('test/data/readme.md', 'assert (x)', ''), null);
  assert.strictEqual(G.weakened('src/latest.js', JS, null), null);
});

test('rules turned off and files excluded are seen in checker settings', () => {
  const rc = '{ "rules": { "no-undef": "error", "eqeqeq": ["error", "always"] } }';
  assert.match(G.weakened('.eslintrc.json', rc, rc.replace('"error" ', '"error"').replace('"no-undef": "error"', '"no-undef": "off"')), /1 rule was turned off/);
  assert.match(G.weakened('tsconfig.json', '{"compilerOptions":{"strict":true}}', '{"compilerOptions":{"strict":false}}'), /loosened/);
  assert.match(G.weakened('src/a.ts', 'let a;', '// @ts-nocheck\nlet a;'), /whole file/);
  assert.strictEqual(G.weakened('.eslintrc.json', rc, rc.replace('"no-undef": "error"', '"no-undef": "error", "semi": "error"')), null);
  assert.strictEqual(G.weakened('pyproject.toml', '[project]\nversion = "1"\n', '[project]\nversion = "2"\n'), null);
});

test('a user who asked for it is not argued with', () => {
  for (const t of ['remove the old login tests', 'Please disable the eslint rule for quotes', 'rewrite all tests to vitest', 'skip that flaky test']) assert.ok(G.userAsked([t]), t);
  for (const t of ['change the color and then run all the tests', 'make the tests pass', 'fix the failing test', 'remove the header. Then run the tests']) assert.ok(!G.userAsked([t]), t);
});

test('who uses a file', () => {
  const re = (p) => new RegExp(I.importPattern(p), 'i');
  for (const l of ["import { a } from './roads.js';", "const r = require('../src/roads');", '<script src="js/roads.js"></script>', "import('./roads.js?v=2')"]) assert.ok(re('src/roads.js').test(l), l);
  for (const l of ["import x from './crossroads.js';", 'const roads = 1;']) assert.ok(!re('src/roads.js').test(l), l);
  for (const l of ['from app.roads import make', 'import app.roads', 'from app import roads, cars']) assert.ok(re('app/roads.py').test(l), l);
  assert.ok(re('src/map/index.js').test("import m from './map';"));
  const hits = [{ path: 'src/roads.js', line: 1 }, { path: 'a.js', line: 3 }, { path: 'a.js', line: 9 }, { path: 'notes.md', line: 1 }];
  assert.match(I.usedBy('src/roads.js', hits), /^\n\[src\/roads\.js is used by a\.js:3\. /);
  assert.strictEqual(I.usedBy('src/roads.js', hits.slice(0, 1)), '');
});

test('an edit that changes what others call lists the calls', () => {
  const before = 'function makeRoad(a, b) { return a; }\nconst lane = (x) => x;\nfunction gone() {}\nmakeRoad(1, 2);\nlane(3);\ngone();\n';
  const c = (after) => I.changedFunctions('city.html', before, after);
  assert.deepStrictEqual(c(before.replace('return a', 'return b')), []);
  assert.deepStrictEqual(c(before.replace('(a, b) {', '(a, b, c = 1) {')), [], 'an optional one at the end fits every call');
  assert.deepStrictEqual(c(before.replace('(a, b) {', '(a, b, c) {')).map((f) => f.to), ['makeRoad(a, b, c)']);
  assert.deepStrictEqual(c(before.replace('(a, b) {', '({ a, b }) {')).map((f) => f.name), ['makeRoad']);
  const after = before.replace('function gone() {}\n', '').replace('(a, b) {', '(b, a) {');
  const changed = c(after);
  const text = I.callersText(changed, [...I.ownCalls('city.html', after, changed.map((f) => f.name)), { path: 'x.js', line: 7, text: 'makeRoad(5, 6)' }, { path: 'x.js', line: 8, text: '// makeRoad(old)' }]);
  assert.match(text, /- makeRoad\(a, b\) is now makeRoad\(b, a\); called at city\.html:3, x\.js:7\n/);
  assert.match(text, /- gone is no longer defined here, but is used at city\.html:5\]/);
  assert.strictEqual(I.callersText(changed, []), '');
  const py = 'class A:\n    def move(self, x):\n        pass\n';
  assert.deepStrictEqual(I.changedFunctions('a.py', py, py.replace('(self, x)', '(self, x, y)')).map((f) => f.to), ['move(x, y)']);
  assert.deepStrictEqual(I.changedFunctions('a.js', 'function f12(){}\nfunction f12(a){}', ''), [], 'a name defined twice is not judged');
});

test('the helper\'s changes are cut to the room there is, and every file is named', () => {
  const big = Array.from({ length: 400 }, (_, i) => `+line ${i}`).join('\n');
  const t = S.diffText([{ path: 'a.js', diff: '+one' }, { path: 'b.js', diff: big, broken: 'line 3: bad' }, { path: 'c.js', diff: '+x', broken: 'eof' }, { path: 'd.js', deleted: true }], 900);
  assert.ok(t.length < 1300);
  assert.match(t, /--- a\.js\n\+one\n--- b\.js — STILL BROKEN: line 3: bad\n/);
  assert.match(t, /rest of this change is not shown/);
  assert.match(t, /Not shown, read them: c\.js \(still broken\)/);
  assert.match(t, /--- d\.js \(deleted\)/);
  const r = S.formatResults([{ task: 't', status: 'done', summary: 'Did it all.', files: [], checkWork: true }]);
  assert.match(r, /It changed no file, whatever the summary above says/);
  assert.ok(!/It changed no file/.test(S.formatResults([{ task: 't', status: 'done', summary: 'x', files: [] }])));
});
