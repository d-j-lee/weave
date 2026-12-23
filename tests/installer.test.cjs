'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  build,
  verify,
  compare,
  locations,
  change,
  required,
  runtimeIssue,
  shortcutArgs,
} = require('../tools/installer/Weave-Setup.cjs');
function fixture(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 설치 ')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 4 }));
  const host = {
    local: path.join(base, 'local'),
    roaming: path.join(base, 'profile'),
    idle() {},
    read: (link) => JSON.parse(fs.readFileSync(link, 'utf8')),
    create(link, target, description) {
      fs.writeFileSync(
        link,
        JSON.stringify({ target, cwd: path.dirname(target), args: '', description }),
        { flag: 'wx' }
      );
    },
  };
  fs.mkdirSync(host.local);
  fs.mkdirSync(host.roaming);
  const profile = path.join(host.roaming, 'Weave');
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(profile, 'user.txt'), '작업 유지');
  function pack(version = '1.0.0-rc.1', suffix = '', main = 'src/main.cjs') {
    const dir = fs.mkdtempSync(path.join(base, 'release '));
    for (const name of required) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, name + suffix);
    }
    fs.writeFileSync(
      path.join(dir, 'resources/app/package.json'),
      JSON.stringify({ name: 'weave-cc-win', main, version })
    );
    build(dir);
    return dir;
  }
  const apply = (source, action = 'install') => change(host, source, action);
  return { base, host, profile, pack, apply, ...locations(host) };
}
test('setup accepts Node.js 24 and every later release, the same rule as saved evidence', () => {
  const win = { platform: 'win32', arch: 'x64' };
  const { nodeRelease } = require('../src/core/oversight.js');
  // The current LTS that nodejs.org offers by default must install without a detour.
  for (const node of ['24.0.0', '24.22.3', '26.15.1', '27.0.0', '30.1.2']) {
    assert.equal(runtimeIssue({ ...win, node }), null, node);
    assert.equal(nodeRelease(node), true, node);
  }
  for (const node of ['22.12.0', '23.11.1', 'v26.15.1', '26.15', '', undefined]) {
    assert.equal(runtimeIssue({ ...win, node }) === null, false, String(node));
    assert.equal(nodeRelease(node), false, String(node));
  }
  const older = runtimeIssue({ ...win, node: '22.12.0' });
  assert.match(
    older,
    /^Node\.js 24 이상이 필요합니다\. 현재 Node\.js 22\.12\.0입니다\. nodejs\.org의 최신 LTS/
  );
  assert.match(
    runtimeIssue({ platform: 'win32', arch: 'arm64', node: '24.1.0' }),
    /Windows x64.*win32 arm64/
  );
});
test('shortcut script runs under a process-only Bypass policy before -File', () => {
  // Windows 11 defaults to Restricted. Without the flag, -File is refused there.
  const args = shortcutArgs('C:\\Weave\\Weave-Shortcut.ps1', 'create', 'link.lnk', 'target', 'id');
  const file = args.indexOf('-File');
  assert.equal(args[args.indexOf('-ExecutionPolicy') + 1], 'Bypass');
  assert(args.indexOf('-ExecutionPolicy') >= 0 && args.indexOf('-ExecutionPolicy') < file);
  assert.deepEqual(args.slice(file), [
    '-File',
    'C:\\Weave\\Weave-Shortcut.ps1',
    'create',
    'link.lnk',
    'target',
    'id',
  ]);
});
test('setup sorts release candidates numerically and refuses ambiguous version data', () => {
  const ordered = [
    '0.24.1',
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-rc.2',
    '1.0.0-rc.10',
    '1.0.0',
    '1.0.1',
  ];
  for (const [i, a] of ordered.entries())
    for (const [j, b] of ordered.entries()) assert.equal(compare(a, b), Math.sign(i - j));
  for (const bad of ['1.2', '1.0.0-01', '1.0.0/..', '01.0.0', '1.0.0-', '1.0.0-a..b'])
    assert.throws(() => compare('1.0.0', bad));
});
test('bundle manifest is deterministic, includes notices, and detects edited, missing and extra files', (t) => {
  const { pack } = fixture(t);
  const first = pack(),
    second = pack(),
    third = pack();
  assert.equal(verify(first).id, verify(second).id);
  fs.appendFileSync(path.join(first, 'Weave.exe'), 'edited');
  assert.throws(() => verify(first), /변경/);
  fs.rmSync(path.join(second, 'LICENSES.chromium.html'));
  assert.throws(() => verify(second), /필수 파일/);
  fs.writeFileSync(path.join(third, 'rogue.dll'), 'new');
  assert.throws(() => verify(third), /변경/);
});
test('manifest never chooses paths for copy or erasure, and a linked asset is refused', (t) => {
  const { pack, profile, apply } = fixture(t);
  const source = pack();
  const data = path.join(profile, 'user.txt');
  fs.writeFileSync(
    path.join(source, 'Weave-Package.json'),
    JSON.stringify({ files: [{ name: data }] })
  );
  assert.throws(() => apply(source));
  const paths = pack();
  fs.linkSync(data, path.join(paths, 'outside-link'));
  assert.throws(() => apply(paths), /연결/);
  assert.equal(fs.readFileSync(data, 'utf8'), '작업 유지');
});
test('per-user upgrade, idempotent install, explicit rollback, removal preserve unrelated profile data', (t) => {
  const { pack, apply, link, root, profile } = fixture(t);
  const first = pack(),
    later = pack('1.0.0-rc.2'),
    stable = pack('1.0.0');
  assert.equal(apply(first, 'verify').active, null);
  assert.equal(fs.existsSync(root), false);
  const installed = apply(first);
  assert.deepEqual(apply(first), installed);
  assert.throws(() => apply(first, 'rollback'), /직전/);
  assert.throws(() => apply(pack('1.0.0-rc.1', 'different')), /덮어/);
  assert.equal(apply(later).previous, installed.active);
  assert.throws(() => apply(first), /덮어/);
  assert.equal(apply(stable).previous, '1.0.0-rc.2');
  assert(!fs.existsSync(installed.exe));
  assert.equal(apply(stable, 'rollback').active, '1.0.0-rc.2');
  assert.equal(apply(stable, 'verify').previous, '1.0.0');
  assert.equal(apply(stable).active, '1.0.0');
  assert.equal(apply(stable, 'uninstall').active, null);
  assert(!fs.existsSync(link));
  assert(!fs.existsSync(root));
  assert.equal(fs.readFileSync(path.join(profile, 'user.txt'), 'utf8'), '작업 유지');
});
test('a build that opens through src/app.cjs installs over an earlier one and can return to it', (t) => {
  const { pack, apply } = fixture(t);
  const earlier = pack('1.0.0-rc.4');
  const desk = pack('1.0.0-rc.5', '', 'src/app.cjs');
  apply(earlier);
  assert.deepEqual([apply(desk).active, apply(desk).previous], ['1.0.0-rc.5', '1.0.0-rc.4']);
  assert.equal(apply(desk, 'rollback').active, '1.0.0-rc.4');
  assert.throws(() => pack('1.0.0-rc.6', '', 'src/other.cjs'), /Weave Windows 패키지/);
});

