'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { setImmediate: tick } = require('node:timers/promises');
const { Batch } = require('../src/core/batch.cjs');
const { Meter } = require('../src/core/meter.cjs');

const now = Date.UTC(2026, 0, 1);
const resetsAt = now / 1000 + 3600;
const names = ['a.js', 'b.js'];
const plan = {
  summary: '역할 분리',
  steps: ['구현'],
  criteria: ['일관성'],
  assignments: names.map((name) => ({ task: '동기화', files: [name] })),
  audit: '범위',
  verify: '검증',
};
function pools() {
  const claude = new Meter('claude');
  claude.sample(
    {
      five_hour: { used_percentage: 10, resets_at: resetsAt },
      seven_day: { used_percentage: 10, resets_at: resetsAt + 86400 },
    },
    now
  );
  return { claude, codex: new Meter('codex') };
}
async function until(predicate) {
  for (let i = 0; i < 50; i++) {
    if (predicate()) return;
    await tick();
  }
  assert.fail('Expected coordination event did not arrive');
}
// Use real Batch, Flow, Team, meters and RPC framing. Hold each CLI at an
// explicit barrier so interruption and late replies do not rely on timers.
function project(t, meters) {
  const x = { turns: [], interrupts: [] };
  function childFactory(exe, args) {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = () => {
      child.killed = true;
    };
    if (exe === 'claude.exe') {
      x.claude = child;
      x.finishPlan = () => {
        child.stdout.write(JSON.stringify({ structured_output: plan, total_cost_usd: 0.01 }));
        child.emit('close', 0);
      };
      return child;
    }
    x.server = child;
    const send = (msg) => child.stdout.write(JSON.stringify(msg) + '\n');
    x.notify = (method, params) => send({ method, params });
    child.stdin.on('data', (chunk) => {
      const { id, method, params } = JSON.parse(chunk);
      const reply = (result) =>
        queueMicrotask(() => {
          if (method === 'account/read') x.beforeAccount?.();
          send({ id, result });
          if (method === 'account/read') x.afterAccount?.();
        });
      switch (method) {
        case 'initialize':
          return reply({});
        case 'initialized':
          return;
        case 'config/read':
          x.beforeConfig?.();
          return reply({
            config: {
              model_provider: 'openai',
              mcp_servers: {},
              sandbox_mode: 'read-only',
              approval_policy: 'never',
              web_search: 'disabled',
              project_doc_max_bytes: 0,
              features: Object.fromEntries(
                args.flatMap((k, i) => (k === '--disable' ? [[args[i + 1], false]] : []))
              ),
            },
          });
        case 'account/read':
          return reply({ account: { type: 'chatgpt', planType: 'pro', email: 'team@example.org' } });
        case 'account/rateLimits/read':
          x.onLimits?.();
          return reply({
            ordinaryUsageAllowed: true,
            rateLimits: {
              limitId: 'codex',
              primary: { usedPercent: 10, windowDurationMins: 300, resetsAt },
              secondary: null,
            },
          });
        case 'thread/start': {
          const { cwd } = params;
          return reply({
            thread: {
              id: randomUUID(),
              ephemeral: true,
              cwd,
              status: { type: 'idle' },
              modelProvider: 'openai',
            },
            cwd,
            modelProvider: 'openai',
            approvalPolicy: 'never',
            approvalsReviewer: 'user',
            sandbox: { type: 'readOnly', networkAccess: false },
            instructionSources: [],
          });
        }
        case 'turn/start': {
          const turnId = randomUUID();
          x.turns.push({ threadId: params.threadId, turnId });
          return reply({ turn: { id: turnId } });
        }
        case 'turn/interrupt':
          x.interrupts.push(params);
          return;
        default:
          assert.fail(method);
      }
    });
    return child;
  }
  const batch = (x.batch = new Batch({
    bin: { codex: 'codex.exe', claude: 'claude.exe' },
    provider: 'claude',
    cap: { batch: true },
    meters,
    flight: { clock: () => now, config: { reserve: 15 } },
    coach: {},
    auto: {},
    helpers: new Map(),
    validation: {},
    journal: { data: { policy: { limit: 20, charges: [] } } },
    update() {},
    consume: () => true,
    send: (_, run) => x.onFlow?.(run),
    childFactory,
  }));
  t.after(() => batch.dispose());
  batch.snapshot = async () => ({
    revision: 'fixed',
    files: names.map((name) => ({ name, content: 'const n = 0;\n' })),
  });
  x.start = async () => {
    const old = x.claude;
    await batch.launch({ team: true, checkpoint: true, goal: '동기화', names, cap: 1 }, () => true);
    await until(() => x.claude !== old || !batch.active);
    assert.notEqual(x.claude, old, batch.run.error);
    return batch.run;
  };
  x.pause = async () => {
    const run = await x.start();
    x.finishPlan();
    await until(() => run.awaiting || !batch.active);
    assert.equal(run.awaiting, true, run.error);
    return run;
  };
  return x;
}
test('shared Codex stop retires a peer approval and interrupts both in-flight workers', async (t) => {
  const meters = pools();
  const a = project(t, meters),
    b = project(t, meters);
  const waiting = await a.pause(),
    working = await b.pause();
  b.batch.engine.release(working.id);
  await until(() => b.turns.length === 2);
  assert.equal(waiting.awaiting, true);
  a.notify('account/rateLimits/updated', { ordinaryUsageAllowed: false });
  await tick();
  for (const run of [waiting, working]) {
    assert.equal(run.status, 'failed');
    assert.match(run.error, /Codex.*제한/);
    assert.equal(run.awaiting, false);
  }
  assert.throws(() => a.batch.engine.release(waiting.id));
  assert.deepEqual(b.interrupts, b.turns);
  assert.equal(a.turns.length, 0);
  assert.equal(meters.codex.listeners.size + meters.claude.listeners.size, 0);
});
test('a scheduled retry cannot override a confirmed usage stop for a live worker', async (t) => {
  const meters = pools(),
    x = project(t, meters);
  const run = await x.pause();
  x.batch.engine.release(run.id);
  await until(() => x.turns.length === 2);
  const report = (codexErrorInfo) =>
    x.notify('error', { ...x.turns[0], willRetry: true, error: { codexErrorInfo } });
  report('serverOverloaded');
  assert.equal(x.interrupts.length, 0);
  report('usageLimitExceeded');
  await tick();
  assert.equal(meters.codex.limited, true);
  assert.equal(meters.claude.limited, false);
  assert.equal(run.status, 'failed');
  assert.match(run.error, /Codex.*제한/);
  assert.deepEqual(x.interrupts, x.turns);
});
test('a worker timeout interrupts its sibling once and discards late turn completions', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const meters = pools(),
    x = project(t, meters);
  const run = await x.pause();
  x.batch.engine.release(run.id);
  await until(() => x.turns.length === 2);
  t.mock.timers.tick(180000);
  for (const { threadId, turnId } of x.turns)
    x.notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } });
  await tick();
  assert.equal(run.status, 'failed');
  assert.match(run.error, /시간.*초과/);
  assert.equal(run.patchOK, undefined);
  assert.deepEqual(run.counts, { claude: 1, codex: 2 });
  assert.deepEqual(x.interrupts, x.turns);
  assert.equal(meters.codex.listeners.size + meters.claude.listeners.size, 0);
});
test('stopping at dispatch cannot install a worker timeout after team teardown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const x = project(t, pools());
  const run = await x.pause();
  const team = x.batch.teams.get(run.controller.signal);
  x.onFlow = (r) => {
    if (r.status === 'running' && r.counts.codex === 1) x.batch.engine.stop();
  };
  x.batch.engine.release(run.id);
  await tick();
  assert.equal(run.status, 'cancelled');
  assert.equal(team.active.size, 0);
  assert.equal(x.turns.length, 0);
});
test('loss of a coordinator dependency stops pending Claude immediately and ignores late replies', async (t) => {
  for (const provider of ['codex', 'claude']) {
    const meters = pools(),
      x = project(t, meters);
    const run = await x.start();
    if (provider === 'codex') x.server.emit('close', 1);
    else meters.claude.rateLimit(now);
    assert.equal(x.claude.killed, true);
    x.finishPlan();
    await tick();
    assert.equal(run.status, 'failed');
    assert.match(run.error, provider === 'codex' ? /Codex.*연결/ : /Claude.*제한/);
    assert.equal(x.turns.length, 0);
    assert.equal(meters.codex.listeners.size + meters.claude.listeners.size, 0);
  }
});
test('a disconnect between plan completion and gate installation cannot leave a stale approval', async (t) => {
  const x = project(t, pools());
  const run = await x.start();
  x.onFlow = (r) => {
    if (r.nodes.plan.state === 'done' && !r.awaiting) x.server.emit('close', 1);
  };
  x.finishPlan();
  await tick();
  assert.equal(run.status, 'failed');
  assert.match(run.error, /Codex.*연결/);
  assert.equal(run.awaiting, false);
  assert.equal(x.turns.length, 0);
});
test('cancelling a team and relaunching cannot consume another project or replacement gate', async (t) => {
  const meters = pools(),
    a = project(t, meters),
    b = project(t, meters);
  const old = await a.pause(),
    peer = await b.pause();
  const late = a.notify;
  a.batch.engine.release(old.id);
  await until(() => a.turns.length === 2);
  a.batch.engine.stop();
  const fresh = await a.pause();
  for (const { threadId, turnId } of a.turns) {
    late('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } });
  }
  assert.deepEqual(a.interrupts, a.turns);
  assert.equal(old.status, 'cancelled');
  assert.throws(() => a.batch.engine.release(old.id));
  assert.throws(() => a.batch.engine.release(peer.id));
  assert.equal(fresh.awaiting, true);
  assert.equal(peer.awaiting, true);
  a.batch.dispose();
  assert.equal(peer.awaiting, true);
  b.batch.dispose();
  assert.equal(meters.codex.listeners.size + meters.claude.listeners.size, 0);
});

for (const [method, update] of [
  ['account/updated', { reason: 'login', authMode: 'chatgpt' }],
  ['account/rateLimits/updated', { rateLimits: { planType: 'business' } }],
]) {
  test(
    'shared account uncertainty retires pending approvals and active workers · ' + method,
    async (t) => {
      const meters = pools();
      const a = project(t, meters);
      const b = project(t, meters);
      const waiting = await a.pause();
      const working = await b.pause();
      b.batch.engine.release(working.id);
      await until(() => b.turns.length === 2);
      a.notify(method, update);
      await tick();
      for (const run of [waiting, working]) {
        assert.equal(run.status, 'failed');
        assert.match(run.error, /계정|구독/);
        assert.equal(run.awaiting, false);
      }
      assert.equal(meters.codex.unverified, true);
      assert.equal(meters.claude.limited, false);
      assert.equal(meters.codex.holds.size + meters.claude.holds.size, 0);
      assert.deepEqual(b.interrupts, b.turns);
      assert.equal(a.turns.length, 0);
      // A fresh read cannot restore a prior grant.
      meters.codex.unverified = false;
      meters.codex.notify();
      assert.throws(() => a.batch.engine.release(waiting.id));
    }
  );
}

for (const timing of ['confirm', 'announce', 'beforeConfig']) {
  test('a peer logout retires team consent before the first account read · ' + timing, async (t) => {
    const meters = pools();
    const source = project(t, meters);
    const peer = project(t, meters);
    await source.pause();
    const logout = () => source.notify('account/updated', { reason: 'logout', authMode: null });
    if (timing === 'beforeConfig') peer.beforeConfig = logout;
    if (timing === 'announce') peer.onFlow = logout;
    const pending = peer.batch.launch(
      { team: true, checkpoint: true, goal: '확인', names, cap: 1 },
      () => {
        if (timing === 'confirm') logout();
        return true;
      }
    );
    if (timing === 'confirm') await assert.rejects(pending, /계정/);
    else {
      await pending;
      await until(() => peer.claude || !peer.batch.active);
      assert.equal(peer.batch.run.status, 'failed');
      assert.match(peer.batch.run.error, /계정/);
    }
    assert.equal(peer.claude, undefined);
    assert.equal(meters.claude.spent, 1);
    assert.equal(meters.codex.spent, 0);
    assert.equal(meters.codex.listeners.size + meters.claude.listeners.size, 0);
  });
}

test('a logout on the initializing transport retires an existing peer approval', async (t) => {
  const meters = pools();
  const source = project(t, meters);
  const peer = project(t, meters);
  const waiting = await peer.pause();
  source.beforeConfig = () => source.notify('account/updated', { reason: 'logout', authMode: null });
  await source.batch.launch(
    { team: true, checkpoint: true, goal: '확인', names, cap: 1 },
    () => true
  );
  await until(() => source.claude || !source.batch.active);
  assert.equal(source.claude, undefined);
  assert.equal(waiting.awaiting, false);
  assert.equal(meters.claude.spent, 1);
  assert.equal(meters.codex.spent, 0);
});
for (const timing of ['beforeAccount', 'afterAccount', 'onLimits']) {
  test('login change before the first plan retires approval · ' + timing, async (t) => {
    const meters = pools();
    const x = project(t, meters);
    x[timing] = () => x.notify('account/updated', { reason: 'login', authMode: 'chatgpt' });
    await x.batch.launch(
      { team: true, checkpoint: true, goal: '범위 확인', names, cap: 1 },
      () => true
    );
    await until(() => !x.batch.active);
    assert.equal(x.batch.run.status, 'failed');
    assert.match(x.batch.run.error, /계정/);
    assert.equal(x.claude, undefined);
    assert.equal(x.turns.length, 0);
    assert.equal(meters.codex.unverified, true);
    assert.equal(meters.claude.spent, 0);
  });
}

for (const planType of ['pro', 'plus']) {
  test('routing discovery before the first account reply must match the plan · ' + planType, async (t) => {
    const x = project(t, pools());
    x.beforeAccount = () =>
      x.notify('account/updated', { reason: 'workspaceRoutingReady', authMode: 'chatgpt', planType });
    if (planType === 'pro') {
      await x.pause();
    } else {
      await x.batch.launch({ team: true, checkpoint: true, goal: '확인', names, cap: 1 }, () => true);
      await until(() => x.claude || !x.batch.active);
      assert.equal(x.batch.run.status, 'failed');
      assert.equal(x.claude, undefined);
    }
  });
}

test('a synchronous cancellation while publishing a new hold frees both reservations', async (t) => {
  const meters = pools();
  const x = project(t, meters);
  const run = await x.pause();
  const cancel = () => {
    if (meters.claude.holds.size) x.batch.engine.stop();
  };
  meters.claude.listeners.add(cancel);
  x.batch.engine.release(run.id);
  await tick();
  meters.claude.listeners.delete(cancel);
  assert.equal(run.status, 'cancelled');
  assert.equal(x.turns.length, 0);
  assert.equal(meters.claude.holds.size + meters.codex.holds.size, 0);
  assert.equal(meters.claude.spent, 1);
  assert.equal(meters.codex.spent, 0);
  assert.equal(meters.claude.listeners.size + meters.codex.listeners.size, 0);
});
