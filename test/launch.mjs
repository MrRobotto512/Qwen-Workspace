// Every app test starts the app through this file. It gives the app a settings folder of its own,
// deleted afterwards: tests write fake servers and models and switch approvals off, and run
// on the developer's PC they used to leave that in the real settings (a field report: QWS lost
// Ollama, with "fake-model:latest" at a dead port and Full auto left on).
import { _electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// One folder per test run, so a test that starts the app twice still finds what it saved.
let dir = null;
function userData() {
  if (!dir) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-userdata-'));
    process.on('exit', () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch { /* a file still in use on Windows: the temp folder is cleaned up by the system */ }
    });
  }
  return dir;
}

export const electron = {
  // `as`: a second QWS beside the first, with settings of its own.
  launch: ({ as, ...opts } = {}) => { const at = as ? path.join(userData(), as) : userData(); fs.mkdirSync(at, { recursive: true }); return _electron.launch({ ...opts, env: { ...(opts.env || process.env), QWS_USER_DATA: at } }); }
};
