// A second launch only hands focus to the running instance. It must not open a
// window or start the profile and project setup that the first instance owns.
// tools/startup-test.cjs runs this file and judges its exit code and errors:
// Electron can run callbacks after the process exit event.
'use strict';
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 두 번째 '));
app.setPath('userData', dir);
app.requestSingleInstanceLock = () => false;
// The running instance owns this profile's run folders. A second launch must not
// start a sweep: its removal runs in the background and can outlast the quit.
require('../src/core/hook-inbox.cjs').sweep = () => {
  fail('The second instance swept the profile of the running instance');
  return Promise.resolve(0);
};
function fail(reason) {
  console.error(reason);
  app.exit(1);
}
const timeout = setTimeout(() => fail('The second instance did not quit'), 15000);
app.on('browser-window-created', () => fail('The second instance opened a window'));
app.on('web-contents-created', () => fail('The second instance created a page'));
process.on('exit', () => {
  clearTimeout(timeout);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
});
require('../src/main.cjs');
