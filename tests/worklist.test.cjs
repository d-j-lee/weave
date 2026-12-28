'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path'),
  os = require('node:os'),
  fs = require('node:fs');
const { initial, next, Journal } = require('../src/core/journal.cjs');
const {
  entry,
  attention,
  turnFailure,
  signals,
  lane,
  queue,
  waits,
  changes,
  digest,
  modify,
  restore,
  limit,
} = require('../src/core/worklist.js');
const { locate, inherit, suspend } = require('../src/core/projects.cjs');
const { Workspace } = require('../src/core/workspace.cjs');
const M = require('../src/core/mission.js');
const { project } = require('../src/core/runway.js');
const base = () => ({ ...initial(), active: true, phase: 'ready', name: 'demo', seen: true });
const slot = (cwd) => ({ ws: { cwd } });
const add = { op: 'add', title: '  비교  검증 ', reason: '병렬 요청', waiting: false };
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-proj-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('canonical Windows paths reuse the slot even at capacity; parents, children and extra roots refused', () => {
  const slots = Array.from({ length: limit }, (_, i) => slot('D:\\team\\app' + i));
  assert.equal(locate('d:/TEAM/app0/', slots, path.win32), slots[0]);
  for (const p of ['D:\\team', 'D:\\team\\app0\\data', 'D:\\team\\extra'])
    assert.throws(() => locate(p, slots, path.win32));
  assert.equal(locate('D:\\team\\app01', slots.slice(0, 1), path.win32), null);
  assert.equal(locate('C:\\team\\app0', slots.slice(0, 1), path.win32), null);
});
test('project list has an explicit field boundary and permits no user payload except basename', () => {
  const s = {
    ...base(),
    cwd: 'D:\\secret',
    goal: 'secret',
    routing: { scope: 'work', kind: 'company', domain: 'secret', profile: 'secret' },
    tasks: [{ title: 'secret' }],
    coach: { result: { draft: 'secret' }, remaining: 2, investigation: true },
    helpers: [{ result: 'secret' }],
    remaining: 1,
    events: [{ kind: 'Note', message: 'secret' }],
    seq: 5,
  };
  const r = entry('id', s, { status: 'failed', patch: 'secret' }, 3);
  assert(!JSON.stringify(r).includes('secret'));
  assert.equal(r.scope, 'work');
  assert.equal(r.actor, 'company');
  assert.equal(r.reserved, 4);
  assert.equal(r.delta, 2);
  assert.equal(r.target, 'board');
  assert(!Object.hasOwn(r, 'events'));
});
test('permission prompts outrank local risk and proposed changes, never inferred from terminal text or nested events', () => {
  const s = base(),
    run = { status: 'ready', verdict: 'block' };
  s.events = [
    { seq: 1, kind: 'Note', message: 'PermissionRequest' },
    { seq: 2, kind: 'PostToolUseFailure', nested: true },
  ];
  assert.equal(attention(s).label, '입력 대기');
  assert.equal(attention(s, run).target, 'board');
  s.phase = 'approval';
  assert.equal(attention(s, run).rank, 0);
  assert.equal(attention(s, run).target, 'term');
  s.phase = 'ready';
  s.events.push({ seq: 3, kind: 'PostToolUseFailure' });
  assert.equal(attention(s, run).target, 'monitor');
  s.events.push({ seq: 4, kind: 'UserPromptSubmit' });
  assert.equal(attention(s, run).target, 'board');
  assert.equal(attention(s, { ...run, stale: true }).label, '기준 변경');
});
test('a failure signal resolves only to the latest matching journal event in the active turn', () => {
  const s = base();
  s.events = [
    { seq: 1, kind: 'StopFailure' },
    { seq: 2, kind: 'UserPromptSubmit' },
    { seq: 3, kind: 'PostToolUseFailure', tool: 'Bash' },
    { seq: 4, kind: 'StopFailure' },
    { seq: 5, kind: 'StopFailure', nested: true },
    { seq: 6, kind: 'PostToolUseFailure', provider: 'codex' },
    { seq: 7, kind: 'PostToolUse', tool: 'Bash' },
    { seq: 8, kind: 'Note', message: 'StopFailure PermissionRequest' },
  ];
  s.seq = s.read = s.events.length;
  assert.equal(turnFailure(s), s.events[3]);
  assert.equal(turnFailure({ ...s, provider: 'codex' }), s.events[5]);
  assert.equal(turnFailure({ ...s, coach: { since: 5 } }), null);
  assert.equal(turnFailure({ ...s, active: false }), null);
  assert.deepEqual(signals(s), ['stopped', 'tool']);
  for (const kind of ['Started', 'SessionStart', 'UserPromptSubmit', 'SessionEnd', 'Closed', 'Exited']) {
    const fresh = { ...s, events: [...s.events, { seq: 9, kind }], seq: 9 };
    assert.equal(turnFailure(fresh), null);
    assert.deepEqual(signals(fresh), []);
  }
});
test('the primary status and all independent current decisions share no private payloads', () => {
  const s = {
    ...base(),
    phase: 'approval',
    problem: 'secret exception',
    goal: 'secret goal',
    flight: { enabled: true, note: 'secret text', view: { level: 'limited', why: 'secret quota' } },
    checks: [{ status: 'failed', names: ['secret.test.js'] }],
    criteria: [{ status: 'blocked', title: 'secret criterion' }, { status: 'stale' }],
    coach: { result: { decision: 'human', draft: 'secret draft' } },
    events: [{ kind: 'PostToolUseFailure', tool: 'secret command', seq: 1 }],
    seq: 1,
  };
  const run = { team: true, status: 'running', awaiting: true, names: ['secret.ts'] };
  const before = structuredClone({ s, run });
  const row = entry('demo-0', s, run);
  assert.equal(row.rank, 0);
  assert.equal(row.target, 'term');
  assert.deepEqual(row.signals, [
    'approval',
    'failed',
    'quota',
    'validation',
    'tool',
    'assignment',
    'criteria',
    'human',
  ]);
  assert.deepEqual(row.signals, signals(s, run));
  const all = queue([row]);
  assert.deepEqual(
    all.map((x) => x.target),
    ['term', 'term', 'flight', 'validation', 'monitor', 'board', 'criteria', 'monitor']
  );
  assert.doesNotMatch(JSON.stringify([row, all]), /secret/);
  assert.deepEqual({ s, run }, before);
  s.phase = 'ready';
  assert.equal(queue([entry('demo-0', s, run)])[0].id, 'failed');
});
test('global queue prioritizes decisions across projects and refuses arbitrary target or label data', () => {
  const a = { id: 'one', name: 'same', signals: ['human', 'tool', 'tool', 'failed', 'proposal'] };
  const b = { id: 'two', name: 'same', signals: ['approval', 'tool', 'human'] };
  const c = { id: 'three', signals: ['approval'] };
  const forged = {
    ...a,
    target: 'run command',
    title: 'secret',
    label: 'secret',
    detail: 'secret',
    signals: ['secret', '__proto__', 'constructor', ['approval'], null, 'human'],
  };
  const rows = queue([a, b, c, forged, { id: 'oops/private', signals: ['failed'] }, null, {}]);
  assert.deepEqual(
    rows.map((x) => [x.projectId, x.id, x.level]),
    [
      ['two', 'approval', 'risk'],
      ['three', 'approval', 'risk'],
      ['one', 'failed', 'risk'],
      ['one', 'tool', 'risk'],
      ['two', 'tool', 'risk'],
      ['one', 'human', 'ask'],
      ['two', 'human', 'ask'],
      ['one', 'proposal', 'info'],
    ]
  );
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), [
      'detail',
      'id',
      'level',
      'projectId',
      'target',
      'title',
    ]);
    assert(row.detail && row.title);
  }
  assert.doesNotMatch(JSON.stringify(rows), /secret|private|run command|__proto__|constructor/);
  rows[0].title = 'tampered';
  assert.equal(queue([b])[0].title, '권한 확인');
  assert.deepEqual(queue([]), []);
});
test('quiet projects omit the new field and never infer approval or failure from text or old events', () => {
  const s = {
    ...base(),
    tasks: [{ waiting: false }, { waiting: true }],
    helpers: [{ status: 'running' }],
    events: [
      { seq: 1, kind: 'PermissionRequest' },
      { seq: 2, kind: 'StopFailure' },
      { seq: 3, kind: 'UserPromptSubmit' },
      { seq: 4, kind: 'PostToolUseFailure', nested: true },
      { seq: 5, kind: 'Note', message: 'PermissionRequest FAIL 승인 필요' },
      { seq: 6, kind: 'ReviewDone' },
    ],
    checks: [{ status: 'failed', reviewed: true }],
    seq: 6,
  };
  for (const phase of ['busy', 'ready']) {
    const row = entry('one', { ...s, phase }, { status: 'running' });
    assert.equal(Object.hasOwn(row, 'signals'), false);
    assert.deepEqual(queue([row]), []);
  }
  assert.deepEqual(signals({ ...s, active: false, phase: 'approval' }), []);
  s.events.push({ seq: 7, kind: 'StopFailure' });
  assert.deepEqual(signals(s), ['stopped', 'tool']);
  s.coach = { since: 8 };
  assert.deepEqual(signals(s), []);
  s.events.push({ seq: 8, kind: 'ReviewFailed' });
  assert.deepEqual(signals(s), ['reviewFailed']);
  assert.deepEqual(signals({ ...s, provider: 'codex' }), []);
  assert.deepEqual(signals({ ...s, read: 8 }), []);
});
test('validation, quota and wake each lead to the current actionable step', () => {
  const s = {
    ...base(),
    flight: { enabled: true, armed: true, status: 'parked', view: { level: 'wait' } },
    checks: [{ status: 'interrupted' }],
    criteria: [{ status: 'stale' }],
  };
  assert.deepEqual(signals(s), ['testError', 'criteriaStale', 'wake']);
  s.flight.view.level = 'limited';
  s.checks[0].status = 'stale';
  assert.deepEqual(signals(s), ['quota', 'testStale', 'criteriaStale']);
  s.flight = { status: 'error', armed: false };
  s.checks[0].reviewed = true;
  s.criteria[0].status = 'verified';
  assert.deepEqual(signals(s), ['flightError']);
  s.flight = { enabled: false, view: { level: 'limited' } };
  assert.deepEqual(signals(s), []);
});
test('the cooldown reason replaces the scheduled wake without masking permission or risk', () => {
  const f = {
    enabled: true,
    armed: true,
    status: 'cooldown',
    wakeAt: 1000,
    note: 'PRIVATE',
    view: { rows: [{ status: 'fresh' }], wake: 1000, normalAt: 2000, level: 'wait' },
  };
  const s = { ...base(), flight: f, director: { decision: {} } };
  const held = () => {
    const row = entry('id', s);
    assert.equal(row.pulse.wakeAt, undefined);
    const hint = M.summary(s);
    assert.equal(hint.title, '복귀 보류');
    assert.equal(hint.target, 'limits');
    const [item] = queue([row]);
    assert.equal(hint.message, item.detail);
    assert.doesNotMatch(JSON.stringify([row, item, hint]), /PRIVATE/);
    return item.id;
  };
  assert.deepEqual(signals(s), ['wake']);
  assert.equal(entry('id', s).pulse.wakeAt, f.wakeAt);
  f.intent = { reduced: true };
  assert.equal(held(), 'wakeChanged');
  f.wakeAt = f.view.normalAt;
  assert.deepEqual(signals(s), ['wake']);
  f.view.rows.push({ status: 'fresh', held: 1 });
  assert.equal(held(), 'wakeHeld');
  s.phase = 'approval';
  s.checks = [{ status: 'failed' }];
  assert.deepEqual(signals(s), ['approval', 'validation', 'wakeHeld']);
  assert.equal(M.summary(s).target, 'terminal');
  f.view.level = 'limited';
  assert.deepEqual(signals(s), ['approval', 'quota', 'validation']);
  f.status = 'active';
  f.confirming = true;
  assert.deepEqual(signals(s), ['approval', 'quota', 'validation', 'confirming']);
  s.phase = 'busy';
  f.view.level = 'normal';
  assert.equal(M.summary(s).title, '요청 출력 확인 중');
  assert.deepEqual(signals(s), ['validation', 'confirming']);
  f.confirming = false;
  assert.deepEqual(signals(s), ['validation']);
});

