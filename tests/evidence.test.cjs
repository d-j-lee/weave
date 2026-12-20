'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { build, impact, path } = require('../src/core/evidence.js');
const C = require('../src/core/criteria.js');
const O = require('../src/core/oversight.js');
const D = require('../src/core/director.js');
const M = require('../src/core/mission.js');

const now = Date.UTC(2026, 11, 20, 5);
const hidden = 'PRIVATE';
const names = [hidden + '/fix.cjs', hidden + '/case.test.cjs'];
const original = 'a'.repeat(64),
  candidate = 'b'.repeat(64);
const score = (failed) => ({
  total: 5,
  passed: 5 - failed,
  failed,
  skipped: 0,
  code: Number(failed > 0),
  node: '24.24.0',
  elapsed: 34,
});
const checked = {
  id: 'cmp',
  runId: 'run',
  names,
  entry: names[1],
  time: now,
  status: 'passed',
  revision: original,
  target: candidate,
  before: score(2),
  result: score(0),
  delta: { fixed: 2, regressed: 0, added: 0, missing: 0 },
};
const proof = { id: checked.id, revision: checked.target, time: checked.time, names, total: 5 };
const run = {
  id: 'run',
  checkId: 'cmp',
  status: 'ready',
  team: true,
  verdict: 'clear',
  patchOK: true,
  applied: false,
  goal: hidden,
  nodes: { plan: { data: { criteria: [hidden] } } },
};
const verified = (id, fields = {}) => ({
  id,
  title: '완료 조건 ' + id,
  status: 'verified',
  note: hidden,
  seq: 2,
  at: now,
  ...fields,
});
const by = (g, kind) => g.nodes.filter((n) => n.kind === kind);
const at = (g, id) => g.nodes.find((n) => n.id === id);
const route = (g, from, to) => path(g, from, to).map((e) => e.kind);
const affected = (g, id) => impact(g, id).map((n) => n.ref);

test('the empty view has a stable starting point and assumes no result or permission', () => {
  const graph = build({ events: [{ kind: 'PermissionRequest' }], output: 'PASS', tasks: [] });
  assert.equal(graph.focus, 'goal');
  assert.equal(graph.nodes.length, 1);
  assert.equal(graph.nodes[0].label, '목표 미설정');
  assert.deepEqual(graph.edges, []);
  assert.deepEqual(path(graph, 'goal', 'goal'), []);
  assert.deepEqual(impact(graph, 'missing'), []);
});

test('one comparison can back several manual decisions, including a stale one, never all criteria', () => {
  const s = {
    ...O.restore({ checks: [checked] }),
    testMatch: 'target',
    goal: '목표',
    criteria: C.restore([
      verified('a', { proof }),
      verified('b', { proof, status: 'stale', reason: 'goal' }),
      verified('c'),
      verified('d', { status: 'pending' }),
    ]),
  };
  const graph = build(s);
  assert.equal(graph.focus, 'criterion-2');
  assert.equal(at(graph, 'criterion-2').stale, true);
  assert.equal(at(graph, 'criterion-1').stale, undefined);
  assert.equal(by(graph, 'proof').length, 1);
  assert.deepEqual(route(graph, 'goal', 'check-1'), ['requires', 'records', 'matches']);
  assert.deepEqual(affected(graph, 'check-1'), ['a', 'b']);
  assert.deepEqual(affected(graph, 'proof-1'), ['a', 'b']);
  assert.deepEqual(affected(graph, 'goal'), []);
  assert.deepEqual(
    by(graph, 'criterion').map((c) => c.status),
    ['확인', '재확인', '확인', '미확인']
  );
  assert.equal(at(graph, 'check-1').tone, 'ok');
});

test('the historical attachment survives list eviction, but mismatches and ambiguous ids cannot be followed', () => {
  const criteria = [verified('a', { proof })];
  const current = build({ criteria, checks: [] });
  assert.match(at(current, 'proof-1').status, /보관 목록 밖/);
  assert.deepEqual(affected(current, 'proof-1'), ['a']);
  for (const changes of [
    { target: original },
    { time: now - 1 },
    { result: { ...score(0), total: 4 } },
    { result: { ...score(0), code: 1 } },
    { status: 'failed' },
    { names: names.slice(0, 1) },
    { names: [...names].reverse() },
    { names: ['other.cjs', names[1]] },
  ]) {
    const g = build({ criteria, checks: [{ ...checked, ...changes }] });
    assert.match(at(g, 'proof-1').status, /불일치/);
    assert.deepEqual(route(g, 'criterion-1', 'check-1'), []);
    assert.deepEqual(affected(g, 'check-1'), []);
  }
  const ambiguous = build({ criteria, checks: [checked, checked] }, run);
  assert.ok(by(ambiguous, 'check').every((n) => !n.ref));
  assert.deepEqual(route(ambiguous, 'proof-1', 'check-1'), []);
  assert.deepEqual(route(ambiguous, 'proposal', 'check-1'), []);
});

