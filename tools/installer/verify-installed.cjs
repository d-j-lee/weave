// Run from the Windows package smoke test. Both paths are inside its disposable
// profile. This test never edits the runner's Start Menu or programs folder.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const [mode, dir] = process.argv.slice(2);
const root = fs.realpathSync.native(dir);
const portable = path.join(root, 'unpacked', 'Weave');
const setup = require(path.join(portable, 'Weave-Setup.cjs'));
const host = {
  ...setup.windows(),
  local: path.join(root, 'Local'),
  roaming: path.join(root, 'Roaming'),
};
for (const p of [host.local, host.roaming]) fs.mkdirSync(p, { recursive: true });
const own = setup.locations(host);
const protectedFile = path.join(host.roaming, 'Weave', 'keep.txt');
const run = (action, source = portable) => setup.change(host, source, action);
async function exercise() {
  await setup.locked(host, () => {
    if (mode === 'prepare') {
      fs.mkdirSync(path.dirname(protectedFile));
      fs.writeFileSync(protectedFile, '보존');
      const old = path.join(root, 'old');
      fs.cpSync(portable, old, { recursive: true });
      const meta = path.join(old, 'resources/app/package.json');
      const version = JSON.parse(fs.readFileSync(meta)).version;
      const earlier = '0.0.0-fixture';
      fs.writeFileSync(
        meta,
        JSON.stringify({ ...JSON.parse(fs.readFileSync(meta)), version: earlier })
      );
      fs.unlinkSync(path.join(old, 'Weave-Package.json'));
      setup.build(old);
      assert.equal(run('install', old).active, earlier);
      const installed = run('install');
      assert.equal(installed.active, version);
      assert.equal(installed.previous, earlier);
      assert.equal(run('rollback').active, earlier);
      assert.equal(run('install').active, version);
      const active = run('verify');
      assert.equal(active.active, version);
      assert.equal(active.previous, earlier);
      assert.equal(active.exe, installed.exe);
      assert(fs.existsSync(own.link));
      // Avoid relying on the runner's console code page for non-Latin paths.
      process.stdout.write(Buffer.from(active.exe, 'utf8').toString('base64'));
    } else if (mode === 'busy') {
      assert.throws(() => run('uninstall'), /실행 중인 Weave/);
      assert(fs.existsSync(own.link));
    } else if (mode === 'remove') {
      assert.equal(run('uninstall').active, null);
      assert(!fs.existsSync(own.link));
      assert(!fs.existsSync(own.root));
    } else throw Error('Invalid installer test mode');
    assert.equal(fs.readFileSync(protectedFile, 'utf8'), '보존');
  });
}
exercise().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
