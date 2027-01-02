'use strict';
const test = require('node:test');
const assert = require('node:assert');
const W = require('../src/renderer/webmiss.js');
const H = require('../src/renderer/hiddenfail.js');

test('a page that is not there stays away, however it is spelled', () => {
  const w = {}, folder = 'https://github.com/devkitPro/pacman-packages/tree/master/switch/libnx';
  W.note(w, folder, 'HTTP 404 from github.com');
  for (const u of [folder, `${folder}/`, `${folder}.git`, `${folder}#x`]) assert.match(W.refusal(w, u), /does not exist \(404\)[^]*open https:\/\/github\.com\/devkitPro\/pacman-packages and follow/i, u);
  assert.strictEqual(W.refusal(w, 'https://github.com/devkitPro/pacman-packages/tree/master/switch/SDL2'), '');
  W.note(w, 'https://github.com/a/b/blob/main/x.h', 'HTTP 404 from raw.githubusercontent.com');
  assert.ok(W.refusal(w, 'https://raw.githubusercontent.com/a/b/main/x.h'), 'the raw address of the same file');
});
test('another query may be another page, once', () => {
  const w = {};
  W.note(w, 'https://x.example/nvhost.h?c=1', 'HTTP 404 from x.example');
  assert.strictEqual(W.refusal(w, 'https://x.example/nvhost.h?c=2'), '');
  W.note(w, 'https://x.example/nvhost.h?c=2', 'HTTP 404 from x.example');
  assert.ok(W.refusal(w, 'https://x.example/nvhost.h?c=3'));
});
test('pages with an id: some are missing, the others are still asked for', () => {
  const w = {};
  for (const n of [1, 2, 3, 4]) W.note(w, `https://x.example/item?id=${n}`, 'HTTP 404 from x.example');
  assert.strictEqual(W.refusal(w, 'https://x.example/item?id=9'), '');
  assert.ok(W.refusal(w, 'https://x.example/item?id=3'));
});
test('guessing is named after three in a row, and a page that is there ends it', () => {
  const w = {}, miss = (n) => W.note(w, `https://x.example/${n}`, 'HTTP 404 from x.example');
  miss(1); miss(2);
  assert.strictEqual(W.hint(w, 'https://x.example/2'), '');
  miss(3);
  assert.match(W.hint(w, 'https://x.example/3'), /3 addresses in a row do not exist: you are guessing/);
  W.note(w, 'https://x.example/4', null);
  assert.strictEqual(W.hint(w, 'https://x.example/4'), '');
  W.note(w, 'https://x.example/5', 'The operation timed out');
  assert.strictEqual(W.refusal(w, 'https://x.example/5'), '', 'a server that did not answer may answer later');
  W.note(w, 'nonsense', 'HTTP 404');
  assert.strictEqual(W.refusal(w, 'nonsense'), '');
});

test('a build that failed behind a pipe', () => {
  const make = 'docker run --rm -v "%cd%\\flex":/work devkitpro/devkita64 make 2>&1 | tail -30';
  const ld = '/opt/ld: libSDL2.a(SDL_switchswkb.o): undefined reference to `swkbdInlineUpdate\'\ncollect2: error: ld returned 1 exit status\nmake: *** [Makefile:25: flex.elf] Error 1\n';
  assert.match(H.failure(make, 0, ld), /collect2/);
  assert.match(H.note(make, H.failure(make, 0, ld)), /FAILED, although the exit code is 0[^]*tail/);
  assert.strictEqual(H.failure(make, 2, ld), '', 'that one is known');
  assert.strictEqual(H.failure('make', 0, ld), '', 'its own exit code counts');
  assert.strictEqual(H.failure(make, 0, 'linking ... flex.elf\nbuilt ... flex.nro\n'), '');
  assert.strictEqual(H.failure('type notes.txt | findstr error', 0, 'a.c:1:2: error: x'), '', 'a search in a file');
  for (const [c, o] of [['npm run build 2>&1 | tail -5', 'npm ERR! code 1'], ['tsc | head', "src/a.ts(3,5): error TS2322: no"], ['python x.py | tail', 'Traceback (most recent call last):\n  File "x"\nValueError: no'], ['gcc a.c 2>&1 | head', 'a.c:3:1: error: expected ;'], ['bash -lc "make 2>&1 | head -40"', 'make[1]: *** [all] Error 2']]) assert.ok(H.failure(c, 0, o), c);
  for (const c of ['type make.log | findstr error', 'cat cargo-build.log | tail', 'grep -rn "error:" node | head', 'docker ps | findstr make', 'docker logs node | tail']) assert.strictEqual(H.failure(c, 0, 'a.c:1:2: error: x\nmake: *** [all] Error 2'), '', c);
  assert.strictEqual(H.failure('python a.py | tail', 0, 'Traceback (most recent call last):\n  File "a"\nValueError: x\nhandled, going on\ndone'), '', 'an error that was handled');
  assert.strictEqual(H.failure('make | tail', 0, 'warning: 0 errors\nerror handling done'), '');
  assert.match(H.linkHint(ld), /swkbdInlineUpdate[^]*ORDER[^]*-lnx[^]*pkg-config --static/);
  assert.strictEqual(H.linkHint('fine'), '');
});
