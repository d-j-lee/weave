'use strict';

// Worktrees have separate files and indexes but share refs and object storage.
// Only main holds a creation plan. No path, branch or command comes back from the UI.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes, createHmac } = require('node:crypto');
const { promisify } = require('node:util');
// The folder picker uses fs.realpathSync. Its async counterpart also walks
// links while preserving Windows 8.3 names. fs.promises.realpath expands
// those names, which is useful for identity but not for detecting links.
const walkLinks = promisify(require('node:fs').realpath);
const exec = promisify(require('node:child_process').execFile);
const { check } = require('./policy.cjs');
const salt = randomBytes(32);
const plans = new WeakMap();
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const invisible = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
const badRoot = '첫 커밋이 있는 로컬 Git 저장소의 최상위 폴더를 열어 주세요.';
const drift = '확인 중 원본이나 브랜치가 바뀌었습니다. 다시 확인하세요.';
const unknown = '변경 경로 전체를 대조할 수 없습니다. 두 작업 폴더의 Git 상태를 확인하세요.';
const busy = '이미 사용 중인 폴더 또는 브랜치입니다. 새 세션을 다시 준비하세요.';
const maxPaths = 20000;

function local(dir) {
  return (
    typeof dir === 'string' && path.isAbsolute(dir) && !/^[\\/]{2}/.test(dir) && !invisible.test(dir)
  );
}
async function canonical(dir) {
  check(local(dir), badRoot);
  const real = await walkLinks(dir).catch(() => null);
  check(local(real) && path.relative(dir, real) === '', badRoot);
  return real;
}
async function identity(dir) {
  const real = await canonical(dir);
  const info = await fs.stat(real, { bigint: true }).catch(() => null);
  check(info?.isDirectory(), badRoot);
  const native = await fs.realpath(real).catch(() => null);
  check(local(native), badRoot);
  const key = process.platform === 'win32' ? native.toLowerCase() : native;
  return createHmac('sha256', salt)
    .update(JSON.stringify([key, String(info.dev), String(info.ino)]))
    .digest('hex');
}

async function run(exe, cwd, args, message, absent = false) {
  check(exe, 'Git 실행 파일이 필요합니다.');
  check(
    !Object.keys(process.env).some((key) =>
      /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(
        key
      )
    ),
    'Git 경로 재정의를 해제한 후 실행하세요.'
  );
  // Local operations only. Do not follow a partial clone to a remote.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, {
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_LFS_SKIP_SMUDGE: '1',
  });
  const adding = args[0] === 'worktree';
  try {
    const result = await exec(
      exe,
      [
        '--no-optional-locks',
        '--literal-pathspecs',
        '--no-replace-objects',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'color.ui=false',
        '-c',
        'submodule.recurse=false',
        ...args,
      ],
      {
        cwd,
        env,
        windowsHide: true,
        timeout: adding ? 120000 : 12000,
        maxBuffer: 2 * 1024 * 1024,
        encoding: 'buffer',
      }
    );
    // A successful status may still warn about unreadable folders. Decline
    // partial comparisons instead of reporting zero overlaps.
    if (args[0] === 'status' && result.stderr.length) throw Error(message);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result.stdout);
  } catch (e) {
    if (absent && e.code === 1 && !e.killed) return null;
    throw Error(message);
  }
}

async function inspect(exe, cwd) {
  const root = await canonical(cwd);
  const lines = (
    await run(
      exe,
      root,
      [
        'rev-parse',
        '--path-format=absolute',
        '--show-toplevel',
        '--git-common-dir',
        '--absolute-git-dir',
        'HEAD',
        '--symbolic-full-name',
        'HEAD',
      ],
      badRoot
    )
  ).split(/\r?\n/);
  const [top, common, gitDir, head, ref] = lines;
  check(
    lines.length === 6 &&
      lines[5] === '' &&
      local(top) &&
      (path.relative(top, root) === '' ||
        (process.platform === 'win32' && (await identity(top)) === (await identity(root)))) &&
      local(gitDir) &&
      oid.test(head) &&
      !invisible.test(ref) &&
      (ref === 'HEAD' || ref.startsWith('refs/heads/')),
    badRoot
  );
  return { repo: await identity(common), branch: ref === 'HEAD' ? ref : ref.slice(11), head };
}
function status(exe, cwd, all = false) {
  return run(
    exe,
    cwd,
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--no-renames',
      '--ignore-submodules=none',
      all ? '--untracked-files=all' : '--untracked-files=normal',
    ],
    unknown
  );
}

async function vacant(exe, root, dir, branch) {
  const item = await fs.lstat(dir).catch((e) => {
    if (e.code !== 'ENOENT') throw Error(busy);
    return null;
  });
  check(!item, busy);
  check(
    (await run(exe, root, ['show-ref', '--verify', '--quiet', 'refs/heads/' + branch], busy, true)) ===
      null,
    busy
  );
}

