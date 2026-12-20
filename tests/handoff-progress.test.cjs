'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../src/core/handoff.js');
const O = require('../src/core/oversight.js');
const { report } = require('../src/core/share.js');

const now = Date.UTC(2026, 11, 19, 7, 16);
const secret = 'PRIVATE\nproject';
const id = 'case-1';
const run = { id: 'run-1', checkId: id, status: 'ready' };
const meta = (failed) => ({
  node: '24.24.0',
  total: 5,
  passed: 5 - failed,
  failed,
  skipped: 0,
  code: Number(failed > 0),
  elapsed: 12,
});
const comparison = () => ({
  id,
  runId: run.id,
  time: now,
  entry: 'PRIVATE.js',
  names: ['PRIVATE.js', 'PRIVATE.test.js'],
  revision: 'a'.repeat(64),
  target: 'b'.repeat(64),
  before: meta(2),
  result: meta(0),
  delta: { fixed: 2, regressed: 0, missing: 0, added: 0 },
  status: 'passed',
});
const project = () => ({
  seq: 3,
  read: 2,
  events: [],
  active: true,
  seen: true,
  session: 'a',
  provider: 'claude',
  routing: { scope: 'personal', kind: 'personal', epoch: 0 },
  phase: 'ready',
  criteria: [
    { status: 'verified', title: secret, note: secret, proof: { id, revision: secret } },
    { status: 'verified', title: secret, note: secret, source: { name: secret } },
    { status: 'verified', title: secret, note: secret },
    { status: 'stale', title: secret, source: { name: secret }, note: secret },
  ],
  tasks: [{ id: 't', title: secret, reason: secret, waiting: true }],
  checks: [comparison()],
  testMatch: 'original',
  director: {
    history: [{ actor: 'pilot', at: now, choice: secret, reason: secret, outcome: secret }],
    decision: { next: secret },
    direction: secret,
    note: secret,
    revision: 12,
    armed: true,
  },
  flight: { enabled: false, armed: false, view: { level: 'wait', why: secret } },
  goal: secret,
  cwd: secret,
  notes: secret,
});

test('the opt-in handoff checkpoint separates verification, evidence types and review, without exporting policy or authority', () => {
  const s = project();
  const frozen = structuredClone(s);
  const text = H.checkpoint(s, { now });
  assert.deepEqual(s, frozen);
  assert.match(text, /확인 근거 · 테스트 연결 1건 · 파일 연결 1건 · 직접 판단 1건/);
  assert.match(text, /3\/4 확인 · 재확인 1/);
  assert.match(text, /최근 검증 · 변경안 비교 · 통과 · 3\/5 → 5\/5/);
  assert.match(text, /현재 원본 · 변경안 미적용/);
  assert.match(text, /통과한 사본과 현재 작업 파일을 대조/);
  assert.match(text, /구독 한도 · 자동 진행 전/);
  assert.match(text, /최근 판단 · 오토파일럿 · 2026-12-19 07:16 UTC/);
  assert.match(text, /실행 권한이 없습니다/);
  assert.doesNotMatch(text, /PRIVATE|case-1|run-1|aaaaa|bbbbb/);
  s.testMatch = 'target';
  assert.match(H.checkpoint(s), /이전 근거를 다시 확인하세요/);
  s.criteria.pop();
  assert.match(H.checkpoint(s), /완료 기준과 남은 업무의 범위를 대조/);
  s.tasks = [];
  assert.match(H.checkpoint(s), /인수 대상을 최종 확인/);
  s.director.interruption = { stage: 'turn', at: now, used: 1, limit: 5 };
  assert.match(H.checkpoint(s), /중복 실행 전에/);
  s.pendingPermission = true;
  assert.match(H.checkpoint(s), /권한 요청 범위/);
  assert.match(H.draft(s, { files: [] }), /권한 확인 필요/);
  assert.doesNotMatch(H.draft(s, { files: [] }), /검증·개입 상태/);
});

