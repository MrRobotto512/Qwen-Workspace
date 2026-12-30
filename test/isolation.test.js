'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('every app test starts the app through launch.mjs, so none can touch the user\'s settings', () => {
  const files = fs.readdirSync(__dirname).filter((f) => /^e2e-.*\.mjs$/.test(f));
  assert.ok(files.length > 50);
  for (const f of files) {
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    assert.ok(/import \{ electron \} from '\.\/launch\.mjs';/.test(s) && !/from 'playwright-core'/.test(s), f);
  }
});

test('the app takes the tests\' settings folder before it reads any settings', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const at = s.indexOf("app.setPath('userData'");
  assert.ok(at > 0 && at < s.indexOf('function loadSettings()') && at < s.indexOf('app.whenReady()'));
});
