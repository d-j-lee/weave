'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { Workspace } = require('../src/core/workspace.cjs');
const { Routing } = require('../src/core/routing.cjs');
const { DirectorStore } = require('../src/core/director-store.cjs');
const { suspend } = require('../src/core/projects.cjs');

const goal = '검색 기능 검증';
const direction = '예시 입력을 대조한 뒤 결과를 검토한다.';
const reflection = {
  disposition: 'verify',
  impact: 'high',
  reason: '경계 입력에서 차이가 있어 재검증이 필요합니다.',
};
// Only a reversible fixture for exercising the storage interface in a temporary folder.
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
  decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
};
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-life-'));
  const actor = { kind: 'personal' };
  const routing = new Routing({
    base: dir,
    cwd: dir,
    exe: 'claude.exe',
    probe: async () => actor,
    same: (a, b) => a === b,
  });
  routing.reset({ scope: 'personal', domain: '', profile: '' });
  await routing.refresh();
  const x = {
    now: Date.now(),
    requests: 0,
    launches: 0,
    answer: {
      goal,
      action: 'continue',
      impact: 'low',
      consensus: false,
      done: '자료 확인',
      current: '작업 준비',
      remaining: '결과 측정',
      reason: '검증 진행',
      next: '측정 조건 확인',
    },
  };
  function open() {
    const w = new Workspace({
      base: dir,
      cwd: dir,
      routing,
      cipher,
      clock: () => x.now,
      bin: { claude: 'claude.exe', node: process.execPath },
      cap: { batch: true, hooks: true },
      send(type, data) {
        if (type === 'state') x.last = data.director;
      },
      childFactory() {
        throw Error('unexpected CLI');
      },
      ptyFactory() {
        x.launches++;
        return {
          onExit() {},
          onData() {},
          kill() {},
          write() {
            assert.fail('no terminal input');
          },
        };
      },
    });
    clearInterval(w.pace);
    w.director.advise = async (ws, options) => {
      assert.ok(options.valid() && ws.consume('coach'));
      ws.flight.guard('coach');
      options.onDispatch();
      x.requests++;
      x.signal = options.signal;
      await x.pause;
      return x.answer;
    };
    x.w = w;
  }
  x.reload = (unclean = false) => {
    const file = x.w.director.store.file;
    // Recreate the exact last durable record from before cleanup.
    const before = unclean && fs.readFileSync(file);
    x.w.dispose();
    if (before) fs.writeFileSync(file, before);
    open();
    return x.w.director.snapshot();
  };
  x.cmd = (op, input = {}, ask = () => true) =>
    x.w.director.command(
      { op, revision: x.w.director.revision, seq: x.w.journal.data.seq, ...input },
      ask
    );
  x.sample = () => {
    const point = { used_percentage: 3, resets_at: Math.floor(x.now / 1000) + 7200 };
    x.w.flight.meter.sample({ five_hour: point, seven_day: point }, x.now);
  };
  x.post = (kind) => {
    fs.writeFileSync(
      path.join(x.w.inbox, Date.now() + '-' + randomUUID() + '.json'),
      JSON.stringify({ kind, session: x.w.pending })
    );
    x.w.drain();
  };
  open();
  t.after(() => {
    x.w.dispose();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  await x.cmd('save', { goal, direction, level: 4 });
  return x;
}

function interrupted(x, state, stage, used, limit) {
  assert.deepEqual(state.interruption, { stage, used, limit, at: x.now });
  assert.equal(state.needsReview, true);
  assert.equal(state.decision.auto, false);
  assert.equal(state.decision.action, 'ask');
  assert.equal(state.history[0].choice, '중단 지점 확인');
  assert.equal(state.history[0].actor, 'pilot');
  assert.equal(state.armed || state.busy || state.attached || state.waiting, false);
  assert.deepEqual([state.limit, state.left, state.until], [0, 0, 0]);
  assert.equal(x.w.flight.armed, false);
  assert.equal(x.w.pty, null);
  assert.equal(x.w.entry('one', 0).reserved, 0);
  assert.ok(x.w.entry('one', 0).signals.includes('director'));
  assert.doesNotMatch(JSON.stringify(x.w.entry('one', 0)), /예시 입력|중단 지점|interruption|advising/);
}

test('unfinished waiting grant becomes one durable review without authority, even over repeated restarts', async (t) => {
  const x = await fixture(t);
  const waiting = await x.cmd('arm', { limit: 5 });
  assert.ok(waiting.waiting && !waiting.attached && waiting.limit === 5);
  const state = x.reload(true);
  interrupted(x, state, 'waiting', 0, 5);
  assert.equal(state.history.length, waiting.history.length + 1);
  assert.deepEqual(x.reload().history, state.history);
  assert.deepEqual(x.reload().interruption, state.interruption);
  x.sample();
  for (let i = 0; i < 20; i++) x.w.director.tick();
  assert.equal(x.requests + x.launches, 0);
  const declined = await x.cmd('arm', { limit: 3 }, () => false);
  assert.deepEqual(declined.interruption, state.interruption);
  const accepted = await x.cmd('defer');
  assert.equal(accepted.interruption, null);
  assert.equal(x.reload().needsReview, false);
});

test('interruption during advice keeps the debit, ignores the late reply and cannot resume on a meter update', async (t) => {
  const x = await fixture(t);
  x.sample();
  const pause = Promise.withResolvers();
  x.pause = pause.promise;
  const pending = x.cmd('arm', { limit: 3 });
  assert.equal(x.requests, 1);
  const state = x.reload(true);
  assert.equal(x.signal.aborted, true);
  interrupted(x, state, 'advising', 1, 3);
  assert.equal(x.w.journal.data.policy.charges.length, 1);
  pause.resolve();
  await pending;
  x.sample();
  x.w.director.tick();
  assert.deepEqual(x.w.director.history, state.history);
  assert.equal(x.requests, 1);
  assert.equal(x.launches, 0);
  const fresh = await x.cmd('arm', { limit: 1 });
  assert.equal(fresh.interruption, null);
  assert.ok(!fresh.armed && !fresh.attached);
  assert.equal(x.requests, 2);
  assert.equal(x.launches, 0);
  assert.equal(x.reload().interruption, null);
});

test('unobserved startup and an observed in-flight prompt have distinct restart checkpoints', async (t) => {
  const x = await fixture(t);
  x.sample();
  const state = await x.cmd('arm', { limit: 4 });
  assert.ok(state.attached && !state.waiting && state.left === 2);
  const start = x.reload(true);
  interrupted(x, start, 'starting', 2, 4);
  await x.cmd('reflect', reflection);
  x.sample();
  await x.cmd('connect');
  x.post('SessionStart');
  const attached = await x.cmd('arm', { limit: 4 });
  assert.ok(attached.attached && attached.left === 3, attached.note);
  assert.equal(x.w.director.store.load().inflight.stage, 'attached');
  x.w.director.observe({ kind: 'UserPromptSubmit' });
  const run = x.reload(true);
  interrupted(x, run, 'turn', 1, 4);
  assert.notEqual(run.decision.reason, start.decision.reason);
  assert.match(run.decision.next, /중복 실행/);
});

test('clean stops, project closing, a completed assessment and exhausted approvals never look interrupted', async (t) => {
  const x = await fixture(t);
  await x.cmd('arm', { limit: 2 });
  await x.cmd('stop');
  assert.equal(x.reload().interruption, null);
  await x.cmd('arm', { limit: 2 });
  const closed = x.reload();
  assert.equal(closed.interruption, null);
  assert.match(closed.history[0].reason, /프로젝트 닫힘/);
  for (const op of ['brief', 'arm']) {
    x.sample();
    await x.cmd(op, { limit: 1 });
    assert.equal(x.reload().interruption, null);
  }
  assert.equal(x.requests, 2);
  assert.equal(x.launches, 0);
});

test('a reflection is scoped, durable and local, and never approves a former proposal or changes project facts', async (t) => {
  const x = await fixture(t);
  await x.cmd('arm', { limit: 3 });
  const issue = x.reload(true);
  const before = x.w.journal.data;
  for (const invalid of [
    { revision: issue.revision - 1 },
    { seq: before.seq - 1 },
    { reason: 'password=fictional-value' },
    { reason: ' ' },
    { reason: 'a'.repeat(501) },
    { disposition: 'invented-action' },
    { impact: 'urgent' },
  ])
    await assert.rejects(x.cmd('reflect', { ...reflection, ...invalid }));
  assert.deepEqual(x.w.director.interruption, issue.interruption);
  assert.equal(x.w.director.history.length, issue.history.length);
  const state = await x.cmd('reflect', reflection, () => assert.fail('no model confirmation'));
  assert.equal(x.w.journal.data, before);
  assert.equal(state.interruption, null);
  assert.equal(state.needsReview, false);
  assert.equal(state.history[0].reason, reflection.reason);
  assert.equal(state.history[0].impact, reflection.impact);
  assert.equal(state.history[0].actor, 'user');
  assert.equal(x.requests + x.launches, 0);
  assert.deepEqual(x.reload().history, state.history);
  x.sample();
  x.answer.goal = '검토 대상의 목표 초안';
  const proposal = await x.cmd('brief');
  const after = await x.cmd('reflect', { ...reflection, disposition: 'reviewed' });
  assert.equal(after.decision.proposedGoal, proposal.decision.proposedGoal);
  assert.equal(x.w.journal.data.goal, goal);
  assert.equal(x.requests, 1);
  assert.equal(x.launches, 0);
});

test('stop and global pause revoke unresolved approvals before a late confirmation can start work', async (t) => {
  const x = await fixture(t);
  x.sample();
  for (const stop of [() => x.cmd('stop'), () => suspend([{ ws: x.w }])]) {
    const pause = Promise.withResolvers();
    const pending = x.cmd('arm', { limit: 4 }, () => pause.promise);
    await assert.rejects(x.cmd('brief'));
    await assert.rejects(x.cmd('reflect', reflection));
    await stop();
    pause.resolve(true);
    await assert.rejects(pending);
    assert.equal(x.w.director.active, false);
  }
  assert.equal(x.requests + x.launches, 0);
  assert.equal(x.w.journal.data.policy.charges.length, 0);
});

test('a live batch change invalidates the pre-confirmation snapshot even if the project sequence is unchanged', async (t) => {
  const x = await fixture(t);
  x.sample();
  const pause = Promise.withResolvers();
  const pending = x.cmd('arm', { limit: 4 }, () => pause.promise);
  x.w.batch.engine.current = { id: 'other', status: 'ready', applied: true };
  pause.resolve(true);
  await assert.rejects(pending);
  assert.equal(x.requests + x.launches, 0);
});

test('delayed protected connection rechecks explicit stop at the last account-verification boundary', async (t) => {
  const x = await fixture(t);
  const pause = Promise.withResolvers();
  x.w.verifyClaude = () => pause.promise;
  const pending = x.cmd('connect');
  await x.cmd('stop');
  pause.resolve();
  await assert.rejects(pending);
  assert.equal(x.launches, 0);
});

test('expired in-flight approvals release control even when the CLI reply precedes the timer tick', async (t) => {
  const x = await fixture(t);
  x.sample();
  const pause = Promise.withResolvers();
  x.pause = pause.promise;
  const pending = x.cmd('arm', { limit: 4 });
  await assert.rejects(x.cmd('reflect', reflection));
  x.now += 3600000;
  pause.resolve();
  await pending;
  assert.equal(x.launches, 0);
  assert.equal(x.requests, 1);
  assert.match(x.w.director.note, /위임 시간/);
  const state = x.reload();
  assert.equal(state.interruption, null);
  assert.equal(state.needsReview, true);
  assert.match(state.note, /위임 시간/);
});

test('fresh readings clear waiting without another assessment when the same evidence was already evaluated', async (t) => {
  const x = await fixture(t);
  x.sample();
  await x.cmd('save', { direction, level: 1, goal });
  await x.cmd('arm', { limit: 3 });
  assert.equal(x.requests, 1);
  x.now += 600000;
  x.w.director.tick();
  assert.equal(x.w.director.snapshot().waiting, true);
  x.sample();
  x.w.director.tick();
  assert.equal(x.w.director.snapshot().waiting, false);
  assert.equal(x.requests, 1);
});

test('interrupted checkpoints use a bounded allowlist, malformed markers are never silently overwritten', async (t) => {
  const x = await fixture(t);
  const store = x.w.director.store;
  const original = store.load();
  const point = { stage: 'turn', at: x.now, used: 3, limit: 4 };
  store.save({ ...original, inflight: { ...point, session: 'secret', prompt: 'raw', pin: 'account' } });
  const payload = JSON.parse(cipher.decryptString(fs.readFileSync(store.file)));
  assert.deepEqual(payload.inflight, point);
  assert.deepEqual(store.load().inflight, point);
  for (const bad of [
    null,
    { ...point, limit: 11 },
    { ...point, used: 5 },
    { ...point, at: -1 },
    { ...point, stage: 'command' },
  ])
    assert.throws(() => store.save({ ...original, interruption: bad }));
  assert.throws(() => store.save({ ...original, interruption: point, inflight: point }));
  payload.inflight.limit = 0;
  const corrupt = cipher.encryptString(JSON.stringify(payload));
  fs.writeFileSync(store.file, corrupt);
  const restored = new DirectorStore(x.w, cipher);
  assert.throws(() => restored.load());
  assert.throws(() => restored.save(original));
  assert.deepEqual(fs.readFileSync(store.file), corrupt);
});

test('a failed receipt during a background wake clears the busy projection and preserves the last checkpoint', async (t) => {
  const x = await fixture(t);
  await x.cmd('arm', { limit: 3 });
  x.sample();
  const store = x.w.director.store;
  const save = store.save.bind(store);
  store.save = () => {
    throw Error('disk');
  };
  await x.w.director.cycle(x.w.director.grant);
  assert.equal(x.last.busy || x.last.armed, false);
  assert.equal(x.last.needsReview, true);
  assert.match(x.last.note, /저장할 수 없/);
  assert.equal(x.launches, 0);
  store.save = save;
  // The project charged one attempt before the receipt failed. The restart
  // notice reports only durable grant receipts and never assumes completion.
  assert.equal(x.w.journal.data.policy.charges.length, 1);
  interrupted(x, x.reload(true), 'waiting', 0, 3);
});

test('project credentials from old facts or failed dispatch are not copied into decision records', async (t) => {
  const x = await fixture(t);
  x.sample();
  x.w.director.advise = async () => {
    throw Error('password=fictional-evidence');
  };
  const state = await x.cmd('arm', { limit: 2 });
  assert.equal(state.armed, false);
  assert.doesNotMatch(JSON.stringify(state.history), /fictional-evidence/);
  assert.doesNotMatch(JSON.stringify(x.w.director.store.load()), /fictional-evidence/);
});

test('a structurally readable but invalid prior policy is preserved until explicit erasure', async (t) => {
  const x = await fixture(t);
  const store = x.w.director.store;
  const payload = JSON.parse(cipher.decryptString(fs.readFileSync(store.file)));
  payload.direction += '\u202e';
  const bytes = cipher.encryptString(JSON.stringify(payload));
  fs.writeFileSync(store.file, bytes);
  const state = x.reload();
  assert.equal(state.persistent, false);
  await assert.rejects(x.cmd('save', { direction, goal, level: 4 }));
  assert.deepEqual(fs.readFileSync(store.file), bytes);
});

test('a goal change records the same stale criterion as the live briefing', async (t) => {
  const x = await fixture(t);
  x.w.journal.setCriteria([
    {
      id: 'one',
      title: '결과 정렬',
      note: '검증 완료',
      at: x.now,
      status: 'verified',
      seq: 0,
    },
  ]);
  const next = await x.cmd('save', { goal: '검색 성능 검증', direction, level: 4 });
  assert.equal(x.w.journal.data.criteria[0].status, 'stale');
  assert.match(next.history[0].context, /재확인 기준 결과 정렬/);
  assert.equal(next.history[0].context, next.decision.current + ' · ' + next.decision.remaining);
});