test('a full subscription cannot hide a 24-hour project cap that outlasts the current grant', () => {
  const now = Date.UTC(2026, 11, 20);
  const until = now + 3600000;
  const s = {
    ...base(),
    active: false,
    phase: 'idle',
    director: {
      armed: true,
      waiting: true,
      left: 5,
      until,
      decision: { reason: 'PRIVATE' },
    },
    policy: { limit: 1, charges: [{ time: now, kind: 'coach' }] },
    flight: {
      enabled: false,
      view: project(
        {
          provider: 'claude',
          windows: {
            five_hour: { at: now, used: 0, reset: until },
            seven_day: { at: now, used: 0, reset: until + 3600000 },
          },
        },
        15,
        now
      ),
    },
  };
  const before = structuredClone(s);
  const item = entry('project', s, null, 0, now);
  const [link] = queue([item]);
  assert.equal(s.flight.view.level, 'normal');
  assert.equal(M.capacity(s, s.director, now).beyond, true);
  assert.equal(M.summary(s, s.director, now).target, 'forecast');
  assert.equal(item.delta, 0);
  assert.deepEqual(item.signals, ['directorExpiry']);
  assert.deepEqual(signals(s, null, now), item.signals);
  assert.equal(attention(s, null, now).label, link.title);
  assert.equal(link.target, 'director');
  assert.equal(item.target, link.target);
  assert.doesNotMatch(JSON.stringify([item, link]), /PRIVATE|coach|charges|policy|five_hour|seven_day/);
  assert.deepEqual(s, before);

  const fresh = () => entry('project', s, null, 0, now);
  const charge = s.policy.charges[0];
  charge.time = until - 86400000;
  assert.equal(fresh().pilot.stage, 'expiry');
  charge.time--;
  assert.deepEqual(fresh().signals, ['directorLimit']);
  assert.equal(
    queue([fresh()]).some((x) => x.id === link.id),
    false
  );
  s.policy.limit = 0;
  assert.deepEqual(fresh().signals, ['directorLimit']);
  s.policy.limit = 1;
  charge.time = now - 86400000;
  assert.equal(fresh().signals, undefined);
  assert.equal(fresh().pilot.stage, 'waiting');
});
test('a quota deadline requires verified data and never outranks a live permission', () => {
  const now = Date.UTC(2026, 11, 20);
  const until = now + 3600000;
  const view = project(
    {
      provider: 'claude',
      windows: {
        five_hour: { at: now, used: 91, reset: until + 1 },
        seven_day: { at: now, used: 10, reset: until + 2 },
      },
    },
    15,
    now
  );
  const s = {
    ...base(),
    phase: 'approval',
    director: { armed: true, waiting: true, left: 3, until },
    flight: { enabled: true, view },
  };
  const row = (at = now) => entry('project', s, null, 0, at);
  assert.deepEqual(row().signals, ['approval', 'directorExpiry']);
  assert.equal(row().target, 'term');
  s.phase = 'ready';
  assert.deepEqual(row(now + 599999).signals, ['directorExpiry']);
  assert.deepEqual(row(now + 600000).signals, ['directorMeter']);
  assert.deepEqual(row(now - 1).signals, ['directorMeter']);
  view.unverified = true;
  assert.deepEqual(row().signals, ['directorMeter']);
  view.unverified = false;
  view.normalAt = String(until + 1);
  assert.deepEqual(row().signals, ['directorLimit']);
  view.normalAt = until + 1;
  s.director.until = 0;
  assert.deepEqual(row().signals, ['directorLimit']);
  s.director.armed = false;
  assert.deepEqual(row().signals, ['quota']);
});
test('a proposal has one actionable signal and closed, applied or archived work cannot be reopened by it', () => {
  const s = base();
  const run = { id: 'run', status: 'ready', verdict: 'clear', patchOK: true };
  assert.deepEqual(signals(s, run), ['proposal']);
  for (const change of [{ archived: true }, { applied: true }, { status: 'cancelled' }])
    assert.deepEqual(signals(s, { ...run, ...change }), []);
  assert.deepEqual(signals(s, { ...run, status: 'failed' }), ['delegateFailure']);
  assert.deepEqual(signals(s, { ...run, verdict: 'check' }), ['decision']);
  assert.deepEqual(signals(s, { ...run, verdict: 'block' }), ['blocked']);
  assert.deepEqual(signals(s, { ...run, stale: true, verdict: 'block' }), ['stale']);
  s.policy.strict = true;
  assert.deepEqual(signals(s, run), ['comparison']);
  s.checks = [{ id: 'test', runId: run.id, status: 'running' }];
  assert.deepEqual(signals(s, run), []);
  run.checkId = 'test';
  s.checks[0].status = 'passed';
  assert.deepEqual(signals(s, run), ['proposal']);
});
test('resume deltas stay honest across the ring boundary, nested edits and failures', () => {
  let s = initial();
  for (let i = 0; i < 307; i++) s = next(s, { kind: 'Stop' });
  s = next(s, { kind: 'PostToolUse', tool: 'Edit', nested: true });
  s = next(s, { kind: 'PostToolUse', tool: 'Edit' });
  s = next(s, { kind: 'ReviewDone' });
  s = next(s, { kind: 'PostToolUseFailure', tool: 'Edit' });
  assert(changes(s, 1).partial);
  assert.deepEqual(changes(s, 306), {
    count: 5,
    partial: false,
    edits: 1,
    failures: 1,
    turns: 1,
    reviews: 1,
  });
  assert.equal(changes(s, 312).count, 0);
});
test('return briefing freezes counts and milestones at the observed sequence, never the wall clock', () => {
  let s = initial();
  for (const e of [
    { kind: 'UserPromptSubmit' },
    { kind: 'PostToolUse', tool: 'Edit' },
    { kind: 'PostToolUse', tool: 'Write' },
    { kind: 'PostToolUseFailure', tool: 'Bash', nested: true },
    { kind: 'PostToolUseFailure', tool: 'PowerShell', provider: 'codex' },
    { kind: 'Stop' },
    { kind: 'ReviewDone' },
    { kind: 'StopFailure' },
  ])
    s = next(s, e, 100 - s.seq);
  const before = structuredClone(s);
  const { steps, omitted, ...stats } = digest(s, 1, 6);
  assert.deepEqual(stats, { count: 5, partial: false, edits: 2, failures: 1, turns: 1, reviews: 0 });
  assert.equal(omitted, 0);
  assert.deepEqual(
    steps.map((step) => step.seq),
    [3, 5, 6]
  );
  assert.equal(steps[0].at, 98);
  assert.equal(steps[0].label, '파일 편집 2회');
  assert.equal(steps[1].tone, 'danger');
  assert.match(steps[1].detail, /Codex/);
  assert.equal(steps[2].label, '턴 종료');
  assert.deepEqual(digest(s, 1, 12), digest(s, 1));
  assert.equal(digest(s, 7, 6).count, 0);
  assert.equal(digest(s, 1, NaN).steps.length, 0);
  assert.deepEqual(s, before);
});
test('return briefing retains failures, requests and final context while bounding noisy histories', () => {
  let s = next(initial(), { kind: 'PermissionRequest' });
  for (let i = 0; i < 12; i++) {
    s = next(s, { kind: 'PostToolUseFailure', tool: 'Edit' });
    s = next(s, { kind: 'UserPromptSubmit' });
  }
  s = next(s, { kind: 'Stop' });
  const d = digest(s, 0);
  assert.equal(d.failures, 12);
  assert.equal(d.steps.length, 7);
  assert.equal(d.omitted, 19);
  assert.equal(d.steps[0].target, 'term');
  assert.equal(d.steps[0].label, '권한 요청');
  assert.equal(d.steps.at(-1).seq, 26);
  assert(d.steps.some((g) => g.tone === 'danger' && g.seq === 24));
  assert(d.steps.every((g, i) => !i || d.steps[i - 1].seq < g.seq));
  for (let i = 0; i < 300; i++) s = next(s, { kind: 'PostToolUse', tool: 'Read' });
  const old = digest(s, 0, 26);
  assert(old.partial);
  assert.equal(old.count, 26);
  assert.deepEqual(old.steps, []);
  const ring = digest(s, 0);
  assert(ring.partial);
  assert.equal(ring.count, 326);
  assert.equal(ring.failures, 0);
  assert.equal(ring.steps[0].label, '자료 탐색 300회');
  assert.equal(ring.omitted, 0);
});
test('return briefing only projects trusted categories, never commands, verdicts or current approvals', () => {
  const s = {
    ...base(),
    seq: 8,
    phase: 'approval',
    checks: [{ status: 'passed' }],
    events: [
      { seq: 1, kind: 'Note', message: 'secret PermissionRequest' },
      { seq: 2, kind: 'PostToolUse', tool: 'secret', time: 'secret' },
      { seq: 3, kind: 'CheckFinished', status: 'secret' },
      { seq: 4, kind: 'Criterion', action: '__proto__' },
      { seq: 5, kind: 'Criterion', action: 'blocked' },
      { seq: 6, kind: 'PermissionRequest', nested: true },
      { seq: 7, kind: 'constructor' },
      { seq: 8, kind: 'PostToolUse', tool: 'Edit', recheck: 2 },
    ],
  };
  const d = digest(s, 0);
  assert.doesNotMatch(JSON.stringify(d), /secret|권한|승인|통과|__proto__|constructor/);
  assert.deepEqual(
    d.steps.map((g) => g.seq),
    [1, 2, 3, 4, 5, 8]
  );
  assert.equal(d.steps[1].at, null);
  assert.equal(d.steps[2].target, 'validation');
  assert.equal(d.steps[2].tone, 'neutral');
  assert.equal(d.steps[4].tone, 'warn');
  assert.equal(d.steps[5].target, 'criteria');
});
test('task transitions isolate waiting, order, completion, correction and removal from terminal actions', () => {
  let s = { ...base(), ...modify(base(), add, () => 'a', 1) };
  assert.deepEqual(s.tasks[0], {
    title: '비교 검증',
    id: 'a',
    reason: '병렬 요청',
    at: 1,
    seq: 0,
    waiting: false,
  });
  s = { ...s, ...modify(s, { ...add, waiting: true }, () => 'b') };
  s = { ...s, ...modify(s, { ...add, op: 'edit', id: 'a', waiting: true }, null, 2) };
  assert.equal(attention(s).label, '응답 대기');
  s = { ...s, ...modify(s, { op: 'first', id: 'a' }) };
  assert.equal(s.tasks[0].waiting, false);
  assert.equal(attention(s).label, '이어 할 일');
  const completed = modify(s, { op: 'done', id: 'a' });
  assert.equal(completed.message, '업무 완료 · 비교 검증');
  assert.equal(completed.tasks.length, 1);
  assert.equal(s.tasks.length, 2);
  assert.deepEqual(modify(completed, { op: 'remove', id: 'b' }), { tasks: [] });
  assert.throws(() => modify(completed, { op: 'done', id: 'a' }));
});
test('tasks reject command-like operations, malformed text, duplicate ids, forged timestamps, stale ids and over-capacity', () => {
  let s = base();
  for (const title of ['', 'x'.repeat(141), 'a\u202eb', 'a\x1bb'])
    assert.throws(() => modify(s, { ...add, title }, () => 'id'));
  for (let i = 0; i < 24; i++)
    s = {
      ...s,
      ...modify(s, { ...add, seq: 92, id: 'malicious', command: 'run' }, () => String(i)),
    };
  assert.equal(s.tasks[0].seq, 0);
  assert.equal(s.tasks[0].id, '23');
  assert(!('command' in s.tasks[0]));
  assert.throws(() => modify(s, add, () => '25'));
  assert.throws(() => modify(s, { op: 'execute', id: '1' }));
  assert.throws(() => restore([s.tasks[1], s.tasks[1]]));
  assert.throws(() => restore([{ ...s.tasks[1], at: Infinity }]));
});
test('old journals migrate, private tasks survive project close and are erased by purge', (t) => {
  const dir = tmp(t),
    j = new Journal(dir, 'D:/한국어');
  fs.writeFileSync(j.file, JSON.stringify({ goal: '기존', seq: 3, events: [] }));
  const old = new Journal(dir, 'D:/한국어');
  assert.deepEqual(old.data.tasks, []);
  old.set(modify(old.data, add, () => 'id'));
  assert.equal(new Journal(dir, 'D:/한국어').data.tasks[0].seq, 3);
  assert.equal(new Journal(dir, 'D:/other').data.tasks.length, 0);
  old.clear();
  assert.deepEqual(new Journal(dir, 'D:/한국어').data, initial());
});
test('delayed PTY close cannot overwrite a reopened project', (t) => {
  const dir = tmp(t);
  let finish;
  const config = {
    base: dir,
    cwd: dir,
    bin: { claude: 'fake' },
    cap: { hooks: false },
    send: () => {},
    ptyFactory: () => ({
      onData() {},
      onExit(fn) {
        finish = fn;
      },
      kill() {},
    }),
  };
  const one = new Workspace(config);
  one.start({ cols: 80, rows: 20 });
  one.dispose();
  const reopened = new Workspace(config);
  reopened.record('Note', { message: '복귀' });
  finish({ exitCode: 0 });
  assert.equal(new Journal(path.join(dir, 'history'), dir).data.events.at(-1).message, '복귀');
  reopened.dispose();
});
test('global guidance cancels inherited reservations and preserves local overrides, global stop cancels both', (t) => {
  const dir = tmp(t);
  const slots = ['a', 'b', 'c'].map((name) => ({
    ws: new Workspace({ base: dir, cwd: path.join(dir, name), bin: {}, cap: {}, send: () => {} }),
  }));
  const [a, b, c] = slots.map((s) => s.ws);
  a.coach.global = { ...a.coach.global, direction: '근거 확인' };
  b.coach.arm = { remaining: 1 };
  c.coach.arm = { remaining: 3 };
  c.coach.override = { ...c.coach.global, direction: '테스트 우선' };
  c.auto.set(true, 3);
  inherit(slots, a);
  assert.equal(b.coach.current.direction, '근거 확인');
  assert.equal(b.coach.arm, null);
  assert.equal(c.coach.current.direction, '테스트 우선');
  assert.equal(c.coach.arm.remaining, 3);
  suspend(slots);
  assert(!c.auto.armed && !c.coach.arm);
  assert.equal(c.coach.current.direction, '테스트 우선');
  for (const { ws } of slots) ws.dispose();
});

