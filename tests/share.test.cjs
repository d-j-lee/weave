'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { report } = require('../src/core/share.js');

const secret = 'PRIVATE\n## escaped\n![image](private)\u202e';
const now = Date.UTC(2026, 11, 19, 6, 15);
const example = { now, example: true };

function project() {
  return {
    name: secret,
    cwd: secret,
    goal: secret,
    session: secret,
    provider: 'codex',
    active: true,
    phase: 'ready',
    seen: true,
    account: { plan: secret, email: secret },
    otherQuota: { rows: [secret] },
    flight: {
      enabled: true,
      armed: false,
      note: secret,
      config: { direction: secret },
      view: { level: 'normal' },
    },
    policy: { strict: true, limit: 50, charges: [secret] },
    read: 1,
    seq: 8,
    events: [
      { seq: 1, kind: 'Stop' },
      { seq: 2, kind: 'PostToolUse', tool: 'Write' },
      { seq: 3, kind: 'PostToolUseFailure', tool: secret, nested: true },
      { seq: 4, kind: 'PostToolUseFailure', tool: secret },
      { seq: 5, kind: 'PostToolUse', tool: 'Edit', nested: true },
      { seq: 6, kind: 'Note', message: secret },
      { seq: 7, kind: 'ReviewDone' },
      { seq: 8, kind: 'Stop' },
    ],
    criteria: ['verified', 'pending', 'blocked', 'stale'].map((status) => ({
      id: secret,
      title: secret,
      note: secret,
      status,
      proof: secret,
    })),
    tasks: [true, true, false].map((waiting) => ({ waiting, title: secret, reason: secret })),
    testPanel: { rows: [secret] },
    checks: [],
  };
}

function result(failed = 0, skipped = 0) {
  return {
    total: 5,
    passed: 5 - failed - skipped,
    failed,
    skipped,
    node: '24.24.0',
    code: failed ? 1 : 0,
    elapsed: 14,
  };
}

function comparison() {
  return {
    id: secret,
    runId: secret,
    target: secret,
    revision: secret,
    names: [secret, 'file.test.cjs'],
    status: 'passed',
    before: result(2),
    result: result(),
    delta: { fixed: 2, regressed: 0, added: 0, missing: 0 },
  };
}

