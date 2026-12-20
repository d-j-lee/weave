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
fs.mkdirSync(path.join(dist, 'media'), { recursive: true });
fs.copyFileSync(path.join(base, 'docs/media/recovery.png'), path.join(dist, 'media/recovery.png'));
fs.copyFileSync(path.join(base, 'THIRD-PARTY.md'), path.join(dist, 'THIRD-PARTY.md'));
fs.copyFileSync(path.join(base, 'docs/INSTALL.ko.md'), path.join(dist, 'INSTALL.ko.md'));
// Keep the offline operator checklist navigable inside the distribution.
const history = '(https://github.com/d-j-lee/weave/blob/main/docs/STATUS.md)';
fs.writeFileSync(
  path.join(dist, 'SECURITY.md'),
  fs
    .readFileSync(path.join(base, 'SECURITY.md'), 'utf8')
    .replace('(docs/WINDOWS.md)', '(START-HERE.md)')
    .replace('(docs/STATUS.md)', history)
);
fs.writeFileSync(
  path.join(dist, 'ACCEPTANCE.ko.md'),
  fs
    .readFileSync(path.join(base, 'docs/ACCEPTANCE.ko.md'), 'utf8')
    .replace('(../SECURITY.md)', '(SECURITY.md)')
    .replace('(STATUS.md)', history)
);
for (const file of ['Weave-Setup.cjs', 'Weave-Setup.cmd', 'Weave-Shortcut.ps1']) {
  const value = fs.readFileSync(path.join(__dirname, 'installer', file), 'utf8');
  fs.writeFileSync(
    path.join(dist, file),
    file.endsWith('.cmd') ? value.replace(/\r?\n/g, '\r\n') : value
  );
}
const setup = require('./installer/Weave-Setup.cjs');
const digest = setup.build(dist);
const image = setup.verify(dist, digest);
assert.equal(image.version, pkg.version);
const names = new Set(image.files.map((file) => file.name));
const guides = ['START-HERE.md', 'INSTALL.ko.md', 'ACCEPTANCE.ko.md', 'SECURITY.md', 'THIRD-PARTY.md'];
const { count } = require('./check-links.cjs').checkLinks(names, guides, (page) =>
  fs.readFileSync(path.join(dist, page), 'utf8')
);
console.log('PASS ' + count + ' local links across ' + guides.length + ' packaged guides');
console.log('Prepared ' + dist + ' (unsigned Windows x64, ' + image.files.length + ' verified files)');
