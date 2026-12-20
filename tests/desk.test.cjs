'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/core/desk.js');
const W = require('../src/core/worklist.js');
const { Flow, estimate, propose } = require('../src/core/flow.js');

const waiting = {
  team: true,
  status: 'running',
  awaiting: true,
  names: ['a.js', 'b.js'],
  nodes: {
    plan: { state: 'done', data: { assignments: [{ slot: 1 }, { slot: 2 }] } },
    build: {},
    audit: {},
    verify: {},
    decide: {},
  },
};
const risk = {
  code: 'risk',
  title: '실패 단서',
  target: 0,
  values: { expected: '10', received: '9' },
};
const ids = (...args) => D.queue(...args).map((row) => row.id);
const base = { active: true, phase: 'ready', checks: [], criteria: [] };

test('decision queue separates trusted permissions from terminal clues and never grants an action', () => {
  const state = {
    ...base,
    phase: 'approval',
    problem: 'personal text',
    flight: { enabled: true, view: { level: 'limited' } },
    criteria: [{ status: 'blocked', label: 'private task' }],
  };
  const q = D.queue(state, waiting, risk);
  assert.deepEqual(
    q.map((e) => e.id),
    ['approval', 'environment', 'assignment', 'usage', 'criteria']
  );
  assert.equal(q[0].target, 'term');
  assert.equal(q[2].target, 'board');
  assert.doesNotMatch(JSON.stringify(q), /private task|personal text/);
  assert.deepEqual(ids(base, null, { code: 'approval', title: 'allow' }), []);
  assert.deepEqual(ids(base, waiting, risk), ['assignment', 'terminal']);
  assert.equal(D.queue(base, null, risk)[0].target, 'evidence');
});

test('failed test stays separate from terminal analysis, obsolete reviews disappear', () => {
  const state = {
    ...base,
    checks: [{ status: 'failed', id: 'x', result: { passed: 4, total: 5 } }],
    testMatch: 'original',
    criteria: [{ status: 'stale' }],
  };
  const run = { status: 'ready', round: 1, verdict: 'clear', patchOK: true, stale: true };
  const q = D.queue(state, run, risk);
  assert.deepEqual(
    q.map((e) => e.id),
    ['test', 'terminal', 'review', 'criteria']
  );
  assert.match(q[0].title, /4\/5/);
  assert.match(q[0].detail, /원본/);
  assert.match(q[2].title, /원본 변경/);
  assert.deepEqual(ids(base, { ...run, archived: true }), []);
  assert.deepEqual(ids(base, { ...run, applied: true }), []);
  assert.deepEqual(
    ids({ ...base, flight: { armed: false, enabled: true, view: { level: 'normal' } } }),
    []
  );
  assert.deepEqual(
    ids({
      ...base,
      flight: { armed: true, status: 'parked', enabled: true, view: { level: 'normal' } },
    }),
    ['usage']
  );
  assert.match(
    D.queue({ ...base, policy: { strict: true } }, { ...run, stale: false })[0].title,
    /비교 검증/
  );
});

test('current project retains concurrent decisions and their owning destinations', () => {
  const s = {
    ...base,
    read: 0,
    events: [
      { seq: 1, kind: 'PostToolUseFailure' },
      { seq: 2, kind: 'ReviewFailed' },
    ],
    director: { needsReview: true, note: 'PRIVATE' },
    coach: { result: { decision: 'human', draft: 'PRIVATE' } },
    flight: { status: 'error', enabled: false },
  };
  const rows = D.queue(s, waiting);
  const shared = W.queue([{ id: 'self', signals: W.signals(s, waiting) }]);
  assert.deepEqual(
    rows.map((e) => [e.signal, e.target]).sort(),
    shared.map((e) => [e.id, e.target]).sort()
  );
  assert.equal(rows[0].id, 'assignment');
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
  s.read = 2;
  s.director.needsReview = false;
  s.coach.result = null;
  assert.deepEqual(ids(s), ['flightError', 'tool']);
});

test('one local failure clue leads to raw evidence without hiding a separate failed review', () => {
  const s = {
    ...base,
    read: 0,
    events: [
      { seq: 1, kind: 'PostToolUseFailure' },
      { seq: 2, kind: 'ReviewFailed' },
    ],
  };
  const q = D.queue(s, null, risk);
  assert.deepEqual(
    q.map((e) => e.id),
    ['terminal', 'reviewFailed']
  );
  assert.equal(q[0].target, 'evidence');
  assert.equal(q[1].target, 'review');
  assert.deepEqual(ids({ ...s, phase: 'approval' }, null, risk), [
    'approval',
    'tool',
    'reviewFailed',
  ]);
});