test('active app and failed or competing shortcut replacement leave the old link active', (t) => {
  const { pack, apply, link, host } = fixture(t);
  const a = pack(),
    b = pack('1.1.0');
  apply(a);
  const before = fs.readFileSync(link);
  const { create, idle } = host;
  host.idle = () => {
    throw Error('busy');
  };
  assert.throws(() => apply(a, 'uninstall'), /busy/);
  assert.throws(() => apply(b), /busy/);
  host.idle = idle;
  host.create = () => {
    throw Error('blocked');
  };
  assert.throws(() => apply(b), /blocked/);
  assert.deepEqual(fs.readFileSync(link), before);
  host.create = (...args) => {
    create(...args);
    fs.appendFileSync(link, ' ');
  };
  assert.throws(() => apply(b), /변경됐/);
  assert.deepEqual(fs.readFileSync(link), Buffer.concat([before, Buffer.from(' ')]));
  host.create = create;
  assert.equal(apply(b).active, '1.1.0');
});
test('foreign shortcut, altered managed link or new untracked file cannot authorize deletion', (t) => {
  const { pack, apply, host, link, root } = fixture(t);
  const a = pack();
  const current = apply(a);
  const old = host.read(link);
  fs.writeFileSync(link, JSON.stringify({ ...old, target: path.join('outside', 'Weave.exe') }));
  assert.throws(() => apply(a, 'uninstall'), /바로 가기/);
  fs.writeFileSync(link, JSON.stringify({ ...old, args: '--unexpected' }));
  assert.throws(() => apply(a, 'uninstall'), /바로 가기/);
  fs.writeFileSync(link, JSON.stringify(old));
  const extra = path.join(path.dirname(current.exe), 'notes.txt');
  fs.writeFileSync(extra, 'owner');
  assert.throws(() => apply(a, 'uninstall'), /변경/);
  assert(fs.existsSync(current.exe));
  assert(fs.existsSync(extra));
  assert(fs.existsSync(root));
});
test('a corrupt active build permits deliberate recovery to the last verified version, never a corrupt fallback', (t) => {
  const { pack, apply } = fixture(t);
  const a = pack(),
    b = pack('1.0.0');
  const first = apply(a),
    second = apply(b);
  fs.appendFileSync(first.exe, 'corrupt');
  assert.throws(() => apply(b, 'rollback'));
  fs.writeFileSync(first.exe, fs.readFileSync(path.join(a, 'Weave.exe')));
  fs.appendFileSync(second.exe, 'corrupt');
  const recovered = apply(b, 'rollback');
  assert.equal(recovered.exe, first.exe);
  assert.equal(recovered.previous, null);
  assert.match(recovered.warning, /보존/);
  assert(fs.existsSync(second.exe));
  assert.equal(apply(a, 'verify').active, first.active);
});
test('setup protects unmanaged folders and rejects junctions in the install tree', (t) => {
  const { pack, host, profile, apply } = fixture(t);
  const source = pack();
  const programs = path.join(host.local, 'Programs');
  fs.symlinkSync(profile, programs, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => apply(source), /연결된/);
  assert.deepEqual(fs.readdirSync(profile), ['user.txt']);
});

