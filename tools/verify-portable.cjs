// Exercise modules as copied into the Windows release, without invoking Claude Code.
'use strict';
const path = require('node:path');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { app, safeStorage } = require('electron');
const root = path.resolve(__dirname, '../dist/Weave/resources/app');
const fromApp = createRequire(path.join(root, 'package.json'));
async function run() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  for (const module of ['node-pty', 'typescript', '@xterm/xterm', '@xterm/addon-fit', 'koffi']) {
    const target = fs.realpathSync(fromApp.resolve(module));
    assert(target.startsWith(fs.realpathSync(root) + path.sep), 'Missing in package: ' + module);
  }
  // The session desk reaches other terminals through this library. It has to load from the copy.
  assert.equal(typeof fromApp('koffi').load, 'function');
  console.log('PASS console library loaded from the package');
  const image = await fromApp('./src/core/installation.cjs').audit(path.resolve(root, '../..'));
  assert.equal(image.state, 'verified');
  console.log('PASS package inventory checked against ' + image.count + ' files');
  const { binaries } = fromApp('./src/core/policy.cjs');
  const { selfTest } = fromApp('./src/core/selftest.cjs');
  const report = await selfTest(binaries(), {}, safeStorage);
  console.log(report);
  assert.equal(report.split('\n').filter((s) => s.startsWith('PASS')).length, 3);
  assert(report.includes('암호화 복구본 다시 열기') && report.includes('원본 일치'));
}
app
  .whenReady()
  .then(run)
  .then(() => app.quit())
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
