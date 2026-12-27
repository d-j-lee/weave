'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { Workspace } = require('../src/core/workspace.cjs');
const { Routing } = require('../src/core/routing.cjs');
const { advise, payload, validate } = require('../src/core/director-advisor.cjs');

const advice = {
  goal: '검색 지연을 줄이고 기존 동작을 보존한다',
  done: '확인된 완료 항목 없음',
  current: '검색 성능의 기준선이 필요하다',
  remaining: '재현 조건과 비교 방법 정리',
  action: 'investigate',
  impact: 'low',
  consensus: false,
  reason: '영향을 판단하기 전에 측정값이 필요하다',
  next: '기존 테스트의 검색 조건과 응답 시간 측정 방법을 비교해 주세요.',
};

// Real Workspace, Routing and Meter. Both the account probe and Claude process
// are fixtures. No system login, repository, network call or CLI is involved.
async function setup(t, kind = 'company') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-director-test-'));
  const state = {
    base,
    now: Date.now(),
    actor: { kind },
    valid: true,
    order: [],
    controller: new AbortController(),
    response: { structured_output: advice },
  };
  const routing = await new Routing({
    cwd: base,
    base,
    exe: 'fixture.exe',
    same: (a, b) => a === b,
    probe: async () => {
      state.order.push('probe');
      state.onProbe?.();
      return state.actor;
    },
  }).load();
  routing.reset({
    scope: kind === 'company' ? 'work' : 'personal',
    domain: 'corp.example',
    profile: '',
  });
  routing.actor = state.actor;
  routing.env = () => ({
    CLAUDE_CONFIG_DIR: 'pinned-profile',
    Path: 'os-path',
    ANTHROPIC_API_KEY: 'omit',
    OPENAI_API_KEY: 'omit',
    OTHER_SECRET: 'omit',
  });
  const ws = new Workspace({
    base,
    cwd: base,
    routing,
    send() {},
    clock: () => state.now,
    cap: { batch: true, hooks: true },
    cipher: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
      decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
    },
    bin: { claude: 'fixture.exe' },
    childFactory(file, argv, opts) {
      state.order.push('spawn');
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stdin = new PassThrough();
      child.kill = () => {
        state.killed = true;
      };
      state.spawn = {
        file,
        argv,
        opts,
        files: fs.readdirSync(opts.cwd),
        spent: ws.meters.claude.spent,
        charges: ws.journal.data.policy.charges.length,
      };
      child.stdin.on('data', (chunk) => {
        state.input = chunk.toString();
        setImmediate(() => {
          state.onReply?.();
          child.stdout.end(JSON.stringify(state.response));
          child.emit('close', 0);
        });
      });
      return child;
    },
  });
  t.after(() => {
    ws.dispose();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 4 });
  });
  state.ws = ws;
  const rate = { used_percentage: 20, resets_at: Math.floor(state.now / 1000) + 3600 };
  ws.meters.claude.sample({ five_hour: rate, seven_day: rate }, state.now);
  state.options = {
    direction: '검색 성능 개선\n외부 반출 금지',
    level: 4,
    signal: state.controller.signal,
    authority: ws.privateGrant(true),
    valid: () => state.valid,
    onDispatch: () => state.order.push('debit'),
  };
  return state;
}

test('resident advice can propose a goal without a session, restricted to the pinned Claude and budget', async (t) => {
  const s = await setup(t);
  const { ws, options } = s;
  assert.deepEqual(await advise(ws, options), advice);
  assert.deepEqual(s.order, ['probe', 'debit', 'spawn']);
  assert.equal(ws.journal.data.goal, '');
  assert.equal(ws.pty, null);
  assert.equal(ws.journal.data.policy.charges[0].kind, 'coach');
  assert.equal(ws.meters.codex.spent, 0);
  const { file, argv, opts, files, spent, charges } = s.spawn;
  assert.equal(file, 'fixture.exe');
  assert.deepEqual([spent, charges], [1, 1]);
  assert.deepEqual(files, []);
  assert.notEqual(opts.cwd, ws.cwd);
  assert.equal(fs.existsSync(opts.cwd), false);
  assert.equal(opts.shell, false);
  assert.deepEqual(opts.env, {
    CLAUDE_CONFIG_DIR: 'pinned-profile',
    Path: 'os-path',
    CLAUDE_CODE_RESTRICTED: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  });
  for (const flag of ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence'])
    assert(argv.includes(flag));
  for (const [flag, value] of [
    ['--tools', ''],
    ['--disallowedTools', 'mcp__*'],
    ['--permission-mode', 'dontAsk'],
    ['--max-budget-usd', '1'],
  ])
    assert.equal(argv[argv.indexOf(flag) + 1], value);
  const schema = JSON.parse(argv[argv.indexOf('--json-schema') + 1]);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required.sort(), Object.keys(advice).sort());
  assert(!argv.join(' ').includes('검색 성능'));
  assert(!s.input.includes(ws.cwd));
  assert.deepEqual(JSON.parse(s.input.split('\n').at(-1)), payload(ws, options));
});

