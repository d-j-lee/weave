'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initial, next } = require('../src/core/journal.cjs');
const { pulse, entry } = require('../src/core/worklist.js');

function history(events) {
  let s = { ...initial(), active: true, phase: 'ready', seen: true, name: 'demo' };
  for (const event of events)
    s = next(s, typeof event === 'string' ? { kind: event } : event, 1000 + s.seq);
  return s;
}
const stats = ({ turns, edits, failures, reviews, partial, lastAt }) => [
  turns,
  edits,
  failures,
  reviews,
  partial,
  lastAt,
];

test('session counters follow the latest read or departure cursor without acknowledging anything', () => {
  const s = history([
    'Stop',
    { kind: 'PostToolUse', tool: 'Edit' },
    'StopFailure',
    'ReviewDone',
    'Stop',
    { kind: 'PostToolUseFailure', tool: 'Edit' },
  ]);
  s.read = 1;
  const before = structuredClone(s);
  assert.deepEqual(stats(pulse(s)), [1, 1, 2, 1, false, 1005]);
  assert.deepEqual(stats(entry('one', s, null, 3).pulse), [1, 0, 1, 1, false, 1005]);
  assert.deepEqual(stats(pulse(s, null, 0)), [1, 1, 2, 1, false, 1005]);
  assert.deepEqual(stats(pulse(s, null, 6)), [0, 0, 0, 0, false, 1005]);
  assert.deepEqual(s, before);
});

test('legacy Claude, Codex and nested activity cannot replace one another on the roster', () => {
  const s = history([
    { kind: 'PostToolUse', tool: 'Edit' },
    'ReviewFailed',
    { kind: 'Stop', provider: 'codex' },
    { kind: 'ReviewDone', provider: 'codex' },
    { kind: 'PostToolUseFailure', provider: 'codex', nested: true },
    { kind: 'ReviewFailed', nested: true },
  ]);
  assert.deepEqual(stats(pulse(s)), [0, 1, 1, 0, false, 1001]);
  assert.deepEqual(entry('a', s).signals, ['reviewFailed']);
  s.provider = 'codex';
  const row = entry('a', s);
  assert.deepEqual(stats(row.pulse), [1, 0, 0, 1, false, 1003]);
  assert.equal(row.signals, undefined);
  assert.equal(row.label, '검토 도착');
  const other = next(s, { kind: 'PostToolUseFailure', provider: 'claude' }, 1010);
  assert.equal(entry('a', other).signals, undefined);
  assert.deepEqual(stats(pulse(other)), stats(row.pulse));
});

test('ring loss and duplicate sequence numbers are distinct from filtered events and wall time', () => {
  const s = history(Array(304).fill('Stop'));
  assert.deepEqual(stats(pulse(s)), [300, 0, 0, 0, true, 1303]);
  assert.deepEqual(stats(pulse(s, null, 4)), [300, 0, 0, 0, false, 1303]);
  const small = history(['Stop', 'Stop', 'Stop', 'Stop']);
  small.events[1].seq = 1;
  small.events[2].time = 2000;
  small.events[3].time = 100;
  small.events.push({ seq: 5, kind: 'Stop', time: 3000 });
  assert.deepEqual(stats(pulse(small)), [3, 0, 0, 0, true, 100]);
  assert.deepEqual(stats(pulse(small, null, 2)), [2, 0, 0, 0, false, 100]);
});

test('active assignments, builders, reviewers and independent helpers are counted only once', () => {
  const s = history([]);
  s.helpers = [{ status: 'running' }, { status: 'cancelled' }, { status: 'running' }];
  const active = { state: 'running' };
  const run = { status: 'running', team: true, awaiting: true, nodes: { plan: { state: 'done' } } };
  const current = () => {
    const { team, workers, helpers } = entry('id', s, run).pulse;
    return [team, workers, helpers];
  };
  assert.deepEqual(current(), ['assignment', 0, 2]);
  run.awaiting = false;
  run.nodes.build = { state: 'running', sessions: [active, active] };
  assert.deepEqual(current(), ['team', 2, 2]);
  run.nodes.build.sessions[0] = { state: 'done' };
  assert.deepEqual(current(), ['team', 1, 2]);
  run.nodes.build.state = 'done';
  run.nodes.audit = active;
  run.nodes.verify = active;
  assert.deepEqual(current(), ['team', 2, 2]);
  run.team = false;
  assert.deepEqual(current(), ['solo', 2, 2]);
  run.reference = true;
  assert.deepEqual(current(), ['none', 0, 2]);
  run.reference = false;
  run.status = 'cancelled';
  assert.deepEqual(current(), ['none', 0, 2]);
});

test('a parked session retains wake counts and independent checks without a running PTY', () => {
  const s = {
    ...history([]),
    active: false,
    phase: 'idle',
    checks: [{ status: 'running' }],
    flight: { armed: true, status: 'parked', remaining: 4, wakesLeft: 2 },
  };
  const p = entry('x', s);
  assert.deepEqual(p.signals, ['wake']);
  assert.equal(p.reserved, 6);
  assert.deepEqual(p.pulse, {
    phase: 'idle',
    lastAt: null,
    turns: 0,
    edits: 0,
    failures: 0,
    reviews: 0,
    partial: false,
    helpers: 0,
    team: 'none',
    workers: 0,
    flight: 'parked',
    remaining: 4,
    wakesLeft: 2,
    checking: true,
  });
  s.flight.armed = false;
  const idle = pulse(s);
  assert.equal(idle.flight, 'off');
  assert.equal(idle.remaining, 0);
  assert.equal(idle.wakesLeft, 0);
  s.flight.status = 'saved';
  assert.equal(pulse(s).flight, 'saved');
});

test('peer activity excludes user payload, provider metadata and malformed counts', () => {
  const s = history([{ kind: 'Note', message: 'private-note' }]);
  s.events[0].time = 'private-time';
  Object.assign(s, {
    phase: 'private-phase',
    cwd: 'private-path',
    session: 'private-id',
    pendingPermissionId: 'private-ticket',
    remaining: 'private-count',
    goal: 'private-goal',
    flight: {
      status: 'private-flight',
      armed: true,
      config: { direction: 'private-directions' },
      remaining: 'private-quota',
      wakesLeft: 'private-wakes',
    },
    helpers: [{ status: 'running', result: 'private-answer' }],
    coach: { remaining: 'private-coach' },
  });
  Object.defineProperty(s, 'terminal', {
    get() {
      throw Error('No terminal read allowed');
    },
  });
  const run = {
    status: 'running',
    team: true,
    nodes: {
      build: {
        state: 'running',
        sessions: [{ state: 'running', task: 'private-task', files: ['private-file'] }],
      },
    },
  };
  const row = entry('id', s, run);
  assert.doesNotMatch(JSON.stringify(row), /private-/);
  assert.equal(row.pulse.phase, 'unknown');
  assert.equal(row.pulse.lastAt, null);
  assert.equal(row.pulse.flight, 'off');
  assert.equal(row.reserved, 0);
});

test('approval comes only from the live session, independent of stale history or terminal text', () => {
  const s = history(['PermissionRequest', { kind: 'Note', message: 'PermissionRequest FAIL' }]);
  s.terminal = 'PermissionRequest';
  assert.equal(pulse(s).phase, 'ready');
  assert.equal(pulse(s).failures, 0);
  s.phase = 'approval';
  assert.equal(pulse(s).phase, 'approval');
  s.active = false;
  assert.notEqual(pulse(s).phase, 'approval');
});
