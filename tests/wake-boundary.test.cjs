'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Meter } = require('../src/core/meter.cjs');
const { update } = require('../src/core/codex-usage.cjs');

const start = 1900000000000;
const minute = 60000;
const windowAt = (usedPercent, windowDurationMins, reset) => ({
  usedPercent,
  windowDurationMins,
  resetsAt: reset / 1000,
});
const primary = (used = 20, duration = 300, reset = start + 30 * minute) =>
  windowAt(used, duration, reset);
const secondary = (used = 30, duration = 10080, reset = start + 600 * minute) =>
  windowAt(used, duration, reset);
function setup() {
  const meter = new Meter('codex');
  const account = { account: { type: 'chatgpt', planType: 'pro' }, userId: 'sample' };
  const read = (now, first, second, allowed = true) => {
    const host = { flight: { meter, clock: () => now } };
    update(host, account, {
      ordinaryUsageAllowed: allowed,
      rateLimits: { limitId: 'codex', primary: first, secondary: second },
    });
    return meter.view(15, now);
  };
  return { meter, read };
}

for (const allowed of [true, null])
  test('an early period resize cannot release pending calls, allowed=' + allowed, () => {
    const { meter, read } = setup();
    read(start, primary(72), secondary());
    read(start + 1, primary(74), secondary());
    meter.take('normal', 15, start + 1);
    assert.equal(meter.view(15, start + 1).level, 'wait');
    const view = read(start + 2, primary(1, 90), secondary(), allowed);
    assert(!view.actions.some((x) => x.ok));
    assert.equal(meter.windows.five_hour.minutes, 300);
    assert.equal(meter.peak[0], 2);
    assert.equal(meter.pending[0], 8);
    assert.equal(read(start + 3, primary(74), secondary()).level, 'wait');
    assert.throws(() => meter.take('short', 15, start + 3));
    const reset = start + 30 * minute;
    const fresh = read(reset, primary(1, 90, reset + 30 * minute), secondary());
    assert.equal(fresh.level, 'normal');
    assert.equal(fresh.rows[0].minutes, 90);
    assert.deepEqual(meter.pending, [0, 2]);
  });

test('a conflicting additional window never briefly approves a call in a meter listener', () => {
  const { meter, read } = setup();
  read(start, primary(), secondary());
  meter.take('normal', 15, start);
  const permitted = [];
  meter.listeners.add(() => permitted.push(meter.view(15, start + 1).actions.some((x) => x.ok)));
  read(start + 1, primary(21), secondary(1, 1440));
  assert(permitted.length && !permitted.some(Boolean));
  assert.deepEqual(meter.pending, [8, 2]);
  assert.equal(meter.windows.seven_day.minutes, 10080);
  assert.equal(read(start + 2, primary(21), secondary()).level, 'normal');
  assert.deepEqual(meter.pending, [7, 2]);
});

test('a newly reported second window includes overlapping reservations once across projects', () => {
  const { meter, read } = setup();
  assert.equal(read(start, primary(), null).rows.length, 1);
  meter.take('normal', 15, start);
  const view = read(start + 1, primary(), secondary(83));
  assert.equal(view.rows[1].left, 15);
  assert.equal(view.level, 'wait');
  assert.throws(() => meter.take('short', 15, start + 1));
  read(start + 2, primary(), secondary(83));
  assert.deepEqual(meter.pending, [8, 2]);
  read(start + 3, primary(), secondary(84));
  assert.deepEqual(meter.pending, [8, 1]);
});

test('only single-window calls that can overlap the new period count, with learned costs', () => {
  const { meter, read } = setup();
  read(start, primary(), null);
  meter.take('delegate', 15, start);
  const later = start + 40 * minute;
  const first = primary(5, 300, later + 25 * minute);
  const second = secondary(10, 30, later + 15 * minute);
  read(later, first, null);
  meter.take('normal', 15, later, [10, 4]);
  meter.take('short', 15, later);
  assert.equal(read(later, first, second).rows[1].pending, 5);
  assert.deepEqual(meter.pending, [13, 5]);
  read(later + 16 * minute, first, null);
  meter.take('delegate', 15, later + 16 * minute);
  const next = secondary(2, 30, later + 45 * minute);
  assert.equal(read(later + 17 * minute, first, next).rows[1].pending, 1);
});