test('a team report is an allowlist of status facts, isolated from private handoff content', () => {
  const s = project();
  const run = {
    team: true,
    status: 'running',
    awaiting: true,
    id: secret,
    rules: secret,
    feedback: secret,
    nodes: { plan: { data: secret } },
  };
  const snapshot = structuredClone({ s, run });
  for (const key of [
    'terminal',
    'draft',
    'helpers',
    'coach',
    'pins',
    'branch',
    'repo',
    'screen',
    'diff',
  ]) {
    Object.defineProperty(s, key, {
      get() {
        assert.fail('read ' + key);
      },
    });
  }
  const text = report(s, run, { now });
  assert.equal(text, report(s, run, { now }));
  assert.deepEqual({ s, run }, snapshot);
  assert.doesNotMatch(text, /PRIVATE|escaped|\u202e|!\[|\b50\b/);
  for (const label of [
    '## 팀 공유용 요약',
    '2026-12-19 06:15 UTC 기준',
    'Codex · 입력 대기',
    '턴 종료 1회 · 편집 1회 · 실패 기록 1건 · 검토 완료 1건',
    '확인 1/4 · 막힘 1 · 재확인 1 · 미확인 1',
    '진행 가능 1건 · 응답 대기 2건',
    '멀티 세션 협업 · 배정 확인 대기',
    '배정 범위와 검토 조건',
    '비교 검증 필수',
  ]) {
    assert(text.includes(label), label);
  }
});

test('report scopes a comparison to the proposed copy until current files match its target', () => {
  const s = { ...project(), checks: [comparison()], testMatch: 'original' };
  const draft = report(s);
  assert.match(
    draft,
    /변경안 비교 · 선택한 파일 2개 · 통과 · 원본 3\/5 → 변경안 5\/5 · 해소 2 · 현재 원본 유지/
  );
  assert.doesNotMatch(draft, /PRIVATE|file\.test|작업 파일과 일치/);
  s.testMatch = 'target';
  assert.match(report(s), /작업 파일과 일치/);
  s.testMatch = '';
  assert.match(report(s), /작업 파일 대조 전/);
  s.checks[0].status = 'stale';
  assert.match(report(s), /코드 변경으로 재검증 필요/);
  assert.doesNotMatch(report(s), /통과|5\/5/);
});

test('a terminal string, review and invalid evidence cannot substantiate a pass or an approval', () => {
  const s = {
    ...project(),
    terminal: 'PASS approved',
    events: [{ kind: 'PermissionRequest', seq: 8 }],
  };
  const run = { status: 'ready', verdict: 'clear', patchOK: true };
  const initial = report(s, run);
  assert.match(initial, /검증\*\* 기록 없음/);
  assert.doesNotMatch(initial, /권한 확인 대기|승인|통과/);
  for (const edit of [
    { result: undefined },
    { before: undefined },
    { delta: null },
    { names: [] },
    { result: result(1) },
    { result: result(0, 1) },
    { result: { ...result(), code: 1 } },
    { before: { ...result(2), node: '24.3.0' } },
    { delta: { ...comparison().delta, regressed: 1 } },
    { delta: { ...comparison().delta, missing: 1, added: 1 } },
    { result: { ...result(), passed: secret } },
    { result: { ...result(), total: 501, passed: 501 } },
  ]) {
    const text = report({ ...s, checks: [{ ...comparison(), ...edit }] }, run);
    assert.match(text, /판정 근거 미확인/);
    assert.doesNotMatch(text, /통과|PRIVATE/);
  }
});

test('reviewing a failure does not erase it and interrupted runs do not inherit old successes', () => {
  const x = { status: 'failed', reviewed: true, names: ['private'], result: result(2) };
  const s = { checks: [x, { status: 'passed', result: result() }] };
  assert.match(report(s), /작업 파일 검증 · 선택한 파일 1개 · 실패 · 3\/5/);
  x.status = 'incomplete';
  x.result = result(0, 1);
  assert.match(report(s), /검증 불충분 · 4\/5 · 건너뜀 1/);
  for (const status of ['interrupted', 'cancelled', 'error', 'running']) {
    x.status = status;
    assert.doesNotMatch(report(s), /통과|4\/5|5\/5/);
  }
});

test('permissions require a human and outrank quota holds, assignment or tests', () => {
  const s = project();
  s.phase = 'approval';
  s.flight = { enabled: true, armed: true, status: 'parked', view: { level: 'wait', why: secret } };
  const run = { team: true, status: 'running', awaiting: true };
  const text = report(s, run);
  assert.match(text, /터미널에서 권한 요청의 대상과 범위를 직접 확인/);
  assert.match(text, /권한 확인 대기 · 자동 복귀 대기 · 한도 확인 필요/);
  assert.doesNotMatch(text, /PRIVATE|승인/);
  s.active = false;
  assert.match(report(s, run), /구독 여유와 진행 지점/);
  s.flight.view.level = 'normal';
  assert.match(report(s, run), /배정 범위와 검토 조건/);
  assert.doesNotMatch(report(s, { ...run, archived: true }), /배정 확인 대기/);
});

test('activity is bounded and excludes missing, nested, duplicate, read or future entries', () => {
  const events = Array.from({ length: 301 }, (_, i) => ({ seq: i + 1, kind: 'Stop' }));
  const s = { read: 0, seq: 301, events };
  assert.match(report(s), /일부 기록만 집계 · 턴 종료 300회/);
  s.events = [{ seq: 4, kind: 'Stop' }, { seq: 4, kind: 'Stop' }, { seq: 303, kind: 'Stop' }, null];
  assert.match(report(s), /일부 기록만 집계 · 턴 종료 1회/);
  s.read = s.seq;
  assert.match(report(s), /새 기록 없음/);
});

test('untrusted enum values and missing inputs cannot introduce markup or throw', () => {
  const obj = {
    toString() {
      assert.fail('untrusted value coerced');
    },
  };
  for (const payload of [secret, '__proto__', 'constructor', obj, Symbol(), null, NaN, Infinity, 1n]) {
    const s = {
      phase: payload,
      provider: payload,
      seq: payload,
      events: [null],
      checks: [{ status: payload }],
      tasks: [payload],
      criteria: [{ status: payload }],
    };
    const text = report(s, { status: payload }, { now: payload });
    assert.doesNotMatch(text, /PRIVATE|escaped|__proto__|constructor|UTC|undefined|NaN|!\[/);
  }
  assert.equal(report(null, null, null), report());
});

function standalone() {
  const sandbox = {};
  // The same order as src/ui/index.html: share.js reads the shared runtime rule from oversight.js.
  for (const file of ['oversight', 'runway', 'share'])
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/core/' + file + '.js'), 'utf8'), sandbox);
  return sandbox.WeaveShare;
}

test('standalone renderer and Node produce identical snapshots marked as simulations', () => {
  const s = project();
  const text = standalone().report(s, null, example);
  assert.equal(text, report(s, null, example));
  assert.match(text, /오프라인 예시/);
  assert.match(text, /예시 데이터/);
  assert.match(report({ ...s, pilot: { goal: secret } }), /요약 · 실습/);
});

function english(s, run, opts = {}) {
  const text = report(s, run, { ...opts, lang: 'en' });
  assert.match(text, /^## Team update/);
  assert.doesNotMatch(text, /\p{Script=Hangul}|PRIVATE|escaped|file\.test|\u202e|!\[/u);
  // Both views use the same snapshot and the same allowlisted numeric evidence.
  assert.deepEqual(text.match(/\d+/g), report(s, run, opts).match(/\d+/g));
  return text;
}

test('team updates disclose only the current return or output check, in both languages', () => {
  const renderer = standalone();
  const s = project();
  const view = { rows: [{ status: 'fresh', held: 4, label: secret }], level: 'wait', wake: now };
  Object.assign(s.flight, { armed: true, status: 'cooldown', wakeAt: now, view });
  const check = (ko, en) => {
    const text = report(s);
    assert.equal(renderer.report(s), text);
    assert.match(text, ko);
    assert.doesNotMatch(text, /PRIVATE|자동 복귀 대기|복귀 예정/);
    assert.match(english(s), en);
  };
  check(/복귀 보류 · 협업 보호분/, /on hold for shared capacity/);
  delete view.rows[0].held;
  assert.match(report(s), /자동 복귀 대기/);
  view.rows[0].status = 'stale';
  check(/복귀 보류 · 조건 변경/, /on hold pending a usage check/);
  s.flight.status = 'parked';
  assert.match(report(s), /자동 복귀 대기/);
  s.flight.status = 'active';
  s.flight.confirming = true;
  check(/요청 출력 확인 중/, /Checking local request output/);
});

test('English reports preserve snapshot counts and privacy while Korean remains the exact default', () => {
  const s = { ...project(), checks: [comparison()], testMatch: 'original' };
  const run = { status: 'running', team: true, awaiting: true, id: secret, goal: secret };
  const text = english(s, run, example);
  for (const label of [
    'Offline demo',
    '2026-12-19 06:15 UTC',
    'Check the scope of each assignment',
    '1 turn ended · 1 edit · 1 failure recorded · 1 review completed',
    '1/4 verified · 1 blocked · 1 to recheck · 1 pending',
    '1 actionable · 2 awaiting a response',
    'Multi-session team · Awaiting assignment review',
    '2 files selected · Passed',
    'Baseline 3/5 → proposed 5/5 · 2 fixed',
    'Working files still match the original',
    'This update uses simulated data.',
  ])
    assert(text.includes(label), label);
  const defaultText = report(s, run, example);
  for (const lang of [
    'ko',
    'EN',
    'en-US',
    secret,
    Symbol(),
    {
      toString() {
        assert.fail();
      },
    },
  ]) {
    assert.equal(report(s, run, { ...example, lang }), defaultText);
  }
  assert.equal(standalone().report(s, run, { ...example, lang: 'en' }), text);
});

test('English prioritizes human review and never converts a test summary into permission', () => {
  const s = {
    ...project(),
    phase: 'approval',
    problem: secret,
    pilot: { goal: secret },
    flight: { enabled: true, armed: true, status: 'parked', view: { level: 'wait', why: secret } },
    checks: [{ status: 'failed', names: [secret], result: result(2) }],
  };
  const run = { status: 'ready', verdict: 'block', feedback: secret };
  const text = english(s, run);
  assert.match(text, /Practice project/);
  assert.match(text, /Check the target and scope of the permission request/);
  assert.match(
    text,
    /Awaiting permission review · Waiting to resume automatically · Check usage limits/
  );
  assert.match(text, /Patch blocked/);
  assert.match(text, /1 file selected · Failed · 3\/5/);
  assert.doesNotMatch(text, /approved|Passed/i);
  s.phase = 'busy';
  assert.match(english(s, run), /Check the session connection/);
  delete s.problem;
  assert.match(english(s, run), /Check the remaining subscription allowance/);
  s.flight.view.level = 'normal';
  assert.match(english(s, run), /Review the reasons for blocking/);
  assert.match(english(s), /Reproduce the failing tests/);
  s.checks = [{ ...comparison(), result: result(0, 1) }];
  assert.match(english(s), /Insufficient evidence/);
  assert.doesNotMatch(english(s), /Passed/);
});

test('English status branches handle limited history, stale tests and privacy-safe fallback labels', () => {
  const s = project();
  s.events = s.events.slice(-2);
  for (const status of [
    'running',
    'interrupted',
    'error',
    'stale',
    'incomplete',
    'cancelled',
    'constructor',
    secret,
  ]) {
    const text = english({ ...s, checks: [{ ...comparison(), status }] }, { status, reference: true });
    assert.match(text, /Partial history/);
    assert.doesNotMatch(text, /Passed/);
  }
  const r = { status: 'ready', applied: true };
  assert.match(
    english({ ...s, checks: [comparison()], testMatch: 'target' }, r),
    /Working files match the tested copy/
  );
  assert.match(english({ ...s, criteria: [] }, { ...r, stale: true }), /Source files changed/);
  assert.match(
    english({ ...s, criteria: [{ status: 'stale' }] }, r),
    /Check whether the earlier evidence/
  );
  assert.match(english({ ...s, criteria: [{ status: 'pending' }] }, r), /Link evidence/);
  assert.match(english(null, null), /Counts unavailable/);
});