test('human decisions, problems and automatic progress are independent of severity', () => {
  const projects = [
    { id: 'account', signals: ['account', 'tool'] },
    { id: 'proposal', signals: ['proposal', 'wakeReview'] },
    { id: 'progress', signals: ['wake', 'confirming'] },
    entry('permission', {
      ...base(),
      provider: 'codex',
      phase: 'approval',
      pendingPermissionUntil: 1900000000000,
    }),
  ];
  const rows = queue(projects);
  assert.equal(rows[0].id, 'approval');
  assert.deepEqual(
    rows.filter((r) => lane(r) === 'decide').map((r) => r.id),
    ['approval', 'account', 'wakeReview', 'proposal']
  );
  assert.deepEqual(
    rows.filter((r) => lane(r) === 'watch').map((r) => r.id),
    ['confirming', 'wake']
  );
  assert.equal(lane({ id: 'terminal' }), 'check');
  assert.equal(lane({ id: 'test', signal: 'validation' }), 'check');
  assert.equal(lane({ id: 'test' }), 'watch');
  assert.equal(lane({ id: 'review', signal: 'assignment' }), 'decide');
  assert.equal(lane({ id: 'review', signal: 'testStale' }), 'check');
  assert.equal(lane({ id: 'running' }), 'watch');
});
test('a returning pilot keeps the allowance separate from unrelated reservations', () => {
  const s = {
    ...base(),
    director: { armed: true, left: 3, handback: 'edit' },
    flight: { armed: true, status: 'active', remaining: 2 },
    coach: { remaining: 1 },
  };
  assert.equal(entry('pilot', s).reserved, 4);
  s.director.handbackCue = true;
  const row = entry('pilot', s);
  assert.equal(row.reserved, 1);
  assert.equal(row.pilot.left, 3);
});

