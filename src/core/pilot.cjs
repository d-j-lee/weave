'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { check } = require('./policy.cjs');
const seed = {
  goal: '같은 키로 동시에 요청해도 charge가 한 번만 호출되도록 수정',
  rules:
    '한 프로세스 안에서 기존 공개 함수와 반환값을 보존한다. 같은 키의 동시 요청 8개는 성공 또는 실패를 공유하고 다른 키는 독립적으로 실행한다. 0을 포함한 성공값을 캐시한다. 동기 예외와 비동기 실패 후에는 재시도를 허용한다. 외부 의존성을 추가하지 않는다.',
  names: ['once.cjs'],
};
async function createPilot(parent, git) {
  check(git, 'Git이 필요합니다.');
  check(
    !Object.keys(process.env).some((k) =>
      /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|CONFIG|ALTERNATE_OBJECT_DIRECTORIES)/i.test(
        k
      )
    ),
    'Git 경로 재정의를 해제하세요.'
  );
  const cwd = await fs.mkdtemp(path.join(parent, 'Weave-Lab-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = path.join(cwd, '.git', 'weave-unused-config');
  const run = (...args) =>
    exec(
      git,
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.hooksPath=.git/weave-unused',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd, env, windowsHide: true, timeout: 12000 }
    );
  // Only create files below this new directory. Never change a parent repository.
  try {
    await run('init', '--template=', '-b', 'main');
    for (const name of ['once.cjs', 'once.test.cjs', 'README.md']) {
      const source = name.endsWith('.test.cjs') ? name + '.txt' : name;
      await fs.copyFile(
        path.join(__dirname, '../pilot', source),
        path.join(cwd, name),
        fs.constants.COPYFILE_EXCL
      );
    }
    await run('add', '--', 'once.cjs', 'once.test.cjs', 'README.md');
    await run(
      '-c',
      'user.name=Weave Lab',
      '-c',
      'user.email=lab@example.invalid',
      'commit',
      '-m',
      'Start concurrency exercise'
    );
    return cwd;
  } catch {
    throw Error('실습 초기화에 실패했습니다. 생성된 폴더를 확인하세요. ' + cwd);
  }
}
module.exports = { createPilot, seed };
