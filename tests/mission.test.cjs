'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/core/mission.js');
const R = require('../src/core/runway.js');
const D = require('../src/core/director.js');
const I = require('../src/core/intervention.js');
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
function adapted(slot, value, { active = false, level = 4, used, paused = false } = {}) {
  const { state } = project(used);
  state.learning = { mode: 'auto' };
  const effect = {
    v: 1,
    id: 1,
    grant: 2,
    at: now,
    era: 0,
    goalEpoch: 0,
    slot,
    style: 'advance',
    tools: 1,
    errors: 0,
  };
  const history = [
    { actor: 'user', at: now, goal: state.goal, rating: { id: 1, value } },
    { actor: 'pilot', at: now, goal: state.goal, effect },
  ];
  const adaptation = I.profile(history, state, paused, now);
  Object.assign(state.director, { direction: draft.direction, level, adaptation });
  if (active) {
    Object.assign(state, { active, session: 'running', phase: 'ready', seen: true });
    state.flight.enabled = true;
  }
  return state;
}
function calls(state, overrides = {}) {
  const plan = estimate(state, { level: state.director.level, ...overrides });
  return [plan.coach, plan.normal, plan.short];
}
test('a hold takes effect before advice for the next slot only, including level 3 handback', () => {
  assert.deepEqual(calls(adapted('first', 'timing')), [0, 0, 0]);
  assert.deepEqual(calls(adapted('follow', 'timing')), [1, 1, 0]);
  assert.deepEqual(calls(adapted('first', 'timing', { active: true })), [1, 4, 0]);
  assert.deepEqual(calls(adapted('follow', 'timing', { active: true })), [0, 0, 0]);
  assert.deepEqual(calls(adapted('follow', 'direction', { active: true, level: 3 })), [0, 0, 0]);
});
test('a narrowed launch costs a normal turn, a narrowed follow-up uses remaining quota once', () => {
  for (const rating of ['direction', 'intensity']) {
    const state = adapted('first', rating);
    assert.deepEqual(calls(state), [1, 1, 0]);
    state.session = 'resume';
    assert.deepEqual(calls(state), [1, 1, 0]);
    const follow = adapted('follow', rating);
    assert.deepEqual(calls(follow), rating === 'direction' ? [1, 1, 1] : [1, 2, 0]);
    assert.deepEqual(calls(follow, { limit: 2 }), [1, 1, 0]);
    follow.policy.limit = 1;
    assert.deepEqual(calls(follow), [1, 0, 0]);
    assert.deepEqual(calls(adapted('follow', rating, { used: 68 })), [1, 1, 1]);
    assert.deepEqual(calls(adapted('follow', rating, { used: 73 })), [1, 1, 0]);
    assert.deepEqual(calls(adapted('first', rating, { used: 76 })), [1, 0, 0]);
    const active = adapted('follow', rating, { active: true });
    assert.deepEqual(calls(active), rating === 'direction' ? [1, 0, 1] : [1, 1, 0]);
    active.flight.intent = { failed: true };
    assert.deepEqual(calls(active), [1, 0, 0]);
  }
});
test('an existing failure narrows the manual prompt itself and leaves no automatic follow-up', () => {
  const state = adapted('follow', 'direction', { active: true });
  state.events = [{ seq: 1, kind: 'PostToolUseFailure', tool: 'Read' }];
  assert.deepEqual(calls(state), [1, 0, 0]);
  assert.match(estimate(state).why, /직접 입력/);
  delete state.director.adaptation;
  assert.deepEqual(calls(state), [1, 0, 0]);
});
test('draft edits and pausing ignore old adjustments without touching saved observations', () => {
  const state = adapted('follow', 'timing', { active: true });
  const before = structuredClone(state);
  for (const patch of [{ level: 3 }, { direction: '다음 링크 확인' }, { goal: '다른 항목 확인' }])
    assert.deepEqual(calls(state, patch), [1, 4, 0]);
  assert.deepEqual(calls(adapted('first', 'timing', { paused: true })), [1, 4, 0]);
  assert.deepEqual(state, before);
  assert.deepEqual(calls(state), [0, 0, 0]);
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

test('waiting for a project grant stays in the project quota view, with grant and reset boundaries kept separate', () => {
  const { state } = project(90, 90);
  const director = {
    ...state.director,
    armed: true,
    waiting: true,
    until: now + 3600000,
    decision: { action: 'hold', reason: 'quota', target: 'limits' },
  };
  const receipt = JSON.stringify(state);
  const cap = M.capacity(state, director, now);
  assert.deepEqual(
    cap.rows.map((r) => r.left),
    [10, 10]
  );
  assert.equal(cap.constrained, true);
  assert.equal(cap.beyond, true);
  assert.equal(cap.checkAt, now + 24 * 3600000);
  assert.equal(M.summary(state, director, now).target, 'forecast');
  assert.equal(M.summary(state, director, now).title, '한도 대기');
  assert.equal(M.summary({ ...state, pendingPermission: true }, director, now).target, 'terminal');
  assert.equal(M.capacity(state, { ...director, until: cap.checkAt }, now).beyond, true);
  assert.equal(M.capacity(state, { ...director, until: cap.checkAt + 1 }, now).beyond, false);
  assert.equal(JSON.stringify(state), receipt);
  const expired = M.capacity(state, director, now + 600000);
  assert.equal(expired.missing, true);
  assert.equal(expired.subscriptionAt, 0);
  assert.equal(expired.rows[0].left, undefined);
  assert.ok(!expired.rows[0].verified);
  const swapped = M.capacity(
    { ...state, flight: { view: { ...state.flight.view, unverified: true } } },
    director,
    now
  );
  assert.equal(swapped.rows[1].left, undefined);
  assert.equal(swapped.rows[1].at, undefined);
});

test('24-hour cap lowered below usage projects the first genuinely available call and never manufactures an automatic restart', () => {
  const { state } = project();
  state.policy = {
    limit: 2,
    charges: [1, 23.6, 18, 23.8].map((hours) => ({ time: now - hours * 3600000 })),
  };
  const cap = M.capacity(state, state.director, now);
  assert.equal(cap.projectAt, now + 6 * 3600000);
  assert.equal(cap.beyond, true);
  assert.equal(cap.subscriptionAt, 0);
  assert.deepEqual([cap.left, estimate(state).coach], [0, 0]);
  state.policy.limit = 0;
  const off = M.capacity(state, state.director, now);
  assert.equal(off.checkAt, 0);
  assert.equal(off.constrained, true);
  assert.match(off.why, /꺼져/);
  assert.equal(estimate(state).coach, 0);
  assert.equal(M.capacity({ ...state, flight: null }, state.director, now).missing, true);
});

test('session ownership, account checks and active jobs always have a distinct route', () => {
  const { state } = project();
  const director = {
    enabled: true,
    decision: { action: 'hold', target: 'limits' },
    direction: 'local',
  };
  const armed = { ...state, flight: { ...state.flight, armed: true } };
  assert.equal(M.summary(armed, director, now).target, 'limits');
  assert.equal(M.conflict(armed, director).target, 'limits');
  assert.equal(M.conflict(armed, { ...director, armed: true, attached: true }), null);
  assert.equal(M.conflict({ ...state, coach: { until: now + 60000 } }, director).target, 'coach');
  assert.equal(M.conflict({ ...state, checks: [{ status: 'running' }] }, director).target, 'checks');
  assert.equal(M.conflict(state, director, { status: 'running' }).target, 'board');
  assert.equal(estimate(armed).coach, 0);
  const hidden = {
    ...director,
    enabled: false,
    persistent: false,
    direction: '',
    note: '계정 확인 필요',
  };
  assert.equal(M.summary(state, hidden, now).target, 'provider');
  assert.match(M.access({ ...state, provider: 'codex' }, hidden), /세션 한도와 복귀/);
  assert.match(
    M.access({ ...state, routing: { scope: 'work', kind: 'personal' } }, hidden),
    /회사 Claude/
  );
  assert.match(M.access({ ...state, routing: { scope: 'unset' } }, hidden), /개인 또는 회사/);
  assert.equal(M.access(state, hidden), hidden.note);
});
