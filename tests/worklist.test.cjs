'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path'),
  os = require('node:os'),
  fs = require('node:fs');
const { initial, next, Journal } = require('../src/core/journal.cjs');
const { entry, attention, changes, modify, restore, limit } = require('../src/core/worklist.js');
const { locate, inherit, suspend } = require('../src/core/projects.cjs');
const { Workspace } = require('../src/core/workspace.cjs');
const base = () => ({ ...initial(), active: true, phase: 'ready', name: 'demo', seen: true });
const slot = (cwd) => ({ ws: { cwd } });
const add = { op: 'add', title: '  비교  검증 ', reason: '병렬 요청', waiting: false };
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-proj-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('canonical Windows paths reuse the slot even at capacity; parents, children and extra roots refused', () => {
  const slots = Array.from({ length: limit }, (_, i) => slot('D:\\team\\app' + i));
  assert.equal(locate('d:/TEAM/app0/', slots, path.win32), slots[0]);
  for (const p of ['D:\\team', 'D:\\team\\app0\\data', 'D:\\team\\extra'])
    assert.throws(() => locate(p, slots, path.win32));
  assert.equal(locate('D:\\team\\app01', slots.slice(0, 1), path.win32), null);
  assert.equal(locate('C:\\team\\app0', slots.slice(0, 1), path.win32), null);
});
test('project list has an explicit field boundary and permits no user payload except basename', () => {
  const s = {
    ...base(),
    cwd: 'D:\\secret',
    goal: 'secret',
    tasks: [{ title: 'secret' }],
    coach: { result: { draft: 'secret' }, remaining: 2, investigation: true },
    helpers: [{ result: 'secret' }],
    remaining: 1,
    events: [{ kind: 'Note', message: 'secret' }],
    seq: 5,
  };
  const r = entry('id', s, { status: 'failed', patch: 'secret' }, 3);
  assert(!JSON.stringify(r).includes('secret'));
  assert.equal(r.reserved, 4);
  assert.equal(r.delta, 2);
  assert.equal(r.target, 'board');
  assert(!Object.hasOwn(r, 'events'));
});
test('permission prompts outrank local risk and proposed changes, never inferred from terminal text or nested events', () => {
  const s = base(),
    run = { status: 'ready', verdict: 'block' };
  s.events = [
    { seq: 1, kind: 'Note', message: 'PermissionRequest' },
    { seq: 2, kind: 'PostToolUseFailure', nested: true },
  ];
  assert.equal(attention(s).label, '입력 대기');
  assert.equal(attention(s, run).target, 'board');
  s.phase = 'approval';
  assert.equal(attention(s, run).rank, 0);
  assert.equal(attention(s, run).target, 'term');
  s.phase = 'ready';
  s.events.push({ seq: 3, kind: 'PostToolUseFailure' });
  assert.equal(attention(s, run).target, 'monitor');
  s.events.push({ seq: 4, kind: 'UserPromptSubmit' });
  assert.equal(attention(s, run).target, 'board');
  assert.equal(attention(s, { ...run, stale: true }).label, '기준 변경');
});
test('resume deltas stay honest across the ring boundary, nested edits and failures', () => {
  let s = initial();
  for (let i = 0; i < 307; i++) s = next(s, { kind: 'Stop' });
  s = next(s, { kind: 'PostToolUse', tool: 'Edit', nested: true });
  s = next(s, { kind: 'PostToolUse', tool: 'Edit' });
  s = next(s, { kind: 'ReviewDone' });
  s = next(s, { kind: 'PostToolUseFailure', tool: 'Edit' });
  assert(changes(s, 1).partial);
  assert.deepEqual(changes(s, 306), {
    count: 5,
    partial: false,
    edits: 1,
    failures: 1,
    turns: 1,
    reviews: 1,
  });
  assert.equal(changes(s, 312).count, 0);
});
test('task transitions isolate waiting, order, completion, correction and removal from terminal actions', () => {
  let s = { ...base(), ...modify(base(), add, () => 'a', 1) };
  assert.deepEqual(s.tasks[0], {
    title: '비교 검증',
    id: 'a',
    reason: '병렬 요청',
    at: 1,
    seq: 0,
    waiting: false,
  });
  s = { ...s, ...modify(s, { ...add, waiting: true }, () => 'b') };
  s = { ...s, ...modify(s, { ...add, op: 'edit', id: 'a', waiting: true }, null, 2) };
  assert.equal(attention(s).label, '응답 대기');
  s = { ...s, ...modify(s, { op: 'first', id: 'a' }) };
  assert.equal(s.tasks[0].waiting, false);
  assert.equal(attention(s).label, '이어 할 일');
  const completed = modify(s, { op: 'done', id: 'a' });
  assert.equal(completed.message, '업무 완료 · 비교 검증');
  assert.equal(completed.tasks.length, 1);
  assert.equal(s.tasks.length, 2);
  assert.deepEqual(modify(completed, { op: 'remove', id: 'b' }), { tasks: [] });
  assert.throws(() => modify(completed, { op: 'done', id: 'a' }));
});
test('tasks reject command-like operations, malformed text, duplicate ids, forged timestamps, stale ids and over-capacity', () => {
  let s = base();
  for (const title of ['', 'x'.repeat(141), 'a\u202eb', 'a\x1bb'])
    assert.throws(() => modify(s, { ...add, title }, () => 'id'));
  for (let i = 0; i < 24; i++)
    s = {
      ...s,
      ...modify(s, { ...add, seq: 92, id: 'malicious', command: 'run' }, () => String(i)),
    };
  assert.equal(s.tasks[0].seq, 0);
  assert.equal(s.tasks[0].id, '23');
  assert(!('command' in s.tasks[0]));
  assert.throws(() => modify(s, add, () => '25'));
  assert.throws(() => modify(s, { op: 'execute', id: '1' }));
  assert.throws(() => restore([s.tasks[1], s.tasks[1]]));
  assert.throws(() => restore([{ ...s.tasks[1], at: Infinity }]));
});
test('old journals migrate, private tasks survive project close and are erased by purge', (t) => {
  const dir = tmp(t),
    j = new Journal(dir, 'D:/한국어');
  fs.writeFileSync(j.file, JSON.stringify({ goal: '기존', seq: 3, events: [] }));
  const old = new Journal(dir, 'D:/한국어');
  assert.deepEqual(old.data.tasks, []);
  old.set(modify(old.data, add, () => 'id'));
  assert.equal(new Journal(dir, 'D:/한국어').data.tasks[0].seq, 3);
  assert.equal(new Journal(dir, 'D:/other').data.tasks.length, 0);
  old.clear();
  assert.deepEqual(new Journal(dir, 'D:/한국어').data, initial());
});
test('delayed PTY close cannot overwrite a reopened project', (t) => {
  const dir = tmp(t);
  let finish;
  const config = {
    base: dir,
    cwd: dir,
    bin: { claude: 'fake' },
    cap: { hooks: false },
    send: () => {},
    ptyFactory: () => ({
      onData() {},
      onExit(fn) {
        finish = fn;
      },
      kill() {},
    }),
  };
  const one = new Workspace(config);
  one.start({ cols: 80, rows: 20 });
  one.dispose();
  const reopened = new Workspace(config);
  reopened.record('Note', { message: '복귀' });
  finish({ exitCode: 0 });
  assert.equal(new Journal(path.join(dir, 'history'), dir).data.events.at(-1).message, '복귀');
  reopened.dispose();
});
test('global guidance cancels inherited reservations and preserves local overrides, global stop cancels both', (t) => {
  const dir = tmp(t);
  const slots = ['a', 'b', 'c'].map((name) => ({
    ws: new Workspace({ base: dir, cwd: path.join(dir, name), bin: {}, cap: {}, send: () => {} }),
  }));
  const [a, b, c] = slots.map((s) => s.ws);
  a.coach.global = { ...a.coach.global, direction: '근거 확인' };
  b.coach.arm = { remaining: 1 };
  c.coach.arm = { remaining: 3 };
  c.coach.override = { ...c.coach.global, direction: '테스트 우선' };
  c.auto.set(true, 3);
  inherit(slots, a);
  assert.equal(b.coach.current.direction, '근거 확인');
  assert.equal(b.coach.arm, null);
  assert.equal(c.coach.current.direction, '테스트 우선');
  assert.equal(c.coach.arm.remaining, 3);
  suspend(slots);
  assert(!c.auto.armed && !c.coach.arm);
  assert.equal(c.coach.current.direction, '테스트 우선');
  for (const { ws } of slots) ws.dispose();
});
