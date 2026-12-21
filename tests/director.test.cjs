'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const D = require('../src/core/director.js');

const idle = {
  provider: 'claude',
  routing: { scope: 'personal', kind: 'personal', privateClaude: true },
  goal: '응답 지연 줄이기',
  phase: 'idle',
  active: false,
  flight: { view: { level: 'normal' } },
};
const active = {
  ...idle,
  session: 'previous',
  active: true,
  phase: 'ready',
  seen: true,
  flight: { enabled: true, view: { level: 'normal' } },
};
const policy = { direction: '같은 부하로 검증해 줘.\n실패하면 원인부터 점검해 줘.' };
const ctx = { now: 200000000, armed: true };
const advice = {
  goal: '95백분위 지연을 줄이기',
  done: '측정 환경 준비',
  current: '비교 준비',
  remaining: '검증 진행',
  action: 'continue',
  impact: 'low',
  consensus: false,
  reason: '같은 부하에서 반복 비교가 필요합니다.',
  next: '비교 측정하세요.',
};
const decide = (patch = {}, extra = {}, level) =>
  D.evaluate({ ...active, ...patch }, { ...policy, level }, { ...ctx, ...extra });

test('direction preserves Korean paragraphs, rejects unsafe settings and discards execution flags', () => {
  assert.deepEqual(D.options(), { direction: '', level: 4 });
  assert.deepEqual(D.options({ direction: ' 가\r\n나 ', armed: true }), {
    direction: '가\n나',
    level: 4,
  });
  assert.equal(D.options({ direction: '가'.repeat(2400) }).direction.length, 2400);
  for (const level of [-1, 5, '4', null, 2.5]) assert.throws(() => D.options({ level }));
  for (const direction of ['가'.repeat(2401), '\x1b', '\u202e', '\u2069', '\ud800', 42])
    assert.throws(() => D.options({ direction }));
  for (const bad of [null, true, 'text', []]) assert.throws(() => D.options(bad));
  assert.equal(D.levels.length, 5);
});

test('default autonomy cannot grant consent or silently create a goal', () => {
  const missing = Object.freeze({ ...idle, goal: '' });
  const draft = D.evaluate(missing, policy, ctx);
  assert.equal(draft.action, 'ask');
  assert.equal(draft.auto, false);
  assert.equal(draft.proposedGoal, policy.direction.split('\n')[0]);
  assert.equal(D.evaluate(missing, policy, { ...ctx, advice }).proposedGoal, advice.goal);
  // Without a saved goal, an empty advised goal keeps the direction draft.
  assert.equal(
    D.evaluate(missing, policy, { ...ctx, advice: { ...advice, goal: '' } }).proposedGoal,
    policy.direction.split('\n')[0]
  );
  assert.equal(missing.goal, '');
  assert.equal(D.evaluate(idle, {}, ctx).action, 'hold');
  assert.equal(D.evaluate(idle, policy).auto, false);
  assert.equal(D.evaluate(idle, { ...policy, armed: true }).auto, false);
  assert.equal(decide({}, { armed: 1 }).auto, false);
});

test('graded initiative distinguishes first launch, resume, ready turn, and wait', () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((level) => decide({}, {}, level).auto),
    [false, false, false, true, true]
  );
  assert.equal(decide({}, {}, 0).action, 'wait');
  assert.equal(decide({}, {}, 1).action, 'continue');
  assert.equal(decide({}, {}, 2).consensus, true);
  const first = D.evaluate(idle, policy, ctx);
  assert.equal(first.action, 'start');
  assert.equal(first.impact, 'medium');
  assert.equal(first.auto, true);
  assert.equal(D.evaluate(idle, { ...policy, level: 3 }, ctx).consensus, true);
  const resume = D.evaluate({ ...idle, session: 'previous' }, { ...policy, level: 3 }, ctx);
  assert.equal(resume.action, 'resume');
  assert.equal(resume.auto, true);
  assert.equal(decide().action, 'continue');
  assert.equal(decide({ phase: 'busy' }, { trigger: 'failure' }).action, 'wait');
  assert.equal(decide({ phase: 'busy' }).auto, false);
  assert.equal(decide({}, { trigger: 'failure' }).action, 'investigate');
  assert.equal(decide({}, { trigger: 'failure' }, 3).auto, false);
});

test('only the verified Claude route may advance, even before any session exists', () => {
  for (const patch of [
    { provider: 'codex' },
    { routing: undefined },
    { routing: { scope: 'unset', kind: 'personal', privateClaude: true } },
    { routing: { scope: 'work', kind: 'personal', privateClaude: true } },
    { routing: { scope: 'personal', kind: 'company', privateClaude: true } },
    { routing: { scope: 'work', kind: 'company', privateClaude: false } },
    { routing: { scope: 'work', kind: 'unknown', privateClaude: true } },
    { active: undefined },
    { phase: 'checking' },
  ])
    assert.equal(D.evaluate({ ...idle, ...patch }, policy, { ...ctx, advice }).auto, false);
  const work = { ...idle, routing: { scope: 'work', kind: 'company', privateClaude: true } };
  assert.equal(D.evaluate(work, policy, ctx).auto, true);
});

