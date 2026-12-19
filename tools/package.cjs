// Assemble the unmodified Electron distribution, with the app in resources/app.
'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const base = path.resolve(__dirname, '..'),
  dist = path.join(base, 'dist', 'Weave');
const runtime = path.join(base, 'node_modules/electron/dist');
function x64(p) {
  const fd = fs.openSync(p, 'r'),
    b = Buffer.alloc(4096);
  fs.readSync(fd, b, 0, b.length, 0);
  fs.closeSync(fd);
  const offset = b.readUInt32LE(60);
  assert.equal(b.toString('ascii', 0, 2), 'MZ');
  assert.equal(b.readUInt32LE(offset), 0x4550);
  assert.equal(b.readUInt16LE(offset + 4), 0x8664, 'Expected Windows x64 binary');
}
x64(path.join(runtime, 'electron.exe'));
const pkg = require('../package.json');
assert.equal(
  fs.readFileSync(path.join(runtime, 'version'), 'utf8').trim().replace(/^v/, ''),
  pkg.devDependencies.electron
);
fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(runtime, dist, { recursive: true });
fs.renameSync(path.join(dist, 'electron.exe'), path.join(dist, 'Weave.exe'));
fs.rmSync(path.join(dist, 'resources/default_app.asar'), { force: true });
const root = path.join(dist, 'resources/app');
function copy(f, filter) {
  fs.cpSync(path.join(base, f), path.join(root, f), { recursive: true, filter });
}
copy('src');
copy('package.json');
for (const name of ['@xterm/xterm', '@xterm/addon-fit', 'node-pty']) {
  const dir = 'node_modules/' + name + '/';
  copy(dir + 'package.json');
  copy(dir + 'LICENSE');
  copy(dir + 'lib', (f) => !f.endsWith('.map') && !f.endsWith('.test.js'));
}
copy('node_modules/@xterm/xterm/css');
for (const file of ['LICENSE.txt', 'ThirdPartyNoticeText.txt', 'package.json', 'lib/typescript.js'])
  copy('node_modules/typescript/' + file);
for (const item of ['conpty', 'conpty_console_list']) {
  const file = 'node_modules/node-pty/prebuilds/win32-x64/' + item + '.node';
  copy(file);
  x64(path.join(root, file));
}
for (const f of [
  'src/main.cjs',
  'src/preload.cjs',
  'src/core/hook.cjs',
  'src/ui/index.html',
  'node_modules/node-pty/lib/worker/conoutSocketWorker.js',
])
  assert(fs.existsSync(path.join(root, f)));
fs.copyFileSync(path.join(base, 'docs/WINDOWS.md'), path.join(dist, 'START-HERE.md'));
fs.copyFileSync(path.join(base, 'THIRD-PARTY.md'), path.join(dist, 'THIRD-PARTY.md'));
console.log('Prepared ' + dist + ' (unsigned x64 preview)');