test('project waiting for a reading goes to the director, not a stale session reservation', () => {
  const s = {
    ...base,
    director: { armed: true, waiting: true, left: 2, until: Date.now() + 60000 },
    flight: { enabled: true, note: 'OLD', view: { level: 'wait', rows: [] } },
  };
  const q = D.queue(s);
  assert.deepEqual(
    q.map((e) => e.id),
    ['directorMeter']
  );
  assert.equal(q[0].target, 'director');
  assert.doesNotMatch(JSON.stringify(q), /OLD/);
});

test('the session row follows each public return decision and drops superseded guidance', () => {
  const reading = { status: 'fresh', held: 4 };
  const view = { level: 'wait', rows: [reading], wake: 2000 };
  const flight = {
    enabled: true,
    armed: true,
    status: 'cooldown',
    wakeAt: 2000,
    note: 'OLD',
    view,
  };
  const state = { ...base, flight };
  const check = (id) => {
    const rows = D.queue(state);
    assert.equal(rows.length, 1);
    const [shared] = W.queue([{ id: 'self', signals: [id] }]);
    assert.equal(rows[0].signal, id);
    assert.equal(rows[0].title, shared.title);
    assert.equal(rows[0].detail, shared.detail);
    assert.equal(rows[0].target, 'flight');
  };
  check('wakeHeld');
  reading.held = 0;
  check('wake');
  view.wake = 3000;
  check('wakeChanged');
  view.level = 'limited';
  check('quota');
  view.level = 'normal';
  flight.status = 'active';
  flight.confirming = true;
  check('confirming');
  flight.confirming = false;
  assert.deepEqual(D.queue(state), []);
});

test('concurrent stages report individual completions and wait for both reviews', () => {
  const r = structuredClone(waiting);
  assert.equal(D.progress(r).stages[1].total, 2);
  r.awaiting = false;
  r.nodes.build.sessions = [{ state: 'done' }, { state: 'running' }];
  assert.match(D.progress(r).text, /구현 중 · 1\/2/);
  r.nodes.build.sessions[1].state = 'done';
  r.nodes.audit.state = 'running';
  r.nodes.verify.state = 'done';
  assert.match(D.progress(r).text, /검토 중 · 1\/2/);
  assert.equal(D.queue(base, r)[0].target, 'board');
  r.nodes.audit.state = 'failed';
  r.status = 'failed';
  assert.equal(D.progress(r).stages[2].state, 'failed');
});

test('pinned excerpts jump only to a unique, unchanged, untruncated source', () => {
  const source = { kind: 'test', length: 2, text: 'x\ny' };
  const g = { id: 0, kind: 'test', lines: ['x', 'y'] };
  assert.equal(D.match([g], source), 0);
  assert.equal(D.match([g, { ...g, id: 3 }], source), null);
  assert.equal(
    D.match(
      [
        { ...g, kind: 'edit' },
        { ...g, lines: ['x', 'y0'] },
      ],
      source
    ),
    null
  );
  assert.equal(D.match([], source), null);
  assert.equal(D.match([g], { ...source, text: 'x' }), null);
});

function version(changes, name = 'app.js') {
  const files = [{ name, content: 'a\nb\nc\nd\ne\nf\ng' }];
  const result = propose(
    files,
    changes.map(([before, after]) => ({ file: name, before, after }))
  );
  return { revision: 'same', diffs: result.filter((f) => f.changes.length) };
}
test('compare split, joined and overlapping edits and trim unchanged ends of the block', () => {
  const one = version([['b\nc\nd', 'B\nC\nD']]);
  const split = version([
    ['b', 'B'],
    ['c', 'C'],
    ['d', 'D'],
  ]);
  assert.deepEqual(D.between(one, split), []);
  const changed = version([
    ['b', 'B'],
    ['c\nd', 'c2\nmore\nD'],
  ]);
  assert.deepEqual(D.between(one, changed), [
    { name: 'app.js', blocks: [{ before: ['C'], after: ['c2', 'more'], oldLine: 3, newLine: 3 }] },
  ]);
  assert.deepEqual(D.between(one, one), []);
});
test('compare reverted files, deletions, and line offsets after different earlier edits', () => {
  const older = version([
    ['a', 'a\nextra'],
    ['f', ''],
  ]);
  const newer = version([
    ['a', 'a\n1\n2'],
    ['f', 'F'],
  ]);
  older.diffs.push(version([['b', '']], 'other.ts').diffs[0]);
  const result = D.between(older, newer);
  assert.deepEqual(result[0].blocks, [
    { before: ['extra'], after: ['1', '2'], oldLine: 2, newLine: 2 },
    { before: [], after: ['F'], oldLine: 7, newLine: 8 },
  ]);
  assert.deepEqual(result[1].blocks, [{ before: [], after: ['b'], oldLine: 2, newLine: 2 }]);
  assert.deepEqual(D.between(newer, older)[1].blocks, [
    { before: ['b'], after: [], oldLine: 2, newLine: 2 },
  ]);
});
test('never compare incompatible originals or malformed / overlapping hunks', () => {
  const a = version([['b', 'x']]),
    b = structuredClone(a);
  assert.equal(D.between(a, { ...b, revision: 'different' }), null);
  assert.equal(D.between(a, { ...b, diffs: [null] }), null);
  const h = b.diffs[0].changes[0];
  h.old = ['different'];
  assert.equal(D.between(a, b), null);
  h.old = ['b'];
  b.diffs[0].changes.push(h);
  assert.equal(D.between(a, b), null);
  h.start = Number.MAX_SAFE_INTEGER;
  assert.equal(D.between(a, b), null);
});
test('review diffs reconstruct the target across all original line insertion, deletion and replacement pairs', () => {
  const lines = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const choices = [version([])];
  for (const line of lines)
    for (const replacement of ['', line + '1', line + '\n' + line + '2'])
      choices.push(version([[line, replacement]]));
  for (const a of choices)
    for (const b of choices) {
      const result = D.between(a, b);
      const from = (a.diffs[0]?.content || lines.join('\n')).split('\n');
      const to = (b.diffs[0]?.content || lines.join('\n')).split('\n');
      for (const block of result[0]?.blocks.toReversed() || []) {
        assert.deepEqual(
          from.slice(block.oldLine - 1, block.oldLine - 1 + block.before.length),
          block.before
        );
        assert.deepEqual(
          to.slice(block.newLine - 1, block.newLine - 1 + block.after.length),
          block.after
        );
        from.splice(block.oldLine - 1, block.before.length, ...block.after);
      }
      assert.deepEqual(from, to);
    }
});

