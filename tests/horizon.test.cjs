'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/core/runway.js');
const { Meter } = require('../src/core/meter.cjs');
const now = 1800000000000;
const windowAt = (left) => ({ used: 100 - left, at: now, reset: now + 60000 });
const data = (first = 100, second = 100) => ({
  windows: { five_hour: windowAt(first), seven_day: windowAt(second) },
});
const snapshot = (a, b) => R.project(data(a, b), 15, now);
const summary = ({ normal, short, total, stop }) => [normal, short, total, stop];

test('horizon respects strict margins even when the next reset is near', () => {
  for (const [left, expected] of [
    [24, [1, 0, 1, 'wait']],
    [23, [0, 1, 1, 'short']],
    [18.1, [0, 1, 1, 'short']],
    [18, [0, 0, 0, 'wait']],
    [0, [0, 0, 0, 'wait']],
  ])
    assert.deepEqual(summary(R.horizon(snapshot(left))), expected);
  assert.deepEqual(summary(R.horizon(snapshot(99, 16))), [0, 0, 0, 'wait']);
  assert.deepEqual(summary(R.horizon(snapshot(99, 17))), [0, 1, 1, 'short']);
});

test('only the windows that prevented another normal turn explain the short step', () => {
  const result = R.horizon(snapshot(31, 20));
  assert.deepEqual(summary(result), [1, 1, 2, 'short']);
  assert.deepEqual(result.limiting, [0]);
  assert.deepEqual(
    result.rows.map((r) => r.normalBeforeShortMargin),
    [0, 1]
  );
  assert.deepEqual(
    result.rows.map((r) => r.after),
    [20, 17]
  );
  assert.deepEqual(
    result.rows.map((r) => r.normalMargin),
    [-3, 0]
  );
  assert.deepEqual(
    result.rows.map((r) => r.shortMargin),
    [2, 1]
  );
  assert.deepEqual(R.horizon(snapshot(31, 19)).limiting, [0, 1]);
  assert.deepEqual(R.horizon(snapshot(90, 19)).limiting, [1]);
});

test('approval, project calls and the final short turn are separate hard limits', () => {
  const v = snapshot();
  for (const [flags, expected] of [
    [{ remaining: 4, budget: 3 }, [3, 0, 3, 'budget']],
    [{ remaining: 2, budget: 4 }, [2, 0, 2, 'approval']],
    [{ finish: true }, [0, 0, 0, 'approval']],
    [{ reduced: true }, [0, 0, 0, 'short']],
    [{ progress: false }, [0, 0, 0, 'progress']],
    [{ blocked: true }, [0, 0, 0, 'blocked']],
    [{ failed: true, fallback: ' ' }, [0, 0, 0, 'failed']],
    [{ failed: true, fallback: 'check', handled: true }, [0, 0, 0, 'failed']],
    [{ failed: true, fallback: 'check' }, [0, 1, 1, 'short']],
  ])
    assert.deepEqual(summary(R.horizon(v, flags)), expected);
  for (const invalid of [0, null, -1, 1.5, '2', Infinity]) {
    assert.equal(R.horizon(v, { remaining: invalid }).stop, 'approval');
    assert.equal(R.horizon(v, { budget: invalid }).stop, 'budget');
  }
  const last = snapshot(31, 20);
  assert.deepEqual(summary(R.horizon(last, { remaining: 1 })), [1, 0, 1, 'approval']);
  assert.deepEqual(summary(R.horizon(last, { budget: 1 })), [1, 0, 1, 'budget']);
});

test('projections contain neither user directions nor fallback text and never mutate a view', () => {
  const view = snapshot(80, 90);
  const copy = structuredClone(view);
  const flags = Object.freeze({ failed: true, direction: 'private1', fallback: 'private2' });
  const report = R.horizon(view, flags);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.deepEqual(view, copy);
  assert.deepEqual(report, R.horizon(view, flags));
});

