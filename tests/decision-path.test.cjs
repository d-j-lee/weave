'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { build, review, recurring } = require('../src/core/decision-path.js');

const now = Date.UTC(2026, 11, 21, 9);
const goal = 'PRIVATE 결제 중복 방지';
const failed = { id: 'run-1', time: now - 100, status: 'failed' };
const blocked = { id: 'once', seq: 12, status: 'blocked' };
const verified = { id: 'retry', seq: 13, status: 'verified' };

// Stored observations are independent of the live capture code.
function record(observed = {}, fields = {}) {
  return {
    goal,
    at: now,
    actor: 'pilot',
    trace: {
      v: 1,
      revision: 1,
      phase: 'ready',
      action: 'hold',
      target: 'criteria',
      level: 3,
      permission: false,
      criteria: [],
      tasks: 0,
      waiting: 0,
      check: null,
      quota: 'unknown',
      grant: null,
      ...observed,
    },
    ...fields,
  };
}

function project(history, facts = {}, director = {}) {
  return {
    goal,
    phase: 'ready',
    tasks: [],
    checks: [],
    criteria: [],
    ...facts,
    director: {
      revision: 1,
      now,
      level: 3,
      armed: false,
      decision: { action: 'hold', target: 'criteria' },
      history,
      ...director,
    },
  };
}

test('adjacency follows insertion through a clock rollback and a revision restart', () => {
  const series = build(
    project([
      record({ phase: 'busy' }, { at: now - 1000, actor: 'user' }),
      record({ revision: 98, phase: 'ready' }),
      record({ revision: 97, phase: 'failed' }),
    ])
  );
  assert.deepEqual(
    series.rows.map((r) => [r.at, r.actor]),
    [
      [now - 1000, 'user'],
      [now, 'director'],
      [now, 'director'],
    ]
  );
  const latest = review(series, 0);
  assert.equal(latest.nextState, 'latest');
  assert.equal(latest.next, null);
  assert.deepEqual(latest.toNext, []);
  assert.deepEqual(latest.toCurrent, ['phase']);
  const middle = review(series, 1);
  assert.equal(middle.then.revision, 98);
  assert.equal(middle.next.revision, 1);
  assert.deepEqual(middle.toNext, ['phase']);
  assert.deepEqual(middle.toCurrent, []);
  assert.equal(review(series, 2).next.revision, 98);
});

test('returning to the same goal preserves old neighbors but never bridges the intervening goal', () => {
  const old = record({ check: failed });
  const switched = build(project([old, old], { goal: '다른 목표', checks: [failed] }));
  assert.equal(review(switched, 0).liveState, 'goal');
  assert.deepEqual(review(switched, 1).links, []);
  assert.equal(recurring(switched), null);
  const series = build(
    project([old, record({}, { goal: '다른 목표' }), old, record({ check: failed, tasks: 1 })], {
      checks: [failed],
    })
  );
  const boundary = review(series, 2);
  assert.equal(boundary.nextState, 'goal');
  assert.equal(boundary.next, null);
  assert.deepEqual(boundary.toNext, []);
  const earlier = review(series, 3);
  assert.deepEqual(earlier.toNext, ['tasks']);
  assert.equal(earlier.liveState, 'goal');
  assert.equal(earlier.current, null);
  assert.deepEqual(earlier.toCurrent, []);
  assert.deepEqual(earlier.links, []);
  assert.equal(recurring(series), null);
  for (const unset of ['', ' ', undefined]) {
    const row = record({ check: failed }, { goal: unset });
    const unknown = build(project([row, row], { goal: unset, checks: [failed] }));
    assert.equal(review(unknown, 1).nextState, 'goal');
    assert.equal(review(unknown, 0).current, null);
    assert.equal(recurring(unknown), null);
  }
});

test('legacy or incomplete observations interrupt comparisons without skipping rows', () => {
  const row = record({ check: failed });
  for (const trace of [undefined, { ...row.trace, waiting: 1 }, { ...row.trace, v: 2 }]) {
    const series = build(project([row, { ...row, trace }, row, row], { checks: [failed] }));
    assert.equal(review(series, 1).then, null);
    assert.equal(review(series, 1).nextState, 'missing');
    const before = review(series, 2);
    assert.equal(before.nextState, 'missing');
    assert.equal(before.liveState, 'missing');
    assert.equal(before.next, null);
    assert.deepEqual(before.toCurrent, []);
    assert.deepEqual(review(series, 3).links, []);
    assert.equal(review(series, 3).nextState, 'linked');
    assert.equal(recurring(series), null);
  }
  const noLive = build(project([row, row], {}, { decision: null }));
  assert.equal(review(noLive, 1).liveState, 'missing');
  assert.deepEqual(review(noLive, 1).next.check, failed);
  assert.equal(recurring(noLive), null);
});