test('only the active project boundary and an observed bit may appear in peer status', () => {
  const director = { armed: true, left: 2, until: 1900000000000, handbackCue: 'PRIVATE reason' };
  const show = (handback, armed = true) =>
    entry('pilot', { ...base(), director: { ...director, handback, armed, busy: true } }).pilot;
  for (const handback of ['failure', 'edit']) {
    assert.equal(show(handback).handback, handback);
    assert.equal(show(handback).returning, true);
    assert.doesNotMatch(JSON.stringify(show(handback)), /PRIVATE/);
    assert(!Object.hasOwn(show(handback, false), 'handback'));
  }
  for (const value of [undefined, 'standard', 'PRIVATE value', 'constructor', ['edit']])
    assert.deepEqual(show(value), { stage: 'assessing', left: 2, until: director.until });
});

test('global guidance reaches only projects in the same work scope', (t) => {
  const dir = tmp(t);
  const slots = ['a', 'b', 'c'].map((name) => ({
    ws: new Workspace({ base: dir, cwd: path.join(dir, name), bin: {}, cap: {}, send: () => {} }),
  }));
  const [a, b, c] = slots.map((s) => s.ws);
  a.coach.scope = b.coach.scope = 'work';
  c.coach.scope = 'personal';
  const before = c.coach.current.direction;
  a.coach.global = { ...a.coach.global, direction: '회사 기준 우선' };
  c.coach.arm = { remaining: 2 };
  inherit(slots, a);
  assert.equal(b.coach.current.direction, '회사 기준 우선');
  assert.equal(c.coach.current.direction, before);
  assert.equal(c.coach.arm.remaining, 2);
  for (const { ws } of slots) ws.dispose();
});

