'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/core/mission.js');
const R = require('../src/core/runway.js');
const D = require('../src/core/director.js');
const { Meter } = require('../src/core/meter.cjs');
const now = Date.UTC(2026, 11, 20, 3, 0, 0);
function project(used = 32, weekly = 50) {
  const meter = new Meter('claude');
  meter.sample(
    {
      five_hour: { used_percentage: used, resets_at: now / 1000 + 3600 },
      seven_day: { used_percentage: weekly, resets_at: now / 1000 + 3600 * 24 },
    },
    now
  );
  const state = {
    active: false,
    phase: 'idle',
    goal: '링크 검토',
    provider: 'claude',
    director: { enabled: true },
    routing: { scope: 'personal', kind: 'personal', privateClaude: true },
    flight: { view: meter.view(15, now) },
    tasks: [],
    criteria: [],
    events: [],
    policy: { charges: [], limit: 10 },
  };
  return { meter, state };
}
const draft = { goal: '링크 검토', direction: '안내서의 대상 파일을 확인한다.', level: 4, limit: 5 };
const estimate = (s, x = {}, run) => M.estimate(s, { ...draft, ...x }, run, now);
test('draft projections debit the assessment before both windows, without mutating evidence or scheduling requests', () => {
  const { state } = project();
  const before = structuredClone(state);
  const plan = estimate(state);
  assert.deepEqual([plan.coach, plan.normal, plan.short], [1, 4, 0]);
  assert.match(plan.why, /첫 요청/);
  assert.equal(estimate(state, { limit: 1 }).normal, 0);
  assert.equal(estimate(state, { level: 0 }).coach, 0);
  for (const level of [1, 2, 3]) assert.equal(estimate(state, { level }).normal, 0);
  for (const direction of ['운영 서버에 배포', '외부 전송 후 검토', '매번 승인 필수'])
    assert.equal(estimate(state, { direction }).normal, 0);
  assert.equal(estimate(state, { direction: '대상 파일 확인. 운영 배포 금지.' }).normal, 4);
  assert.deepEqual(before, state);
});
test('normal projections agree with sequential meter debits across strict margins and a learned override', () => {
  for (const used of [0, 54, 60, 63.9, 65, 66, 68, 75, 76, 77, 83]) {
    for (const weekly of [50, 73, 79, 82.75, 84]) {
      const { state, meter } = project(used, weekly);
      const floor = [12, 2.5];
      state.flight.view = meter.view(15, now, floor);
      const x = estimate(state, { limit: 10 });
      const expected = [0, 0, 0];
      const view = () => meter.view(15, now, floor);
      if (view().level === 'normal' && view().actions.find((a) => a.kind === 'coach').ok) {
        meter.take('coach', 15, now, floor);
        expected[0]++;
        if (view().level === 'normal') {
          while (expected[1] < 9 && view().level === 'normal') {
            meter.take('normal', 15, now, floor);
            expected[1]++;
          }
          if (expected[1] < 9 && view().level === 'short') expected[2]++;
        }
      }
      assert.deepEqual([x.coach, x.normal, x.short], expected, JSON.stringify({ used, weekly }));
    }
  }
});
test('hidden holds, clock drift, old observations, lost provider, and project budget cannot increase the estimate', () => {
  const { state } = project();
  const view = state.flight.view;
  for (const t of [now - 1, now + 600000]) assert.equal(M.estimate(state, draft, null, t).coach, 0);
  const other = { ...state, director: { enabled: false } };
  assert.equal(estimate(other).coach, 0);
  assert.equal(estimate({ ...state, policy: { limit: 0, charges: [] } }).coach, 0);
  assert.equal(estimate({ ...state, policy: { limit: 1, charges: [] } }).normal, 0);
  assert.equal(estimate({ ...state, policy: { limit: 3, charges: [] } }).normal, 2);
  assert.equal(estimate({ ...state, phase: 'approval' }).coach, 0);
  assert.equal(estimate({ ...state, flight: { view: { ...view, unverified: true } } }).coach, 0);
  assert.equal(estimate(state, {}, { status: 'running' }).coach, 0);
  const held = R.project(
    {
      provider: 'claude',
      windows: {
        five_hour: { at: now, used: 32, reset: now + 10000 },
        seven_day: { at: now, used: 50, reset: now + 10000 },
      },
      held: [30, 3],
      holdReserve: 21,
    },
    15,
    now
  );
  assert.equal(estimate({ ...state, flight: { view: held } }).normal, 1);
});
test('changing a verified goal in the form previews stale evidence without rewriting the original', () => {
  const { state } = project();
  state.criteria = [{ title: '확인', status: 'verified' }];
  const changed = estimate(state, { goal: '다른 항목 검증' });
  assert.equal(changed.normal, 0);
  assert.match(changed.why, /근거/);
  assert.equal(state.criteria[0].status, 'verified');
  assert.equal(M.summary(state), null);
});
test('project owner sees a live permission before old interruption, then the unresolved handback and scoped decision', () => {
  const { state } = project();
  const director = {
    interruption: { stage: 'turn', limit: 5, used: 2 },
    needsReview: true,
    decision: { action: 'continue', next: '다음 작업', reason: '현황' },
    history: [],
    direction: '민감한 방향',
  };
  assert.equal(M.summary(state, director).target, 'recovery');
  assert.equal(M.summary({ ...state, pendingPermission: true }, director).target, 'terminal');
  delete director.interruption;
  assert.equal(M.summary(state, director).target, 'history');
  const d = { ...director, armed: true, attached: true, needsReview: false };
  assert.equal(M.summary({ ...state, active: true, phase: 'ready' }, d).title, '입력 대기');
  assert.doesNotMatch(JSON.stringify(M.summary(state, d)), /민감한 방향/);
});
test('reasoned human decisions have fixed outcomes, bounded text, no execution flags or forged evidence', () => {
  const input = {
    disposition: 'verify',
    impact: 'medium',
    reason: '검증 1\r\n재현 2',
    grant: true,
    goal: 'fake',
    outcome: 'pass',
  };
  const result = D.reflection(input);
  assert.equal(result.reason, '검증 1\n재현 2');
  assert.equal(result.choice, '추가 검증 필요');
  assert.match(result.outcome, /실행하지 않았습니다/);
  assert.equal(result.grant, undefined);
  assert.equal(result.goal, undefined);
  for (const patch of [
    { reason: '' },
    { reason: 'a'.repeat(501) },
    { reason: 'x\u202e' },
    { reason: '\ud800' },
    { disposition: '__proto__' },
    { disposition: 'authorize' },
    { impact: 'automatic' },
  ])
    assert.throws(() => D.reflection({ ...input, ...patch }));
});