test('equal counts distinguish reordered, edited, exchanged and replaced criteria by id', () => {
  const prior = record({ criteria: [blocked, verified] });
  const compare = (criteria) => review(build(project([prior], { criteria })), 0);
  const reordered = compare([verified, blocked]);
  assert.deepEqual(reordered.toCurrent, []);
  assert.deepEqual(reordered.links, []);
  const edited = compare([verified, { ...blocked, seq: 14 }]);
  assert.deepEqual(edited.toCurrent, ['criteriaEdit']);
  assert.deepEqual(edited.links, [{ kind: 'criterion', ref: 'once', number: 2, status: 'blocked' }]);
  const exchanged = compare([
    { ...verified, status: 'blocked', seq: 14 },
    { ...blocked, status: 'verified', seq: 15 },
  ]);
  assert.deepEqual(exchanged.toCurrent, ['criteria']);
  assert.deepEqual(exchanged.links, [
    { kind: 'criterion', ref: 'retry', number: 1, status: 'blocked' },
    { kind: 'criterion', ref: 'once', number: 2, status: 'verified' },
  ]);
  const replacement = compare([{ ...blocked, id: 'new' }, verified]);
  assert.deepEqual(replacement.toCurrent, ['criteriaSet']);
  assert.deepEqual(replacement.links, []);
});

test('waiting count, decision target and grant usage can change without new tasks or a new action', () => {
  const row = record({ tasks: 1, grant: { used: 1, limit: 4 } });
  const live = project(
    [row],
    { tasks: [{ waiting: true }], phase: 'approval' },
    {
      armed: true,
      left: 2,
      limit: 4,
      level: 2,
      decision: { action: 'hold', target: 'terminal' },
    }
  );
  const result = review(build(live), 0);
  assert.deepEqual(result.current.grant, { used: 2, limit: 4 });
  assert.deepEqual(
    new Set(result.toCurrent),
    new Set(['tasks', 'permission', 'phase', 'level', 'decision', 'grant'])
  );
});

test('a retained run can change status or be superseded without attaching to the newest run', () => {
  const row = record({ check: failed });
  const compare = (checks) => review(build(project([row], { checks })), 0);
  const stale = { ...failed, status: 'stale' };
  const same = compare([stale]);
  assert.deepEqual(same.toCurrent, ['check']);
  assert.deepEqual(same.then.check, failed);
  const recent = Array.from({ length: 8 }, (_, i) => ({
    id: 'new-' + i,
    status: 'passed',
    time: now - i,
  }));
  const retained = compare([...recent.slice(0, 7), stale]);
  assert.deepEqual(retained.toCurrent, ['anotherRun']);
  assert.deepEqual(retained.links, [{ kind: 'check', ref: failed.id, status: 'stale' }]);
  const expired = compare(recent);
  assert.deepEqual(expired.then.check, failed);
  assert.deepEqual(expired.links, []);
  const overflow = compare([failed, ...recent]);
  assert.equal(overflow.liveState, 'missing');
  assert.deepEqual(overflow.links, []);
  assert.deepEqual(compare([]).toCurrent, ['check']);
  const reused = { ...failed, time: failed.time + 1 };
  for (const other of [reused, { ...failed, id: 'different' }]) {
    assert.deepEqual(compare([other]).toCurrent, ['anotherRun']);
    assert.deepEqual(compare([other]).links, []);
  }
  for (const duplicate of [failed, reused]) assert.deepEqual(compare([failed, duplicate]).links, []);
});

test('invalid retained checks suppress check links while independent criteria remain reviewable', () => {
  const row = record({ check: failed, criteria: [blocked] });
  for (const invalid of [null, { ...failed, id: 'A'.repeat(64) }, { ...failed, status: 'PRIVATE' }]) {
    const series = build(
      project([row], {
        checks: [failed, invalid],
        criteria: [{ ...blocked, status: 'verified', seq: 14 }],
      })
    );
    assert.deepEqual(series.checks, []);
    assert.deepEqual(review(series, 0).links, [
      { kind: 'criterion', ref: 'once', number: 1, status: 'verified' },
    ]);
  }
});