test('what waits for the person is one row for each project, and what goes on alone is none', () => {
  const at = 1900000000000;
  const turn = [
    { seq: 1, kind: 'UserPromptSubmit', time: at },
    { seq: 2, kind: 'PostToolUse', tool: 'Edit', time: at + 1000 },
    { seq: 3, kind: 'Stop', time: at + 2000 },
  ];
  const ended = (more = {}) => ({ ...base(), seq: 3, events: turn, ...more });
  const one = (s, away) => waits([entry('a', s, null, away)])[0];
  // Codex says until when. The words are fixed and name no command.
  const asked = {
    ...base(),
    provider: 'codex',
    phase: 'approval',
    seq: 1,
    events: [{ seq: 1, kind: 'PermissionRequest', provider: 'codex', time: at, message: 'secret' }],
    pendingPermissionUntil: at + 9000,
    criteria: [{ title: 'secret', status: 'blocked' }],
  };
  assert.deepEqual(waits([entry('a', asked)]), [
    {
      id: 'p:a',
      project: 'a',
      name: 'demo',
      kind: 'ask',
      signal: 'approval',
      text: '권한 확인',
      since: at,
      asked: 1,
      until: at + 9000,
    },
  ]);
  assert.deepEqual(
    [one({ ...base(), phase: 'failed' }), one({ ...base(), criteria: asked.criteria })].map((r) => [
      r.kind,
      r.signal,
    ]),
    [
      ['stuck', 'stopped'],
      ['decide', 'criteria'],
    ]
  );
  // A delegated run that goes no further by itself waits, whatever became of it.
  const run = { status: 'ready', verdict: 'clear', patchOK: true };
  const given = (more) => waits([entry('a', base(), { ...run, ...more })])[0]?.signal;
  assert.deepEqual(
    [
      { status: 'failed' },
      { stale: true },
      { verdict: 'block' },
      { verdict: 'mixed' },
      { status: 'running' },
      { archived: true },
    ].map(given),
    ['delegateFailure', 'stale', 'blocked', 'decision', undefined, undefined]
  );
  // A record of the autopilot that cannot be read stops nothing else.
  assert.equal(one({ ...base(), flight: { status: 'error' } }), undefined);
  // A turn that ended while the person was away, and only then.
  assert.deepEqual(one(ended(), 0), {
    id: 'p:a',
    project: 'a',
    name: 'demo',
    kind: 'done',
    text: '턴이 끝났습니다',
    since: at + 2000,
  });
  assert.equal(one(ended()), undefined, 'In sight');
  assert.equal(one(ended(), 3), undefined, 'Seen');
  assert.equal(one(ended({ read: 3 }), 0), undefined, 'Confirmed');
  assert.equal(one(ended({ phase: 'busy' }), 0), undefined);
  assert.equal(one(ended({ active: false }), 0), undefined);
  assert.equal(one(ended({ flight: { armed: true, status: 'active', remaining: 2 } }), 0), undefined);
  assert.equal(one(ended({ director: { armed: true, left: 1 } }), 0), undefined);
  assert.equal(one({ ...base(), seq: 1, events: [{ seq: 1, kind: 'SessionStart', time: at }] }, 0), undefined);
  // A failed test is something to look into. It does not wait for an answer.
  assert.equal(one({ ...base(), checks: [{ status: 'failed' }] }), undefined);
});