test('stale records retain their historical links, but malformed or conflicting attachments are excluded', () => {
  const criteria = C.invalidate([verified('a', { proof })], 'test');
  const g = build({ criteria, checks: [{ ...checked, status: 'stale' }] });
  assert.deepEqual(affected(g, 'check-1'), ['a']);
  assert.match(at(g, 'criterion-1').status, /재확인/);
  assert.match(at(g, 'check-1').status, /코드 변경/);
  for (const fields of [
    { proof, status: 'pending' },
    { proof, source: { name: hidden, revision: candidate } },
    { proof: { ...proof, names: undefined } },
    { proof: { ...proof, total: hidden } },
    { proof: { ...proof, revision: 'unknown' } },
  ]) {
    const g = build({ criteria: [verified('test', fields)], checks: [checked] });
    assert.deepEqual(by(g, 'proof'), []);
    assert.deepEqual(by(g, 'file'), []);
    assert.deepEqual(affected(g, 'check-1'), []);
  }
});

test('stale comparisons require the same baseline and test set as the original pass', () => {
  const criteria = C.invalidate([verified('a', { proof })], 'test');
  for (const change of [
    { before: undefined },
    { delta: undefined },
    { delta: { ...checked.delta, added: 1 } },
    { delta: { ...checked.delta, missing: 1 } },
    { delta: { ...checked.delta, regressed: 1 } },
    { delta: { ...checked.delta, fixed: 0 } },
    { before: { ...checked.before, node: '24.24.1' } },
  ]) {
    const x = { ...checked, ...change };
    assert.equal(O.restore({ checks: [x] }).checks[0].status, 'incomplete');
    const s = O.restore({ checks: [{ ...x, status: 'stale' }] });
    assert.equal(s.checks[0].status, 'stale');
    const g = build({ ...s, criteria });
    assert.match(at(g, 'proof-1').status, /불일치/);
    assert.deepEqual(affected(g, 'check-1'), []);
    assert.deepEqual(route(g, 'criterion-1', 'check-1'), []);
  }
});

test('only the latest record has a current file comparison, and the proposal must match both ids', () => {
  const criteria = [verified('a', { proof })];
  const checks = Array.from({ length: 7 }, (_, i) => ({ ...checked, id: 'other-' + i }));
  checks.push(checked);
  const g = build({ criteria, checks, testMatch: 'original' }, run);
  assert.equal(by(g, 'check').length, 8);
  assert.match(at(g, 'check-1').detail, /미적용/);
  assert.equal(at(g, 'check-1').tone, 'neutral');
  assert.doesNotMatch(at(g, 'check-8').detail, /미적용|일치/);
  assert.deepEqual(route(g, 'proposal', 'check-1'), []);
  assert.deepEqual(route(g, 'proposal', 'check-8'), ['compares']);
  assert.deepEqual(affected(g, 'check-8'), ['a']);
  assert.deepEqual(affected(g, 'check-1'), []);
  const wrong = build({ checks }, { ...run, id: 'wrong' });
  assert.deepEqual(route(wrong, 'proposal', 'check-8'), []);
  assert.match(at(wrong, 'proposal').status, /재확인/);
  assert.equal(by(build({ checks }, { ...run, archived: true }), 'proposal').length, 0);
});

test('source links require the same file AND revision and do not infer coverage from check names', () => {
  const source = { name: names[0], revision: candidate };
  const criteria = [
    verified('a', { source }),
    verified('b', { source: { ...source } }),
    verified('c', { source: { ...source, revision: original } }),
    verified('d', { source: { ...source, name: names[1] } }),
  ];
  const g = build({ checks: [checked], criteria });
  assert.equal(by(g, 'file').length, 3);
  assert.deepEqual(affected(g, 'file-1'), ['a', 'b']);
  assert.deepEqual(affected(g, 'file-2'), ['c']);
  assert.deepEqual(affected(g, 'file-3'), ['d']);
  assert.deepEqual(affected(g, 'check-1'), []);
  assert.deepEqual(route(g, 'goal', 'file-1'), ['requires', 'cites']);
});