test('warnings require consecutive matching observations, with permission taking priority', () => {
  const row = record({ permission: true, criteria: [blocked] });
  const without = record({ criteria: [blocked] });
  const warning = (history) =>
    recurring(build(project(history, { pendingPermission: true, criteria: [blocked] })));
  assert.equal(warning([row]), null);
  assert.deepEqual(warning([row, row, without, row]), { kind: 'permission', count: 2 });
  assert.deepEqual(warning([row, without, row]), { kind: 'blocked', count: 3 });
  for (const c of [
    { ...blocked, id: 'other' },
    { ...blocked, seq: 11 },
    { ...blocked, status: 'stale' },
  ])
    assert.equal(warning([row, record({ criteria: [c] }), row]), null);
  const stale = { ...blocked, status: 'stale' };
  const earlier = record({ criteria: [stale] });
  assert.deepEqual(recurring(build(project([earlier, earlier], { criteria: [stale] }))), {
    kind: 'stale',
    count: 2,
  });
});

test('repeated failure means observations of one run and status, never a count of failed runs', () => {
  const row = record({ check: failed });
  const warning = (history) => recurring(build(project(history, { checks: [failed] })));
  assert.deepEqual(warning([row, row]), { kind: 'check', count: 2 });
  for (const check of [
    null,
    { ...failed, time: now },
    { ...failed, id: 'other' },
    { ...failed, status: 'error' },
  ])
    assert.equal(warning([row, record({ check }), row]), null);
});

test('unverified, expired or reset quota readings cannot keep an old warning alive', () => {
  const history = [record({ quota: 'wait' }), record({ quota: 'wait' }), record({ quota: 'limited' })];
  const fresh = { status: 'fresh', at: now - 599999, reset: now + 1, left: 0 };
  const series = (reading, unverified = false) =>
    build(
      project(history, {
        routing: { scope: 'work' },
        flight: { view: { rows: [reading], level: 'wait', unverified } },
      })
    );
  assert.deepEqual(recurring(series(fresh)), { kind: 'quota', count: 2 });
  for (const s of [
    series(fresh, true),
    series({ ...fresh, at: now - 600000 }),
    series({ ...fresh, reset: now }),
  ]) {
    assert.equal(recurring(s), null);
    assert.equal(s.current.quota, 'unknown');
    assert.deepEqual(review(s, 0).toCurrent, ['quota']);
  }
});

test('review stays within 80 decisions and rejects out-of-range or coerced selections', () => {
  const empty = build({});
  assert.equal(review(empty, 0), null);
  assert.equal(recurring(empty), null);
  const history = Array.from({ length: 81 }, (_, i) => record({ permission: true }, { at: now - i }));
  const series = build(project(history, { pendingPermission: true }));
  assert.equal(series.rows.length, 80);
  assert.equal(series.rows.at(-1).at, now - 79);
  assert.deepEqual(recurring(series), { kind: 'permission', count: 80 });
  for (const i of [-1, 80, 0.5, '0', null, NaN]) assert.equal(review(series, i), null);
});

test('query projections omit private text and cannot restore a grant or consume live authority', () => {
  const criterion = { ...blocked, title: 'PRIVATE', note: 'PRIVATE' };
  const check = { ...failed, names: ['PRIVATE.cjs'], output: 'PRIVATE' };
  const row = record(
    {
      criteria: [criterion],
      check,
      grant: { used: 1, limit: 5, until: now + 3000, owner: 'PRIVATE' },
      command: 'PRIVATE',
      armed: true,
      prompt: 'PRIVATE',
    },
    { actor: 'user', reason: 'PRIVATE', choice: 'PRIVATE', evidence: ['PRIVATE'], outcome: 'PRIVATE' }
  );
  const state = project(
    [row],
    {
      criteria: [criterion],
      checks: [check],
      output: 'PermissionRequest PRIVATE',
      tasks: [{ title: 'PRIVATE', waiting: false }],
    },
    { direction: 'PRIVATE' }
  );
  const before = structuredClone(state);
  const series = build(state);
  const result = review(series, 0);
  assert.deepEqual(result.then.grant, { used: 1, limit: 5 });
  assert.equal(result.current.grant, null);
  assert.equal(result.current.permission, false);
  assert.doesNotMatch(JSON.stringify([series, result, recurring(series)]), /PRIVATE|"armed"|"until"/);
  assert.deepEqual(state, before);
  state.criteria[0].seq++;
  state.checks[0].status = 'stale';
  assert.deepEqual(result.then.criteria, [blocked]);
  assert.deepEqual(result.current.check, failed);
  assert.deepEqual(series.checks, [failed]);
});

