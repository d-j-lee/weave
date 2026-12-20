'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { entry, attention, queue } = require('../src/core/worklist.js');
const { Workspace } = require('../src/core/workspace.cjs');
const { project } = require('../src/core/runway.js');

const base = { name: 'demo', seq: 0, read: 0, active: true, seen: true, phase: 'ready' };
const due = 1800000000000;
const now = due - 3600000;
function reading(used, reset = now + 60000, limited = false) {
  return project(
    {
      provider: 'claude',
      limited,
      windows: {
        five_hour: { at: now, used, reset },
        seven_day: { at: now, used: 20, reset: now + 86400000 },
      },
    },
    15,
    now
  );
}
const waiting = {
  ...base,
  provider: 'codex',
  phase: 'approval',
  pendingPermissionUntil: due,
  pendingPermissionId: 'PRIVATE ticket',
};

test('live timed approvals rank by the earliest expiry, then stable untimed requests, never by received text', () => {
  const data = [
    entry('ordinary', { ...waiting, provider: 'claude' }),
    entry('later', { ...waiting, pendingPermissionUntil: due + 1 }),
    entry('earlier', waiting),
    entry('same', waiting),
    entry('malformed', { ...waiting, pendingPermissionUntil: 'PRIVATE' }),
    entry('inactive', { ...waiting, active: false }),
    entry('resolved', { ...waiting, phase: 'busy' }),
  ];
  const before = structuredClone(data);
  assert.deepEqual(
    queue(data).map((r) => r.projectId),
    ['earlier', 'same', 'later', 'ordinary', 'malformed']
  );
  assert.deepEqual(data, before);
  for (const i of [0, 4, 5, 6]) assert(!Object.hasOwn(data[i], 'permissionUntil'));
  assert.equal(data[2].permissionUntil, due);
  assert.match(data[2].detail, /권한 검토/);
  assert.equal(queue(data)[0].detail, data[2].detail);
  assert.match(data[0].detail, /터미널/);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE/);
});

test('a sessionless director can wait for fresh usage or capacity without exposing a plan, goal, or content', () => {
  const s = {
    ...base,
    active: false,
    phase: 'idle',
    goal: 'PRIVATE goal',
    director: {
      armed: true,
      waiting: true,
      left: 3,
      until: due,
      direction: 'PRIVATE',
      interruption: { at: due, used: 3, stage: 'PRIVATE' },
      history: [{ reason: 'PRIVATE' }],
    },
    flight: { enabled: false },
  };
  for (const [view, stage, signal] of [
    [project({}, 15, now), 'measurement', 'directorMeter'],
    [{ level: 'normal' }, 'measurement', 'directorMeter'],
    [reading(30, due, true), 'quota', 'directorLimit'],
    [reading(90), 'quota', 'directorLimit'],
    [reading(80), 'quota', 'directorLimit'],
    [reading(80, due), 'expiry', 'directorExpiry'],
    [reading(90, due + 1), 'expiry', 'directorExpiry'],
    [reading(30), 'waiting', null],
  ]) {
    s.flight.view = { ...view, why: 'PRIVATE' };
    const item = entry('one', s, null, undefined, now);
    assert.deepEqual(item.pilot, { stage, left: 3, until: due });
    assert.deepEqual(item.signals, signal ? [signal] : undefined);
    assert.equal(item.target, 'director');
    assert.equal(item.reserved, 3);
    assert.doesNotMatch(JSON.stringify([item, ...queue([item])]), /PRIVATE/);
  }
  s.director.waiting = false;
  s.director.left = 'PRIVATE';
  s.director.until = 'PRIVATE';
  assert.deepEqual(entry('one', s).pilot, { stage: 'watch', left: 0, until: 0 });
  s.director.armed = false;
  s.director.needsReview = true;
  const returned = entry('one', s);
  assert.equal(returned.pilot, undefined);
  assert.deepEqual(returned.signals, ['director']);
  assert.equal(returned.reserved, 0);
  assert.doesNotMatch(JSON.stringify(returned), /PRIVATE/);
});