test('reviewing a failure changes attention, never the result, proposal gate or manual evidence', () => {
  const s = {
    checks: [{ ...checked, status: 'failed', result: score(2) }],
    criteria: [verified('a')],
    goal: '목표',
  };
  const director = () => ({ decision: D.evaluate(s, D.options()) });
  const warning = build({ ...s, director: director() });
  assert.equal(warning.focus, 'check-1');
  assert.deepEqual(route(warning, 'decision', 'check-1'), ['verify']);
  s.checks[0].reviewed = true;
  const reviewed = build({ ...s, director: director() });
  assert.match(at(reviewed, 'decision').status, /기준 확인/);
  assert.match(at(reviewed, 'check-1').status, /실패/);
  assert.match(at(reviewed, 'check-1').detail, /검토/);
  assert.deepEqual(affected(reviewed, 'check-1'), []);
  assert.deepEqual(route(reviewed, 'decision', 'check-1'), []);
  const proposal = build(s, run);
  assert.equal(proposal.focus, 'proposal');
  assert.match(at(proposal, 'proposal').detail, /통과 후/);
});

test('use only live targets and current constraints, with permission before interruption and quota', () => {
  const s = { pendingPermission: true, director: { interruption: { stage: 'turn' } } };
  let g = build(s);
  assert.equal(g.focus, 'permission');
  assert.deepEqual(route(g, 'goal', g.focus), ['considers', 'permission']);
  const late = build({ ...s, pendingPermissionUntil: now }, null, now);
  assert.match(at(late, 'permission').status, /기한 경과/);
  s.pendingPermission = false;
  g = build(s);
  assert.equal(g.focus, 'recovery');
  assert.deepEqual(route(g, 'goal', g.focus), ['considers', 'interruption']);
  s.director = { armed: true, waiting: true, until: now + 3600000 };
  s.flight = {
    view: {
      level: 'normal',
      actions: [{ kind: 'coach', ok: true }],
      rows: [{ status: 'fresh', at: now, reset: now + 3600000, left: 50 }],
    },
  };
  assert.equal(by(build(s, null, now), 'quota').length, 0);
  const expired = build(s, null, now + 600000);
  assert.equal(expired.focus, 'quota');
  assert.match(at(expired, 'quota').status, /재확인/);
  assert.deepEqual(route(expired, 'goal', 'quota'), ['considers', 'capacity']);
  const capped = build({ ...s, policy: { limit: 0, charges: [] } }, null, now);
  assert.match(at(capped, 'quota').status, /꺼짐/);
});

function decisionView(patch, context = {}) {
  const s = {
    provider: 'claude',
    routing: { scope: 'personal', kind: 'personal', privateClaude: true },
    active: false,
    phase: 'idle',
    goal: '응답 시간 단축',
    criteria: [verified('a', { status: 'pending' })],
    flight: {
      enabled: true,
      view: {
        level: 'normal',
        actions: [{ kind: 'coach', ok: true }],
        rows: [{ status: 'fresh', at: now, reset: now + 3600000, left: 50 }],
      },
    },
    ...patch,
  };
  const policy = D.options({ direction: '같은 부하에서 다시 확인하세요.' });
  const decision = D.evaluate(s, policy, { now, ...context });
  s.director = { ...policy, decision };
  return { decision, summary: M.summary(s, s.director, now), g: build(s, context.run, now) };
}

test('unarmed project forecasts distinguish disabled calls from a spent daily allowance and session waits', () => {
  for (const [policy, status] of [
    [{ limit: 0, charges: [] }, /꺼짐/],
    [{ limit: 1, charges: [{ time: now, kind: 'coach' }] }, /소진/],
  ]) {
    const { decision, summary, g } = decisionView({ policy });
    assert.equal(decision.action, 'hold');
    assert.equal(summary.target, 'forecast');
    assert.equal(g.focus, 'quota');
    assert.equal(at(g, 'quota').project, true);
    assert.match(at(g, 'quota').status, status);
    assert.deepEqual(route(g, 'decision', 'quota'), ['capacity']);
  }
  const waiting = decisionView({ flight: { enabled: true, armed: true, view: { level: 'wait' } } });
  assert.equal(waiting.summary.target, 'limits');
  assert.equal(at(waiting.g, 'quota').project, undefined);
  assert.equal(by(decisionView({ armed: true }).g, 'quota').length, 0);
  assert.equal(by(decisionView({}).g, 'quota').length, 0);
});

test('live director decisions take precedence over a check or a pending criterion', () => {
  for (const [patch, proposal, target, focus] of [
    [
      { criteria: [verified('a')], tasks: [{ title: hidden }], checks: [checked] },
      null,
      'tasks',
      'task',
    ],
    [{ goal: '운영 배포' }, null, undefined, 'decision'],
    [{ routing: { scope: 'unset' } }, null, 'provider', 'decision'],
    [{ checks: [{ ...checked, status: 'failed', result: score(2) }] }, run, 'board', 'proposal'],
  ]) {
    const { decision, g } = decisionView(patch, { run: proposal });
    assert.equal(decision.action, 'ask');
    assert.equal(decision.target, target);
    assert.equal(g.focus, focus);
  }
});