test('a resident briefing requires consent and records advice without adopting a proposed goal', async (t) => {
  const { ws, options, order } = await setup(t);
  const d = ws.director;
  await d.command({
    op: 'save',
    revision: d.revision,
    goal: '',
    level: 4,
    direction: options.direction,
  });
  const brief = (agree) => d.command({ op: 'brief', revision: d.revision }, () => agree);
  await brief(false);
  assert.deepEqual(order, []);
  await brief(true);
  const snapshot = d.snapshot();
  assert.deepEqual(order, ['probe', 'spawn']);
  assert.equal(snapshot.advice, true);
  assert.equal(snapshot.decision.proposedGoal, advice.goal);
  assert.equal(snapshot.armed, false);
  assert.equal(snapshot.busy, false);
  assert.equal(ws.pty, null);
  assert.equal(ws.journal.data.goal, '');
  assert(snapshot.history.some((row) => row.actor === 'pilot'));
  assert.equal(ws.journal.data.policy.charges.length, 1);
});

test('only bounded private lists and recent top-level Claude metadata enter the prompt', async (t) => {
  const { ws, options } = await setup(t, 'personal');
  const marker = 'MUST_NOT_SEND';
  Object.assign(ws.journal.data, {
    goal: '검색 개선',
    session: marker,
    tasks: Array.from({ length: 11 }, (_, i) => ({
      title: i < 9 ? '검색 ' + i : marker,
      reason: marker,
      waiting: i === 1,
    })),
    criteria: [{ title: '비교 통과', status: 'verified', proof: marker, source: marker, note: marker }],
    checks: [{ status: 'passed', names: [marker], result: { logs: marker } }],
    events: [
      ...Array.from({ length: 30 }, (_, i) => ({
        seq: i + 1,
        kind: 'PostToolUse',
        tool: 'Read',
        message: marker,
      })),
      { seq: 31, kind: 'Note', message: marker },
      { seq: 32, kind: 'PostToolUseFailure', tool: 'Edit', nested: true },
      { seq: 33, kind: 'PostToolUseFailure', tool: 'Write', provider: 'codex' },
      { seq: 34, kind: 'Stop', tool: marker },
    ],
  });
  ws.problem = marker;
  ws.terminal = marker;
  ws.coach.since = 3;
  const input = payload(ws, options);
  assert(!JSON.stringify(input).includes(marker));
  assert.equal(input.validation, 'passed');
  assert.equal(input.tasks.length, 8);
  assert.equal(input.taskCount, 11);
  // What is left comes first, and what waits after it.
  assert.deepEqual(
    input.tasks.map((task) => task.waiting),
    [false, false, false, false, false, false, false, false]
  );
  assert.deepEqual([input.criteriaCount, input.criteriaVerified], [1, 1]);
  assert.deepEqual(input.criteria, [{ title: '비교 통과', status: 'verified' }]);
  assert.equal(input.events.length, 24);
  assert.deepEqual(input.events.at(-1), { kind: 'Stop', tool: '' });
  assert(input.events.slice(0, -1).every((e) => e.kind === 'PostToolUse' && e.tool === 'Read'));
  // The request these came after is not on record. The work still counts.
  assert.deepEqual(
    [input.course.turns, input.course.recent[0].cut, input.course.partial],
    [1, true, false]
  );
  // In a long project the oldest criteria are done. They do not hide what is open.
  ws.journal.data.criteria = Array.from({ length: 12 }, (_, i) => ({
    title: '기준 ' + i,
    status: i < 9 ? 'verified' : 'pending',
  }));
  const later = payload(ws, {
    ...options,
    earlier: Array.from({ length: 5 }, (_, i) => ({
      action: 'investigate',
      impact: 'low',
      next: '로그 ' + i + ' 확인',
      reason: marker,
    })),
  });
  assert.deepEqual(
    later.criteria.slice(0, 4).map((c) => c.title),
    ['기준 9', '기준 10', '기준 11', '기준 0']
  );
  assert.deepEqual([later.criteriaCount, later.criteriaVerified], [12, 9]);
  // Its own last answers, so that it does not go in circles.
  assert.deepEqual(
    later.earlier.map((a) => a.next),
    ['로그 2 확인', '로그 3 확인', '로그 4 확인']
  );
  assert(!JSON.stringify(later).includes(marker));
});

