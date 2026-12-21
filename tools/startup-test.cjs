// A user can close the window before loadURL resolves, even before the first paint.
'use strict';
const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
// A second launch quits without a window before this launch starts.
const second = spawnSync(process.execPath, [path.join(__dirname, 'second-instance-test.cjs')], {
  encoding: 'utf8',
  timeout: 30000,
});
if (second.status !== 0 || /The second instance/.test(second.stderr)) {
  console.error('Second instance', second.status, second.error || '', second.stderr);
  process.exit(1);
}
console.log('PASS a second instance quits without opening a window');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 시작 '));
app.setPath('userData', dir);
if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
let closing = false;
function fail(reason) {
  console.error(reason);
  app.exit(1);
}
const timeout = setTimeout(() => fail('Window did not close during startup'), 20000);
dialog.showErrorBox = (title, message) => fail(`Unexpected startup dialog: ${title} / ${message}`);
app.once('browser-window-created', (_, win) => {
  win.webContents.once('did-start-loading', () => {
    setImmediate(() => {
      if (win.isDestroyed() || !win.webContents.isLoading()) return fail('Missed startup');
      closing = true;
      win.close();
    });
  });
});
app.once('window-all-closed', () => {
  if (!closing) return fail('Window closed before the test requested it');
  console.log('PASS close during first navigation without a startup dialog');
});
app.once('quit', () => {
  clearTimeout(timeout);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
});
require('../src/main.cjs');