test('directed turns and the project approval covering them count once, including manual-input wait', () => {
  const s = {
    ...base,
    director: { armed: true, left: 4, until: due },
    flight: { armed: true, status: 'armed', remaining: 4 },
  };
  assert.equal(entry('id', s).pilot.stage, 'input');
  s.flight.status = 'active';
  assert.equal(entry('id', s).pilot.stage, 'running');
  assert.equal(entry('id', s).reserved, 4);
  s.director.busy = true;
  assert.equal(entry('id', s).pilot.stage, 'assessing');
  s.phase = 'approval';
  assert.equal(entry('id', s).target, 'term');
});

test('the sidebar leads to the same first live issue as the queue and never reopens an archived item', () => {
  const state = {
    ...base,
    seq: 3,
    read: 2,
    flight: { armed: true, status: 'parked', enabled: true, wakeAt: due, view: { level: 'wait' } },
    criteria: [{ status: 'stale' }],
    checks: [{ status: 'failed' }],
  };
  for (const expected of ['validation', 'criteria', 'flight']) {
    const item = entry('id', state, null, 0);
    assert.equal(item.target, expected);
    assert.equal(queue([item])[0].target, expected);
    assert.equal(item.delta, 1);
    assert.equal(item.pulse.wakeAt, due);
    if (expected === 'validation') state.checks[0].reviewed = true;
    else state.criteria = [];
  }
  state.flight.armed = false;
  state.flight.enabled = false;
  state.flight.remaining = 2;
  state.flight.wakesLeft = 1;
  assert.equal(entry('id', state).pulse.wakeAt, undefined);
  assert.equal(entry('id', state).reserved, 0);
  for (const run of [
    { status: 'ready', stale: true, archived: true },
    { status: 'failed', archived: true },
    { status: 'running', team: true, awaiting: true, archived: true },
    { status: 'failed', applied: true },
  ]) {
    assert.equal(attention(state, run).target, 'term');
    assert.equal(entry('id', state, run).signals, undefined);
  }
});

test('native roster reads only the Codex deadline and a disabled meter only when required for the director', () => {
  let reads = 0;
  const w = {
    cwd: 'demo',
    journal: { data: { ...base, provider: 'codex' } },
    provider: 'codex',
    phase: 'approval',
    seen: true,
    pty: {
      pendingPermissionUntil: due,
      get pendingPermissionId() {
        throw Error('permission ticket access');
      },
    },
    flight: {
      clock: () => now,
      activity: () => ({ enabled: false }),
      view() {
        reads++;
        return { level: 'unknown', why: 'PRIVATE' };
      },
    },
    helpers: new Map(),
    coach: { snapshot: () => ({}) },
    auto: {},
    director: {},
    batch: {},
  };
  const read = () => Workspace.prototype.entry.call(w, 'demo');
  assert.equal(read().permissionUntil, due);
  assert.equal(reads, 0);
  w.phase = 'idle';
  w.provider = w.journal.data.provider = 'claude';
  w.pty = null;
  w.director = { armed: true, grant: { waiting: true, until: due, left: 3, authority: 'PRIVATE' } };
  const item = read();
  assert.equal(reads, 1);
  assert.equal(item.permissionUntil, undefined);
  assert.deepEqual(item.pilot, { stage: 'measurement', left: 3, until: due });
  assert.doesNotMatch(JSON.stringify(item), /PRIVATE/);
  w.flight.view = () => reading(30);
  w.journal.data.policy = { limit: 1, charges: [{ time: now, kind: 'coach' }] };
  const full = read();
  assert.deepEqual(full.pilot, { stage: 'expiry', left: 3, until: due });
  assert.deepEqual(full.signals, ['directorExpiry']);
  assert.doesNotMatch(JSON.stringify(full), /PRIVATE|coach|charges|policy/);
  const link = queue([full])[0];
  assert.equal(link.target, 'director');
  w.journal.data.policy.charges[0].time = now - 86400000;
  assert.equal(
    queue([read()]).find((r) => r.id === link.id),
    undefined
  );
  assert.equal(read().pilot.stage, 'waiting');
});