function compare(history, facts = {}, samples = []) {
  const state = project(
    history,
    {
      provider: 'claude',
      learning: { mode: 'auto', era: 3 },
      ...facts,
    },
    { comparison: 7, adaptation: { mode: 'auto', samples } }
  );
  return require('../src/core/decision-path.js').outcomes(state, state.director, now);
}

function point(kind, at, observed = {}, fields = {}) {
  const used = kind === 'wait' ? 0 : kind === 'advice' ? 1 : 2;
  return record(
    { quota: 'normal', grant: { used, limit: 4 }, ...observed },
    {
      at,
      point: { kind, span: 7, grant: 33, era: 3, slot: 'first', used, ...fields },
    }
  );
}

test('a wait ends at the next decision and a new run is counted only in its own interval', () => {
  const wait = point('wait', now - 300, { quota: 'limited', criteria: [blocked] });
  const after = { ...blocked, status: 'verified', seq: 13 };
  const advice = point('advice', now - 120, { criteria: [after] });
  const rows = compare([advice, wait], { checks: [failed], criteria: [after] });
  assert.deepEqual(
    rows.map((x) => [x.kind, x.used, x.quota, x.changes, x.check, x.outcome]),
    [
      ['advice', 1, 'normal', [], 'failed', null],
      ['wait', 0, 'limited', ['verified'], null, null],
    ]
  );
  for (const check of [
    failed,
    { ...failed, id: 'older', time: now - 300 },
    { ...failed, id: 'early', status: 'running' },
  ])
    assert.equal(
      compare([point('advice', now - 120, { check: failed })], { checks: [check] })[0].check,
      null
    );
  for (const status of ['pending', 'stale'])
    assert.deepEqual(compare([wait], { criteria: [{ ...after, status }] })[0].changes, []);
});

test('a reserved turn is a boundary but cannot stand in for confirmed delivery', () => {
  const send = point('send', now - 200);
  const next = point('send', now - 100, { grant: { used: 3, limit: 4 } }, { slot: 'follow', used: 3 });
  next.effect = { id: 9, era: 3 };
  const sample = {
    id: 9,
    position: 0,
    slot: 'first',
    style: 'single',
    used: 2,
    grant: 33,
    at: now - 100,
    outcome: 'rework',
  };
  const [only] = compare([next, send], { checks: [{ ...failed, time: now - 50 }] }, [sample]);
  assert.deepEqual([only.kind, only.used, only.outcome, only.check], ['single', 2, 'rework', null]);
  for (const patch of [
    { id: 8 },
    { slot: 'follow' },
    { used: 3 },
    { grant: 32 },
    { position: 1 },
    { at: now - 50 },
  ])
    assert.deepEqual(compare([next, send], {}, [{ ...sample, ...patch }]), []);
  assert.deepEqual(compare([send]), []);
  assert.deepEqual(
    compare([next, point('advice', now - 150), send], {}, [sample]).map((x) => x.kind),
    ['advice']
  );
});

test('comparison never skips a missing, out-of-order, expired or reset observation', () => {
  const wait = point('wait', now - 300);
  for (const barrier of [
    record({}, { cut: true }),
    record({ goalEpoch: 1 }),
    record({}, { goal: '다른 작업' }),
    record({}, { trace: undefined }),
    record({}, { at: now + 1 }),
    record({}, { at: now - 400 }),
    point('wait', now - 100, {}, { era: 2 }),
  ])
    assert.deepEqual(compare([barrier, wait]), []);
  assert.deepEqual(compare([point('wait', now - 30 * 86400000)]), []);
  assert.deepEqual(compare([wait], { learningReason: '읽기 보류' }), []);
  assert.deepEqual(compare([wait], { provider: 'codex' }), []);
  const old = point('wait', now - 300, {}, { span: 6 });
  const oldEnd = point('advice', now - 90, { check: failed }, { span: 6 });
  const rows = compare([oldEnd, old], { checks: [{ ...failed, id: 'two', time: now - 20 }] });
  assert.deepEqual(
    rows.map((x) => [x.linked, x.check]),
    [
      [false, null],
      [true, 'failed'],
    ]
  );
});
