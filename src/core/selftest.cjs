// Local integration test. No network, no external project, no paid model.
'use strict';
const os = require('node:os'),
  fs = require('node:fs/promises'),
  path = require('node:path');
const executeFile = require('node:util').promisify(require('node:child_process').execFile);
const { Batch, execute } = require('./batch.cjs');
const { check } = require('./policy.cjs');
const { consoleProbe } = require('./diagnostic.cjs');
const { save, load } = require('./recall.cjs');
const file = 'src/가격 계산.ts';
const goal = '중복 계산 제거';
async function recipe(ws, invoke) {
  const batch = new Batch(ws, invoke);
  let finish;
  const done = new Promise((r) => {
    finish = r;
  });
  ws.send = (_, r) => {
    if (r.status !== 'running') finish(r);
  };
  await batch.launch({ goal, names: [file], repair: true, cap: 0.5 }, () => true);
  const result = await done;
  check(result.status === 'ready', result.error || '역할 실행 실패');
  check(
    result.calls === 9 &&
      result.history?.[0]?.verdict === 'block' &&
      result.verdict === 'clear' &&
      result.syntax?.checked?.includes(file),
    '재검토 또는 구문 검사 실패'
  );
  return batch;
}
async function fixture(git, node, cipher) {
  check(git && node, 'Git과 Node.js가 모두 필요합니다.');

  // Prevent inherited Git location variables from pointing a self-test at the caller's repository.
  check(
    !Object.keys(process.env).some((k) =>
      /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|CONFIG|ALTERNATE_OBJECT_DIRECTORIES)/i.test(
        k
      )
    ),
    'Git 경로 재정의 환경에서는 실행하지 않습니다.'
  );
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'Weave 검증 '));
  const cwd = path.join(dir, '프로젝트');
  try {
    await fs.mkdir(path.join(cwd, 'src'), { recursive: true });
    const hooks = path.join(dir, 'empty');
    await fs.mkdir(hooks);
    const run = (...args) =>
      executeFile(
        git,
        [
          '-c',
          'core.hooksPath=' + hooks,
          '-c',
          'commit.gpgSign=false',
          '-c',
          'core.autocrlf=false',
          ...args,
        ],
        { cwd, windowsHide: true, timeout: 12000 }
      );
    await run('init', '--template=' + hooks, '-b', 'main');
    const original = 'export function twice(value: number) {\r\n  return value + value;\r\n}\r\n';
    const target = path.join(cwd, file);
    await fs.writeFile(target, original);
    await run('add', '--', file);
    await run(
      '-c',
      'user.name=Weave Fixture',
      '-c',
      'user.email=weave@example.invalid',
      'commit',
      '-m',
      'initial'
    );
    const ws = { cwd, bin: { git }, helpers: new Map(), record: () => {} };
    const program = [
      "const [key,name]=process.argv.slice(1);let raw='';",
      "process.stdin.setEncoding('utf8');process.stdin.on('data',p=>raw+=p);",
      "process.stdin.on('end',()=>{const q=JSON.parse(raw.split('\\n').at(-1));",
      "const changed=q.files[0].content.includes('value * 2');",
      "let data={summary:'독립 확인',verdict:key==='audit'&&!changed?'block':'clear',file:name,line:2,evidence:'표현식',action:'곱셈으로 통일'};",
      "if(key==='plan')data={summary:'정리',steps:['표현식 교체'],criteria:['동일 결과']};",
      "if(key==='build')data={summary:'계산식 변경',edits:[{file:name,before:'  return value + value;',after:q.feedback?'  return value * 2;':'  return 2 * value;'}]};",
      'process.stdout.write(JSON.stringify({structured_output:data,total_cost_usd:0}));});',
    ].join('');
    const batch = await recipe(ws, (key, input, schema, signal) =>
      execute(node, ['-e', program, key, file], input, signal)
    );
    const r = batch.run;
    await batch.integrate(r.id, false, () => true);
    check(
      (await fs.readFile(target, 'utf8')) === original.replace('value + value', 'value * 2'),
      '적용 결과 불일치'
    );
    await batch.integrate(r.id, true, () => true);
    check((await fs.readFile(target, 'utf8')) === original, '원문 복구 실패');
    if (cipher) {
      const p = path.join(dir, 'record');
      save(p, cipher, r);
      check(load(p, cipher)?.id === r.id, '저장 기록을 다시 읽을 수 없습니다.');
    }
    return (
      '고정 응답 9회 · 병렬 검토 · 구문 검사 · 한글 경로 패치 적용 및 복원' +
      (cipher ? ' · 로컬 암호화' : '')
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
// Exercise the actual validator and, when present, the operating system's encryption.
// The only workspace is a new, disposable installation of the bundled concurrency example.
async function pilotProbe(git, node, cipher) {
  check(git && node, 'Git과 Node.js 24가 필요합니다.');
  const { Workspace } = require('./workspace.cjs');
  const { createPilot, seed, reference } = require('./pilot.cjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'Weave 복구 '));
  let w;
  try {
    const cwd = await createPilot(dir, git);
    let finish;
    const ready = new Promise((resolve) => {
      finish = resolve;
    });
    const open = () =>
      new Workspace({
        base: dir,
        cwd,
        bin: { git, node },
        cap: {},
        cipher,
        send: (kind, data) => {
          if (kind === 'flow' && data.status !== 'running') finish();
        },
      });
    w = open();
    w.pilot = seed;
    const file = path.join(cwd, 'once.cjs');
    const original = await fs.readFile(file);
    const accept = () => true;
    check(await reference(w, accept));
    await ready;
    const r = w.batch.run;
    check(r.status === 'ready' && r.calls === 0 && r.reference && r.patchOK);
    const verify = async (runId = '') => {
      const input = { names: ['once.cjs', 'once.test.cjs'], entry: 'once.test.cjs', runId };
      await w.validation.execute(input, accept);
      return w.snapshot().checks[0];
    };
    const compared = await verify(r.id);
    check(
      compared.status === 'passed' &&
        compared.before.passed === 3 &&
        compared.result.passed === 5 &&
        compared.delta.fixed === 2 &&
        compared.delta.regressed === 0 &&
        original.equals(await fs.readFile(file))
    );
    check(await w.batch.integrate(r.id, false, accept, !!cipher));
    check((await verify()).status === 'passed');
    if (cipher) {
      w.dispose();
      w = open();
      check(w.snapshot().checks.length === 2 && w.snapshot().recovery?.target);
      check(await w.recovery.restore(accept));
      check(!w.snapshot().recovery);
    } else check(await w.batch.integrate(r.id, true, accept));
    check(original.equals(await fs.readFile(file)));
    const restored = await verify();
    check(restored.status === 'failed' && restored.result.passed === 3 && restored.result.failed === 2);
    return (
      'Node.js ' +
      compared.result.node +
      ' · 3/5 → 5/5 · 적용 5/5 · ' +
      (cipher ? '암호화 복구본 다시 열기' : '역패치') +
      ' · 복원 3/5 · 원본 일치'
    );
  } finally {
    w?.dispose();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}
async function selfTest(bin, cap, cipher) {
  const report = [
    'Weave 1.0.0-rc.2 / ' + process.platform + ' ' + process.arch + ' ' + os.release(),
    cap.version && /^\d+\.\d+\.\d+\b/.test(cap.version)
      ? 'Claude Code ' + cap.version.match(/^\d+\.\d+\.\d+/)[0]
      : 'Claude Code 버전 미확인',
    bin.codex ? 'Codex CLI 발견 · 로그인과 한도는 구독 확인에서 조회' : 'Codex CLI 미설치',
  ];
  for (const [name, t] of [
    ['터미널', () => consoleProbe()],
    ['변경안', () => fixture(bin.git, bin.node, process.platform === 'win32' ? cipher : null)],
    ['비교와 복구', () => pilotProbe(bin.git, bin.node, process.platform === 'win32' ? cipher : null)],
  ]) {
    const start = Date.now();
    try {
      report.push('PASS · ' + name + ' · ' + (await t()) + ' (' + (Date.now() - start) + 'ms)');
    } catch {
      report.push(
        'FAIL · ' +
          name +
          ' · ' +
          (name === '터미널'
            ? 'Windows x64 ConPTY 실행 환경 확인'
            : 'Git·Node.js 24·로컬 암호화·쓰기 권한 확인')
      );
    }
  }
  return report.join('\n');
}
module.exports = { fixture, pilotProbe, selfTest };
