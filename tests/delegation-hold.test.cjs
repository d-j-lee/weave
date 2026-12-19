'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Meter, holdDelegation } = require('../src/core/meter.cjs');
const { fitsDelegation, horizon, project } = require('../src/core/runway.js');

const now = 1900000000000;
const minute = 60000;
const report = (used = 65, weekly = 30) => ({
  five_hour: { used_percentage: used, resets_at: now / 1000 + 3600, minutes: 300 },
  ...(weekly === null
    ? {}
    : {
        seven_day: { used_percentage: weekly, resets_at: now / 1000 + 86400, minutes: 10080 },
      }),
});
function setup(used, weekly) {
  const claude = new Meter(),
    codex = new Meter('codex');
  claude.sample(report(60), now);
  codex.single = weekly === null;
  codex.sample(report(used, weekly), now);
  return { claude, codex };
}
const claim = (meters, calls = 4, reserve = 15) =>
  holdDelegation(meters, { claude: 1, codex: calls }, reserve, now);
const held = (meter, at = now) => meter.view(15, at).rows.map((r) => r.held || 0);
const send = (meter, token, at = now) => meter.take('delegate', 15, at, undefined, token);

test('both providers publish and release together without debiting either account', () => {
  const meters = setup(),
    { claude, codex } = meters;
  const observations = [];
  for (const m of [claude, codex])
    m.listeners.add(() => observations.push([held(claude), held(codex)]));
  const token = claim(meters);
  assert.deepEqual(
    observations,
    Array(2).fill([
      [4, 1],
      [16, 4],
    ])
  );
  assert.throws(() => claim(meters, 3), /Codex/);
  assert.equal(observations.length, 2);
  token.release();
  token.release();
  assert.deepEqual(
    observations.slice(2),
    Array(2).fill([
      [0, 0],
      [0, 0],
    ])
  );
  for (const m of [claude, codex]) {
    assert.equal(m.spent, 0);
    assert.deepEqual(m.pending, [0, 0]);
  }
});

test('failed acquisition, including secondary equality or a stale reading, leaves no partial hold', () => {
  for (const meters of [setup(69), setup(10, 81), setup(60)]) {
    if (meters.codex.windows.five_hour.used === 60) meters.claude.windows.five_hour.at -= 10 * minute;
    assert.throws(() => claim(meters));
    for (const m of Object.values(meters)) {
      assert.deepEqual(held(m), [0, 0]);
      assert.equal(m.spent, 0);
    }
  }
  const meters = setup();
  for (const calls of [0, -1, 1.2, Infinity]) assert.throws(() => claim(meters, calls));
  assert.throws(() => claim({ ...meters, claude: meters.codex }));
  assert.deepEqual(held(meters.claude), [0, 0]);
});

test('other projects cannot take the last review even by reducing their safety margin', () => {
  const meters = setup(),
    { codex, claude } = meters;
  const token = claim(meters);
  const view = codex.view(5, now);
  assert.equal(view.requestedReserve, 5);
  assert.equal(view.holdReserve, 15);
  assert.equal(view.reserve, 15);
  assert.equal(codex.view(30, now).reserve, 30);
  assert.equal(view.rows[0].left, 19);
  assert(!fitsDelegation(view, 1));
  const seen = [];
  codex.listeners.add(() => {
    const row = codex.view(5, now).rows[0];
    seen.push([row.pending, row.held || 0, row.left]);
  });
  for (let n = 4; n; n--) {
    assert.throws(() => codex.take('delegate', 5, now));
    assert(fitsDelegation(codex.view(15, now, undefined, token), n));
    send(codex, token);
  }
  assert.deepEqual(seen, [
    [4, 12, 19],
    [8, 8, 19],
    [12, 4, 19],
    [16, 0, 19],
  ]);
  assert.throws(() => send(codex, token));
  send(claude, token);
  token.release();
  assert.deepEqual(codex.pending, [16, 4]);
  assert.deepEqual(claude.pending, [4, 1]);
  assert.equal(codex.spent, 4);
  assert.equal(claude.spent, 1);
});

test('sample credits only dispatched work, cancellation frees only unsent steps', () => {
  const meters = setup(),
    { codex, claude } = meters;
  const token = claim(meters);
  send(codex, token);
  codex.sample(report(69, 31), now + 1, { partial: true });
  assert.deepEqual(codex.pending, [4, 1]);
  assert.deepEqual(held(codex, now + 1), [12, 3]);
  codex.sample(report(69, 31), now + 2);
  assert.deepEqual(codex.pending, [0, 0]);
  assert.deepEqual(held(codex, now + 2), [12, 3]);
  send(codex, token, now + 3);
  token.release();
  assert.deepEqual(held(codex, now + 3), [0, 0]);
  assert.deepEqual(held(claude), [0, 0]);
  assert.deepEqual(codex.pending, [4, 1]);
  assert.equal(codex.spent, 2);
  assert.equal(claude.spent, 0);
  assert.throws(() => send(claude, token));
});

test('a hold cannot authorize a different profile, call kind, fabricated or released token', () => {
  const meters = setup(10);
  const token = claim(meters);
  const alternate = setup(10).claude;
  assert.throws(() => send(alternate, token));
  assert.deepEqual(held(alternate), [0, 0]);
  const { claude } = meters;
  assert.throws(() => claude.take('coach', 15, now, undefined, token));
  assert.throws(() => send(claude, { ...token }));
  assert.throws(() => send(claude, token, now - 1));
  assert.equal(claude.spent, 0);
  assert.deepEqual(held(claude), [4, 1]);
  token.release();
  assert.throws(() => send(claude, token));
  assert.equal(claude.spent, 0);
});

