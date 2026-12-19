'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { project, activity, keyEvents } = require('../src/core/focus.js');
const { build } = require('../src/core/story.js');
const { digest } = require('../src/core/lens.js');
const session = {
  seq: 3,
  read: 0,
  goal: 'PRIVATE',
  helpers: [],
  events: [],
  active: true,
  phase: 'ready',
};
const pass = { code: 'check', ready: true, target: 4 };
const turn = {
  items: [
    { kind: 'read', id: 0 },
    { kind: 'edit', id: 2 },
    { kind: 'test', id: 4, mark: 'good' },
  ],
  edit: 1,
  checks: 1,
};
const git = { files: [{ name: 'PRIVATE.ts' }] };
const failed = {
  id: 'a',
  status: 'failed',
  result: { code: 1, passed: 1, total: 3, skipped: 0 },
  names: ['PRIVATE.js'],
};
const run = { status: 'ready', verdict: 'clear', patchOK: true };
function focus(mod = {}, proposal = null, a = pass) {
  return project({ ...session, ...mod }, turn, proposal, git, a);
}

test('approval has priority over tests, review and old AI advice', () => {
  const f = focus(
    { phase: 'approval', checks: [failed], coach: { result: { decision: 'prepare' } } },
    run
  );
  assert.equal(f.target, 'term');
  assert.equal(f.waiting, true);
  assert.equal(f.notice, null);
  assert.equal(f.blockDelivery, true);
  assert.equal(f.locked, true);
});
test('real failed, interrupted or running checks stay visible even after the terminal session ends', () => {
  for (const status of ['failed', 'incomplete', 'stale', 'error', 'interrupted', 'running']) {
    const f = focus({ active: false, checks: [{ ...failed, status }] });
    assert.equal(f.target, 'validation');
    assert.equal(f.locked, true);
    assert.equal(f.notice.origin, '작업 파일 검증');
    assert.equal(f.index, 3);
  }
  assert.equal(focus({ checks: [{ ...failed, reviewed: true }] }).locked, false);
});
test('neither passed output nor a measured pass marks the goal complete', () => {
  const s = { checks: [{ ...failed, status: 'passed' }], testMatch: 'target' };
  assert.equal(focus().index, 3);
  assert.equal(focus(s).index, 3);
  const done = focus({ ...s, criteria: [{ status: 'verified' }] });
  assert.equal(done.index, 4);
  assert.equal(done.target, 'handoff');
  assert.equal(focus({ ...s, criteria: [{ status: 'stale' }] }).target, 'criteria');
  assert.equal(focus({ ...s, criteria: [{ status: 'blocked' }] }).target, 'criteria');
});
test('strict verification, stale source and archived work lead to distinct destinations', () => {
  const f = focus({ policy: { strict: true } }, run);
  assert.equal(f.reason, '비교 검증 필요');
  assert.match(f.notice.detail, /비교/);
  assert.equal(focus({}, { ...run, stale: true }).reason, '원본 변경');
  assert.equal(focus({}, { ...run, archived: true }).needsReview, false);
  assert.equal(focus({}, { ...run, applied: true }).needsReview, false);
  assert.equal(focus({}, { ...run, verdict: 'block' }).target, 'board');
});
test('decision summary never carries project text, prompts, output, notes, test name or filenames', () => {
  const f = project(
    {
      ...session,
      events: [{ seq: 2, kind: 'Note', message: 'PRIVATE' }],
      helpers: [{ status: 'done', result: 'PRIVATE' }],
      criteria: [{ status: 'blocked', title: 'PRIVATE' }],
      checks: [{ ...failed, runId: 'PRIVATE' }],
    },
    { ...turn, subject: 'PRIVATE' },
    run,
    git,
    pass
  );
  assert.doesNotMatch(f.evidenceText, /PRIVATE/);
  assert.match(f.evidenceText, /1\/3/);
  assert.equal(f.overview[1].amount, 1);
  assert.equal(f.changes.partial, true);
});
test('a link to the first screen row stays valid, wait or human advice inhibits a delivery shortcut', () => {
  const f = focus({}, null, { code: 'risk', ready: true, target: 0 });
  assert.equal(f.target, 'evidence');
  assert.equal(f.links[1].source, 0);
  assert.deepEqual(
    f.links.filter((l) => l.now).map((l) => l.label),
    ['검증']
  );
  assert.equal(f.blockDelivery, false);
  for (const decision of ['wait', 'human'])
    assert.equal(focus({ coach: { result: { decision } } }).blockDelivery, true);
});
test('activity uses exactly thirty one-minute slots, skips nested and future events', () => {
  const now = 2000000;
  const bars = activity(
    [
      { time: now, kind: 'PermissionRequest' },
      { time: now - 60000, kind: 'PostToolUse', tool: 'Write' },
      { time: now - 1799999, kind: 'Stop' },
      { time: now - 1800000, kind: 'Stop' },
      { time: now + 1, kind: 'Stop' },
      { time: now, nested: true, kind: 'StopFailure' },
      { kind: 'Stop' },
    ],
    now
  );
  assert.equal(bars.length, 30);
  assert.equal(bars[0].total, 1);
  assert.equal(bars.at(-2).edit, 1);
  assert.equal(bars.at(-1).risk, 1);
  assert.equal(
    bars.reduce((sum, b) => sum + b.total, 0),
    3
  );
});
test('key events filter hides only routine lookups and preserves questions and unfamiliar commands', () => {
  const groups = digest([
    '❯ 시작',
    '● Read(quiet.ts)',
    '● Bash(pwd)',
    '● Read(risk.ts)',
    'permission denied?',
    '● Bash(npm run unknown)',
    '● Edit(src.ts)',
    '● Bash(npm test)',
    'FAIL 오류',
    '● 응답',
  ]);
  const kept = keyEvents(groups, build(groups))
    .flatMap((g) => g.lines)
    .join(' ');
  assert.doesNotMatch(kept, /quiet/);
  for (const text of ['시작', 'risk.ts', 'unknown', 'src.ts', 'FAIL', '응답'])
    assert.ok(kept.includes(text), text);
});
test('a criteria hold on preparation does not imply a disabled independent review', () => {
  const { automation } = require('../src/core/focus.js');
  const s = {
    ...session,
    seen: true,
    armed: true,
    expires: 40,
    remaining: 2,
    criteria: [{ status: 'blocked' }],
    coach: { remaining: 1, until: 50 },
  };
  const status = automation(s, { auto: true }, 'prepare', { batch: true, review: true }, 30);
  assert.match(status.coach, /막힌/);
  assert.match(status.preparation, /막힌/);
  assert.equal(status.review, '2회 남음');
  assert.ok(status.reviewOn && status.reserved);
});
test('expiry, lack of authorization and budget are distinct from free local draft preparation', () => {
  const { automation } = require('../src/core/focus.js');
  const s = {
    ...session,
    seen: true,
    armed: true,
    expires: 40,
    remaining: 2,
    coach: { remaining: 1, until: 40 },
  };
  const status = automation(s, { auto: true }, 'prepare', { batch: true, review: true }, 40);
  assert.equal(status.coach, '예약 안 함');
  assert.equal(status.review, '예약 안 함');
  const empty = automation(
    { ...s, policy: { charges: [], limit: 0 } },
    { auto: true },
    'prepare',
    { batch: true, review: true },
    30
  );
  assert.match(empty.coach, /잔여 0회/);
  assert.match(empty.review, /잔여 0회/);
  assert.equal(empty.preparation, '초안 검토 가능');
});