test('a secondary reading without account confirmation cannot absorb a prior reservation', () => {
  const { meter, read } = setup();
  read(start, primary(), null);
  meter.take('normal', 15, start);
  const unverified = read(start + 1, primary(21), secondary(82), null);
  assert(unverified.unverified);
  assert(!unverified.actions.some((x) => x.ok));
  read(start + 2, primary(21), secondary(83));
  assert.deepEqual(meter.pending, [7, 2]);
  assert.throws(() => meter.take('short', 15, start + 2));
});

test('long single-period usage retains bounded estimates that still close the new period', () => {
  const { meter, read } = setup();
  let now = start;
  for (let i = 0; i < 450; i++) {
    read(now, primary(2, 1, now + minute), null);
    meter.take('coach', 15, now);
    now += minute;
  }
  assert.equal(meter.deferred[1].length, 400);
  const view = read(now, primary(2, 1, now + minute), secondary(0, 10080, now + 600 * minute));
  assert.equal(view.rows[1].left, 0);
  assert.equal(view.level, 'wait');
  assert.equal(meter.deferred[1].length, 0);
});

const claude = (five, week, reset = start + 30 * minute, weekly = start + 600 * minute) => ({
  five_hour: { used_percentage: five, resets_at: Math.floor(reset / 1000) },
  seven_day: { used_percentage: week, resets_at: Math.floor(weekly / 1000) },
});

test('a Claude probe reserves the active peak and the new baseline cannot release it', () => {
  const m = new Meter();
  const reset = start + 30 * minute;
  m.sample(claude(75, 35), start);
  m.sample(claude(92, 38), start + 1);
  m.reserveProbe(reset);
  assert.equal(m.spent, 1);
  assert.equal(m.pending[1], 3);
  assert.equal(m.view(15, reset).level, 'unknown');
  // An older peer reading can narrow the margin but cannot pay for a later probe.
  m.sample(claude(93, 39), reset - 1);
  assert.equal(m.windows.seven_day.used, 39);
  assert.equal(m.pending[1], 3);
  const next = reset + 30 * minute;
  m.sample(claude(79, 39, next), reset + 1);
  assert.deepEqual(m.pending, [3, 3]);
  assert.equal(m.view(15, reset + 1).level, 'wait');
  assert.throws(() => m.take('short', 15, reset + 1));
  m.sample(claude(79, 39, next), reset + 2);
  assert.deepEqual(m.pending, [3, 3]);
  m.sample(claude(80, 40, next), reset + 3);
  assert.deepEqual(m.pending, [2, 2]);
});

test('two staggered Claude probes survive out-of-order and separate post-reset readings', () => {
  const m = new Meter();
  const reset = start + minute;
  m.sample(claude(91, 92, reset, reset), start);
  m.reserveProbe(reset + 100);
  m.reserveProbe(reset + minute + 100);
  const now = reset + minute + 200;
  const first = claude(20, 24, now + 30 * minute, now + 600 * minute);
  m.sample(first, reset + 50);
  assert(!m.view(15, now).actions.some((x) => x.ok));
  m.sample({ five_hour: first.five_hour }, now);
  assert(!m.view(15, now).actions.some((x) => x.ok));
  m.sample(first, now + 1);
  assert.deepEqual(m.pending, [6, 2]);
  assert.equal(m.spent, 2);
  m.sample(first, now + 2);
  assert.deepEqual(m.pending, [6, 2]);
});