test('subscription, one-day project budget, and short verification are separate decisions', () => {
  for (const level of [undefined, 'unknown', 'limited', 'wait', 'short']) {
    assert.equal(D.evaluate({ ...idle, flight: { view: { level } } }, policy, ctx).auto, false);
  }
  assert.equal(
    decide({ flight: { enabled: true, view: { level: 'normal', unverified: true } } }).auto,
    false
  );
  const short = decide({ flight: { enabled: true, view: { level: 'short' } } }, { advice });
  assert.equal(short.action, 'investigate');
  assert.match(short.next, /변경 없이/);
  assert.equal(short.auto, true);
  const state = { policy: { limit: 1, charges: [{ time: ctx.now }] } };
  assert.equal(decide(state).auto, false);
  assert.equal(decide(state, { now: ctx.now + 86400000 }).auto, true);
});

test('an armed flight cannot be duplicated and its stop guard survives advisor approval', () => {
  const flight = { ...active.flight, armed: true };
  assert.equal(decide({ flight }).auto, false);
  assert.equal(decide({ flight }, { trigger: 'stop' }).auto, true);
  assert.equal(decide({ flight }, { directed: true }).auto, true);
  const busy = { phase: 'busy', flight };
  assert.equal(decide(busy, { trigger: 'stop' }).auto, false);
  assert.equal(decide(busy, { directed: true }).auto, false);
  assert.equal(decide(busy, { directed: true, trigger: 'stop' }).auto, true);
  for (const change of [
    { intent: { progress: false } },
    { intent: { finish: true } },
    { intent: { failed: true, handled: true } },
    { status: 'parked' },
    { status: 'cooldown' },
    { status: 'waking' },
  ])
    assert.equal(decide({ flight: { ...flight, ...change } }, { trigger: 'stop', advice }).auto, false);
});

test('permission, observed lifecycle, competing jobs and watch-only directions take precedence', () => {
  for (const fields of [
    { pendingPermission: true },
    { phase: 'approval' },
    { problem: 'private' },
    { phase: 'failed' },
    { seen: false },
    { observerMuted: true },
    { session: null },
    { checking: true },
    { phase: 'ending' },
    { flight: { ...active.flight, enabled: false } },
    { armed: true },
    { coach: { until: 1 } },
    { coach: { result: { decision: 'human' } } },
    { coach: { global: { mode: 'watch' } } },
    { coach: { override: { direction: '관찰만' } } },
    { coach: { status: 'working' } },
    { helpers: [{ status: 'running' }] },
    { checks: [{ status: 'running' }] },
    { checks: [{ status: 'failed' }] },
    { criteria: [{ status: 'blocked', title: '권한' }] },
    { criteria: [{ status: 'stale', title: '파일' }] },
    { tasks: [{ waiting: true, title: '답변' }] },
  ])
    assert.equal(decide(fields, { advice }).auto, false, JSON.stringify(fields));
  for (const run of [
    { status: 'ready' },
    { status: 'failed' },
    { status: 'running' },
    { awaiting: true },
  ])
    assert.equal(decide({}, { run, advice }).auto, false);
  assert.equal(decide({}, { run: { status: 'ready', archived: true } }).auto, true);
  for (const direction of [
    '관찰만 해 줘',
    'do not intervene',
    '먼저 물어봐',
    '운영 서버에 배포',
    'git push',
  ])
    assert.equal(D.evaluate(active, { direction }, { ...ctx, advice }).auto, false);
});

test('briefing uses verified titles, check scope and current main turn without private text', () => {
  const state = {
    criteria: [
      { status: 'verified', title: '입력 고정', note: 'private' },
      { status: 'pending', title: '지연 확인' },
    ],
    tasks: [
      { title: '의견 수집', waiting: true, reason: 'private' },
      { title: '부하 비교', waiting: false },
    ],
    checks: [{ status: 'passed', id: 'check', result: { passed: 4, total: 4 } }],
    testMatch: 'original',
    coach: { since: 2 },
    events: [
      { seq: 1, kind: 'PostToolUseFailure' },
      { seq: 2, kind: 'PostToolUse', tool: 'Edit' },
      { seq: 3, kind: 'PostToolUseFailure', provider: 'codex' },
      { seq: 4, kind: 'PostToolUseFailure', nested: true },
      { seq: 5, kind: 'Note', message: 'private' },
    ],
  };
  const decision = decide(state);
  assert.equal(decision.action, 'continue');
  assert.match(decision.done, /입력 고정.*4\/4.*변경안 미적용/);
  assert.match(decision.current, /입력 대기.*편집 1회/);
  assert.match(decision.remaining, /지연 확인.*부하 비교.*대기 1건/);
  assert.match(decision.next, /변경을 검증/);
  assert.doesNotMatch(JSON.stringify(decision), /private|실패/);
  assert.equal(
    decide({ ...state, events: [...state.events, { seq: 6, kind: 'PostToolUseFailure' }] }).action,
    'investigate'
  );
});

