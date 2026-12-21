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
// A crashed session leaves its run folder in the profile. The next start removes it.
const orphan = path.join(dir, 'run-Ab12Cd');
fs.mkdirSync(path.join(orphan, 'inbox'), { recursive: true });
fs.writeFileSync(path.join(orphan, 'inbox', 'observation.ready'), '');
fs.mkdirSync(path.join(dir, 'run-keep'));
// The sweep runs in the background and can retry a busy folder. Judge it when it
// settles, and hold the quit until then.
const Inbox = require('../src/core/hook-inbox.cjs');
const sweep = Inbox.sweep;
let swept = null,
  sweepDone = false;
Inbox.sweep = (base) => {
  swept = sweep(base).finally(() => (sweepDone = true));
  return swept;
};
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
app.on('will-quit', (event) => {
  if (!swept) return fail('Startup did not sweep the profile');
  if (!sweepDone) {
    event.preventDefault();
    swept.finally(() => app.quit());
    return;
  }
  if (fs.existsSync(orphan) || !fs.existsSync(path.join(dir, 'run-keep')))
    return fail('Startup did not remove only the orphaned run folder');
  console.log('PASS startup removes a run folder left by a crashed session');
});
app.once('quit', () => {
  clearTimeout(timeout);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
});
require('../src/main.cjs');