test('one order for the projects and the sessions, on both screens', () => {
  const { order, ago } = require('../src/ui/rail.js');
  const row = (id, kind, since, until) => ({ id, kind, since, until });
  const rows = [
    row('turn', 'done', 1),
    row('choice', 'decide', 0),
    row('halt', 'stuck', 5),
    row('late', 'ask', 9),
    row('early', 'ask', 2),
    row('runs out', 'ask', 10, 100),
    row('unknown', 'ask', 0),
    row('second', 'decide', 0),
  ];
  assert.deepEqual(
    order(rows).map((r) => r.id),
    ['runs out', 'early', 'late', 'unknown', 'halt', 'choice', 'second', 'turn']
  );
  assert.equal(rows[0].id, 'turn', 'The given list stays as it is');
  const now = 1900000000000;
  assert.deepEqual(
    [0, now, now - 59000, now - 61000, now - 3600000, now - 90000000, now + 90000].map((t) => ago(t, now)),
    ['', '방금', '방금', '1분 전', '1시간 전', '1일 전', '']
  );
});

test('a session that a limit or an error stopped waits, with either provider', () => {
  const at = 1900000000000;
  const events = (provider, ...kinds) =>
    kinds.map((kind, i) => ({ seq: i + 1, kind, provider, time: at + i }));
  const one = (more) => waits([entry('a', { ...base(), seq: 9, ...more }, null, 0)])[0];
  const codex = (...kinds) => one({ provider: 'codex', events: events('codex', ...kinds) });
  // Codex is back at its prompt after it. Only the record says how the turn ended.
  const halt = codex('SessionStart', 'UserPromptSubmit', 'StopFailure');
  assert.deepEqual([halt.kind, halt.signal, halt.text], ['stuck', 'stopped', '세션 멈춤']);
  assert.equal(codex('UserPromptSubmit', 'StopFailure', 'UserPromptSubmit', 'Stop').kind, 'done');
  assert.equal(codex('UserPromptSubmit', 'StopFailure', 'SessionStart'), undefined, 'Begun anew');
  assert.equal(codex('UserPromptSubmit', 'Interrupt'), undefined, 'The person stopped it');
  const busy = { provider: 'codex', phase: 'busy', events: events('codex', 'StopFailure') };
  assert.equal(one(busy), undefined, 'It goes on');
  // One that comes back by itself waits for nobody.
  const wake = { armed: true, status: 'parked', view: { level: 'limited' } };
  assert.equal(one({ phase: 'failed', flight: wake }), undefined);
  // The last conversation cannot be resumed. Nothing has stopped, it is only to look at.
  const old = { ...base(), active: false, phase: 'idle', problem: true };
  assert.equal(one(old), undefined);
  assert.deepEqual(entry('a', old).signals, ['failed']);
  assert.equal(lane({ id: 'failed' }), 'check');
  assert.equal(one({ ...old, broken: true }).signal, 'stopped');
  assert.equal(one({ phase: 'busy', problem: true }), undefined, 'It works');
});