async function prepare(exe, cwd, label = '') {
  check(
    typeof label === 'string' && label.length <= 32 && !/[^가-힣A-Za-z0-9 _-]/.test(label),
    '세션 이름은 한글, 영문, 숫자, 공백, 밑줄, 붙임표로 32자까지 입력하세요.'
  );
  const root = await canonical(cwd);
  const parent = path.dirname(root);
  check(parent !== root, badRoot);
  const slug = label.trim().replace(/ +/g, '-') || 'session';
  const suffix = slug + '-' + randomBytes(5).toString('hex');
  const dir = path.join(parent, 'weave-' + suffix);
  const branch = 'weave/' + suffix;
  const source = await inspect(exe, root);
  const dirty = !!(await status(exe, root));
  await vacant(exe, root, dir, branch);
  const plan = Object.freeze({
    root,
    dir,
    branch,
    head: source.head,
    dirty,
    sourceBranch: source.branch,
  });
  plans.set(plan, { exe, repo: source.repo, parent: await identity(parent) });
  return plan;
}

async function create(exe, plan) {
  const token = plans.get(plan);
  check(token && token.exe === exe && plans.delete(plan), '새 세션의 생성 내용을 다시 확인하세요.');
  const { root, dir, branch, head, dirty, sourceBranch } = plan;
  await vacant(exe, root, dir, branch);
  const source = await inspect(exe, root);
  check(
    source.repo === token.repo &&
      source.head === head &&
      source.branch === sourceBranch &&
      !!(await status(exe, root)) === dirty &&
      (await identity(path.dirname(root))) === token.parent,
    drift
  );
  // Reserve the exact sibling atomically. Never adopt an existing empty directory
  // and never clean up a checkout that may contain another process's files.
  await fs.mkdir(dir, { mode: 0o700 }).catch(() => {
    throw Error(busy);
  });
  const reserved = await identity(dir);
  const failed =
    '병렬 세션을 만들지 못했습니다. 확인한 폴더와 브랜치의 생성 여부를 Git에서 확인하세요.';
  await run(
    exe,
    root,
    ['worktree', 'add', '--quiet', '--no-track', '-b', branch, '--', dir, head],
    failed
  );
  const dest = await inspect(exe, dir);
  check(
    dest.repo === token.repo &&
      dest.head === head &&
      dest.branch === branch &&
      (await identity(dir)) === reserved,
    failed
  );
  return { cwd: dir, branch, head };
}

// Report path intersection only. A rename contributes both paths. Count
// committed edits separately from the working tree so a local undo of a
// committed change cannot hide the committed path. Never return a file name.
async function touched(exe, cwd, base, head) {
  const names = new Set();
  const add = (raw, working) => {
    if (!raw) return;
    const items = raw.split('\0');
    check(items.pop() === '' && items.length <= maxPaths, unknown);
    for (const item of items) {
      if (working) check(item[2] === ' ', unknown);
      const name = working ? item.slice(3) : item;
      check(name && names.size <= maxPaths, unknown);
      names.add(process.platform === 'win32' ? name.toLowerCase() : name);
    }
    check(names.size <= maxPaths, unknown);
  };
  if (base !== head)
    add(
      await run(
        exe,
        cwd,
        [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--ignore-submodules=none',
          '--name-only',
          '-z',
          base,
          head,
          '--',
        ],
        unknown
      ),
      false
    );
  const working = await status(exe, cwd, true);
  add(working, true);
  return { names, working };
}
async function compare(exe, cwd, peerCwd) {
  check(local(cwd) && local(peerCwd) && path.relative(cwd, peerCwd) !== '', unknown);
  const sample = () => Promise.all([inspect(exe, cwd), inspect(exe, peerCwd)]);
  const [first, second] = await sample();
  check(first.repo === second.repo, '같은 Git 저장소의 작업 폴더끼리만 비교할 수 있습니다.');
  let base = first.head,
    ahead = 0,
    behind = 0;
  if (first.head !== second.head) {
    const [common, counts] = await Promise.all([
      run(exe, cwd, ['merge-base', '--all', first.head, second.head], unknown),
      run(exe, cwd, ['rev-list', '--left-right', '--count', first.head + '...' + second.head], unknown),
    ]);
    base = common.trim();
    check(oid.test(base) && /^\d+\s+\d+$/.test(counts.trim()), unknown);
    [ahead, behind] = counts.trim().split(/\s+/).map(Number);
    check(Number.isSafeInteger(ahead) && Number.isSafeInteger(behind), unknown);
  }
  const [here, there] = await Promise.all([
    touched(exe, cwd, base, first.head),
    touched(exe, peerCwd, base, second.head),
  ]);
  // A peer can commit or stage changes while the other status query runs.
  // Recheck the path snapshots and both heads before showing any counts.
  const [working, other] = await Promise.all([status(exe, cwd, true), status(exe, peerCwd, true)]);
  const [a, b] = await sample();
  const same = (x, y) => x.repo === y.repo && x.branch === y.branch && x.head === y.head;
  check(
    same(a, first) && same(b, second) && working === here.working && other === there.working,
    drift
  );
  let overlap = 0;
  for (const name of here.names) if (there.names.has(name)) overlap++;
  return { ahead, behind, local: here.names.size, peer: there.names.size, overlap };
}

module.exports = { prepare, create, inspect, compare };
