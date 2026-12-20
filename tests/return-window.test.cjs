'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { register } = require('../src/core/return-window.js');

function fixture() {
  const tracker = register(),
    owner = {};
  const s = {
    cwd: 'test',
    provider: 'claude',
    routing: { scope: 'work', kind: 'company', epoch: 8 },
    seq: 11,
    read: 11,
    director: { revision: 12, stream: 10, history: [{ choice: 'prior' }], needsReview: true },
  };
  function add(n = 1) {
    const d = s.director;
    for (let i = 0; i < n; i++) d.history.unshift({ choice: 'r' + ++d.revision });
    d.history.length = Math.min(d.history.length, 80);
  }
  return {
    owner,
    s,
    add,
    tracker,
    leave: () => tracker.leave(owner, s, s.director.revision),
    back: () => tracker.back(owner, s, s.director.revision),
    read: () => tracker.changes(owner, s),
  };
}
test('the first unreviewed departure survives a second visit and does not transfer to peers', () => {
  const x = fixture();
  x.leave();
  x.add();
  x.back();
  x.leave();
  x.add(2);
  x.back();
  const snap = x.read();
  assert.equal(snap.count, 3);
  assert.equal(snap.latest.choice, 'r15');
  assert.equal(x.tracker.changes({}, x.s), null);
  x.add();
  x.tracker.acknowledge(x.owner, x.s, snap);
  assert.equal(x.read().count, 1);
  const last = x.read();
  x.tracker.acknowledge(x.owner, x.s, last);
  assert.equal(x.read(), null);
  assert.equal(x.s.director.needsReview, true);
  assert.deepEqual([x.s.read, x.s.seq], [11, 11]);
});
test('a delayed state waits for the host revision, ignores unchanged returns and handles retention', () => {
  const x = fixture();
  x.leave();
  x.back();
  x.add();
  assert.equal(x.read(), null);
  x.leave();
  x.tracker.back(x.owner, x.s, 15);
  assert.equal(x.read(), null);
  x.add(2);
  assert.equal(x.read().count, 2);
  x.add(90);
  assert.equal(x.read().count, 92);
  assert.equal(x.read().partial, true);
});
test('scope changes permanently discard the old comparison and invalidate old acknowledgements', () => {
  for (const change of [
    { provider: 'codex' },
    { cwd: 'other' },
    { routing: { epoch: 9 } },
    { director: { stream: 1001, revision: 1002, history: [] } },
    { director: { revision: 14, history: [] } },
  ]) {
    const x = fixture();
    x.leave();
    x.add();
    x.back();
    const snap = x.read();
    assert.equal(x.tracker.changes(x.owner, { ...x.s, ...change }), null);
    assert.equal(x.read(), null);
    x.leave();
    x.add();
    x.back();
    x.tracker.acknowledge(x.owner, x.s, snap);
    assert.equal(x.read().count, 1);
  }
});
test('decisions arriving in an open recap can be retained independently of journal reads', () => {
  const x = fixture();
  x.add(2);
  x.tracker.observe(x.owner, x.s, 12);
  const snap = x.read();
  x.tracker.observe(x.owner, x.s, 13);
  assert.equal(x.read().count, 2);
  x.leave();
  x.tracker.acknowledge(x.owner, x.s, snap);
  x.add();
  x.back();
  assert.equal(x.read().count, 1);
  x.leave();
  x.tracker.back(x.owner, x.s, null);
  assert.equal(x.read(), null);
});

test('reading a stale sheet retains a newer return still in transit from the host', () => {
  const x = fixture();
  x.leave();
  x.add();
  x.back();
  const first = x.read();
  x.leave();
  x.tracker.back(x.owner, x.s, 14);
  x.tracker.acknowledge(x.owner, x.s, first);
  assert.equal(x.read(), null);
  x.add();
  assert.equal(x.read().count, 1);
  assert.equal(x.read().latest.choice, 'r14');
});
