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
// Only what loads at run time. The installer refuses a package with an empty folder in it.
for (const file of ['LICENSE.txt', 'package.json', 'index.cjs', 'src/koffi/index.cjs', 'src/koffi/src/static.cjs']) copy('node_modules/koffi/' + file);
copy('node_modules/@koromix/koffi-win32-x64');
x64(path.join(root, 'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node'));
for (const file of ['LICENSE.txt', 'ThirdPartyNoticeText.txt', 'package.json', 'lib/typescript.js'])
  copy('node_modules/typescript/' + file);
for (const item of ['conpty', 'conpty_console_list']) {
  const file = 'node_modules/node-pty/prebuilds/win32-x64/' + item + '.node';
  copy(file);
  x64(path.join(root, file));
}
for (const f of [
  'src/app.cjs',
  'src/main.cjs',
  'src/preload.cjs',
  'src/desk/main.cjs',
  'src/desk/preload.cjs',
  'src/desk/ui/index.html',
  'src/sessions/worker.cjs',
  'src/desk/console.cjs',
  'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node',
  'src/core/hook.cjs',
  'src/ui/index.html',
  'node_modules/node-pty/lib/worker/conoutSocketWorker.js',
])
  assert(fs.existsSync(path.join(root, f)));
const { packagedGuides, media, integrations } = require('./package-guides.cjs');
const docs = packagedGuides((file) => fs.readFileSync(path.join(base, file), 'utf8'));
for (const [name, content] of Object.entries(docs)) {
  fs.mkdirSync(path.join(dist, path.dirname(name)), { recursive: true });
  fs.writeFileSync(path.join(dist, name), content);
}
for (const file of integrations) {
  fs.mkdirSync(path.join(dist, path.dirname(file)), { recursive: true });
  fs.copyFileSync(path.join(base, file), path.join(dist, file));
}
for (const file of media) {
  fs.mkdirSync(path.join(dist, path.dirname(file)), { recursive: true });
  fs.copyFileSync(path.join(base, 'docs', file), path.join(dist, file));
}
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
const guides = Object.keys(docs);
const { count } = require('./check-links.cjs').checkLinks(names, guides, (page) =>
  fs.readFileSync(path.join(dist, page), 'utf8')
);
console.log('PASS ' + count + ' local links across ' + guides.length + ' packaged guides');
// Compare the contents of independently packaged folders even when
// ZIP timestamps and compression differ.
console.log('SHA-256 Weave-Package.json ' + image.id);
console.log('Prepared ' + dist + ' (unsigned Windows x64, ' + image.files.length + ' verified files)');