test('a Claude probe against fresh data is visible atomically and never crosses providers', () => {
  const m = new Meter();
  m.sample(claude(71, 35), start);
  m.sample(claude(75, 35), start + 1);
  const seen = [];
  m.listeners.add(() => seen.push([m.spent, ...m.pending]));
  m.reserveProbe(start + 2);
  assert.deepEqual(seen, [[1, 4, 1]]);
  const codex = new Meter('codex');
  assert.throws(() => codex.reserveProbe(start));
  assert.equal(codex.spent, 0);
  assert.deepEqual(codex.pending, [0, 0]);
});

test('an unreported Claude probe cannot remain pending beyond a genuine later period', () => {
  const m = new Meter();
  m.sample(claude(92, 95, start + minute, start + minute), start);
  m.reserveProbe(start + minute);
  const later = start + 400 * minute;
  m.sample(claude(3, 4, later + 300 * minute, later + 400 * minute), later);
  assert.deepEqual(m.pending, [0, 1]);
});

test('delayed Claude measurements cannot pay for a newer project’s turn', () => {
  const m = new Meter();
  m.sample(claude(68, 50), start);
  m.take('normal', 15, start + 50);
  m.sample(claude(74, 51), start + 20);
  const view = m.view(15, start + 60);
  assert.deepEqual(m.pending, [8, 2]);
  assert.deepEqual(
    view.rows.map((x) => x.left),
    [18, 47]
  );
  assert.equal(view.level, 'wait');
  assert.throws(() => m.take('short', 15, start + 70));
  m.sample(claude(74, 51), start + 80);
  assert.deepEqual(m.pending, [8, 2]);
  m.sample(claude(76, 53), start + 90);
  assert.deepEqual(m.pending, [6, 0]);
});

test('a delayed increase credits the older debit only, even after an intervening sparse update', () => {
  for (const partial of [true, false]) {
    const { read, meter } = setup();
    read(start, primary(), secondary());
    meter.take('delegate', 15, start + 10);
    meter.take('normal', 15, start + 30);
    const raw = {
      five_hour: { ...claude(29, 33).five_hour, minutes: 300 },
      seven_day: { ...claude(29, 33).seven_day, minutes: 10080 },
    };
    meter.sample(raw, start + 20, { partial });
    assert.deepEqual(meter.pending, partial ? [12, 3] : [8, 2]);
    read(start + 40, primary(29), secondary(33));
    assert.deepEqual(meter.pending, [8, 2]);
    read(start + 50, primary(32), secondary(34));
    assert.deepEqual(meter.pending, [5, 1]);
  }
});

test('clock rollback denies newer reservations without throwing away older estimates', () => {
  const m = new Meter();
  m.sample(claude(10, 10), start);
  m.take('coach', 15, start + 10);
  const reversed = start + 5;
  assert.equal(m.view(15, reversed).level, 'unknown');
  assert.throws(() => m.take('normal', 15, reversed));
  assert.throws(() => m.reserveProbe(reversed));
  assert.deepEqual(m.pending, [1, 0.25]);
  assert.equal(m.view(15, start + 11).level, 'normal');
  assert.equal(m.sample(claude(1, 2), Number.NaN), false);
  assert.deepEqual(m.pending, [1, 0.25]);
});

test('one thousand provisional matches leave a bounded receipt queue and clean rollover', () => {
  const m = new Meter();
  m.sample(claude(0, 1), start);
  // Even if an untrusted sequence of tiny adjustments arrives between dispatches,
  // each timestamp can be matched at most once.
  for (let i = 1; i <= 40; ++i) {
    m.take('coach', 15, start + i);
    for (let j = 1; j <= 25; ++j) m.sample(claude(i - 1 + j / 25, 1), start + i, { partial: true });
  }
  assert.deepEqual(m.pending, [40, 10]);
  m.sample(claude(40, 1), start + 41);
  assert.equal(m.pending[0], 0);
  assert.deepEqual(m.unmatched[0], []);
  const next = start + 600 * minute;
  m.sample(claude(5, 2, next + minute, next + minute), next);
  assert.deepEqual(m.pending, [0, 0]);
  assert.deepEqual(m.unmatched, [[], []]);
});