test('a completion suggestion points to the pending criterion without verifying it', () => {
  const advice = {
    action: 'complete',
    goal: hidden,
    done: hidden,
    current: hidden,
    remaining: hidden,
    reason: hidden,
    next: '',
    consensus: false,
    impact: 'low',
  };
  const { decision, g } = decisionView({}, { advice });
  assert.equal(decision.target, 'criteria');
  assert.equal(g.focus, 'criterion-1');
  assert.deepEqual(route(g, 'decision', 'criterion-1'), ['revisit']);
  assert.equal(at(g, g.focus).status, '미확인');
  assert.doesNotMatch(JSON.stringify(g), /PRIVATE/);
});

test('only structured decision targets connect the active assignment, remaining work and stale criteria', () => {
  const s = { goal: '목표', criteria: [verified('a')], tasks: [{ title: hidden, waiting: true }] };
  const graph = (run) =>
    build(
      {
        ...s,
        director: { decision: D.evaluate(s, D.options(), { run }) },
      },
      run
    );
  const tasks = graph();
  assert.deepEqual(route(tasks, 'decision', 'task'), ['remaining']);
  assert.deepEqual(route(tasks, 'task', 'criterion-1'), []);
  s.criteria = C.invalidate(s.criteria, 'goal');
  const stale = graph();
  assert.deepEqual(route(stale, 'decision', 'criterion-1'), ['revisit']);
  assert.deepEqual(route(stale, 'decision', 'task'), []);
  const assignment = graph({ ...run, status: 'running', awaiting: true });
  assert.equal(assignment.focus, 'proposal');
  assert.deepEqual(route(assignment, 'decision', 'proposal'), ['review']);
  assert.deepEqual(route(assignment, 'proposal', 'criterion-1'), []);
  assert.deepEqual(route(assignment, 'decision', 'criterion-1'), []);
  assert.doesNotMatch(JSON.stringify(assignment), /PRIVATE/);
});

test('two-way links, duplicate paths and cycles cannot broaden impact or change shortest direction', () => {
  const g = build({ criteria: [verified('a', { proof }), verified('b')], checks: [checked] }, run);
  g.edges.push(
    ...g.edges,
    { kind: 'matches', from: 'check-1', to: 'proof-1' },
    { kind: 'matches', from: 'criterion-2', to: 'check-1' },
    { kind: 'constructor', from: 'goal', to: 'check-1' },
    { kind: 'matches', from: 'proof-1', to: 'missing' }
  );
  assert.deepEqual(affected(g, 'check-1'), ['a']);
  assert.deepEqual(route(g, 'criterion-2', 'check-1'), []);
  assert.deepEqual(route(g, 'goal', 'check-1'), ['delegates', 'compares']);
  assert.deepEqual(route(g, 'check-1', 'goal'), []);
  assert.deepEqual(route(g, 'goal', 'unknown'), []);
});

test('projection is deterministic, local and excludes unstructured sources even for a linked run', () => {
  const s = {
    goal: '공개 목표',
    criteria: [
      verified('a', { proof }),
      verified('b', {
        source: { name: names[0], revision: candidate },
      }),
    ],
    checks: [checked],
    tasks: [{ title: hidden, reason: hidden, waiting: true }],
    pendingPermission: true,
    pendingPermissionId: hidden,
    routing: { account: hidden },
    cwd: hidden,
    testPanel: { rows: [hidden] },
    events: [{ message: hidden }],
    coach: { result: { draft: hidden } },
    director: {
      decision: { target: 'terminal', reason: hidden, evidence: [hidden] },
      direction: hidden,
      history: [{ choice: hidden, goal: hidden, reason: hidden }],
    },
    flight: { enabled: true, view: { level: 'limited', why: hidden } },
  };
  const before = structuredClone({ s, run });
  const g = build(s, run, now);
  assert.deepEqual(build(s, run, now), g);
  assert.deepEqual({ s, run }, before);
  assert.doesNotMatch(JSON.stringify(g), /PRIVATE|[0-9a-f]{64}/);
  assert.equal(new Set(g.nodes.map((n) => n.id)).size, g.nodes.length);
  for (const n of g.nodes) {
    assert.ok(['ok', 'neutral', 'warn', 'risk'].includes(n.tone));
    if (n.ref) assert.ok(['check', 'criterion'].includes(n.kind));
    for (const s of [n.status, n.label, n.detail]) assert.equal(typeof s, 'string');
  }
  for (const edge of g.edges) assert.ok(at(g, edge.from) && at(g, edge.to));
  assert.deepEqual(affected(build({ goal: '다른 프로젝트' }), 'check-1'), []);
});