test('no stale, elapsed, absent, unverified, limited or inconsistent reading authorizes a projection', () => {
  const missing = data();
  delete missing.windows.five_hour;
  const stale = data(12, 20);
  stale.windows.five_hour.at = now - 600000;
  const omitted = snapshot();
  delete omitted.rows[0].used;
  const inconsistent = snapshot();
  inconsistent.rows[0].pending = 8;
  for (const view of [
    R.project(missing, 15, now),
    R.project(stale, 15, now),
    R.project(data(), 15, now + 60000),
    R.project({ ...data(), unverified: true }, 15, now),
    omitted,
    inconsistent,
  ]) {
    const p = R.horizon(view);
    assert.deepEqual(summary(p), [0, 0, 0, 'unknown']);
    assert.equal(p.rows[0].after, null);
    assert.equal(p.rows[0].normalMargin, null);
  }
  const limited = R.project({ ...data(), limited: true }, 15, now, [15, 3]);
  assert.deepEqual(summary(R.horizon(limited, { baseline: true })), [0, 0, 0, 'limited']);
});

test('baseline removes only learning, without relaxing peaks, pending debits or real decisions', () => {
  const d = { ...data(45, 40), pending: [5, 2], peak: [10, 3] };
  const v = R.project(d, 15, now, [14, 2]);
  assert.deepEqual(v.actions[0].estimate, [14, 3]);
  assert.deepEqual(v.actions[0].baseline, [10, 3]);
  assert.deepEqual(summary(R.horizon(v)), [1, 1, 2, 'short']);
  assert.deepEqual(summary(R.horizon(v, { baseline: true })), [2, 0, 2, 'wait']);
  assert.deepEqual(R.horizon(v, { baseline: true }), R.horizon(R.project(d, 15, now)));
  assert.deepEqual(R.project(d, 15, now, [9, 3]), R.project(d, 15, now));
  const untilNext = R.project(data(26), 15, now, [14, 2]);
  assert.equal(R.horizon(untilNext, { baseline: true }).normal, 1);
  assert.equal(untilNext.actions[0].ok, false);
  assert.equal(R.decision(untilNext, R.defaults(), { remaining: 2 }).kind, 'short');
});

test('one confirmed Codex window uses its actual duration and a single projected debit', () => {
  const single = { ...data(60, 0), single: true, provider: 'codex' };
  single.windows.five_hour.minutes = 90;
  const result = R.horizon(R.project(single, 15, now));
  assert.deepEqual(summary(result), [5, 1, 6, 'short']);
  assert.deepEqual(
    result.rows.map((r) => [r.label, r.after]),
    [['90분', 17]]
  );
});

test('horizon matches repeated decisions and native fractional reservations without new telemetry', () => {
  const observations = [
    [99, 93],
    [58.4, 35.1],
    [49.2, 17],
    [31, 19],
    [18, 90],
  ];
  const peaks = [
    [0, 0],
    [6.4, 1.3],
    [11.5, 3],
  ];
  const caps = [
    [2, 3],
    [12, 1],
    [12, 50],
  ];
  function compare(single, reserve, [a, b], peak, forecast, [remaining, budget]) {
    const meter = Object.assign(new Meter(single ? 'codex' : 'claude'), data(a, b), {
      pending: [1.25, 0.25],
      single,
      peak,
    });
    const current = () => meter.view(reserve, now, forecast);
    const result = R.horizon(current(), { remaining, budget });
    const expected = [];
    while (expected.length < Math.min(remaining, budget)) {
      const { kind } = R.decision(current(), R.defaults(), { remaining: remaining - expected.length });
      if (kind === 'wait' || kind === 'hold') break;
      meter.take(kind, reserve, now, forecast);
      expected.push(kind);
      if (kind === 'short') break;
    }
    const context = JSON.stringify({ single, reserve, a, b, peak, forecast, remaining, budget });
    assert.deepEqual(
      [...Array(result.normal).fill('normal'), ...Array(result.short).fill('short')],
      expected,
      context
    );
    assert.deepEqual(
      result.rows.map((r) => r.after),
      current().rows.map((r) => r.left),
      context
    );
  }
  for (const single of [false, true])
    for (const reserve of [5, 15, 50])
      for (const pair of observations)
        for (const peak of peaks)
          for (const forecast of [undefined, [14, 4]])
            for (const counts of caps) compare(single, reserve, pair, peak, forecast, counts);
});