test('completion and advisor claims stay distinct, open work needs a disposition', () => {
  const complete = { criteria: [{ status: 'verified', title: '완료' }] };
  assert.equal(decide(complete).action, 'complete');
  assert.equal(decide(complete).auto, false);
  assert.equal(decide({ ...complete, tasks: [{ title: '후속' }] }).consensus, true);
  assert.equal(decide({ ...complete, checks: [{ status: 'failed' }] }).action, 'ask');
  const claim = decide({}, { advice: { ...advice, action: 'complete', next: '' } });
  assert.equal(claim.action, 'ask');
  assert.equal(claim.auto, false);
  assert.match(claim.done, /완료 근거 없음.*Claude 의견/);
  assert.equal(claim.proposedGoal, advice.goal);
});

test('advisor may narrow the decision but never raises autonomy or replaces user facts', () => {
  assert.equal(D.valid(advice), true);
  for (const a of [
    null,
    [],
    {},
    { ...advice, action: 'send' },
    { ...advice, reason: '' },
    { ...advice, consensus: 'no' },
    { ...advice, next: '\x00' },
    { ...advice, done: 'a'.repeat(501) },
  ])
    assert.equal(D.valid(a), false);
  for (const patch of [
    { action: 'hold' },
    { action: 'ask' },
    { action: 'other' },
    { consensus: true },
    { impact: 'high' },
    { next: '배포' },
  ])
    assert.equal(decide({}, { advice: { ...advice, ...patch } }).auto, false);
  assert.equal(decide({}, { advice: { ...advice, impact: 'medium' } }, 3).auto, false);
  assert.equal(decide({}, { advice: { ...advice, action: 'investigate' } }).action, 'investigate');
  assert.equal(decide({}, { advice, armed: false }).auto, false);
  assert.equal(decide({}, { advice }, 1).auto, false);
  const { evidence } = decide({}, { advice: { ...advice, reason: '검'.repeat(500) } });
  assert.ok(evidence.length <= 8 && evidence.every((x) => x.length <= 400));
});

test('billing as the subject of a test is distinct from initiating a payment', () => {
  assert.equal(decide({ goal: '결제 재시도 시 중복 승인 방지 및 회귀 테스트' }).auto, true);
  assert.equal(decide({ goal: '실제 결제를 진행해 줘' }).consensus, true);
  assert.equal(decide({ tasks: [{ title: '운영 서버에 반영', waiting: false }] }).impact, 'high');
});

test('a standalone prohibition preserves unrelated progress but never clears an actual risk', () => {
  const direction = '지연을 측정해 줘.\n운영 배포 금지.';
  const restricted = D.evaluate(active, { direction }, ctx);
  assert.equal(restricted.auto, true);
  assert.ok(restricted.evidence.some((x) => x.includes('금지 조건')));
  for (const field of [
    { goal: '운영 배포' },
    { tasks: [{ title: '배포', waiting: false }] },
    { criteria: [{ title: '배포 성공', status: 'pending' }] },
  ])
    assert.equal(D.evaluate({ ...active, ...field }, { direction }, ctx).consensus, true);
  assert.equal(
    D.evaluate(active, { direction }, { ...ctx, advice: { ...advice, next: '지금 배포' } }).consensus,
    true
  );
  for (const rule of [
    '배포 금지 해제',
    '검증 후 배포',
    '배포 전 승인',
    '배포하지 마, 단 배포 예외 허용',
    'do not deploy except today',
  ])
    assert.equal(D.evaluate(active, { direction: rule }, ctx).consensus, true);
});

test('a blocked decision identifies the relevant control without parsing Korean labels', () => {
  for (const [state, target] of [
    [{ phase: 'approval' }, 'terminal'],
    [{ checks: [{ status: 'failed' }] }, 'checks'],
    [{ criteria: [{ title: '재검증', status: 'stale' }] }, 'criteria'],
    [{ routing: null }, 'provider'],
    [{ coach: { global: { mode: 'watch' } } }, 'coach'],
    [{ tasks: [{ title: '응답', waiting: true }] }, 'tasks'],
    [{ flight: { enabled: true, view: { level: 'wait' } } }, 'limits'],
  ])
    assert.equal(decide(state).target, target);
  assert.equal(decide({}, { run: { awaiting: true } }).target, 'board');
  assert.equal(decide().target, undefined);
});

test('renderer and host use the same projection, with no recursive director snapshot', () => {
  const sandbox = vm.createContext({});
  for (const file of ['oversight', 'criteria', 'lens', 'director'])
    vm.runInContext(fs.readFileSync(require.resolve('../src/core/' + file + '.js'), 'utf8'), sandbox);
  const state = {
    ...active,
    get director() {
      throw Error('recursion');
    },
  };
  const output = sandbox.WeaveDirector.evaluate(state, policy, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(output)), D.evaluate(state, policy, ctx));
});
