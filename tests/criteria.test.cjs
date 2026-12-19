'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os'),
  path = require('node:path'),
  fs = require('node:fs');
const C = require('../src/core/criteria.js');
const L = require('../src/core/lens.js');
const W = require('../src/core/worklist.js');
const H = require('../src/core/handoff.js');
const { Journal, initial, next } = require('../src/core/journal.cjs');
const { Workspace } = require('../src/core/workspace.cjs');
const { binaries } = require('../src/core/policy.cjs');
const { createPilot } = require('../src/core/pilot.cjs');
const row = {
  id: 'one',
  title: '인증 회귀',
  note: '개인 메모',
  at: 123,
  status: 'verified',
  seq: 1,
};
const base = () => ({ ...initial(), name: 'repo', seq: 1, criteria: [row] });
const cmd = (s, op, extra = {}) => ({ op, id: 'one', seq: s.seq, goal: s.goal, ...extra });
const fixture = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 기준 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
test('criteria are separate from tasks and confirmations require a deliberate fresh command', () => {
  const s = base();
  const add = cmd(s, 'add', { title: '  결제   4회   ', status: 'verified', note: 'FAKE' });
  const next = C.modify(s, add, () => 'two');
  assert.equal(next[1].title, '결제 4회');
  assert.equal(next[1].status, 'pending');
  assert.equal(next[1].note, '');
  assert.equal(next[0].status, 'verified');
  assert.deepEqual(
    W.modify(
      { ...s, tasks: [{ id: 'task', title: '확인', reason: '', at: 5, seq: 1, waiting: false }] },
      { op: 'done', id: 'task' }
    ).tasks,
    []
  );
  for (const op of ['blocked', 'verified'])
    assert.throws(() => C.modify(s, cmd(s, op, { note: '\n' })), /근거/);
  for (const extra of [
    { seq: 0 },
    { goal: '다른 목표' },
    { id: 'two' },
    { note: 'a'.repeat(321) },
    { note: 'a\u202eb' },
  ])
    assert.throws(() => C.modify(s, cmd(s, 'verified', { note: 'ok', ...extra })));
  assert.throws(() => C.modify(s, cmd(s, 'stale')));
  assert.deepEqual(C.modify(s, cmd(s, 'remove')), []);
  assert.equal(C.modify(s, cmd(s, 'edit', { title: '새 조건' }))[0].status, 'pending');
});
test('bounded schema rejects duplicate, oversized, invalid and future evidence on restore', () => {
  for (const bad of [
    { seq: 10 },
    { title: '' },
    { status: 'constructor' },
    { status: 'stale', reason: 'foo' },
    { source: { name: 'a.js', revision: 'oops' } },
    { id: '\x1b' },
    { note: '' },
  ])
    assert.throws(() => C.restore([{ ...row, ...bad }], 1));
  assert.throws(() => C.restore([row, { ...row, id: 'two' }]));
  const all = Array.from({ length: C.limit }, (_, i) => ({
    ...row,
    id: 'key-' + i,
    title: 'case ' + i,
  }));
  assert.equal(C.restore(all).length, C.limit);
  assert.throws(() =>
    C.modify({ ...base(), criteria: all }, cmd(base(), 'add', { title: 'test' }), () => 'last')
  );
  assert.throws(() => C.restore([...all, row]));
  assert.equal(C.restore([{ ...row, result: 'PRIVATE' }])[0].result, undefined);
});
test('edits, nested events, shells and unknown tools retain the old evidence after 300 events', () => {
  for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'PowerShell', 'Bash', '']) {
    const s = next(base(), { kind: 'PostToolUse', tool, nested: true });
    assert.equal(s.criteria[0].status, 'stale');
    assert.equal(s.criteria[0].note, row.note);
    assert.equal(s.events.at(-1).recheck, 1);
  }
  for (const tool of ['Read', 'Grep', 'Glob', 'WebSearch'])
    assert.equal(next(base(), { kind: 'PostToolUse', tool }).criteria[0].status, 'verified');
  let d = next(base(), { kind: 'PostToolUseFailure', tool: 'Bash' });
  for (let i = 0; i < 350; i++) d = next(d, { kind: 'Stop' });
  assert.equal(d.criteria[0].reason, 'command');
  assert.equal(d.events.length, 300);
  assert.equal(C.summary(d).verified, 0);
});
test('legacy journal upgrade, all-or-nothing writes, goal changes and deletion', (t) => {
  const dir = fixture(t);
  const j = new Journal(dir, 'work');
  const old = initial();
  delete old.criteria;
  fs.writeFileSync(j.file, JSON.stringify(old));
  const saved = new Journal(dir, 'work');
  assert.deepEqual(saved.data.criteria, []);
  saved.setCriteria([row]);
  assert.deepEqual(saved.data, new Journal(dir, 'work').data);
  assert.deepEqual(new Journal(dir, 'other').data.criteria, []);
  assert.equal(saved.data.events[0].kind, 'Criterion');
  assert(!JSON.stringify(saved.data.events).includes(row.note));
  const stale = C.invalidate(saved.data.criteria, 'goal');
  saved.setCriteria(stale, { goal: '다음' });
  assert.equal(new Journal(dir, 'work').data.criteria[0].reason, 'goal');
  saved.clear();
  assert.deepEqual(new Journal(dir, 'work').data.criteria, []);
});
test('explicit outline includes conditions but excludes raw notes, paths and revision hashes', () => {
  const s = {
    ...base(),
    criteria: [
      {
        ...row,
        status: 'stale',
        reason: 'file',
        source: { name: 'private.ts', revision: 'a'.repeat(64) },
      },
    ],
  };
  const outline = C.outline(s);
  assert.match(outline, /재확인.*인증 회귀/);
  assert(H.draft(s, { files: [] }).includes(outline));
  assert(!/개인|private|aaaa/.test(outline));
  const item = W.entry('1', s);
  assert.equal(item.target, 'criteria');
  assert(!/인증|개인|private|aaaa/.test(JSON.stringify(item)));
  assert.equal(W.attention({ ...s, active: true, phase: 'approval' }).rank, 0);
  assert.equal(W.attention(s, { status: 'failed' }).rank, 1);
});
test('terminal PASS does not confirm a blocked criterion, local automatic drafts wait', () => {
  const s = {
    ...base(),
    active: true,
    phase: 'ready',
    seen: true,
    events: [
      { kind: 'UserPromptSubmit', seq: 1 },
      { kind: 'Stop', seq: 2 },
    ],
  };
  const p = { mode: 'prepare', trigger: 'turn', direction: '' };
  const groups = L.digest(['❯ 진행', '● Bash(npm test)', ' PASS 9 passed']);
  for (const status of ['pending', 'verified', 'stale', 'blocked']) {
    const before = { ...s, criteria: [{ ...row, status }] };
    const a = L.assess(before, groups, p);
    assert.equal(a.auto, status === 'pending');
    assert(!a.draft.includes(row.title));
    assert(!a.draft.includes(row.note));
    if (status === 'blocked') assert.match(a.action, /막힌/);
    assert.equal(before.criteria[0].status, status);
  }
  assert.equal(C.summary({}).complete, false);
});
async function project(t) {
  const base = fixture(t),
    bin = binaries();
  const cwd = await createPilot(base, bin.git);
  const w = new Workspace({ base, bin, cwd, cap: {}, send() {} });
  t.after(() => w.dispose());
  const update = (op, extra = {}) => w.criterion(cmd(w.journal.data, op, extra));
  await update('add', { title: '한 번만 호출' });
  const id = w.journal.data.criteria[0].id;
  const source = await w.criterionSource('once.cjs');
  const target = path.join(cwd, source.name);
  return { w, target, id, source, update };
}
test('fresh file binding detects intervening edits before save and after reopening', async (t) => {
  const { w, target, id, source, update } = await project(t);
  const original = fs.readFileSync(target);
  const verify = () => update('verified', { id, note: '실습', source });
  fs.appendFileSync(target, '\n// 다른 프로세스\n');
  await assert.rejects(verify(), /바뀌었/);
  fs.writeFileSync(target, original);
  await verify();
  const json = fs.readFileSync(w.journal.file, 'utf8');
  assert(!json.includes('function '));
  await update('add', { title: '설계 검토' });
  await update('verified', { id: w.journal.data.criteria[1].id, note: '검토 완료' });
  await w.checkCriteria();
  assert.equal(C.summary(w.snapshot()).verified, 2);
  fs.appendFileSync(target, '\n// changed\n');
  await w.checkCriteria();
  assert.equal(w.journal.data.criteria[0].reason, 'file');
  assert.equal(w.journal.data.events.at(-1).action, 'stale');
  assert.equal(w.journal.data.events.at(-1).recheck, 1);
  assert.equal(w.journal.data.criteria[1].status, 'verified');
  fs.writeFileSync(target, original);
  await w.checkCriteria();
  assert.equal(w.journal.data.criteria[0].status, 'stale');
  await verify();
  fs.unlinkSync(target);
  await w.checkCriteria();
  assert.equal(w.journal.data.criteria[0].reason, 'unavailable');
  w.setGoal('계약 변경');
  assert.equal(w.journal.data.criteria[1].reason, 'goal');
  const restored = new Journal(path.join(w.base, 'history'), w.cwd);
  assert.deepEqual(restored.data, w.journal.data);
});
test('untracked and unsafe sources fail closed, foreground and late scan guards are honored', async (t) => {
  const { w, id, source, update } = await project(t);
  fs.writeFileSync(path.join(w.cwd, 'outside.js'), 'test');
  for (const name of ['outside.js', '../once.cjs', 'a.secret.js', '.git/config'])
    await assert.rejects(w.criterionSource(name));
  const change = cmd(w.journal.data, 'verified', { id, note: 'ok', source });
  await assert.rejects(w.criterion(change, () => false));
  await w.criterion(change);
  fs.appendFileSync(path.join(w.cwd, source.name), '\n// outside');
  const delayed = w.checkCriteria();
  await update('pending', { id, note: '다시 검증' });
  await delayed;
  assert.equal(w.journal.data.criteria[0].status, 'pending');
  w.invalidateCriteria('patch');
  assert.equal(w.journal.data.criteria[0].status, 'pending');
});
test('lost storage cannot leave verified status active in the current workspace', async (t) => {
  const dir = fixture(t);
  const w = new Workspace({ cwd: dir, base: dir, bin: {}, cap: {}, send() {} });
  w.journal.setCriteria([row]);
  w.journal.set = () => {
    throw Error('disk full');
  };
  w.record('PostToolUse', { tool: 'Write' });
  assert.equal(w.journal.data.criteria[0].status, 'stale');
  assert(w.problem);
  w.dispose();
});
test('bulk check keeps per-file fingerprints independent of a missing pin and shares the same Git revision', async (t) => {
  const { w, target, id, source, update } = await project(t);
  await update('verified', { id, note: 'one', source });
  await update('add', { title: '두 번째 확인' });
  const other = await w.criterionSource('once.test.cjs');
  await update('verified', { id: w.journal.data.criteria[1].id, note: 'two', source: other });
  fs.unlinkSync(target);
  await w.checkCriteria();
  assert.deepEqual(
    w.journal.data.criteria.map((x) => x.status),
    ['stale', 'verified']
  );
  assert.equal(w.journal.data.criteria[1].source.revision, other.revision);
});
test('external change invalidates a scheduled call before any model invocation', async (t) => {
  const { w, target, id, source, update } = await project(t);
  await update('verified', { id, note: 'one', source });
  await update('add', { title: '검증 대기' });
  w.pty = { kill() {} };
  w.cap.batch = w.seen = true;
  w.phase = 'ready';
  const c = w.coach;
  let calls = 0;
  c.invoke = async () => {
    calls++;
    throw Error('no model expected');
  };
  c.configure({ scope: 'session', policy: { mode: 'prepare', trigger: 'turn', direction: '' } });
  c.reserve(1, () => true);
  fs.appendFileSync(target, '\n// outside');
  for (const kind of ['UserPromptSubmit', 'Stop']) {
    w.record(kind);
    c.observe({ kind });
  }
  for (let n = 0; n < 300 && c.busy; n++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 0);
  assert.equal(c.busy, false);
  assert.equal(w.journal.data.criteria[0].reason, 'file');
  assert.equal(c.snapshot().remaining, 0);
});
