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
// Reserved for folders created in this session. The same normal review, Git and
// merge guards run without a model. The comparison must pass before applying.
async function reference(w, ask) {
  check(w.pilot, '새로 만든 실습 저장소에서만 사용할 수 있습니다.');
  const raw = await fs.readFile(path.join(__dirname, '../pilot/once.cjs'), 'utf8');
  const original = raw.replace(/\r\n/g, '\n');
  const before =
    '    const value = await charge(key);\n    results.set(key, value);\n    return value;';
  const after = [
    '    const pending = Promise.resolve().then(() => charge(key));',
    '    results.set(key, pending);',
    '    try {',
    '      return await pending;',
    '    } catch (error) {',
    '      results.delete(key);',
    '      throw error;',
    '    }',
  ].join('\n');
  function fixed(key) {
    if (key === 'plan')
      return {
        summary: '실습 · 진행 중인 요청을 같은 키로 공유합니다.',
        steps: ['호출 전 Promise 보관', '실패한 키 삭제'],
        criteria: ['같은 키로 동시 요청 8건에서 호출 1회', '실패 후 재시도 가능'],
      };
    if (key === 'build')
      return {
        summary: '참조 구현 · 결과를 기다리기 전에 Promise를 등록합니다.',
        edits: [{ file: 'once.cjs', before, after }],
      };
    return {
      summary:
        key === 'verify'
          ? '동시 요청과 실패 공유를 테스트하세요.'
          : '참조 구현 · 단일 프로세스의 메모리에서만 공유합니다.',
      verdict: 'clear',
      file: 'once.cjs',
      line: 9,
      evidence: '외부 작업이 시작되기 전에 진행 중인 Promise를 저장합니다.',
      action: '동일한 테스트 5건으로 원본과 변경안을 비교하세요.',
    };
  }
  return w.batch.launch(
    { ...seed, cap: 0.5 },
    (snap) => {
      check(
        snap.files[0].content === original,
        '실습 원본이 바뀌었습니다. 참조 구현을 중단합니다.'
      );
      return ask();
    },
    fixed
  );
}
module.exports = { createPilot, seed, reference };
