'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { capture, restore, restoreCheck } = require('../src/core/decision-trace.js');

const now = 1_900_000_000_000;
const decision = { action: 'ask', target: 'terminal', reason: '비공개' };
const options = { now, revision: 123, level: 3, armed: true, limit: 5, left: 3 };
const window = { status: 'fresh', at: now - 10, reset: now + 1000, left: 75 };
const view = { level: 'normal', rows: [window, window] };
const check = { id: 'Test-1', time: now, status: 'running' };
const criterion = { id: 'proof-1', seq: 23, status: 'verified' };
const facts = () => ({
  phase: 'approval',
  pendingPermission: false,
  pendingPermissionId: 'ticket',
  routing: { scope: 'personal', epoch: 12345 },
  flight: { view },
  criteria: [{ ...criterion, title: '기준', note: '메모', source: { name: 'private.js' } }],
  tasks: [
    { waiting: true, title: '응답' },
    { waiting: false, title: '질문' },
  ],
  checks: [{ ...check, names: ['private.js'], target: 'c'.repeat(64) }],
  session: 'private-session',
  account: { email: 'never@example.org' },
});
const trace = {
  v: 1,
  revision: 123,
  phase: 'approval',
  action: 'ask',
  target: 'terminal',
  level: 3,
  permission: true,
  criteria: [criterion],
  tasks: 2,
  waiting: 1,
  check,
  quota: 'normal',
  grant: { used: 2, limit: 5 },
};

test('capture freezes only the observed fields and restore strips extra data at every depth', () => {
  const s = facts();
  const saved = capture(s, decision, options);
  s.criteria[0].seq++;
  s.checks[0].status = 'failed';
  s.tasks.pop();
  assert.deepEqual(saved, trace);
  assert.deepEqual(
    restore({
      ...saved,
      session: s.session,
      grant: { ...saved.grant, authority: 'private', until: now },
      criteria: [{ ...criterion, title: 'private', note: 'private' }],
      check: { ...check, raw: 'private', names: ['file'] },
    }),
    trace
  );
  assert.deepEqual(restoreCheck({ ...check, reviewed: true, result: {}, entry: 'file' }), check);
});

test('permission is an observed flag, and no grant, no check and zero counts are explicit', () => {
  const s = { phase: 'idle', criteria: [], checks: [], tasks: [] };
  const data = { revision: 1, level: 0, armed: false, history: [trace] };
  const d = { action: 'wait' };
  assert.deepEqual(capture(s, d, data), {
    v: 1,
    revision: 1,
    phase: 'idle',
    action: 'wait',
    target: '',
    level: 0,
    permission: false,
    criteria: [],
    tasks: 0,
    waiting: 0,
    check: null,
    quota: 'unknown',
    grant: null,
  });
  assert.equal(capture({ ...s, pendingPermission: true }, decision, data).permission, true);
});

test('quota uses live freshness, reset and classification rules at the recorded time', () => {
  const read = (overrides, scope = 'personal') =>
    capture(
      { ...facts(), routing: { scope }, flight: { view: { ...view, ...overrides } } },
      decision,
      options
    ).quota;
  assert.equal(read({}, 'unset'), 'unknown');
  assert.equal(read({ unverified: true }), 'unknown');
  assert.equal(read({ level: 'private' }), 'unknown');
  assert.equal(read({ rows: [] }), 'unknown');
  for (const x of [
    { at: now + 1 },
    { at: now - 600000 },
    { reset: now },
    { status: 'stale' },
    { left: Infinity },
  ])
    assert.equal(read({ rows: [window, { ...window, ...x }] }), 'unknown');
  for (const level of ['normal', 'short', 'wait', 'limited'])
    assert.equal(read({ rows: [{ ...window, at: now - 599999 }], level }, 'work'), level);
});

test('unknown values, non-unique identities, impossible counts and incomplete facts fail closed', () => {
  for (const bad of [
    { v: 2 },
    { revision: 0 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
    { level: -1 },
    { level: 5 },
    { phase: 'private' },
    { action: 'execute' },
    { target: 'constructor' },
    { quota: 'fresh' },
    { permission: false },
    { permission: 1 },
    { tasks: 25 },
    { waiting: 3 },
    { waiting: 0.1 },
    { criteria: [criterion, criterion] },
    { criteria: Array.from({ length: 9 }, (_, i) => ({ ...criterion, id: String(i) })) },
    { criteria: [{ ...criterion, seq: -1 }] },
    { criteria: [{ ...criterion, id: 'sk-' + 'a'.repeat(20) }] },
    { criteria: [{ ...criterion, status: 'constructor' }] },
    { grant: { used: -1, limit: 1 } },
    { grant: { used: 3, limit: 2 } },
    { grant: { used: 0, limit: 11 } },
    { grant: { used: 0, limit: 0 } },
  ])
    assert.equal(restore({ ...trace, ...bad }), null, JSON.stringify(bad));
  for (const field of Object.keys(trace)) assert.equal(restore({ ...trace, [field]: undefined }), null);
  for (const bad of [
    { time: 0 },
    { id: 'file.js' },
    { id: 'a'.repeat(64) },
    { id: 'sk-' + 'a'.repeat(20) },
    { status: 'constructor' },
  ]) {
    assert.equal(restoreCheck({ ...check, ...bad }), null);
    assert.equal(restore({ ...trace, check: { ...check, ...bad } }), null);
  }
  for (const bad of [{ tasks: [{}] }, { checks: [null] }, { pendingPermission: 'yes' }])
    assert.equal(capture({ ...facts(), ...bad }, decision, options), null);
  for (const bad of [{ left: '2' }, { left: 6 }, { left: -1 }, { armed: 'yes' }])
    assert.equal(capture(facts(), decision, { ...options, ...bad }), null);
  assert.equal(capture(null, decision, options), null);
  assert.equal(restore(null), null);
  assert.equal(restoreCheck(null), null);
});