test('a test status alone never carries a bad comparison across a restart as passed', () => {
  const x = comparison();
  assert.equal(O.restore({ checks: [x] }).checks[0].status, 'passed');
  for (const bad of [
    { before: undefined },
    { delta: undefined },
    { before: { ...meta(2), code: 0 } },
    { before: { ...meta(2), node: '24.1.0' } },
    { before: { ...meta(2), skipped: 1, passed: 2 } },
    { delta: { ...x.delta, added: 1, missing: 1 } },
    { delta: { ...x.delta, regressed: 1 } },
    { delta: { ...x.delta, fixed: 1 } },
    { runId: '' },
  ]) {
    const record = { ...x, ...bad, reviewed: true };
    const restored = O.restore({ checks: [record] });
    assert.equal(restored.checks[0].status, 'incomplete');
    assert(O.attention(restored));
    assert(O.gate(restored, run));
    assert.match(H.checkpoint({ checks: [record] }), /불충분/);
    assert.doesNotMatch(
      H.draft({ checks: [record], events: [], seq: 0, read: 0 }, { files: [] }),
      /통과/
    );
  }
  const s = project();
  s.checks = [{ status: 'passed', names: [secret] }];
  assert.match(H.checkpoint(s), /판정 근거 미확인/);
  assert.doesNotMatch(H.checkpoint(s), /통과|PRIVATE/);
  s.checks = [{ ...x, status: 'running' }];
  assert.match(H.checkpoint(s), /검증 중/);
  assert.doesNotMatch(H.checkpoint(s), /예기치 않은 중단|5\/5/);
});

test('frozen private draft detects edits, file scope and late decisions independently of terminal redraws', () => {
  const s = project();
  const r = { ...run },
    watch = H.watch(s, r);
  s.terminal = secret;
  s.flight.view.used = 99;
  s.director.history[0].choice = secret;
  assert.deepEqual(watch(s, r), []);
  s.goal = 'new';
  s.tasks[0].waiting = false;
  s.criteria[0].status = 'stale';
  s.testMatch = 'target';
  r.applied = true;
  s.pendingPermission = true;
  s.director.revision++;
  s.seq++;
  assert.deepEqual(watch(s, r), [
    '목표',
    '완료 기준',
    '할 일',
    '검증',
    '위임 검토',
    '세션',
    '개입',
    '기록',
  ]);
  const fresh = H.watch(s, r);
  s.checks[0].reviewed = true;
  assert.deepEqual(fresh(s, r), ['검증']);
  s.flight.view.level = 'normal';
  assert.deepEqual(fresh(s, r), ['검증', '개입']);
  assert.doesNotMatch(H.checkpoint(s), /구독 한도 ·/);
  assert.doesNotMatch(watch(s, r).join(), /PRIVATE/);
});

test('handoff changes follow the return decision and output check, not every meter reading', () => {
  const s = project();
  s.director.armed = false;
  const row = { status: 'fresh', held: 0, label: secret };
  const view = { level: 'wait', wake: now + 60000, rows: [row], why: secret };
  s.flight = { armed: true, enabled: true, status: 'cooldown', note: secret, view, wakeAt: view.wake };
  const wait = H.watch(s);
  row.held = 4;
  assert.deepEqual(wait(s), ['개입']);
  const check = (text) => {
    for (const note of [H.checkpoint(s), H.resume(s)]) {
      assert.ok(note.includes('자동 개입 · ' + text));
      assert.doesNotMatch(note, /PRIVATE|세션 자동 진행 예약 중/);
    }
  };
  check('복귀 보류 · 협업 보호분');
  const held = H.watch(s);
  row.held = 8;
  assert.deepEqual(held(s), []);
  row.held = 0;
  assert.deepEqual(held(s), ['개입']);
  assert.deepEqual(wait(s), []);
  view.wake += 60000;
  assert.deepEqual(wait(s), ['개입']);
  check('복귀 보류 · 조건 변경');
  const beforeCancel = H.watch(s);
  Object.assign(s.flight, { armed: false, status: 'hold', wakeReview: true });
  assert.deepEqual(beforeCancel(s), ['개입']);
  check('자동 복귀 해제');
  assert.match(H.checkpoint(s), /다시 승인/);
  assert.match(report(s), /자동 복귀 해제/);
  assert.match(report(s, null, { lang: 'en' }), /New approval required/);
  Object.assign(s.flight, { armed: true, wakeReview: false });
  s.director.armed = true;
  s.flight.status = 'active';
  s.phase = 'busy';
  const active = H.watch(s);
  s.flight.confirming = true;
  assert.deepEqual(active(s), ['개입']);
  check('요청 출력 확인 중');
  const pending = H.watch(s);
  s.flight.confirming = false;
  assert.deepEqual(pending(s), ['개입']);
  assert.match(H.checkpoint(s), /프로젝트 위임 중/);
});