test('a missing Start Menu link cannot downgrade an installation and can be rebuilt from the matching archive', (t) => {
  const { pack, apply, link } = fixture(t);
  const current = pack('1.1.1');
  const installed = apply(current);
  fs.unlinkSync(link);
  assert.throws(() => apply(pack('1.0.0')), /기존 프로그램/);
  assert.deepEqual(apply(current), installed);
});
test('staged changes during shortcut creation cannot become the active release', (t) => {
  const { pack, apply, host, link } = fixture(t);
  const first = apply(pack());
  const before = fs.readFileSync(link);
  const { create } = host;
  host.create = (link, target, description) => {
    create(link, target, description);
    fs.appendFileSync(target, 'altered');
  };
  assert.throws(() => apply(pack('1.3.0')), /변경/);
  assert.deepEqual(fs.readFileSync(link), before);
  assert(fs.existsSync(first.exe));
});
test('menu consent cannot cross a concurrent install or a different package', (t) => {
  const { pack, host, apply } = fixture(t);
  const a = pack(),
    b = pack('1.1.0');
  const selected = { source: verify(a).id, installed: undefined };
  assert.throws(() => change(host, b, 'install', selected), /메뉴를 연 뒤/);
  apply(a);
  assert.throws(() => change(host, a, 'uninstall', selected), /메뉴를 연 뒤/);
  assert.equal(apply(a, 'verify').active, '1.0.0-rc.1');
});
test('failed upgrade leaves no orphan that blocks uninstall and a different fresh install', (t) => {
  const { pack, apply, host, root } = fixture(t);
  const a = pack(),
    b = pack('1.1.0'),
    c = pack('1.2.0');
  const initial = apply(a);
  const { create } = host;
  host.create = () => {
    throw Error('blocked');
  };
  assert.throws(() => apply(b), /blocked/);
  host.create = create;
  assert.deepEqual(fs.readdirSync(root), [path.basename(path.dirname(initial.exe))]);
  apply(a, 'uninstall');
  assert(!fs.existsSync(root));
  assert.equal(apply(c).active, '1.2.0');
});
test('failed activation preserves existing installations, modified files and a competing shortcut owner', (t) => {
  const { pack, apply, host, root, link } = fixture(t);
  const a = pack(),
    b = pack('1.1.0'),
    c = pack('1.2.0');
  apply(a);
  const B = path.join(root, verify(b).id);
  fs.cpSync(b, B, { recursive: true });
  const { create } = host;
  host.create = () => {
    throw Error('blocked');
  };
  assert.throws(() => apply(b), /blocked/);
  assert.equal(verify(B).version, '1.1.0');
  host.create = (tmp, target, description) => {
    create(tmp, target, description);
    fs.renameSync(tmp, link);
    throw Error('competing');
  };
  assert.throws(() => apply(c), /competing/);
  host.create = create;
  assert.equal(apply(a, 'verify').active, '1.2.0');
  const d = pack('1.3.0');
  const D = path.join(root, verify(d).id);
  host.create = (_, target) => {
    fs.appendFileSync(target, 'edited');
    throw Error('changed');
  };
  assert.throws(() => apply(d), /changed/);
  assert.match(fs.readFileSync(path.join(D, 'Weave.exe'), 'utf8'), /edited$/);
});
