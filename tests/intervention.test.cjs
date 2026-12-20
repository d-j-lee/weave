'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../src/core/intervention.js');

const now = Date.UTC(2026, 11, 21);
const goal = '결제 검증';
const state = { provider: 'claude', goal, goalEpoch: 3, learning: { mode: 'auto', era: 7 } };
const profile = (history, change = {}, paused = false) =>
  I.profile(history, { ...state, ...change }, paused, now);

function turn(id, changes = {}) {
  const effect = {
    v: 1,
    id,
    grant: id,
    at: now,
    era: 7,
    goalEpoch: 3,
    slot: 'follow',
    style: 'advance',
    tools: 2,
    errors: 0,
    ...changes,
  };
  return { actor: 'pilot', goal, at: effect.at, effect };
}
const rate = (id, value) => ({ actor: 'user', goal, at: now, rating: { id, value } });
const report = (id, value) => ({ actor: 'user', goal, at: now, followup: { id, value } });
const decision = {
  action: 'continue',
  auto: true,
  consensus: false,
  impact: 'low',
  evidence: ['현재 근거'],
};

test('only attributable tool observations enter the projection, with no raw or private fields', () => {
  const observed = turn(1, { prompt: 'private', session: 'private', account: 'private' });
  const vote = rate(1, 'intensity');
  vote.rating.output = 'private';
  const manual = { actor: 'user', goal, at: now, outcome: '도구 오류', reason: 'private' };
  const advice = { actor: 'pilot', goal, at: now, adjustment: 'hold', outcome: 'private' };
  const p = profile([vote, manual, advice, observed]);
  assert.deepEqual(p.samples, [
    {
      id: 1,
      grant: 1,
      at: now,
      slot: 'follow',
      style: 'advance',
      tools: 2,
      errors: 0,
      rating: 'intensity',
      outcome: 'none',
      position: 3,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(p), /private|prompt|account|session|authority/);
  assert.equal(p.follow.policy, 'single');
  assert.equal(p.first.policy, 'baseline');
  assert.equal(profile([{ ...vote, actor: 'pilot' }, observed]).follow.policy, 'baseline');
  assert.equal(profile([{ ...observed, actor: 'user' }]).samples.length, 0);
});

test('receipt identity, counters, provenance and assessment vocabulary fail closed', () => {
  for (const patch of [
    { v: 2 },
    { id: 0 },
    { grant: 1.25 },
    { at: 0 },
    { at: 8640000000000001 },
    { era: -1 },
    { goalEpoch: NaN },
    { slot: 'manual' },
    { style: 'write' },
    { tools: 0 },
    { tools: Number.MAX_SAFE_INTEGER + 1 },
    { errors: -1 },
    { errors: 3 },
    { errors: '0' },
    { used: 0 },
    { used: 11 },
    { used: 1.2 },
    { used: '2' },
    { used: null },
  ])
    assert.equal(I.effect(turn(1, patch).effect), null, JSON.stringify(patch));
  for (const value of ['__proto__', 'constructor', 'toString', '', null, ['helpful']])
    assert.equal(I.validRating(value), false);
  for (const value of ['__proto__', 'constructor', 'helpful', '', null, ['rework']])
    assert.equal(I.validOutcome(value), false);
  for (const row of [
    { ...turn(1), at: now - 1 },
    { ...turn(1), trace: { goalEpoch: 2 } },
    { ...turn(1), actor: 'user' },
    { ...rate(1, 'direction'), actor: 'pilot' },
    { ...rate(1, 'helpful'), cut: true },
    { ...rate(1, 'none'), override: false },
    { ...turn(1), override: true },
    { ...turn(1), cut: true },
    { ...turn(1), adjustment: 'advance' },
    rate(0, 'direction'),
    report(0, 'rework'),
    report(1, 'timing'),
    { ...report(1, 'accepted'), actor: 'pilot' },
    { ...report(1, 'accepted'), cut: true },
    { ...report(1, 'rework'), rating: { id: 1, value: 'timing' } },
  ])
    assert.equal(I.extension(row), null, JSON.stringify(row));
});

test('comparison points bind to the new debit while preceding tool evidence keeps its own count', () => {
  const row = turn(1, { used: 2 });
  const trace = { goalEpoch: 3, grant: { used: 3, limit: 5 } };
  const point = { kind: 'send', span: 42, grant: 1, slot: 'follow', era: 7, used: 3 };
  const both = { ...row, trace, point: { ...point, output: 'private' } };
  assert.deepEqual(I.extension(both), { effect: row.effect, point });
  const p = profile([both]);
  assert.equal(p.samples[0].used, 2);
  assert.doesNotMatch(JSON.stringify(p), /private|point/);
  const only = { ...both, effect: undefined };
  assert.deepEqual(profile([only]).samples, []);
  const reset = { ...only, point: { ...point, era: 6 } };
  assert.deepEqual(profile([reset, turn(2)]).samples, []);
  for (const invalid of [
    { ...only, actor: 'user' },
    { ...only, trace: undefined },
    { ...only, trace: { grant: { used: 3, limit: 2 } } },
    { ...only, trace: { grant: { used: 3, limit: 11 } } },
    { ...only, trace: { grant: { used: 2, limit: 5 } } },
    { ...both, effect: { ...row.effect, used: 3 } },
    { ...both, effect: { ...row.effect, grant: 4 } },
    { ...both, effect: { ...row.effect, era: 4 } },
    { ...both, point: { ...point, slot: 'first' } },
    { ...both, point: { ...point, kind: 'advice' } },
    ...[
      { kind: 'wait' },
      { kind: 'start' },
      { grant: -1 },
      { slot: 'manual' },
      { era: 2.3 },
      { used: '3' },
    ].map((patch) => ({ ...only, point: { ...point, ...patch } })),
  ])
    assert.equal(I.extension(invalid), null, JSON.stringify(invalid));
  const uncharged = { ...only, trace: { grant: { used: 0, limit: 2 } } };
  for (const kind of ['send', 'advice', 'wait']) {
    const x = { ...point, kind, used: 0 };
    assert.deepEqual(I.extension({ ...uncharged, point: x }), kind === 'wait' ? { point: x } : null);
  }
});

test('the 30-day cutoff and the 12-sample and 80-decision windows use receipt time and log order', () => {
  const cutoff = now - 30 * 86400000;
  const p = profile([
    { ...rate(2, 'timing'), at: now + 1 },
    turn(1, { at: now + 1 }),
    turn(2, { at: cutoff + 1 }),
    { ...turn(3, { at: cutoff }), at: now },
    turn(4),
  ]);
  assert.deepEqual(
    p.samples.map((x) => x.id),
    [2, 4]
  );
  assert.equal(p.follow.policy, 'baseline');
  assert.equal(profile([{ ...turn(1), at: now + 1 }]).samples.length, 0);
  const many = Array.from({ length: 13 }, (_, i) => turn(i + 1));
  assert.deepEqual(
    profile(many).samples.map((x) => x.id),
    many.slice(0, 12).map((x) => x.effect.id)
  );
  const other = { actor: 'pilot', at: now, goal };
  assert.deepEqual(
    profile([...Array(79).fill(other), turn(1), turn(2)]).samples.map((x) => x.id),
    [1]
  );
});

test('ambiguous receipt IDs invalidate both copies and their rating, even beyond the display cap', () => {
  const repeated = turn(1, { errors: 2 });
  const more = Array.from({ length: 11 }, (_, i) => turn(i + 2));
  const p = profile([
    rate(1, 'timing'),
    repeated,
    ...more,
    turn(1, { grant: 88, slot: 'first' }),
    turn(13),
  ]);
  assert.deepEqual(
    p.samples.map((x) => x.id),
    Array.from({ length: 12 }, (_, i) => i + 2)
  );
  assert.equal(p.first.count, 0);
  assert.equal(p.follow.policy, 'baseline');
  assert.equal(profile([turn(1), rate(1, 'timing')]).follow.policy, 'baseline');
});

test('goal, direction, learning reset and provider boundaries exclude the entire older segment', () => {
  for (const boundary of [
    { actor: 'user', goal, at: now, cut: true },
    { ...turn(2), goal: '예전 목표' },
    { actor: 'user', goal, at: now, trace: { goalEpoch: 2 } },
    turn(2, { goalEpoch: 2 }),
    turn(2, { era: 6 }),
  ]) {
    const p = profile([turn(3), boundary, rate(1, 'timing'), turn(1)]);
    assert.deepEqual(
      p.samples.map((x) => x.id),
      [3]
    );
    assert.equal(p.follow.policy, 'baseline');
  }
  for (const change of [
    { goal: ' ' },
    { provider: 'codex' },
    { learning: undefined },
    { learning: { mode: 'off', era: 7 } },
    { learning: { mode: 'unknown', era: 7 } },
  ])
    assert.deepEqual(profile([turn(1)], change).samples, []);
});

test('multiple follow-ups in one grant get a single vote per slot and retain the worst outcome', () => {
  const one = [
    turn(5, { grant: 1 }),
    turn(4, { grant: 1, errors: 1 }),
    turn(3, { grant: 1, errors: 2 }),
    turn(2, { grant: 1, slot: 'first', errors: 2 }),
  ];
  const p = profile(one);
  assert.equal(p.follow.count, 1);
  assert.equal(p.follow.adverse, 1);
  assert.equal(p.follow.policy, 'baseline');
  assert.equal(p.first.count, 1);
  assert.equal(p.first.policy, 'baseline');
  const next = profile([...one, turn(1, { grant: 2, errors: 2 })]);
  assert.equal(next.follow.policy, 'inspect');
  assert.deepEqual(next.follow.ids, [3, 1]);
  assert.equal(next.first.policy, 'baseline');
});

test('the recommendation and its diagnostics use the same four most recent grants', () => {
  const p = profile([rate(5, 'timing'), ...[1, 2, 3, 4, 5].map((id) => turn(id, { errors: 1 }))]);
  assert.equal(p.follow.policy, 'single');
  assert.equal(p.follow.count, 4);
  assert.equal(p.follow.adverse, 4);
  assert.deepEqual(p.follow.ids, [1, 2, 3, 4]);
});

test('repeated problems narrow the next turn, then hand back, and two clean grants allow recovery', () => {
  const mixed = [turn(2, { errors: 1 }), turn(1, { errors: 1 })];
  const narrow = [turn(3, { style: 'single', errors: 1 }), ...mixed];
  const stopped = [
    turn(5, { style: 'inspect', errors: 1 }),
    turn(4, { style: 'inspect', errors: 1 }),
    ...narrow,
  ];
  assert.equal(profile(mixed).follow.policy, 'single');
  assert.equal(profile(narrow).follow.policy, 'inspect');
  assert.equal(profile([rate(5, 'helpful'), ...stopped]).follow.policy, 'hold');
  const clean = [turn(7, { grant: 6 }), turn(6), ...stopped];
  assert.notEqual(profile(clean).follow.policy, 'baseline');
  assert.equal(profile([turn(8), ...clean]).follow.policy, 'baseline');
});

test('a new rating replaces only its own turn, including when withdrawn', () => {
  // A vote on a clean turn still belongs to that turn, even when the grant's
  // aggregate is represented by a different follow-up with more errors.
  const sameGrant = [rate(2, 'helpful'), rate(1, 'timing'), turn(2, { grant: 1, errors: 2 }), turn(1)];
  assert.equal(profile(sameGrant).follow.policy, 'hold');
  assert.equal(profile([rate(1, 'none'), ...sameGrant]).follow.policy, 'baseline');
  const history = [
    rate(4, 'helpful'),
    rate(3, 'intensity'),
    rate(2, 'direction'),
    rate(1, 'timing'),
    turn(4),
    turn(3),
    turn(2),
    turn(1),
  ];
  const p = profile(history);
  assert.equal(p.follow.policy, 'hold');
  assert.deepEqual(p.follow.ids, [1]);
  const revised = [rate(1, 'none'), ...history];
  assert.equal(profile(revised).follow.policy, 'inspect');
  const accepted = [rate(2, 'helpful'), ...revised];
  assert.equal(profile(accepted).follow.policy, 'single');
  assert.equal(profile([rate(3, 'none'), ...accepted]).follow.policy, 'baseline');
});

test('reported use and preference can be changed independently for an available turn', () => {
  const one = [report(1, 'rework'), rate(1, 'timing'), turn(1, { used: 10 })];
  const revised = [report(1, 'accepted'), ...one];
  assert.equal(profile(revised).samples[0].outcome, 'accepted');
  assert.equal(profile(revised).follow.policy, 'hold');
  const cleared = profile([report(1, 'none'), ...revised]);
  assert.equal(cleared.samples[0].outcome, 'none');
  assert.equal(cleared.samples[0].rating, 'timing');
  assert.equal(cleared.follow.rework, 0);
  assert.equal(cleared.follow.accepted, 0);
  const rated = profile([rate(1, 'helpful'), ...one]);
  assert.equal(rated.samples[0].outcome, 'rework');
  assert.equal(rated.samples[0].used, 10);
  assert.equal(rated.follow.policy, 'baseline');
  assert.equal(profile([turn(1), report(1, 'accepted')]).samples[0].outcome, 'none');
  assert.equal(profile([...one, turn(1)]).samples.length, 0);
  assert.equal(profile([report(1, 'accepted'), turn(1, { era: 6 })]).samples.length, 0);
  assert.equal(profile([{ ...report(1, 'accepted'), at: now + 1 }, ...one]).follow.rework, 1);
  assert.equal(profile([report(1, 'rework'), turn(1, { at: now - 30 * 86400000 })]).samples.length, 0);
});

test('rework is one vote per grant and slot, using the strongest reported restriction', () => {
  const one = [
    report(5, 'accepted'),
    report(4, 'rework'),
    report(3, 'rework'),
    report(2, 'rework'),
    turn(5, { grant: 1, errors: 2 }),
    turn(4, { grant: 1 }),
    turn(3, { grant: 1, style: 'inspect' }),
    turn(2, { grant: 1, slot: 'first', style: 'inspect' }),
  ];
  const p = profile(one);
  assert.equal(p.follow.rework, 1);
  assert.equal(p.follow.accepted, 0);
  assert.equal(p.follow.adverse, 1);
  assert.equal(p.follow.policy, 'baseline');
  assert.equal(p.first.rework, 1);
  const again = [report(6, 'rework'), turn(6), ...one];
  assert.equal(profile(again).follow.policy, 'inspect');
  assert.deepEqual(profile(again).follow.ids, [6, 3]);
  const stop = [report(7, 'rework'), turn(7, { style: 'inspect' }), ...again];
  assert.equal(profile(stop).follow.policy, 'hold');
  assert.deepEqual(profile(stop).follow.ids, [7, 3]);
  assert.equal(profile(stop).first.policy, 'baseline');
  assert.equal(profile([turn(9), turn(8), ...stop]).follow.policy, 'inspect');
  assert.equal(profile([turn(10), turn(9), turn(8), ...stop]).follow.policy, 'baseline');
});

test('only two recent explicit acceptances clear rework, preserving adverse tools and feedback', () => {
  const two = [report(2, 'rework'), report(1, 'rework'), turn(2), turn(1)];
  assert.equal(profile(two).follow.policy, 'single');
  const clean = [turn(4), turn(3), ...two];
  assert.equal(profile(clean).follow.policy, 'single');
  assert.equal(profile([rate(4, 'helpful'), report(3, 'accepted'), ...clean]).follow.policy, 'single');
  const uses = [report(4, 'accepted'), report(3, 'accepted')];
  const applied = profile([...uses, ...clean]);
  assert.equal(applied.follow.policy, 'baseline');
  assert.deepEqual(applied.follow.ids, [4, 3]);
  assert.equal(applied.follow.accepted, 2);
  assert.equal(applied.follow.rework, 2);
  assert.equal(profile([rate(1, 'timing'), ...uses, ...clean]).follow.policy, 'hold');
  assert.equal(profile([rate(2, 'direction'), ...uses, ...clean]).follow.policy, 'inspect');
  const errors = [turn(4, { errors: 2 }), turn(3, { errors: 2 }), ...two];
  assert.equal(profile([...uses, ...errors]).follow.policy, 'inspect');
  const narrow = profile([report(3, 'rework'), turn(3, { style: 'single' }), ...two]);
  assert.equal(narrow.follow.policy, 'inspect');
  assert.equal(I.apply(decision, narrow, 'follow', 3).action, 'ask');
  assert.equal(I.apply(decision, narrow, 'follow', 4).action, 'investigate');
  const retained = I.constrain(applied, narrow);
  assert.equal(retained.follow.policy, 'inspect');
  assert.deepEqual(retained.follow.ids, []);
});

test('pause and observe keep the assessment visible but cannot apply it', () => {
  const history = [rate(1, 'timing'), turn(1)];
  for (const p of [
    profile(history, {}, true),
    profile(history, { learning: { mode: 'observe', era: 7 } }),
  ]) {
    assert.equal(p.follow.policy, 'hold');
    assert.equal(p.enabled, false);
    assert.deepEqual(I.apply(decision, p, 'follow', 4), decision);
  }
  const resumed = I.apply(decision, profile(history), 'follow', 4);
  assert.equal(resumed.action, 'ask');
  assert.equal(resumed.auto, false);
  assert.equal(resumed.consensus, true);
});

test('adjustments respect consent, autonomy level, existing investigation and other stop conditions', () => {
  const inspect = profile([
    rate(2, 'direction'),
    rate(1, 'direction'),
    turn(2),
    turn(1, { slot: 'first' }),
  ]);
  for (const level of [0, 1, 2])
    assert.deepEqual(I.apply(decision, inspect, 'follow', level), decision);
  for (const action of ['wait', 'ask', 'hold', 'complete']) {
    const blocked = { ...decision, action, auto: false, target: 'terminal' };
    assert.deepEqual(I.apply(blocked, inspect, 'follow', 4), blocked);
  }
  const low = I.apply(decision, inspect, 'follow', 3);
  assert.equal(low.action, 'ask');
  assert.equal(low.auto, false);
  assert.equal(low.consensus, true);
  const check = I.apply({ ...decision, auto: false }, inspect, 'follow', 4);
  assert.equal(check.action, 'investigate');
  assert.equal(check.auto, false);
  for (const action of ['start', 'resume']) {
    const first = I.apply({ ...decision, action }, inspect, 'first', 4);
    assert.equal(first.action, action);
    assert.equal(first.adjustment, 'inspect');
  }
  const single = profile([rate(1, 'intensity'), turn(1)]);
  const prior = { ...decision, action: 'investigate' };
  assert.deepEqual(I.apply(prior, single, 'follow', 4), prior);
  const evidence = Array(8).fill('기존 근거');
  const adjusted = I.apply({ ...decision, evidence }, single, 'follow', 4);
  assert.equal(adjusted.adjustment, 'single');
  assert.equal(adjusted.action, 'continue');
  assert.equal(adjusted.evidence.length, 8);
  assert.ok(adjusted.evidence[0].includes(single.follow.reason));
  assert.deepEqual(evidence, Array(8).fill('기존 근거'));
});

test('an active grant retains both approved bounds when evidence expires and accepts tighter limits', () => {
  const approved = profile([
    rate(1, 'direction'),
    rate(2, 'intensity'),
    turn(1, { slot: 'first' }),
    turn(2),
  ]);
  const fresh = profile([]);
  const limited = I.constrain(fresh, approved);
  assert.equal(limited.first.policy, 'inspect');
  assert.equal(limited.follow.policy, 'single');
  assert.deepEqual(limited.follow.ids, []);
  assert.equal(fresh.first.policy, 'baseline');
  const hold = profile([rate(3, 'timing'), turn(3)]);
  assert.equal(I.constrain(hold, approved).follow.policy, 'hold');
  assert.equal(I.constrain(fresh, { ...approved, enabled: false }), fresh);
});
