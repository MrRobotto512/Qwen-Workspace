'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/cmdrun.js');

test('what only follows something, and what ends', () => {
  for (const c of ['docker logs -f x', 'adb logcat', 'ping -t 1.1.1.1', 'tail -f a.log', 'npx tsc --watch', 'powershell -c "Get-Content a.log -Wait"', 'journalctl --follow']) assert.ok(C.followsOnly(c), c);
  for (const c of ['docker pull x', 'adb logcat -d', 'tail -30 a', 'make -f Makefile', 'helm upgrade a b --wait', 'docker compose up -d --wait', 'ng test --watch=false', 'Start-Process big.exe -Wait', 'ping -n 3 x']) assert.ok(!C.followsOnly(c), c);
});
test('the note says how to stop it', () => {
  assert.match(C.jobNote(3, true, 77, 'win32'), /as job 3[^]*taskkill \/PID 77 \/T \/F/);
  assert.match(C.jobNote(3, false, 77, 'linux'), /kill -- -77/);
});
