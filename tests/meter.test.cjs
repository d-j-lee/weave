'use strict';
// A lower Codex reading in a live period is held until a later full read repeats
// it. Each guard of that recovery is pinned here at the meter itself.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Meter } = require('../src/core/meter.cjs');

const t0 = 1_900_000_000_000;
const minute = 60000;
const read = (five, seven = 20, shift = 0) => ({
  five_hour: {
    used_percentage: five,
    resets_at: Math.floor((t0 + 3 * 3600000 + shift) / 1000),
    minutes: 300,
  },
  seven_day: {
    used_percentage: seven,
    resets_at: Math.floor((t0 + 3 * 86400000) / 1000),
    minutes: 10080,
  },
});
// The account check clears the flag before each full read, as codex-usage does.
function full(m, five, at, shift = 0) {
  m.unverified = false;
  m.sample(read(five, 20, shift), at);
}
const used = (m) => m.windows.five_hour.used;

test('a drop is confirmed only by a full read at least a minute after it was first seen', () => {
  const m = new Meter('codex');
  full(m, 70, t0);
  full(m, 62, t0 + 1000);
  assert(m.unverified);
  assert.equal(used(m), 70);
  // The same lagging value again within the minute does not confirm it...
  full(m, 62, t0 + 30000);
  assert(m.unverified);
  assert.equal(used(m), 70);
  // ...nor does it restart the minute.
  full(m, 62, t0 + 1000 + minute);
  assert(!m.unverified);
  assert.equal(used(m), 62);
});

test('a partial notification neither seeds nor confirms a drop', () => {
  const m = new Meter('codex');
  full(m, 70, t0);
  m.sample(read(62), t0 + 1000, { partial: true });
  assert.equal(used(m), 70);
  // The first full lower reading starts the wait; a partial one did not.
  full(m, 62, t0 + 1000 + minute);
  assert(m.unverified);
  assert.equal(used(m), 70);
  full(m, 62, t0 + 1000 + 2 * minute);
  assert(!m.unverified);
  assert.equal(used(m), 62);
});

test('a read older than the baseline cannot seed a drop', () => {
  const m = new Meter('codex');
  full(m, 50, t0 + 10000);
  full(m, 40, t0 + 9000);
  assert.equal(used(m), 50);
  // Had the old read counted, this would confirm it.
  full(m, 40, t0 + 9000 + minute + 1000);
  assert(m.unverified);
  assert.equal(used(m), 50);
});

test('the period end may move by seconds, but another period never confirms a drop', () => {
  const m = new Meter('codex');
  full(m, 70, t0);
  full(m, 62, t0 + 1000);
  full(m, 62, t0 + 1000 + minute, 30000);
  assert(!m.unverified);
  assert.equal(used(m), 62);
  const n = new Meter('codex');
  full(n, 70, t0);
  full(n, 62, t0 + 1000);
  full(n, 62, t0 + 1000 + minute, 10 * minute);
  assert(n.unverified);
  assert.equal(used(n), 70);
});

test('a higher reading discards the waiting drop', () => {
  const m = new Meter('codex');
  full(m, 70, t0);
  full(m, 62, t0 + 1000);
  full(m, 75, t0 + 2000);
  assert(!m.unverified);
  // The same lower value later is a new candidate, not a confirmation.
  full(m, 62, t0 + 1000 + minute);
  assert(m.unverified);
  assert.equal(used(m), 75);
});

test('after an accepted drop, a rise back to the earlier peak pays off no booking', () => {
  const m = new Meter('codex');
  full(m, 70, t0);
  m.book(0, t0 + 500, 5);
  full(m, 62, t0 + 1000);
  full(m, 62, t0 + 1000 + minute);
  assert.equal(used(m), 62);
  assert.equal(m.pending[0], 5);
  // The earlier 70 returns: not new usage, so the booking stays unobserved.
  full(m, 70, t0 + 1000 + 2 * minute);
  assert.equal(m.pending[0], 5);
  // Only usage above the earlier peak pays it off.
  full(m, 74, t0 + 1000 + 3 * minute);
  assert.equal(m.pending[0], 1);
});
