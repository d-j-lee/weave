'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto');
const A = require('../src/core/adapt.js'),
  R = require('../src/core/runway.js');
const { Meter } = require('../src/core/meter.cjs'),
  { Workspace } = require('../src/core/workspace.cjs');
const { Journal } = require('../src/core/journal.cjs');
const start = Date.now() - 120000;
const sequence = (key, v, b, m = A.empty()) =>
  v.reduce((acc, a) => A.record(acc, key, 'obs' + acc.revision, a, b, start + acc.revision), m);
const costs = () => sequence('cost', [11, 14, 10, 13, 15, 12, 14, 13], 1);
const cmd = (m, command) => A.edit(m, { revision: m.revision, ...command }, {});
const sample = (p, q, at = start) => ({
  five_hour: { used_percentage: p, resets_at: Math.floor(at / 1000) + 10800 },
  seven_day: { used_percentage: q, resets_at: Math.floor(at / 1000) + 7 * 86400 - 300 },
});
function desk(t, meter = new Meter()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-learn-'));
  let now = start;
  const ws = new Workspace({
    base: dir,
    cwd: dir,
    bin: { node: process.execPath },
    cap: { hooks: true },
    send() {},
    clock: () => now,
    meter,
  });
  ws.inbox = path.join(dir, 'inbox');
  require('../src/core/hook-inbox.cjs').create(ws.inbox);
  const session = crypto.randomUUID();
  ws.pending = session;
  ws.flight.enabled = true;
  t.after(() => {
    ws.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const post = (kind, extra = {}) => {
    now += 800;
    fs.writeFileSync(
      path.join(ws.inbox, now + '-' + crypto.randomUUID() + '.json'),
      JSON.stringify({ kind, at: now, session, ...extra })
    );
    ws.drain();
  };
  const rate = (a, b = 10, at = start) => post('Meter', { rates: sample(a, b, at) });
  const learned = () => A.profile(ws.journal.data.learning);
  post('SessionStart');
  rate(8);
  return { ws, dir, post, rate, learned, session };
}

test('cold start and one exceptional request never change the normal estimate', () => {
  for (const history of [[], [90], [80, 80, 80, 80], [8, 8, 8, 8, 80]]) {
    const p = A.profile(sequence('cost', history, 1));
    assert.deepEqual(p.normal, R.costs.normal);
    assert(!p.active);
  }
});
test('predicts from earlier observations only and independently calibrates the two windows', () => {
  const p = A.profile(costs());
  assert.deepEqual(p.normal, [14, 2]);
  assert(p.applied.cost);
  assert.deepEqual(
    p.estimates[0].ahead.map((x) => x.guess),
    [14, 13, 14, 14, 14]
  );
  assert.equal(p.estimates[0].old, 5.4);
  assert.equal(p.estimates[0].next, 1.2);
  const weekly = A.profile(sequence('cost', [3, 4, 2, 4, 3, 2], 4));
  assert.deepEqual(weekly.normal, [8, 4]);
  const a = A.forecast([10, 11, 12, 30], 8),
    b = A.forecast([10, 11, 12, 2], 8);
  assert.equal(a.ahead[0].guess, b.ahead[0].guess);
});
test('a worse out-of-sample prediction loses, recent low usage retires a prior increase', () => {
  const p = A.profile(sequence('cost', [93, 93, 93, 9, 10, 9], 1));
  assert(p.estimates[0].next > p.estimates[0].old);
  assert.deepEqual(p.normal, A.base);
  assert.deepEqual(A.profile(sequence('cost', [4, 4], 1, costs())).normal, A.base);
});
test('adapting a forecast changes real scheduling and debits but cannot lower a floor or bypass holds', (t) => {
  const a = desk(t);
  a.ws.journal.set({ learning: costs() });
  const m = new Meter();
  m.sample(sample(74, 28), start);
  assert.equal(m.view(15, start).level, 'normal');
  assert.equal(m.view(15, start, a.ws.flight.forecast()).level, 'short');
  assert.throws(() => m.take('normal', 15, start, a.ws.flight.forecast()));
  const d = new Meter();
  d.sample(sample(20, 20), start);
  d.take('normal', 15, start, a.ws.flight.forecast());
  assert.deepEqual(d.pending, [14, 2]);
  assert.equal(d.view(15, start + 600001, [0, 0]).level, 'unknown');
  assert.deepEqual(R.project({}, 15, start, [-50, -7]).actions[0].estimate, [8, 2]);
  d.rateLimit(start);
  assert(!d.view(15, start, [0, 0]).actions.some((x) => x.ok));
});
test('four decisions and recent confirmation required, two counterexamples restore defaults', () => {
  let m = sequence('flow', [1, 0, 1]);
  assert(!A.profile(m).guide);
  m = sequence('flow', [1], null, m);
  assert(A.profile(m).applied.flow);
  m = sequence('flow', [0, 0], null, m);
  assert(!A.profile(m).applied.flow);
});
test('view changes deduplicate per direct request, stale and nested references do not train', () => {
  let m = A.empty();
  const s = {
    active: true,
    events: [
      { kind: 'UserPromptSubmit', seq: 5 },
      { kind: 'UserPromptSubmit', seq: 6, nested: true },
    ],
  };
  for (const compact of [true, false, true]) m = A.edit(m, { op: 'view', compact, seq: 5 }, s);
  assert.equal(m.rows.view.length, 1);
  assert.equal(A.edit(m, { op: 'view', seq: 6, compact: false }, s), m);
  assert.equal(A.edit(m, { op: 'view', seq: 5, compact: false }, { ...s, active: false }), m);
  for (let i = 7; i <= 9; i++) {
    s.events.push({ kind: 'UserPromptSubmit', seq: i });
    m = A.edit(m, { op: 'view', seq: i, compact: true }, s);
  }
  assert(A.profile(m).applied.view);
});
test('only completed reports can be rated, one vote per ID, ties keep default role', () => {
  const helpers = Array.from({ length: 8 }, (_, i) => ({
    id: 'case' + i,
    status: 'done',
    role: i < 4 ? 'map' : 'test',
    result: 'RAW',
  }));
  let m = A.empty();
  const vote = (i, helpful) => A.edit(m, { op: 'rate', id: 'case' + i, helpful }, { helpers });
  assert.throws(() => vote(9, true));
  helpers[0].status = 'failed';
  assert.throws(() => vote(0, true));
  helpers[0].status = 'done';
  for (let i = 0; i < 4; i++) m = vote(i, true);
  assert.equal(A.profile(m).role, 'map');
  m = vote(2, false);
  assert.equal(m.rows.role.length, 4);
  m = vote(2, true);
  for (let i = 4; i < 8; i++) m = vote(i, true);
  assert.equal(A.profile(m).role, 'review');
  assert(!JSON.stringify(m).includes('RAW'));
});
test('duration and sample caps bound each project, no extra fields survive loading', () => {
  const many = sequence('flow', Array(21).fill(1));
  assert.equal(many.rows.flow.length, 12);
  assert.equal(many.rows.flow[0].id, 'obs9');
  many.rows.flow[0].title = 'PRIVATE';
  many.prompt = 'PRIVATE';
  assert(!JSON.stringify(A.restore(many)).includes('PRIVATE'));
  assert.equal(A.profile(many, start + A.age + 22).samples, 0);
  many.rows.flow[0].a = '1';
  assert.equal(A.restore(many).mode, 'off');
  assert.equal(A.restore({ v: 5 }).mode, 'off');
});
test('hold out, re-enable, observe only, disable collection and erase without granting actions', () => {
  const raw = costs(),
    muted = cmd(raw, { op: 'switch', key: 'cost', enabled: false });
  assert(A.profile(muted).qualified.cost && !A.profile(muted).active);
  const restored = cmd(muted, { op: 'switch', key: 'cost', enabled: true });
  assert.deepEqual(A.profile(restored).normal, [14, 2]);
  const passive = cmd(restored, { op: 'mode', mode: 'observe' });
  assert.deepEqual(A.profile(passive).normal, A.base);
  const m = A.record(passive, 'check', 'sample', 1);
  assert.equal(m.rows.check.length, 1);
  const off = cmd(m, { op: 'mode', mode: 'off' });
  assert.equal(A.record(off, 'check', 'more', 1), off);
  assert.equal(A.profile(cmd(off, { op: 'reset' })).samples, 0);
  assert.throws(() => A.edit(off, { op: 'mode', mode: 'auto', revision: 0 }, {}));
  for (const input of [
    { op: 'simulate' },
    { op: 'switch', key: '__proto__', enabled: false },
    { op: 'mode', mode: 'allow' },
    { op: 'rate', id: 'x' },
  ])
    assert.throws(() => cmd(off, input));
});
test('learning reset separates past decisions across clock rollback, edits, expiry and reload', (t) => {
  const legacy = costs();
  delete legacy.era;
  assert.equal(A.restore(legacy).era, 0);
  const passive = cmd(legacy, { op: 'mode', mode: 'observe' });
  const now = Date.now();
  const first = A.edit(passive, { op: 'reset', revision: passive.revision, era: 0 }, {}, now);
  assert.equal(first.mode, 'observe');
  assert.ok(Number.isSafeInteger(first.era) && first.era > 0);
  assert.equal(A.profile(first).samples, 0);
  const current = A.record(first, 'flow', 'next', 1, undefined, start);
  const active = cmd(current, { op: 'mode', mode: 'auto' });
  const muted = cmd(active, { op: 'switch', key: 'flow', enabled: false });
  assert.equal(muted.era, first.era);
  assert.equal(A.restore(muted, start + A.age).era, first.era);
  const x = desk(t);
  x.ws.journal.set({ learning: muted });
  const saved = new Journal(path.join(x.dir, 'history'), x.dir).data.learning;
  assert.deepEqual(saved, muted);
  const second = A.edit(saved, { op: 'reset', revision: saved.revision }, {}, now - 1);
  assert.ok(Number.isSafeInteger(second.era) && second.era > 0 && second.era !== first.era);
  assert.equal(second.mode, 'auto');
  assert.deepEqual(second.muted, []);
  assert.equal(A.profile(second).samples, 0);
});
test('damaged learning boundaries opt out without falling back to the initial era', () => {
  const raw = costs();
  for (const era of [-1, null, '1', 0.3, Number.MAX_SAFE_INTEGER + 1]) {
    const restored = A.restore({ ...raw, era });
    assert.equal(restored.mode, 'off');
    assert.equal(A.profile(restored).samples, 0);
    assert.ok(Number.isSafeInteger(restored.era) && restored.era > 0);
    assert.equal(cmd(restored, { op: 'mode', mode: 'auto' }).era, restored.era);
    const after = A.record({ ...raw, era }, 'flow', 'next', 1);
    assert.equal(after.mode, 'off');
    assert.equal(A.profile(after).samples, 0);
  }
});
test('a unique test scope contributes once and a recommendation cannot add unlisted paths', () => {
  let m = A.empty();
  const s = { checks: [] };
  const add = (target, status = 'failed') => {
    const x = { status, target, entry: 'p.test.cjs', result: { failed: 1 }, name: 'PRIVATE' };
    s.checks.push(x);
    m = A.testResult(m, x);
  };
  for (const status of ['cancelled', 'error', 'stale', 'running', 'interrupted'])
    add('bad', status);
  assert.equal(m.rows.check.length, 0);
  for (const id of ['one', 'one', 'two', 'three', 'four']) add(id);
  assert.equal(m.rows.check.length, 4);
  assert(A.profile(m).applied.check);
  s.learning = m;
  assert.equal(A.recommendTest(s, []), null);
  assert.deepEqual(A.recommendTest(s, ['p.test.cjs']), { entry: 'p.test.cjs', count: 4 });
  assert(!JSON.stringify(m).includes('p.test'));
});
test('real hook inbox outcomes feed project-local learning which survives reload and purge', (t) => {
  const x = desk(t);
  let used = 8;
  for (let i = 0; i < 5; i++) {
    x.post('UserPromptSubmit', { prompt: 'RAW' });
    x.post('PostToolUseFailure', { tool: 'Bash', command: 'RAW' });
    x.rate((used += 11));
    x.post('Stop');
  }
  assert.equal(x.learned().rows.cost.length, 5);
  assert(x.learned().applied.flow);
  assert.deepEqual(x.learned().normal, [11, 2]);
  const base = path.join(x.dir, 'history'),
    j = new Journal(base, x.dir);
  assert.equal(A.profile(j.data.learning).active, 2);
  assert(!fs.readFileSync(j.file, 'utf8').includes('RAW'));
  assert.equal(A.profile(new Journal(base, 'another').data.learning).samples, 0);
  j.clear();
  assert.equal(A.profile(new Journal(base, x.dir).data.learning).samples, 0);
});
test('two overlapping sessions never claim each other’s usage', (t) => {
  const m = new Meter(),
    x = desk(t, m),
    y = desk(t, m);
  x.post('UserPromptSubmit');
  y.post('UserPromptSubmit');
  x.rate(21);
  x.post('Stop');
  y.rate(23);
  y.post('Stop');
  assert.equal(x.learned().samples, 0);
  assert.equal(y.learned().samples, 0);
  y.ws.dispose();
  assert.equal(m.collectors.size, 1);
});
test('reset boundary, foreign session, overlap with helper, interruption and stale meter do not teach cost', (t) => {
  for (const why of [
    'foreign',
    'window',
    'nested',
    'error',
    'approval',
    'helper',
    'stale',
    'sub',
    'background',
  ]) {
    const x = desk(t);
    x.post('UserPromptSubmit');
    if (why === 'helper') x.ws.flight.guard('review');
    if (why === 'nested') x.post('PostToolUse', { nested: true });
    if (why === 'error') x.post('StopFailure');
    if (why === 'approval') x.post('PermissionRequest');
    if (why === 'sub') x.post('SubagentStart');
    x.post('Meter', {
      rates: sample(21, 10, start + (why === 'window' ? 10000 : 0)),
      ...(why === 'foreign'
        ? { session: crypto.randomUUID() }
        : why === 'stale'
          ? { at: start - 600001 }
          : {}),
    });
    x.post('Stop', { background: why === 'background' });
    assert.equal(x.learned().rows.cost.length, 0, why);
  }
});
test('disabling or resetting during a turn discards its observation and preserves account and verification limits', (t) => {
  const x = desk(t);
  const policy = x.ws.journal.data.policy;
  x.post('UserPromptSubmit');
  x.post('PostToolUseFailure', { tool: 'Bash' });
  x.ws.experience.command({ op: 'reset', revision: 0 });
  x.rate(22);
  x.post('Stop');
  assert.equal(x.learned().samples, 0);
  assert.equal(x.ws.journal.data.policy, policy);
  assert.equal(x.ws.flight.view().rows[0].left, 78);
  assert.throws(() => x.ws.experience.command({ op: 'simulate', revision: 1, key: 'cost' }));
});
test('same-tool recovery uses first next outcome only, compares two strategies and requires independent evidence', (t) => {
  const x = desk(t);
  for (const [look, pass] of [
    [false, 0],
    [false, 0],
    [false, 1],
    [true, 1],
    [true, 1],
    [true, 1],
  ]) {
    x.post('UserPromptSubmit');
    x.post('PostToolUseFailure', { tool: 'Bash' });
    if (look) x.post('PostToolUse', { tool: 'Read' });
    x.post(pass ? 'PostToolUse' : 'PostToolUseFailure', { tool: 'Bash' });
    x.post('PostToolUse', { tool: 'Bash' });
    x.post('Stop');
  }
  const p = x.learned();
  assert.deepEqual(p.comparison.direct, [0, 0, 1]);
  assert.deepEqual(p.comparison.look, [1, 1, 1]);
  assert.match(p.fallback, /Bash/);
  const m = cmd(p.m, { op: 'mode', mode: 'observe' });
  assert.equal(A.profile(m).fallback, '');
  const n = sequence('flow', [0, 0], undefined, p.m);
  assert.equal(A.profile(n).fallback, '');
});
test('recovery comparisons exclude unrelated edits and reject arbitrary tool names', (t) => {
  const x = desk(t);
  x.post('UserPromptSubmit');
  x.post('PostToolUseFailure', { tool: 'Bash' });
  x.post('PostToolUse', { tool: 'Edit' });
  x.post('PostToolUse', { tool: 'Bash' });
  x.post('Stop');
  assert(!x.learned().comparison);
  assert.throws(() => A.record(A.empty(), 'flow', '1', 1, 'unsafe-look-1'));
});
test('sequence discovery selects from earlier events, requires later confirmation and warns only on an exact live prefix', (t) => {
  const x = desk(t);
  const turn = (risk, fail) => {
    x.post('UserPromptSubmit');
    x.post('PostToolUse', { tool: risk ? 'Edit' : 'Read' });
    x.post('PostToolUse', { tool: risk ? 'Bash' : 'Edit' });
    x.post(fail ? 'PostToolUseFailure' : 'PostToolUse', { tool: 'Bash' });
    x.post('Stop');
  };
  for (let i = 0; i < 3; i++) {
    turn(false, false);
    turn(true, true);
  }
  turn(true, true);
  turn(true, true);
  assert(!x.learned().pattern);
  turn(true, true);
  const data = x.learned();
  assert.equal(data.pattern.name, '편집 → 셸 실행');
  assert.equal(data.pattern.confirmed, 3);
  assert.match(data.guide, /편집 → 셸 실행/);
  x.ws.pty = {
    kill() {},
    write() {
      throw Error('No automated input allowed');
    },
  };
  x.post('UserPromptSubmit');
  x.post('PostToolUse', { tool: 'Write' });
  assert(!x.ws.snapshot().learnedRisk);
  x.post('PostToolUse', { tool: 'PowerShell' });
  assert.equal(x.ws.snapshot().learnedRisk.pair, 'ES');
  x.post('PostToolUse', { tool: 'Read' });
  assert(!x.ws.snapshot().learnedRisk);
  x.post('Stop');
  assert(!x.learned().pattern);
});
test('insufficient contrast, failed first action or contaminated sequences never generate a pattern', (t) => {
  const x = desk(t);
  for (let i = 0; i < 9; i++) {
    x.post('UserPromptSubmit');
    x.post('PostToolUse', { tool: i % 2 ? 'Bash' : 'Read' });
    x.post('PostToolUse', { tool: 'Write' });
    x.post('PostToolUseFailure', { tool: 'Edit' });
    x.post('Stop');
  }
  assert(!x.learned().pattern);
  x.post('UserPromptSubmit');
  x.post('PostToolUseFailure', { tool: 'Read' });
  x.post('PostToolUse', { tool: 'Write' });
  x.post('PostToolUse', { tool: 'Edit' });
  x.post('Stop');
  assert(!x.learned().rows.flow.at(-1).pair);
  assert.throws(() => A.record(A.empty(), 'flow', 'x', 0, null, Date.now(), 'rm'));
});
test('a foreign request and another project redraw cannot contaminate fresh sampling', (t) => {
  const m = new Meter(),
    a = desk(t, m),
    b = desk(t, m);
  a.post('UserPromptSubmit', { session: crypto.randomUUID() });
  a.post('PostToolUseFailure', { tool: 'Read' });
  a.post('Stop');
  assert.equal(a.learned().samples, 0);
  a.rate(12);
  a.post('UserPromptSubmit');
  b.rate(13);
  b.rate(15);
  a.rate(23);
  a.post('Stop');
  assert.equal(a.learned().samples, 0);
});
test('telemetry in an opted-out project still prevents attribution to an overlapping workspace', (t) => {
  const m = new Meter(),
    a = desk(t, m),
    b = desk(t, m);
  b.ws.experience.command({ op: 'mode', mode: 'off', revision: 0 });
  a.rate(10);
  a.post('UserPromptSubmit');
  b.rate(12);
  b.rate(13);
  a.rate(20);
  a.post('Stop');
  assert.equal(a.learned().samples, 0);
  assert.equal(b.learned().samples, 0);
});
