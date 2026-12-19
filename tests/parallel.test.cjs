'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { binaries } = require('../src/core/policy.cjs');
const { prepare, create, inspect, compare } = require('../src/core/parallel.cjs');
const exe = binaries().git;
const run = (cwd, ...args) =>
  execFileSync(exe, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
const write = (root, name, value = 'change\n') => fs.writeFileSync(path.join(root, name), value);
const read = (root, name) => fs.readFileSync(path.join(root, name), 'utf8');
const service = '비공개 파일.txt';
function setup(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 병렬 ')));
  t.after(() => fs.rmSync(base, { force: true, recursive: true, maxRetries: 3 }));
  const root = path.join(base, '원본 프로젝트');
  fs.mkdirSync(root);
  run(root, 'init', '--template=', '-b', 'main');
  run(root, 'config', 'user.name', 'Parallel test');
  run(root, 'config', 'user.email', 'test@example.invalid');
  run(root, 'config', 'core.autocrlf', 'false');
  run(root, 'config', 'commit.gpgsign', 'false');
  write(root, service, 'original\n');
  write(root, 'before.txt', 'rename\n');
  write(root, '.gitignore', 'ignored.txt\n');
  run(root, 'add', '.');
  run(root, 'commit', '-m', 'base');
  return root;
}

test('a Korean worktree starts at the selected commit without dirty files or checkout hooks', async (t) => {
  const root = setup(t);
  const hooks = path.join(root, '.git', 'hooks');
  fs.mkdirSync(hooks, { recursive: true });
  run(root, 'config', 'core.hooksPath', hooks);
  fs.writeFileSync(
    path.join(hooks, 'post-checkout'),
    '#!/bin/sh\necho unexpected > hook-result.txt\n',
    { mode: 0o755 }
  );
  write(root, service, 'staged\n');
  run(root, 'add', service);
  write(root, service, 'unstaged\n');
  write(root, 'local.txt');
  write(root, 'ignored.txt');
  const snapshot = run(root, 'status', '--porcelain');
  const plan = await prepare(exe, root, '검증 작업');
  assert.equal(plan.sourceBranch, 'main');
  assert.equal(plan.dirty, true);
  assert.match(plan.branch, /^weave\/검증-작업-[0-9a-f]{10}$/);
  assert.equal(path.dirname(plan.dir), path.dirname(root));
  assert(!fs.existsSync(plan.dir));
  const peer = await create(exe, plan);
  assert.deepEqual(peer, { cwd: plan.dir, branch: plan.branch, head: plan.head });
  assert.equal(run(peer.cwd, 'rev-parse', 'HEAD'), run(root, 'rev-parse', 'HEAD'));
  assert.equal(read(peer.cwd, service), 'original\n');
  assert.equal(read(root, service), 'unstaged\n');
  assert.equal(run(root, 'show', ':' + service), 'staged');
  assert.equal(run(root, 'status', '--porcelain'), snapshot);
  assert.equal(run(peer.cwd, 'status', '--porcelain'), '');
  for (const name of ['ignored.txt', 'local.txt', 'hook-result.txt'])
    assert(!fs.existsSync(path.join(peer.cwd, name)));
  const source = await inspect(exe, root);
  assert.match(source.repo, /^[a-f0-9]{64}$/);
  assert.deepEqual(await inspect(exe, peer.cwd), {
    repo: source.repo,
    head: plan.head,
    branch: plan.branch,
  });
  write(peer.cwd, service, 'new worktree\n');
  assert.equal(read(root, service), 'unstaged\n');
  assert.deepEqual(await compare(exe, root, peer.cwd), {
    ahead: 0,
    behind: 0,
    local: 2,
    peer: 1,
    overlap: 1,
  });
});

test('compare counts both histories, rename endpoints, the index, local changes and untracked names', async (t) => {
  const root = setup(t);
  const { cwd } = await create(exe, await prepare(exe, root));
  run(root, 'mv', 'before.txt', 'after.txt');
  run(root, 'commit', '-m', 'rename');
  write(root, 'first.txt');
  run(root, 'add', 'first.txt');
  run(root, 'commit', '-m', 'add');
  write(root, service);
  run(root, 'add', service);
  write(root, 'pending.txt');
  write(root, 'ignored.txt');
  write(cwd, 'before.txt', 'committed\n');
  run(cwd, 'commit', '-am', 'peer');
  write(cwd, 'before.txt', 'rename\n');
  write(cwd, service);
  write(cwd, 'pending.txt');
  write(cwd, 'other.txt');
  write(cwd, 'ignored.txt');
  const summary = await compare(exe, root, cwd);
  assert.deepEqual(summary, { ahead: 2, behind: 1, local: 5, peer: 4, overlap: 3 });
  assert.deepEqual(await compare(exe, cwd, root), {
    ahead: 1,
    behind: 2,
    local: 4,
    peer: 5,
    overlap: 3,
  });
  assert(!JSON.stringify(summary).includes('비공개'));
});

test('only a fresh host-owned plan can create a branch, and only once', async (t) => {
  const root = setup(t);
  const plan = await prepare(exe, root, 'model B');
  assert(Object.isFrozen(plan));
  await assert.rejects(create(exe, { ...plan }), /생성 내용/);
  const results = await Promise.allSettled([create(exe, plan), create(exe, plan)]);
  assert.equal(results.filter((s) => s.status === 'fulfilled').length, 1);
  await assert.rejects(create(exe, plan), /생성 내용/);
  const nested = await prepare(exe, plan.dir, 'model B');
  assert.notEqual(nested.branch, plan.branch);
  assert.notEqual(nested.dir, plan.dir);
  const next = await create(exe, nested);
  assert.equal(path.dirname(next.cwd), path.dirname(root));
  assert.deepEqual(await compare(exe, plan.dir, next.cwd), {
    ahead: 0,
    behind: 0,
    local: 0,
    peer: 0,
    overlap: 0,
  });
});

test('never reuse an existing empty directory, unrelated file or existing branch', async (t) => {
  const root = setup(t);
  const empty = await prepare(exe, root);
  fs.mkdirSync(empty.dir);
  await assert.rejects(create(exe, empty), /이미 사용/);
  assert.deepEqual(fs.readdirSync(empty.dir), []);
  const occupied = await prepare(exe, root);
  fs.writeFileSync(occupied.dir, 'keep');
  await assert.rejects(create(exe, occupied), /이미 사용/);
  assert.equal(fs.readFileSync(occupied.dir, 'utf8'), 'keep');
  const branch = await prepare(exe, root);
  run(root, 'branch', branch.branch);
  await assert.rejects(create(exe, branch), /이미 사용/);
  assert(!fs.existsSync(branch.dir));
  assert.equal(run(root, 'rev-parse', branch.branch), branch.head);
});

test('recheck a branch switch at the same commit, dirty-state change and head drift after consent', async (t) => {
  const root = setup(t);
  const old = await prepare(exe, root);
  run(root, 'checkout', '-b', 'alternate');
  await assert.rejects(create(exe, old), /바뀌었/);
  const clean = await prepare(exe, root);
  write(root, 'pending.txt');
  await assert.rejects(create(exe, clean), /바뀌었/);
  const current = await prepare(exe, root);
  run(root, 'commit', '--allow-empty', '-m', 'advance');
  await assert.rejects(create(exe, current), /바뀌었/);
  for (const p of [old, clean, current]) assert(!fs.existsSync(p.dir));
  run(root, 'checkout', '--detach');
  const detached = await prepare(exe, root);
  assert.equal(detached.sourceBranch, 'HEAD');
  const peer = await create(exe, detached);
  assert.equal(peer.head, detached.head);
});

test('reject empty, nested and unrelated projects and invalid names without reporting local paths', async (t) => {
  const root = setup(t);
  const other = setup(t);
  const uncommitted = path.join(path.dirname(root), 'empty');
  fs.mkdirSync(uncommitted);
  run(uncommitted, 'init', '--template=', '-b', 'main');
  const child = path.join(root, 'nested');
  fs.mkdirSync(child);
  for (const cwd of [child, uncommitted, path.dirname(root), 'relative', '\\\\host\\remote']) {
    await assert.rejects(
      prepare(exe, cwd),
      (e) => e.message.includes('Git') && !e.message.includes(root)
    );
  }
  for (const label of ['../x', '../', 'x'.repeat(33), 'a\n', 'a.b', 'a/b', 'a\\b', 'a\u202e', {}, null])
    await assert.rejects(prepare(exe, root, label), /세션 이름/);
  await assert.rejects(compare(exe, root, root), /대조/);
  await assert.rejects(compare(exe, root, other), /같은 Git/);
  await assert.rejects(inspect(null, root), /Git/);
});

test('reject a redirected root but accept both lexical and native spellings of a local folder', async (t) => {
  const root = setup(t);
  const native = fs.realpathSync.native(root);
  assert.deepEqual(await inspect(exe, root), await inspect(exe, native));
  const redirected = path.join(path.dirname(root), 'redirected');
  fs.symlinkSync(root, redirected, process.platform === 'win32' ? 'junction' : 'dir');
  const { locate } = require('../src/core/projects.cjs');
  const slot = { ws: { cwd: root } };
  assert.equal(locate(native, [slot]), slot);
  assert.equal(locate(redirected, [slot]), slot);
  assert.throws(() => locate(path.join(redirected, '.git'), [slot]), /상위/);
  await assert.rejects(prepare(exe, redirected), /최상위/);
  await assert.rejects(compare(exe, root, redirected), /최상위/);
  assert.deepEqual(run(root, 'branch', '--format=%(refname:short)'), 'main');
});

test('over-budget path reports do not silently produce a partial or empty comparison', async (t) => {
  const root = setup(t);
  const { cwd } = await create(exe, await prepare(exe, root));
  // Create tree metadata only in the fixture, not 20,001 files on disk.
  const blob = run(cwd, 'rev-parse', 'HEAD:before.txt');
  const input = Array.from(
    { length: 20001 },
    (_, n) => '100644 blob ' + blob + '\tfile-' + n + '\n'
  ).join('');
  const tree = execFileSync(exe, ['mktree'], { cwd, input, encoding: 'utf8' }).trim();
  const commit = run(cwd, 'commit-tree', tree, '-p', 'HEAD', '-m', 'large tree');
  run(cwd, 'update-ref', 'HEAD', commit);
  await assert.rejects(compare(exe, root, cwd), /대조/);
});
