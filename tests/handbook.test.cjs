'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../src/core/handbook.js');
const flow = require('../src/core/flow.js');
const R = require('../src/core/runway.js');

test('every navigation path and diagram stop has content, an action and exactly one lane', () => {
  assert.equal(H.topics.length, 8);
  const ids = new Set(H.topics.map((t) => t.id));
  assert.equal(ids.size, H.topics.length);
  for (const t of H.topics) {
    assert(t.title && t.intro && t.steps.length >= 3 && t.notes.length >= 2);
    assert(t.links.every((x) => ids.has(x) && x !== t.id));
    if (t.lanes)
      assert.deepEqual(
        t.lanes.flat(),
        t.steps.map((_, i) => i)
      );
    for (const s of t.steps) assert(Object.values(s).every((v) => v.length > 0));
  }
});
test('help search finds Korean phrases, rendered details, CLI terms, keyboard shortcuts and answers', () => {
  for (const [q, id] of [
    ['자동 복귀', 'autopilot'],
    ['ＣｏｎＰＴＹ', 'architecture'],
    ['app-server', 'architecture'],
    ['git변경', 'evidence'],
    ['재작업', 'team'],
    ['다섯 프로젝트', 'projects'],
  ]) {
    assert(
      H.search(q).some((r) => r.id === id),
      q
    );
  }
  assert(H.search('ctrl shift p').some((r) => r.keys));
  assert(H.search('시각에 앱이').some((r) => r.id === 'autopilot' && Number.isInteger(r.note)));
  assert.deepEqual(H.search('   '), []);
  assert.deepEqual(H.search('<script>unrelated</script>'), []);
});
test('collaboration example uses the real project call planner for every selectable budget', () => {
  for (const builders of [1, 2])
    for (const repair of [false, true])
      for (const left of [4, 5, 6, 9, 10, 11, 12]) {
        const plan = H.allocation(builders, repair, left);
        assert.deepEqual(
          plan,
          flow.estimate({ team: true, repair, maxBuilders: builders, fileCount: 2, left })
        );
        assert.equal(plan.total, plan.claude + plan.codex);
        assert.equal(plan.canFinish, left >= plan.total);
        assert.equal(plan.canStart, left >= plan.initial);
      }
  assert.equal(H.allocation(1, true, 10).total, 9);
  assert.equal(H.allocation(2, true, 10).total, 11);
  assert(!H.allocation(2, true, 10).canFinish);
});
test('hypothetical quota keeps a strict reserve for both windows and respects human decisions', () => {
  const state = (h, w, mode = 'normal') => H.rehearsal(h, w, 15, mode);
  const normal = 15 + R.costs.normal[0],
    short = 15 + R.costs.short[0];
  assert.equal(state(normal + 1, 50).kind, 'normal');
  assert.equal(state(normal, 50).kind, 'short');
  assert.equal(state(short, 50).kind, 'wait');
  assert.equal(state(50, 16).kind, 'wait');
  assert.equal(state(50, 17).kind, 'short');
  assert.equal(state(50, 50, 'approval').kind, 'hold');
  assert.equal(state(50, 50, 'failure').kind, 'hold');
  assert.equal(state(50, 50, 'stale').view.level, 'unknown');
  assert.equal(state(50, 50, 'stale').kind, 'wait');
});
test('local labs do not carry an observation or a mutable topic between runs', () => {
  const body = JSON.stringify(H.topics);
  const trial = H.rehearsal(21, 50, 15, 'normal');
  trial.view.rows[0].left = 82;
  assert.equal(H.rehearsal(21, 50, 15, 'normal').view.rows[0].left, 21);
  assert.equal(JSON.stringify(H.topics), body);
});