test('two folders of one name are told apart in every list', () => {
  const { names } = require('../src/core/worklist.js');
  const items = [
    { ...entry('aaaaaaaa', { ...base(), phase: 'failed' }), name: 'App' },
    { ...entry('bbbbbbbb', { ...base(), phase: 'failed' }), name: 'app' },
    { ...entry('cccccccc', { ...base(), phase: 'failed' }), name: 'other' },
  ];
  const told = ['[aaaaaa] App', '[bbbbbb] app', 'other'];
  assert.deepEqual([...names(items).values()], told);
  assert.deepEqual(
    waits(items).map((r) => r.name),
    told
  );
});

test('what waits keeps its time and its turn until it is over', () => {
  const { Standing } = require('../src/core/standing.cjs');
  let now = 1000;
  const s = new Standing(() => now);
  const plan = { id: 'p:a', project: 'a', kind: 'decide', signal: 'proposal', since: 0 };
  const halt = { id: 'p:b', project: 'b', kind: 'stuck', signal: 'stopped', since: 700 };
  const talk = { id: 's:1', session: '1', kind: 'ask', since: 500 };
  // When it came up in a project that was just opened nobody knows.
  assert.deepEqual(
    s.keep([plan, halt, talk], ['a', 'b']).map((r) => r.since),
    [0, 700, 500]
  );
  s.keep([halt, talk], ['a', 'b']);
  now = 2000;
  // A later record of the project does not make it wait anew.
  const rows = s.keep([talk, { ...halt, since: 1900 }, plan], ['a', 'b']);
  assert.deepEqual(
    rows.map((r) => r.since),
    [500, 700, 2000]
  );
  const next = () => s.next(rows).id;
  assert.deepEqual([next(), next()], ['s:1', 'p:b']);
  // The person did not get there: it is the next one still.
  s.missed(halt);
  assert.deepEqual([next(), next(), next()], ['p:b', 'p:a', 's:1']);
  // The question was answered and another one came.
  const asked = s.keep([{ ...talk, since: 2500 }, halt, plan], ['a', 'b']);
  assert.equal(s.next(asked).id, 's:1');
  // A plan that was decided is forgotten. The next plan is a new one.
  assert.deepEqual([s.next(asked).id, s.next(asked).id], ['p:b', 'p:a']);
  s.keep([asked[0], halt], ['a', 'b']);
  now = 3000;
  const again = s.keep([asked[0], halt, plan], ['a', 'b']);
  assert.equal(again[2].since, 3000);
  assert.equal(s.next(again).id, 'p:a');
  assert.equal(s.next([]), undefined);
  assert.equal(s.known.size, 3);
});