test('private grant, restricted mode, current account and project must still match before a debit', async (t) => {
  const s = await setup(t, 'personal');
  const { ws, options } = s;
  ws.cap.batch = false;
  await assert.rejects(advise(ws, options), /제한 모드/);
  ws.cap.batch = true;
  ws.journal.data.provider = 'codex';
  await assert.rejects(advise(ws, options), /달라져/);
  ws.journal.data.provider = 'claude';
  for (const authority of [
    null,
    { unit: 'shared' },
    { unit: 'private', scope: 'unset' },
    { ...options.authority },
  ])
    await assert.rejects(advise(ws, { ...options, authority }));
  assert.deepEqual(s.order, []);
  s.onProbe = () => {
    s.valid = false;
  };
  await assert.rejects(advise(ws, options), /달라져/);
  s.valid = true;
  s.onProbe = () => {
    ws.journal.data.goal = '다른 업무';
  };
  await assert.rejects(advise(ws, options), /달라져/);
  s.onProbe = () => {
    s.actor = { kind: 'personal' };
  };
  await assert.rejects(advise(ws, options), /계정/);
  assert.deepEqual(s.order, ['probe', 'probe', 'probe']);
  assert.equal(ws.meters.claude.spent, 0);
  assert.equal(ws.journal.data.policy.charges.length, 0);
});

test('fresh meter readings and project credit are required even when flight monitoring is off', async (t) => {
  const s = await setup(t);
  const { ws, options } = s;
  ws.journal.data.policy.limit = 0;
  await assert.rejects(advise(ws, options), /자동 호출 한도/);
  ws.journal.data.policy.limit = 1;
  s.onProbe = () => {
    s.now += 600000;
  };
  await assert.rejects(advise(ws, options), /구독/);
  ws.meters.claude.windows = {};
  await assert.rejects(advise(ws, options), /구독/);
  assert.deepEqual(s.order, ['probe', 'probe', 'probe']);
  assert.equal(ws.journal.data.policy.charges.length, 0);
  assert.equal(ws.meters.claude.spent, 0);
});