test('after sleep a fresh reading cannot revive an expired delegation', () => {
  const meters = setup(),
    { codex, claude } = meters;
  const token = claim(meters);
  send(codex, token);
  const deadline = now + 10 * minute;
  claude.sample(report(60), deadline - 1);
  codex.sample(report(65), deadline - 1);
  assert.deepEqual(held(codex, deadline - 1), [12, 3]);
  assert.throws(() => send(claude, token, deadline), /보호 시간/);
  assert.deepEqual(held(codex, deadline), [0, 0]);
  assert.deepEqual(codex.pending, [4, 1]);
  assert.throws(() => send(codex, token, deadline - 1));
  assert.equal(claude.spent, 0);
});

test('usage from outside the app still blocks all remaining workers on an otherwise valid hold', () => {
  const meters = setup(),
    { codex } = meters;
  const token = claim(meters);
  codex.sample(report(69), now + 1);
  assert(codex.view(15, now + 1, undefined, token).actions.find((a) => a.kind === 'delegate').ok);
  assert.throws(() => send(codex, token, now + 1));
  assert.equal(codex.spent, 0);
  assert.deepEqual(held(codex, now + 1), [16, 4]);
  token.release();
});

test('a newly observed secondary window counts deferred dispatches and outstanding holds separately', () => {
  const meters = setup(30, null),
    { codex } = meters;
  const token = claim(meters);
  assert.deepEqual(held(codex), [16]);
  send(codex, token);
  codex.single = false;
  codex.sample(report(30, 81), now + 1);
  assert.deepEqual(held(codex, now + 1), [12, 3]);
  assert.deepEqual(codex.pending, [4, 1]);
  assert.equal(codex.view(15, now + 1).rows[1].left, 15);
  assert.throws(() => send(codex, token, now + 1));
  token.release();
  assert.equal(codex.view(15, now + 1).rows[1].left, 18);
});

test('independent teams share only the common Codex account and release their own work', () => {
  const first = setup(30),
    second = { ...setup(30), codex: first.codex };
  const a = claim(first, 3, 25);
  const b = claim(second, 4, 10);
  assert.deepEqual(held(first.codex), [28, 7]);
  assert.deepEqual(held(second.claude), [4, 1]);
  assert.equal(first.codex.view(10, now).reserve, 25);
  assert.equal(second.claude.view(10, now).reserve, 10);
  assert.equal(first.codex.view(10, now, undefined, a).rows[0].held, 16);
  assert.equal(first.codex.view(10, now, undefined, b).rows[0].held, 12);
  send(first.codex, a);
  send(first.codex, b);
  a.release();
  assert.equal(first.codex.view(10, now).reserve, 10);
  assert.deepEqual(held(first.codex), [12, 3]);
  b.release();
  assert.deepEqual(held(first.codex), [0, 0]);
  assert.deepEqual(first.codex.pending, [8, 2]);
});

test('a large short-turn peak requires slack for the very last worker, not a debit every time', () => {
  const meters = setup(57),
    { codex } = meters;
  codex.sample(report(65), now);
  // 35 remaining = 15 safety + 3 * 4 delegation + 8 peak. Strict equality blocks.
  assert(!fitsDelegation(codex.view(15, now), 4));
  assert.throws(() => claim(meters, 4));
  const token = claim(meters, 3);
  assert.deepEqual(held(codex), [16, 3]);
  for (let i = 0; i < 3; i++) send(codex, token);
  assert.deepEqual(codex.pending, [12, 3]);
  assert.deepEqual(held(codex), [0, 0]);
  token.release();
});

test('forecast and offline projections keep other teams protected under a lower selected reserve', () => {
  const meters = setup(38),
    { codex } = meters;
  const token = claim(meters);
  const current = codex.view(25, now);
  const view = project(
    {
      windows: codex.windows,
      pending: current.rows.map((x) => x.pending),
      held: current.rows.map((x) => x.held),
      holdReserve: current.holdReserve,
    },
    5,
    now
  );
  assert.deepEqual(view, codex.view(5, now));
  const result = horizon(view);
  assert.deepEqual([result.normal, result.short, result.total], [3, 1, 4]);
  for (const kind of ['normal', 'normal', 'normal', 'short']) codex.take(kind, 5, now);
  assert.deepEqual(
    result.rows.map((r) => r.after),
    codex.view(5, now).rows.map((r) => r.left)
  );
  assert.throws(() => codex.take('normal', 5, now));
  for (let i = 0; i < 4; i++) send(codex, token);
  token.release();
  assert.deepEqual(codex.pending, [43, 11]);
});

test('decimal equality never authorizes a final call through floating-point residue', () => {
  const meters = setup(68.8),
    { codex } = meters;
  codex.pending[0] = 0.2;
  // The raw binary expression evaluates to 31.000000000000004.
  assert.throws(() => claim(meters, 4));
  const token = claim(meters, 3);
  assert.throws(() => codex.take('delegate', 15, now));
  token.release();
  for (const [used, kind] of [
    [81.8, 'short'],
    [76.8, 'normal'],
  ]) {
    const m = setup(used).codex;
    m.pending[0] = 0.2;
    const v = m.view(15, now);
    assert.throws(() => m.take(kind, 15, now));
    assert.equal(horizon(v)[kind], 0);
    assert.equal(v.level, kind === 'short' ? 'wait' : 'short');
  }
});

test('a competing short turn waits when a review hold leaves only the exact minimum', () => {
  const meters = setup(66);
  const token = claim(meters);
  const view = meters.codex.view(15, now);
  assert.equal(view.level, 'wait');
  assert.match(view.why, /협업 보호분/);
  assert.equal(horizon(view).total, 0);
  assert.throws(() => meters.codex.take('coach', 15, now));
  token.release();
  assert.equal(meters.codex.view(15, now).level, 'normal');
});