test('a request that comes in between leaves a decision its time, and the next request is new', () => {
  const { Standing } = require('../src/core/standing.cjs');
  const at = 1900000000000;
  let now = at;
  const s = new Standing(() => now);
  const plan = { status: 'ready', verdict: 'clear', patchOK: true };
  const seen = (state, run) => s.keep(waits([entry('a', { ...base(), ...state }, run)], true), ['a']);
  const ask = (seq) => ({
    phase: 'approval',
    seq,
    events: [{ seq, kind: 'PermissionRequest', time: now }],
  });
  seen({}, null);
  assert.deepEqual([seen({}, plan)[0].signal, seen({}, plan)[0].since], ['proposal', at]);
  s.next(seen({}, plan));
  now += 7200000;
  const [first] = seen(ask(5), plan);
  assert.deepEqual([first.signal, first.since], ['approval', now]);
  s.next([first]);
  const passed = (rows) => s.known.get(rows[0].id + ' ' + rows[0].signal).passed;
  assert.equal(passed(seen(ask(5), plan)), true);
  // After very many records its own is gone. It is the same request.
  const old = seen({ ...ask(5), events: [{ seq: 400, kind: 'Note', time: now + 5 }] }, plan);
  assert.deepEqual([old[0].since, passed(old)], [now, true]);
  // Claude gives no deadline. The record tells the second request from the first.
  assert.equal(passed(seen(ask(7), plan)), false);
  const [again] = seen({}, plan);
  assert.deepEqual([again.signal, again.since, passed([again])], ['proposal', at, true]);
  // An account that has to be checked is new now, whenever the last record was.
  const held = { inputBlocked: true, seq: 1, events: [{ seq: 1, kind: 'Stop', time: at }] };
  assert.equal(seen(held, null)[0].since, now);
});