test('private handoff stays with its original project, provider, login epoch, scope and session', () => {
  const s = project(),
    key = H.boundary(s);
  for (const change of [
    { session: 'b' },
    { cwd: 'other' },
    { provider: 'codex' },
    { routing: { ...s.routing, epoch: 1 } },
    { routing: { ...s.routing, scope: 'work' } },
    { routing: { ...s.routing, kind: 'company' } },
  ])
    assert.notEqual(H.boundary({ ...s, ...change }), key);
  assert.equal(H.boundary({ ...s, routing: { ...s.routing, locked: true } }), key);
  const c = { ...s, provider: 'codex', account: { state: 'connected' } };
  assert.notEqual(H.boundary(c), H.boundary({ ...c, account: { state: 'login' } }));
});

test('team snapshots describe the project grant and interruption separately from the PTY with fixed phrases only', () => {
  const s = project();
  for (const key of ['history', 'direction', 'note', 'decision']) {
    Object.defineProperty(s.director, key, {
      get() {
        assert.fail('read ' + key);
      },
    });
  }
  const english = () => report(s, null, { lang: 'en' });
  assert.match(report(s), /프로젝트 위임 중 · 한도 확인 필요/);
  assert.match(english(), /Project delegation active · Check usage limits/);
  assert.doesNotMatch(english(), /No automatic continuation scheduled|PRIVATE/);
  s.director.armed = false;
  s.director.interruption = { stage: secret, at: now, used: 1, limit: 5 };
  assert.match(report(s), /중복 실행을 피하려면/);
  assert.match(english(), /Previous delegation interrupted/);
  assert.doesNotMatch(english(), /PRIVATE/);
  s.pendingPermission = true;
  assert.match(report(s), /권한 요청의 대상/);
  assert.match(english(), /Check the target and scope of the permission/);
  delete s.director.interruption;
  s.pendingPermission = false;
  s.director.needsReview = true;
  assert.match(english(), /Review the last intervention/);
});

test('a private note cannot inject Unicode paragraph breaks or directional markers into the draft', () => {
  const text = H.draft(
    {
      seq: 1,
      read: 0,
      goal: '시작\u2028목표\u2029항목',
      events: [{ seq: 1, kind: 'Note', message: '판단\u061c\u200f마침' }],
    },
    { files: [] }
  );
  assert.doesNotMatch(text, /[\u2028\u2029\p{Bidi_Control}]/u);
});