test('dispatch counts distinguish subscription estimates, repair allowance and project capacity', () => {
  const base = { team: true, repair: true, fileCount: 2, left: 10 };
  assert.deepEqual(estimate(base), {
    builders: 2,
    initial: 6,
    extra: 5,
    total: 11,
    codex: 8,
    claude: 3,
    canStart: true,
    canFinish: false,
  });
  assert.deepEqual(estimate({ ...base, maxBuilders: 1 }), {
    builders: 1,
    initial: 5,
    extra: 4,
    total: 9,
    codex: 6,
    claude: 3,
    canStart: true,
    canFinish: true,
  });
  assert.equal(estimate({ ...base, left: 5 }).builders, 1);
  assert.equal(estimate({ ...base, left: 4 }).canStart, false);
  assert.equal(estimate({ ...base, left: 11 }).canFinish, true);
  assert.equal(estimate({ ...base, fileCount: 1 }).initial, 5);
  assert.equal(estimate({ ...base, team: false, left: 0 }).claude, 9);
  assert.equal(estimate({ ...base, repair: false }).total, 6);
  assert.equal(estimate({ ...base, fileCount: 0 }), null);
  assert.equal(estimate({ ...base, maxBuilders: 3 }), null);
});
test('approval expires at its wall clock deadline even when execution was suspended', async () => {
  let now = 1000;
  const called = [];
  const flow = new Flow({
    call: async (key) => {
      called.push(key);
      return {
        data: {
          summary: 'p',
          steps: ['build'],
          criteria: ['one'],
          assignments: [{ task: 'work', files: ['x.js'] }],
          audit: 'a',
          verify: 'v',
        },
      };
    },
    notify: () => {},
    now: () => now,
  });
  const result = flow.execute({
    id: 'r',
    team: true,
    checkpoint: true,
    goal: 'goal',
    files: [{ name: 'x.js', content: 'x\n' }],
    revision: 'same',
  });
  await new Promise(setImmediate);
  assert(flow.current.awaiting);
  assert.equal(flow.current.approveBy, 601000);
  now = flow.current.approveBy;
  assert.throws(() => flow.release('r'), /시간/);
  const r = await result;
  assert.equal(r.status, 'failed');
  assert.equal(r.approveBy, undefined);
  assert.equal(r.awaiting, false);
  assert.deepEqual(called, ['plan']);
});
test('the launch estimate and actual dispatch share the strict reserve for each observed window', () => {
  const { project, fitsDelegation } = require('../src/core/runway.js');
  const now = 100000;
  const windows = {
    five_hour: { at: now, reset: now + 60000, used: 69 },
    seven_day: { at: now, reset: now + 90000, used: 0 },
  };
  const forecast = (changes = {}) => project({ windows, ...changes }, 15, now);
  assert(fitsDelegation(forecast(), 3));
  assert(!fitsDelegation(forecast(), 4)); // left equals the reserve plus 4 calls
  assert(!fitsDelegation(forecast({ pending: [4, 0] }), 3));
  assert(!fitsDelegation(forecast({ unverified: true }), 1));
  assert(!fitsDelegation(forecast({ limited: true }), 1));
  assert(!fitsDelegation(forecast(), 0));
  windows.seven_day.used = 82;
  assert(!fitsDelegation(forecast(), 3));
  windows.seven_day.reset = now;
  assert(!fitsDelegation(forecast(), 1));
  assert(fitsDelegation(forecast({ single: true }), 3));
});
