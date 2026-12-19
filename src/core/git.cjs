'use strict';
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { check } = require('./policy.cjs');
function parse(raw) {
  const parts = raw.split('\0'),
    files = [];
  let branch = '';
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i];
    if (s.startsWith('## ')) {
      branch = s
        .slice(3)
        .split('...')[0]
        .replace(/^(No commits yet on |Initial commit on )/, '');
      continue;
    }
    if (s.length < 4) continue;
    const status = s.slice(0, 2);
    files.push({ status, name: s.slice(3) });
    if (/[RC]/.test(status)) i++;
  }
  return { branch, files };
}
async function git(exe, cwd, args) {
  check(exe, 'Git을 찾지 못했습니다.');
  return (
    await exec(
      exe,
      [
        '--no-optional-locks',
        '--literal-pathspecs',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'color.ui=false',
        ...args,
      ],
      { cwd, timeout: 7000, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' }
    )
  ).stdout;
}
async function status(exe, cwd, pathspec = null) {
  try {
    const root = (await git(exe, cwd, ['rev-parse', '--show-prefix'])).trim();
    if (root) return { branch: '', files: [], info: 'Git 루트 폴더를 열어 주세요.' };
    const args = ['status', '--porcelain=v1', '--branch', '-z', '--untracked-files=normal'];
    if (pathspec !== null) args.push('--', pathspec);
    return parse(await git(exe, cwd, args));
  } catch {
    return {
      branch: '',
      files: [],
      info: exe ? 'Git 상태를 읽을 수 없습니다.' : 'Git을 찾지 못했습니다.',
    };
  }
}
async function diff(exe, cwd, name) {
  // Recheck just this literal path against the live index. The renderer may be
  // stale and the full work tree may contain thousands of unrelated changes.
  check(
    typeof name === 'string' &&
      name.length > 0 &&
      !/^(?:[a-z]:|[\\/])/i.test(name) &&
      !/(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(name) &&
      !name.includes('\0'),
    '변경 목록을 새로 고치세요.'
  );
  const files = (await status(exe, cwd, name)).files;
  const f = files.find((x) => x.name === name);
  check(f, '변경 목록을 새로 고치세요.');
  if (f.status === '??') return '추적하지 않는 파일입니다. 내용은 자동으로 열지 않습니다.';
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3'];
  const [index, tree] = await Promise.all([
    git(exe, cwd, [...args, '--cached', '--', name]),
    git(exe, cwd, [...args, '--', name]),
  ]);
  const output = [index ? '[스테이지]\n' + index : '', tree ? '[작업 트리]\n' + tree : '']
    .filter(Boolean)
    .join('\n');
  return output.length > 120000
    ? output.slice(0, 120000) + '\n… 미리보기 제한'
    : output || '표시할 텍스트 변경이 없습니다.';
}
module.exports = { parse, status, diff };