test('simultaneous requests cannot reuse the last project credit', async (t) => {
  const { ws, options, order } = await setup(t);
  ws.journal.data.policy.limit = 1;
  const calls = await Promise.allSettled([advise(ws, options), advise(ws, options)]);
  assert.deepEqual(calls.map((c) => c.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(order.filter((c) => c === 'spawn').length, 1);
  assert.equal(ws.journal.data.policy.charges.length, 1);
  assert.equal(ws.meters.claude.spent, 1);
});

test('another session reporting a rate limit during verification stops dispatch', async (t) => {
  const s = await setup(t);
  const { ws, options, order } = s;
  s.onProbe = () => ws.meters.claude.rateLimit(s.now);
  await assert.rejects(advise(ws, options), /구독/);
  assert.deepEqual(order, ['probe']);
  assert.equal(ws.journal.data.policy.charges.length, 0);
  assert.equal(ws.meters.claude.spent, 0);
});

test('reject credentials and malformed input before invoking either process', async (t) => {
  const { ws, options, order } = await setup(t);
  for (const direction of [
    'x'.repeat(2401),
    'token=do-not-send',
    'ａｐｉ＿ｋｅｙ＝do-not-send',
    'abc\u2067',
  ])
    await assert.rejects(advise(ws, { ...options, direction }));
  ws.journal.data.tasks = [{ title: 'authorization: never-forward' }];
  await assert.rejects(advise(ws, options), /인증 정보/);
  assert.deepEqual(order, []);
});

test('the active session can request guidance but cannot accept a late answer after a new event', async (t) => {
  const s = await setup(t, 'personal');
  const { ws, options } = s;
  ws.pty = { kill() {} };
  ws.coreAuthority = options.authority;
  ws.phase = 'ready';
  s.onReply = () => {
    ws.journal.data.seq++;
  };
  await assert.rejects(advise(ws, options), /달라져/);
  assert.equal(ws.meters.claude.spent, 1);
  assert.equal(ws.journal.data.policy.charges.length, 1);
});

test('closing blocks a live session, but the resident advisor can assess after exit', async (t) => {
  const { ws, options, order } = await setup(t);
  ws.closing = true;
  ws.pty = { kill() {} };
  ws.coreAuthority = options.authority;
  await assert.rejects(advise(ws, options), /달라져/);
  ws.pty = null;
  ws.coreAuthority = null;
  assert.deepEqual(await advise(ws, options), advice);
  assert.deepEqual(order, ['probe', 'debit', 'spawn']);
});

test('abort during verification incurs no debit, abort in flight kills the child and retains one charge', async (t) => {
  const s = await setup(t);
  const { ws, options } = s;
  const first = new AbortController();
  s.onProbe = () => first.abort();
  await assert.rejects(advise(ws, { ...options, signal: first.signal }), { name: 'AbortError' });
  assert.deepEqual(s.order, ['probe']);
  s.onReply = () => s.controller.abort();
  await assert.rejects(advise(ws, options), /취소/);
  assert.equal(s.killed, true);
  assert(!fs.existsSync(s.spawn.opts.cwd));
  assert.equal(ws.meters.claude.spent, 1);
  assert.equal(ws.journal.data.policy.charges.length, 1);
});

test('unstructured responses never surface raw CLI data or cause a fallback', async (t) => {
  const s = await setup(t);
  s.response = { result: 'do not echo this text' };
  await assert.rejects(advise(s.ws, s.options), /구조화 응답/);
  assert.deepEqual(s.order, ['probe', 'debit', 'spawn']);
});

test('a synchronous launch failure does not expose the native environment or attempt a second call', async (t) => {
  const { ws, options, order } = await setup(t);
  ws.childFactory = () => {
    order.push('launch error');
    throw Error('sensitive native error');
  };
  await assert.rejects(advise(ws, options), { message: 'Claude Code 프로세스를 시작하지 못했습니다.' });
  assert.deepEqual(order, ['probe', 'debit', 'launch error']);
  assert.equal(ws.meters.claude.spent, 1);
});

test('strict local validation rejects extra actions, command drafts, controls and inconsistent field types', () => {
  for (const patch of [
    { command: 'x' },
    { action: 'approve' },
    { impact: 'urgent' },
    { consensus: 'false' },
    { done: '' },
    { current: 'x'.repeat(501) },
    { remaining: null },
    { reason: 'token=do-not-display' },
    ...[
      '',
      '/clear',
      '！run',
      'pwsh.exe -c test',
      'Get-Item .',
      'x && y',
      'x\n/exit',
      'x\u202Ey',
      'x\u0000y',
    ].map((next) => ({ next })),
  ])
    assert.throws(() => validate({ ...advice, ...patch }));
  for (const action of ['hold', 'complete']) {
    const data = { ...advice, action, next: '' };
    assert.deepEqual(validate(data), data);
  }
  // An empty goal keeps the current one instead of echoing it.
  for (const goal of ['', ' ']) assert.equal(validate({ ...advice, goal }).goal, '');
});

test('a deferred or non-boolean briefing answer is awaited and never reaches the advisor', async (t) => {
  const { ws, options, order } = await setup(t);
  const d = ws.director;
  await d.command({
    op: 'save',
    revision: d.revision,
    goal: '',
    level: 4,
    direction: options.direction,
  });
  for (const answer of [async () => false, () => 'yes', () => 1])
    await d.command({ op: 'brief', revision: d.revision }, answer);
  assert.deepEqual(order, []);
  await d.command({ op: 'brief', revision: d.revision }, async () => true);
  assert.deepEqual(order, ['probe', 'spawn']);
});
