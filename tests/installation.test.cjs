'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { audit } = require('../src/core/installation.cjs');
const pkg = require('../package.json');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 변조 점검 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = [
    'Weave.exe',
    'resources/app/package.json',
    'resources/app/src/main.cjs',
    'resources/app/src/preload.cjs',
    'resources/app/src/ui/index.html',
  ].map((name) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const contents = Buffer.from(name.repeat(40961));
    fs.writeFileSync(file, contents);
    return {
      name,
      bytes: contents.length,
      sha256: createHash('sha256').update(contents).digest('hex'),
    };
  });
  const save = (fields = {}) =>
    fs.writeFileSync(
      path.join(root, 'Weave-Package.json'),
      JSON.stringify({ schema: 1, name: pkg.name, version: pkg.version, files, ...fields })
    );
  save();
  return { root, save, files };
}
test('diagnostic distinguishes sources, a full inventory and unexpected package files', async (t) => {
  const { root } = fixture(t);
  assert.deepEqual(await audit(null), { state: 'source' });
  assert.deepEqual(await audit(root), { state: 'verified', count: 5, version: pkg.version });
  fs.writeFileSync(path.join(root, 'extra.js'), '');
  assert.deepEqual(await audit(root), { state: 'mismatch' });
  fs.unlinkSync(path.join(root, 'extra.js'));
  fs.writeFileSync(
    path.join(root, 'Weave.exe'),
    Buffer.alloc(fs.statSync(path.join(root, 'Weave.exe')).size, 7)
  );
  assert.deepEqual(await audit(root), { state: 'mismatch' });
});
test('inventory cannot choose out-of-tree paths, duplicates, another version or hard links', async (t) => {
  const { root, save, files } = fixture(t);
  for (const fields of [
    { version: '0.0.0' },
    { files: [...files, files[0]] },
    { files: [...files, { ...files[0], name: '../private' }] },
  ]) {
    save(fields);
    assert.deepEqual(await audit(root), { state: 'mismatch' });
  }
  save();
  const file = path.join(root, 'Weave.exe');
  fs.linkSync(file, path.join(root, 'alias'));
  assert.deepEqual(await audit(root), { state: 'mismatch' });
  fs.unlinkSync(file);
  assert.deepEqual(await audit(root), { state: 'mismatch' });
});