test('resume plan scopes an interrupted run by stage, debit and verification without reading project text', () => {
  const s = project();
  s.director.armed = false;
  s.director.interruption = { stage: 'turn', at: now, used: 2, limit: 5 };
  s.flight.point = { same: true, time: now, config: { direction: secret } };
  s.tasks.push({ waiting: false, title: secret });
  for (const [obj, fields] of [
    [s, ['events', 'goal', 'cwd', 'session', 'notes', 'terminal']],
    [s.director, ['decision', 'direction', 'note']],
    [s.director.history[0], ['reason', 'choice', 'outcome']],
    ...s.criteria.map((c) => [c, ['title', 'note']]),
    ...s.tasks.map((task) => [task, ['title', 'reason']]),
  ]) {
    for (const key of fields)
      Object.defineProperty(obj, key, {
        get() {
          assert.fail('inspected ' + key);
        },
      });
  }
  const draft = H.resume(s, { now, example: true });
  assert.match(draft, /예시 검증·개입 상태/);
  assert.match(draft, /진행 가능 1건 · 응답 대기 1건/);
  assert.match(draft, /2026-12-19 07:16 UTC · 자동 턴 요청 · 승인 5회 중 2회 차감 기록/);
  assert.match(draft, /중복 실행을 피할 대조 방법/);
  assert.match(draft, /권한 승인과 외부 전송은 하지 마세요/);
  assert.doesNotMatch(draft, /PRIVATE|case-1|run-1|aaaaa|bbbbb|같은 목표와 세션의 진행 기록/);
  for (const stage of ['waiting', 'advising', 'starting', 'attached']) {
    s.director.interruption.stage = stage;
    assert.doesNotMatch(H.resume(s, { now }), /단계 미확인/);
  }
  s.director.interruption = { stage: secret, at: secret, used: 13, limit: 5 };
  const unknown = H.resume(s, { now, titles: 'false' });
  assert.match(unknown, /시각 미확인 · 단계 미확인/);
  assert.doesNotMatch(unknown, /PRIVATE|차감 기록/);
  delete s.director.interruption;
  assert.match(H.resume(s, { now }), /같은 목표와 세션의 진행 기록/);
  s.flight.point.same = false;
  assert.doesNotMatch(H.resume(s, { now }), /같은 목표와 세션의 진행 기록/);
});

test('optional resume labels quote one task and one unmet criterion without notes, replies or a second task', () => {
  const s = project();
  s.goal = '잠금 확인\n🔐\u202e';
  s.criteria.push({ title: '우선 검증할 기준', status: 'blocked', note: secret });
  s.tasks.push(
    { waiting: false, title: '권한 "검토"', reason: secret },
    { waiting: false, title: secret }
  );
  const before = structuredClone(s);
  const minimal = H.resume(s, { now });
  assert.doesNotMatch(minimal, /잠금|우선 검증|PRIVATE|검토/);
  const titled = H.resume(s, { now, titles: true });
  assert.match(titled, /목표 · "잠금 확인 🔐"/);
  assert.match(titled, /먼저 확인할 기준 · "우선 검증할 기준"/);
  assert.ok(titled.includes('다음 업무 · ' + JSON.stringify(s.tasks[1].title)));
  assert.doesNotMatch(titled, /PRIVATE|\p{Bidi_Control}/u);
  assert.deepEqual(s, before);
  s.goal = s.criteria.at(-1).title = s.tasks[1].title = '😇'.repeat(30000);
  const capped = H.resume(s, { now, titles: true });
  assert.ok(capped.length < 2048 && capped.isWellFormed());
});

test('a resumed plan locates outstanding work using the latest live review and authority', () => {
  const s = project();
  const run = { status: 'ready', verdict: 'block', patchOK: false, reason: secret };
  assert.match(H.resume(s, { run }), /적용이 차단/);
  run.stale = true;
  assert.match(H.resume(s, { run }), /변경안의 원본/);
  run.awaiting = true;
  assert.match(H.resume(s, { run }), /담당 범위/);
  run.archived = true;
  assert.match(H.resume(s, { run }), /통과한 사본/);
  s.pendingPermission = true;
  run.archived = false;
  assert.match(H.resume(s, { run }), /권한 요청 범위/);
  assert.doesNotMatch(H.resume(s, { run }), /PRIVATE/);
});

test('review drift detects same-count Git changes, hidden verdict transitions and checkpoint replacement', () => {
  const s = project();
  const review = { status: 'ready', verdict: 'clear' };
  const repo = { branch: secret, files: [{ name: secret, status: 'M' }] };
  s.director.interruption = { stage: 'starting', at: now, used: 1, limit: 3 };
  const watch = H.watch(s, review, repo);
  assert.deepEqual(watch(s, review, structuredClone(repo)), []);
  repo.files[0].name = 'changed';
  assert.deepEqual(watch(s, review, repo), ['Git']);
  repo.files[0].name = secret;
  repo.files[0].status = 'A';
  review.verdict = 'block';
  s.director.interruption.stage = 'turn';
  s.checks[0].delta.added = 1;
  assert.deepEqual(watch(s, review, repo), ['검증', '위임 검토', '개입', 'Git']);
  assert.doesNotMatch(watch(s, review, repo).join(), /PRIVATE/);
});
