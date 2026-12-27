'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { EventEmitter, once } = require('node:events'),
  { PassThrough } = require('node:stream');
const { randomUUID } = require('node:crypto');
const { Workspace } = require('../src/core/workspace.cjs');
const { Meter } = require('../src/core/meter.cjs');
const { Routing } = require('../src/core/routing.cjs');
const A = require('../src/core/adapt.js');
const defaults = require('../src/core/runway.js').costs.normal;
const { accountInfo, usage } = require('../src/core/codex-usage.cjs');
const { CodexRPC } = require('../src/core/codex-rpc.cjs');
const { verifyThread, decision, clean } = require('../src/core/codex.cjs');
const cipher = {
  isEncryptionAvailable: () => true,
  // Reversible test fixture, never a substitute for the OS keyring.
  encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
  decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
};
const plan = {
  direction: '회귀 테스트 보완',
  fallback: '실패 원인만 확인',
  reserve: 15,
  max: 3,
  wake: true,
};
const wait = () => new Promise((r) => setImmediate(r));
async function until(fn) {
  for (let i = 0; i < 50; i++) {
    if (fn()) return;
    await wait();
  }
  assert.fail('Missing expected event');
}
const acct = () => ({
  requiresOpenaiAuth: true,
  account: {
    type: 'chatgpt',
    planType: 'plus',
    email: 'never-share@example.com',
    workspaceName: 'private-team',
  },
  userId: 'private-id',
});
const period = (time, usedPercent = 10, windowDurationMins = 300, remain = 30) => ({
  usedPercent,
  windowDurationMins,
  resetsAt: Math.floor(time / 1000) + remain * 60,
});
const sample = (time, p = 10) => ({
  ordinaryUsageAllowed: true,
  accountId: 'private-id',
  rateLimits: {
    limitId: 'codex',
    primary: period(time, p),
    secondary: period(time, 21, 10080, 600),
  },
});
const thread = (cwd, id = randomUUID()) => ({
  thread: { id, cwd, status: { type: 'idle' }, modelProvider: 'openai' },
  modelProvider: 'openai',
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user',
  cwd,
  model: 'fixture',
  sandbox: { type: 'workspaceWrite', networkAccess: false, writableRoots: [] },
});
function setup(t, { codexMeter } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave codex '));
  const ctx = {
    now: Date.now(),
    calls: [],
    children: [],
    logs: '',
    account: acct(),
    thread: thread(base),
    allow: false,
  };
  ctx.limits = sample(ctx.now);
  const launch = (exe, args, opts) => {
    assert.equal(exe, 'codex.exe');
    assert.equal(opts.shell, false);
    assert.deepEqual(args.slice(0, 3), ['app-server', '--listen', 'stdio://']);
    assert(!opts.env.OPENAI_API_KEY && !opts.env.CODEX_API_KEY);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill() {
        this.dead = true;
      },
    });
    ctx.children.push(child);
    ctx.child = child;
    child.emitJSON = (obj) => child.stdout.write(JSON.stringify(obj) + '\n');
    child.stdin.on('data', (chunk) => {
      const msg = JSON.parse(chunk);
      ctx.calls.push(msg);
      const { id, method } = msg;
      if (!id || !method) return;
      setImmediate(() => {
        if (child.dead) return;
        const result = {
          initialize: { userAgent: 'fixture' },
          'account/read': ctx.account,
          'account/rateLimits/read': ctx.limits,
          'thread/start': ctx.thread,
          'thread/resume': ctx.thread,
          'turn/interrupt': {},
        }[method];
        if (method === 'turn/start') {
          const turn = { id: randomUUID(), status: 'inProgress' };
          ctx.turn = turn.id;
          if (ctx.stall) return;
          child.emitJSON({
            method: 'turn/started',
            params: { threadId: ctx.thread.thread.id, turn },
          });
          child.emitJSON({ id, result: { turn } });
          return;
        }
        child.emitJSON(
          result ? { id, result } : { id, error: { message: 'never-share-private-errors' } }
        );
      });
    });
    return child;
  };
  const opts = {
    cwd: base,
    base,
    bin: { codex: 'codex.exe' },
    cap: { hooks: false },
    codexMeter,
    routing: codexMeter && new Routing({ cwd: base, base, cipher }),
    cipher,
    clock: () => ctx.now,
    childFactory: launch,
    codexConfirm: () => ctx.allow,
    send: (kind, s) => {
      if (kind === 'data') ctx.logs += s;
    },
  };
  const w = (ctx.w = new Workspace(opts));
  t.after(() => {
    w.dispose();
    fs.rmSync(base, { recursive: true, force: true });
  });
  w.setGoal('작업 목표');
  ctx.old = randomUUID();
  w.journal.set({ session: ctx.old });
  w.selectProvider('codex');
  ctx.reopen = () => new Workspace(opts);
  ctx.start = () => w.start({ resume: false });
  ctx.push = (method, p = {}, id) =>
    ctx.child.emitJSON({
      method,
      id,
      params: { threadId: w.journal.data.session, turnId: ctx.turn, ...p },
    });
  ctx.done = async (status = 'completed', error = null) => {
    ctx.push('turn/completed', { turn: { id: ctx.turn, status, error } });
    for (let i = 0; i < 8; i++) await wait();
  };
  ctx.prompts = () =>
    ctx.calls.filter((m) => m.method === 'turn/start').map((m) => m.params.input[0].text);
  ctx.arm = () => w.flight.arm(plan, () => true);
  return ctx;
}
test('account mode and plan are allowlisted, no personal fields leave the host', () => {
  for (const plan of ['free', 'go', 'plus', 'pro', 'prolite', 'promax']) {
    const raw = acct();
    raw.account.planType = plan;
    assert.deepEqual(accountInfo(raw), { state: 'connected', plan });
    raw.userId = null;
    assert.deepEqual(accountInfo(raw), { state: 'connected', plan });
  }
  assert.equal(accountInfo({ account: { type: 'apiKey' } }).state, 'unsupported');
  assert.equal(accountInfo({ account: null }).state, 'login');
  for (const plan of [
    'team',
    'self_serve_business_prolite',
    'business',
    'enterprise',
    'edu',
    'unknown',
    'newplan',
    null,
  ]) {
    const raw = acct();
    raw.account.planType = plan;
    assert.deepEqual(accountInfo(raw), { state: 'unsupported' });
  }
  for (const field of [{ type: undefined }, { planType: undefined }, { workspaceName: 3 }])
    assert.deepEqual(accountInfo({ ...acct(), account: { ...acct().account, ...field } }), {
      state: 'unsupported',
    });
  for (const requiresOpenaiAuth of [false, null, 'true'])
    assert.deepEqual(accountInfo({ ...acct(), requiresOpenaiAuth }), { state: 'unsupported' });
});
test('dynamic windows, unrelated buckets, depleted credits and absent affirmations', () => {
  const n = Date.now(),
    data = sample(n),
    m = new Meter('codex');
  data.rateLimitsByLimitId = { other: { primary: period(n, 1) } };
  assert(!usage(data, n).verified);
  data.rateLimitsByLimitId.codex = {
    limitId: 'codex',
    primary: period(n, 45, 90),
    secondary: period(n, 27, 1440),
  };
  const u = usage(data, n);
  assert(u.verified);
  m.sample(u.rates, n);
  assert.deepEqual(
    m.view(15, n).rows.map((x) => x.label),
    ['90분', '1일']
  );
  data.ordinaryUsageAllowed = null;
  assert(!usage(data, n).verified);
  data.ordinaryUsageAllowed = false;
  assert(usage(data, n).limited);
  data.ordinaryUsageAllowed = true;
  const b = data.rateLimitsByLimitId.codex;
  b.spendControlReached = true;
  assert(usage(data, n).limited);
  delete b.spendControlReached;
  b.individualLimit = { remainingPercent: 0 };
  assert(usage(data, n).limited);
  delete b.individualLimit;
  b.primary.usedPercent = -1;
  assert(!usage(data, n).verified);
  b.primary = period(n, 11, 60, 90);
  assert(!usage(data, n).verified);
  b.primary = period(n, 11, 60, 0);
  assert(!usage(data, n).verified);
});
test('thread policy, cwd, provider, ID and writable roots fail closed', () => {
  const d = os.tmpdir(),
    r = thread(d);
  assert.equal(verifyThread(r, d), r.thread.id);
  for (const x of [
    { modelProvider: 'custom' },
    { approvalPolicy: 'never' },
    { approvalsReviewer: 'auto_review' },
    { cwd: path.join(d, 'other') },
    { sandbox: { type: 'dangerFullAccess' } },
    { sandbox: { ...r.sandbox, networkAccess: true } },
    { sandbox: { ...r.sandbox, writableRoots: [path.join(d, 'other')] } },
  ])
    assert.throws(() => verifyThread({ ...r, ...x }, d));
  assert.throws(() => verifyThread(r, d, randomUUID()));
});
test('local app-server handshake using real child stdio, no login, secret or model', async () => {
  const rpc = new CodexRPC(
    process.execPath,
    () => {},
    () => {},
    (bin, args, o) =>
      require('node:child_process').spawn(
        bin,
        [
          '-e',
          "require('readline').createInterface({input:process.stdin}).on('line',s=>{const m=JSON.parse(s);if(m.id)console.log(JSON.stringify({id:m.id,result:m.method==='initialize'?{}:{account:null}}))})",
        ],
        o
      )
  );
  try {
    await rpc.init();
    assert.equal((await rpc.request('account/read', {})).account, null);
  } finally {
    const done = once(rpc.child, 'close');
    rpc.close();
    await done;
  }
});
test('selected provider persists, restores old Claude ID and learning, never shares usage or checkpoint', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  assert(!w.snapshot().alternate);
  assert.throws(() => w.selectProvider('claude'));
  w.experience.command({ op: 'mode', mode: 'off', revision: w.journal.data.learning.revision });
  const id = w.journal.data.session;
  x.arm();
  w.kill();
  assert.ok(fs.existsSync(w.journal.file + '.codex.flight'));
  const restored = x.reopen();
  assert.equal(restored.provider, 'codex');
  assert.equal(restored.journal.data.session, id);
  assert(!restored.flight.armed);
  restored.dispose();
  w.selectProvider('claude');
  assert.equal(w.journal.data.session, x.old);
  assert.notEqual(w.journal.data.learning.mode, 'off');
  assert.equal(w.flight.point, undefined);
  assert.deepEqual(w.flight.meter.windows, {});
  w.selectProvider('codex');
  assert.equal(w.journal.data.learning.mode, 'off');
  assert.equal(w.flight.point.session, id);
  await w.start({ resume: true });
  assert.equal(x.calls.find((m) => m.method === 'thread/resume').params.threadId, id);
  w.kill();
  w.forgetProfiles();
  assert(!fs.existsSync(w.journal.file + '.codex.flight'));
  assert(!w.journal.data.alternate.session);
  assert.equal(w.provider, 'claude');
});
test('account-only probe never starts a thread, sends a prompt or stores identity', async (t) => {
  const x = setup(t),
    w = x.w;
  await w.refreshAccount();
  assert(!w.active && w.account.allowed);
  assert.equal(x.calls.at(-1).method, 'account/rateLimits/read');
  assert(
    !/private-id|never-share|private-team/.test(
      JSON.stringify(w.snapshot()) + fs.readFileSync(w.journal.file)
    )
  );
});
for (const [label, account] of [
  ['API key', { type: 'apiKey' }],
  ['signed out', null],
  ['external provider', { type: 'gcp' }],
])
  test(label + ' cannot create a thread or prompt', async (t) => {
    const x = setup(t);
    x.account.account = account;
    await assert.rejects(x.start(), /ChatGPT/);
    assert(!x.w.active);
    assert(!x.calls.some((m) => m.method?.startsWith('thread/')));
  });
test('unavailable quota and account switches block prompts, including stale credentials', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  x.limits = null;
  await assert.rejects(w.pty.submit('secret'), /한도/);
  assert.equal(w.flight.view().level, 'unknown');
  assert.throws(x.arm);
  x.limits = sample(x.now);
  x.account.userId = 'other';
  await assert.rejects(w.pty.submit('secret'), /계정/);
  assert.equal(x.prompts().length, 0);
});
test('no estimated automatic recovery from incomplete data or a hard limit', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  x.limits.ordinaryUsageAllowed = null;
  await w.refreshAccount();
  assert.throws(x.arm);
  await assert.rejects(w.pty.submit('a'), /사용 가능/);
  x.limits.ordinaryUsageAllowed = false;
  await assert.rejects(w.pty.submit('b'), /한도/);
  assert.equal(x.prompts().length, 0);
  assert.equal(w.flight.view().level, 'limited');
});
test('stream, deduplication, tool learning, next-step context and stop signal', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  x.arm();
  await w.pty.submit('비공개 입력');
  assert.match(x.prompts()[0], /회귀 테스트 보완/);
  const first = x.turn;
  x.push('item/agentMessage/delta', { itemId: 'one', delta: '\x1b]52;c;secret\x07비공개 응답' });
  x.push('item/completed', { item: { id: 'one', type: 'agentMessage', text: '비공개 응답' } });
  for (let i = 0; i < 2; i++)
    x.push('item/completed', {
      item: {
        id: 'command',
        type: 'commandExecution',
        status: 'completed',
        exitCode: 0,
        aggregatedOutput: '검증 완료',
      },
    });
  x.now += 10000;
  x.limits.rateLimits.primary.usedPercent = 15;
  await x.done();
  assert.equal(x.prompts().length, 2);
  assert.match(x.prompts()[1], /회귀 테스트 보완/);
  assert.equal(w.journal.data.learning.rows.cost.length, 1);
  x.push('turn/completed', { turnId: first, turn: { id: first, status: 'completed' } });
  x.push('item/completed', { item: { id: 'last', type: 'agentMessage', text: 'WEAVE_DONE' } });
  await x.done();
  assert.equal(x.prompts().length, 2);
  assert(!w.flight.armed);
  assert.equal(w.journal.data.events.filter((e) => e.kind === 'PostToolUse').length, 1);
  assert.equal(x.logs.match(/비공개 응답/g).length, 1);
  assert(!x.logs.includes('\x1b'));
  assert(
    !/비공개|private-id|private-team|never-share|회귀 테스트 보완/.test(
      fs.readFileSync(w.journal.file, 'utf8')
    )
  );
});
test('an approval cancels automatic work, exact command only, unknown requests rejected', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  x.arm();
  await w.pty.submit('run');
  const item = { type: 'commandExecution', id: 'c', command: 'npm test', cwd: w.cwd };
  x.push('item/started', { item });
  const method = 'item/commandExecution/requestApproval';
  const p = { itemId: 'c', cwd: w.cwd, command: 'npm test' };
  x.push(method, p, 900);
  assert(!w.flight.armed);
  assert.equal(x.calls.at(-1).result.decision, 'decline');
  x.allow = true;
  x.push(method, { ...p, command: 'changed' }, 901);
  assert.equal(x.calls.at(-1).result.decision, 'decline');
  x.push(method, p, 902);
  assert.deepEqual(x.calls.at(-1).result, { decision: 'accept' });
  x.push('item/permissions/requestApproval', {}, 903);
  assert(x.calls.at(-1).error);
  assert(!decision(method, { ...p, networkApprovalContext: {} }, item));
  assert(!clean('hello\u202e\x1b[2J').includes('\x1b'));
});
test('interrupt sends a scoped protocol request and never injects terminal bytes', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  await w.pty.submit('한글');
  w.input('no shell');
  w.input('\x1b');
  w.input('\x1b');
  await x.done('interrupted');
  assert.equal(x.calls.filter((m) => m.method === 'turn/interrupt').length, 1);
  assert(!JSON.stringify(x.calls).includes('no shell'));
  assert.equal(w.phase, 'ready');
});
test('hard limit and explicit backend denial override credits and cancel the chain', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  x.arm();
  await w.pty.submit('check');
  x.push('account/rateLimits/updated', {
    rateLimits: { limitId: 'other', primary: period(x.now, 100) },
  });
  assert(!w.flight.meter.limited);
  await x.done('failed', { codexErrorInfo: 'usageLimitExceeded' });
  assert(w.flight.meter.limited);
  assert(!w.flight.armed);
  assert.equal(x.prompts().length, 1);
  assert(!x.calls.some((m) => m.method?.includes('resetCredit')));
});
async function parked(t, limit) {
  const x = setup(t),
    w = x.w;
  // Callers advance the simulated clock past wake time and explicitly tick
  // after arranging their account or quota event. Keep that order on slow I/O.
  clearInterval(w.pace);
  await x.start();
  if (limit !== undefined) w.setLimits({ limit, strict: false });
  x.arm();
  await w.pty.submit('do');
  x.limits.rateLimits.primary.usedPercent = 92;
  await x.done();
  assert.equal(w.flight.status, 'cooldown');
  x.now += 8100;
  w.flight.tick();
  assert.equal(w.flight.status, 'parked');
  assert(!w.pty);
  x.now = w.flight.wakeAt + 100;
  x.limits = sample(x.now, 1);
  return x;
}
for (const changed of [false, true])
  test(
    'pre-limit parking and same-thread wake ' +
      (changed ? 'refuse a changed account' : 'require a fresh affirmative read'),
    async (t) => {
      const x = await parked(t),
        w = x.w;
      if (changed) x.limits.accountId = 'new';
      w.flight.tick();
      assert.equal(w.journal.data.policy.charges.length, 0);
      await until(() =>
        changed ? !w.flight.armed : x.prompts().length === 2 && !!w.pty.turn.id && !w.pty.sending
      );
      if (changed) {
        assert.equal(x.prompts().length, 1);
        assert.equal(w.journal.data.policy.charges.length, 0);
        assert.equal(w.flight.meter.spent, 0);
        return;
      }
      assert.match(x.prompts()[1], /재개 확인/);
      assert.equal(w.journal.data.session, x.thread.thread.id);
      await x.done();
      assert.equal(x.prompts().length, 3);
      assert.equal(w.journal.data.policy.charges.length, 2);
    }
  );
test('the last project call permits exactly one verified resume prompt', async (t) => {
  const x = await parked(t, 1),
    w = x.w;
  w.flight.tick();
  assert.equal(w.journal.data.policy.charges.length, 0);
  await until(() => x.prompts().length === 2 && !w.pty.sending);
  assert.match(x.prompts()[1], /재개 확인/);
  assert.equal(w.journal.data.policy.charges.length, 1);
  assert.equal(w.flight.meter.spent, 1);
  await x.done();
  assert.equal(x.prompts().length, 2);
  assert(!w.flight.armed);
});
test('lost local prompt evidence cannot trigger a resume or consume the project allowance', async (t) => {
  const x = await parked(t),
    w = x.w;
  const add = w.journal.add.bind(w.journal);
  w.journal.add = (event, ...rest) => {
    if (event.kind === 'UserPromptSubmit') throw Error('fixture');
    return add(event, ...rest);
  };
  w.flight.tick();
  await until(() => !w.flight.armed);
  assert.equal(x.prompts().length, 1);
  assert.equal(w.journal.data.policy.charges.length, 0);
  assert.equal(w.flight.meter.spent, 0);
});
test('a failed project debit never reserves usage or submits a resume prompt', async (t) => {
  const x = await parked(t),
    w = x.w;
  const set = w.journal.set.bind(w.journal);
  w.journal.set = (patch) => {
    if (patch.policy?.charges?.length) throw Error('fixture');
    return set(patch);
  };
  w.flight.tick();
  await until(() => !w.flight.armed);
  assert.equal(x.prompts().length, 1);
  assert.equal(w.journal.data.policy.charges.length, 0);
  assert.equal(w.flight.meter.spent, 0);
});
for (const sent of [false, true])
  test(
    'resume deadline survives a delayed scheduler tick ' + (sent ? 'after' : 'before') + ' dispatch',
    async (t) => {
      const x = await parked(t),
        w = x.w;
      w.flight.tick();
      if (sent) await until(() => x.prompts().length === 2 && !w.pty.sending);
      x.now += 120001;
      if (sent) await x.done();
      await until(() => !w.flight.armed);
      assert.equal(x.prompts().length, sent ? 2 : 1);
      assert.equal(w.journal.data.policy.charges.length, sent ? 1 : 0);
      assert.equal(w.flight.meter.spent, sent ? 1 : 0);
    }
  );
test('invalid responses and disconnect during request never revive a closed session', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  const call = w.pty.submit('no');
  w.kill();
  await assert.rejects(call);
  assert(!w.pty);
  await x.start();
  x.child.stdout.write('broken\n');
  assert(!w.pty);
  assert.match(w.problem, /응답/);
});
test('accept one explicitly declared primary period, never drop an existing secondary period', async (t) => {
  const x = setup(t),
    w = x.w;
  x.limits.rateLimits.secondary = null;
  await x.start();
  assert.equal(w.flight.view().rows.length, 1);
  assert(x.arm());
  w.flight.cancel('reset');
  x.limits = sample(x.now);
  await w.refreshAccount();
  assert.equal(w.flight.view().rows.length, 2);
  x.limits.rateLimits.secondary = null;
  await w.refreshAccount();
  assert.throws(x.arm);
});
test('concurrent Codex projects share reservations, Claude never spends them', async (t) => {
  const x = setup(t),
    y = setup(t);
  y.w.meters.codex = x.w.meters.codex;
  y.w.bindProvider();
  y.now = x.now;
  await x.start();
  await y.start();
  x.arm();
  await x.w.pty.submit('first');
  await x.done();
  assert.equal(y.w.flight.view().rows[0].pending, 8);
  assert.equal(x.w.meters.claude.spent, 0);
  assert.equal(y.w.meters.claude.spent, 0);
});
test('partial progress and fallback are bounded by the same project allowance', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  x.arm();
  await w.pty.submit('check');
  x.push('item/completed', {
    item: { id: 'error', type: 'commandExecution', status: 'failed', exitCode: 1 },
  });
  await x.done();
  assert.match(x.prompts()[1], /실패 원인만 확인/);
  await x.done();
  assert(!w.flight.armed);
  assert.equal(x.prompts().length, 2);
  assert.equal(w.journal.data.policy.charges.length, 1);
});
for (const low of [false, true])
  test(
    'resume refuses ' + (low ? 'insufficient capacity' : 'missing permission') + ' without a debit',
    async (t) => {
      const x = await parked(t),
        w = x.w;
      if (low) x.limits.rateLimits.primary.usedPercent = 94;
      else x.limits.ordinaryUsageAllowed = null;
      w.flight.tick();
      await until(() => !w.flight.armed);
      assert.equal(x.prompts().length, 1);
      assert.equal(w.journal.data.policy.charges.length, 0);
      assert.equal(w.flight.meter.spent, 0);
      assert(!w.pty);
    }
  );
test('sparse usage never refreshes the clock or supersedes a hard hold', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  const measured = x.now;
  x.now += 600001;
  x.push('account/rateLimits/updated', x.limits);
  assert.equal(w.flight.view().level, 'unknown');
  x.limits.rateLimits.primary.usedPercent = 15;
  x.push('account/rateLimits/updated', x.limits);
  assert.equal(w.flight.view().level, 'unknown');
  assert.equal(w.flight.meter.windows.five_hour.at, measured);
  assert.equal(w.flight.meter.windows.five_hour.used, 15);
  await w.refreshAccount();
  x.arm();
  x.push('account/rateLimits/updated', { ordinaryUsageAllowed: false });
  assert(!w.flight.armed);
  assert.equal(w.flight.view().level, 'limited');
  x.now += 600001;
  x.push('account/rateLimits/updated', x.limits);
  assert.equal(w.flight.view().level, 'limited');
  await w.refreshAccount();
  assert.equal(w.flight.view().level, 'normal');
});
test('sparse increases retain pending usage until a full read and never credit later reservations', async (t) => {
  const x = setup(t),
    w = x.w,
    m = w.flight.meter;
  await x.start();
  const update = (primary) =>
    x.push('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary } });
  update(period(x.now, 99, 300, 31));
  update(period(x.now, 99, 600));
  update(period(x.now, 5));
  assert.equal(m.windows.five_hour.used, 10);
  update(period(x.now, 12));
  m.take('normal', 15, x.now);
  update(period(x.now, 16));
  update(period(x.now, 16));
  assert.equal(m.windows.five_hour.used, 16);
  assert.equal(w.flight.view().rows[0].left, 76);
  assert.deepEqual(m.pending, [8, 2]);
  x.limits.rateLimits.primary.usedPercent = 16;
  x.limits.ordinaryUsageAllowed = null;
  await w.refreshAccount();
  assert.deepEqual(m.pending, [8, 2]);
  x.limits.ordinaryUsageAllowed = true;
  await w.refreshAccount();
  assert.deepEqual(m.pending, [4, 2]);
  await w.refreshAccount();
  assert.deepEqual(m.pending, [4, 2]);
});
test('sparse limit signal cancels immediately, cross-account notification closes transport', async (t) => {
  const x = setup(t),
    w = x.w;
  await x.start();
  x.arm();
  await w.pty.submit('test');
  x.push('account/rateLimits/updated', {
    rateLimits: { limitId: 'codex', spendControlReached: true },
  });
  assert(!w.flight.armed);
  assert(w.flight.meter.limited);
  x.push('account/updated', { authMode: 'apikey' });
  assert(!w.pty);
  assert.equal(w.account.state, 'changed');
});

// A routed desktop workspace can lose its direct-Codex authorization while an
// account request or a human decision is outstanding. Exercise the RPC boundary.
async function route(x, scope = 'personal') {
  const { w } = x;
  w.routing = await (w.routing || new Routing({ cwd: w.cwd, base: w.base, cipher })).load();
  changeScope(x, scope);
}
async function personalProject(t, codexMeter = new Meter('codex')) {
  const x = setup(t, { codexMeter });
  await route(x);
  await x.start();
  let learning = x.w.journal.data.learning;
  for (let i = 0; i < 6; i++) learning = A.record(learning, 'cost', 'sample' + i, 19, 3, x.now);
  x.w.journal.set({ learning });
  assert.deepEqual(x.w.flight.forecast(), [19, 3]);
  return x;
}
function held(x) {
  assert.deepEqual(x.w.flight.forecast(), defaults);
  const state = x.w.snapshot();
  assert(state.learningReason);
  assert.equal(A.profile(state.learning).samples, 0);
}
test('each project must recheck the pinned login after a shared Codex account change', async (t) => {
  const meter = new Meter('codex');
  const first = await personalProject(t, meter);
  const peer = await personalProject(t, meter);
  const separate = await personalProject(t);
  first.now = peer.now;
  first.limits.ordinaryUsageAllowed = null;
  await first.w.refreshAccount();
  assert(meter.unverified);
  assert.deepEqual(peer.w.flight.forecast(), [19, 3]);
  first.limits = null;
  await assert.rejects(first.w.refreshAccount(), /한도/);
  first.push('account/rateLimits/updated', { rateLimits: { planType: 'plus' } });
  assert.deepEqual(peer.w.flight.forecast(), [19, 3]);
  first.account.userId = 'other';
  await assert.rejects(first.w.refreshAccount(), /계정/);
  held(first);
  held(peer);
  assert.deepEqual(separate.w.flight.forecast(), [19, 3]);
  first.account = acct();
  first.limits = sample(first.now);
  await first.w.refreshAccount();
  assert(!meter.unverified);
  assert.deepEqual(first.w.flight.forecast(), [19, 3]);
  held(peer);
  await peer.w.refreshAccount();
  assert.deepEqual(peer.w.flight.forecast(), [19, 3]);
  first.account = { account: null };
  await assert.rejects(first.w.refreshAccount(), /로그인/);
  held(peer);
});
for (const method of ['account/read', 'account/rateLimits/read']) {
  test('an old ' + method + ' cannot restore a peer forecast after an account signal', async (t) => {
    const meter = new Meter('codex');
    const first = await personalProject(t, meter);
    const peer = await personalProject(t, meter);
    peer.calls.length = 0;
    const stale = peer.w.refreshAccount();
    await until(() => peer.calls.some((m) => m.method === method));
    first.push('account/rateLimits/updated', { ...first.limits, accountId: 'other' });
    await assert.rejects(stale);
    assert(meter.unverified);
    held(peer);
    await peer.w.refreshAccount();
    assert.deepEqual(peer.w.flight.forecast(), [19, 3]);
    held(first);
  });
}
test('a team login change also withholds direct Codex forecasts until a local check', async (t) => {
  const { Team } = require('../src/core/team.cjs');
  const meter = new Meter('codex');
  const peer = await personalProject(t, meter);
  const { w } = setup(t);
  w.selectProvider('claude');
  w.meters.codex = meter;
  const team = new Team(w, new AbortController().signal);
  t.after(() => team.close());
  team.checked = true;
  team.notify({ method: 'account/updated', params: { reason: 'login', authMode: 'chatgpt' } });
  assert(team.closed);
  held(peer);
  await peer.w.refreshAccount();
  assert.deepEqual(peer.w.flight.forecast(), [19, 3]);
});
function changeScope({ w }, scope) {
  w.routing.reset({ ...w.routing.settings, scope });
  if (!w.active) w.bindProvider();
}
function permission(x, id) {
  const item = { type: 'commandExecution', id: 'command', command: 'npm test', cwd: x.w.cwd };
  x.push('item/started', { item });
  x.push(
    'item/commandExecution/requestApproval',
    { itemId: item.id, cwd: item.cwd, command: item.command },
    id
  );
}
test('a completed stop retires the old link and permits a fresh choice of the idle project', async (t) => {
  const { tower } = require('./touch-tower.cjs');
  const { createTouchDeck } = require('../src/core/touch-deck.cjs');
  const { w } = await personalProject(t);
  const slot = { ws: w, id: randomUUID(), epoch: 0 };
  const deck = createTouchDeck({
    projects: () => [slot], busy: () => false, changed: () => {},
    navigate: () => assert.fail('no navigation'),
  });
  t.after(() => deck.stop());
  const [{ id }] = deck.status().candidates;
  const link = (id, code) =>
    deck.handle({ op: 'connect', code, projects: [{ id, label: '확인' }] }, async () => true);
  await link(id, (await tower(t)).code);
  w.closing = true;
  deck.observe();
  assert.equal(deck.summary().state, 'off');
  assert.deepEqual(deck.status().candidates, []);
  w.kill();
  assert(!w.pty && w.closing && w.phase === 'idle');
  const [next] = deck.status().candidates;
  assert(next && next.id !== id && !next.local);
  const { code } = await tower(t);
  await assert.rejects(link(id, code));
  assert.equal((await link(next.id, code)).state, 'linked');
});
test('the touch deck only navigates to a still current Codex request and never answers it', async (t) => {
  const { tower, command } = require('./touch-tower.cjs');
  const { createTouchDeck } = require('../src/core/touch-deck.cjs');
  for (const mode of ['current', 'expired', 'replaced', 'reviewing', 'later than permission']) {
    const x = await personalProject(t);
    const { w } = x;
    await w.pty.submit('private instruction');
    w.isForeground = () => false;
    w.codexConfirm = () => assert.fail('This link cannot review a permission');
    permission(x, 991);
    if (mode === 'later than permission') w.pty.permission.at = Date.now() - 117900;
    const deadline = w.pty.pendingPermissionUntil;
    const ticket = w.pty.pendingPermissionId;
    assert(ticket && w.pty.attentionDeadline() === deadline);
    const slot = { ws: w, id: randomUUID(), epoch: 0 };
    const jumps = [];
    const deck = createTouchDeck({
      projects: () => [slot], busy: () => false, changed: () => {},
      navigate: (...args) => jumps.push(args),
    });
    t.after(() => deck.stop());
    const { code, seen } = await tower(t, (op, body) => {
      if (op !== 'sync' || body.ack) return;
      if (mode === 'expired') x.now += 120000;
      if (mode === 'reviewing') w.pty.permission.reviewing = true;
      if (mode === 'replaced') {
        x.push('serverRequest/resolved', { requestId: 991 });
        permission(x, 992);
        assert.equal(w.pty.pendingPermissionUntil, deadline);
        assert.notEqual(w.pty.pendingPermissionId, ticket);
      }
      return { command: command(body.projects[0]) };
    });
    const [{ id }] = deck.status().candidates;
    await deck.handle({ op: 'connect', code, projects: [{ id, label: '선택한 작업' }] }, async () => true);
    const [, first, update] = seen;
    const p = first.body.projects[0];
    assert.deepEqual([p.provider, p.phase, p.signal, p.until], ['codex', 'approval', 'approval', deadline]);
    assert.equal(update.body.ack.result, mode === 'current' ? 'requested' : mode === 'reviewing' ? 'busy' : 'stale');
    assert.equal(jumps.length, Number(mode === 'current'));
    if (jumps.length) assert.deepEqual(jumps[0].slice(1, 3), ['term', 'approval']);
    if (mode === 'expired') {
      const next = update.body.projects[0];
      assert.notEqual(next.phase, 'approval');
      assert.notEqual(next.signal, 'approval');
      assert.equal(next.until, null);
    }
    for (const word of [ticket, w.cwd, w.journal.data.session, 'npm test', 'private', 'instruction'])
      assert(!JSON.stringify(first.body).includes(word));
    assert(!x.calls.some((m) => m.id === 991 || m.id === 992));
    assert.equal(w.phase, 'approval');
    w.meters.codex.unverified = true;
    deck.observe();
    assert.equal(deck.summary().state, 'off');
  }
});
test('a shared identity change holds live input, approval and follow-up until each local check', async (t) => {
  const meter = new Meter('codex');
  const source = await personalProject(t, meter);
  const waiting = await personalProject(t, meter);
  const working = await personalProject(t, meter);
  const separate = await personalProject(t);
  source.now = waiting.now = working.now;
  const original = working.w.journal.data.session;
  const peer = working.w.pty;
  separate.arm();
  await waiting.w.pty.submit('권한 대기');
  waiting.w.isForeground = () => false;
  permission(waiting, 909);
  const ticket = waiting.w.snapshot().pendingPermissionId;
  assert(ticket);
  working.arm();
  await peer.submit('시작');
  working.push('item/agentMessage/delta', { itemId: 'one', delta: '기존 출력' });
  source.push('account/rateLimits/updated', { ...source.limits, accountId: 'different' });
  assert.equal(source.w.pty, null);
  assert.equal(working.w.pty, peer);
  assert.equal(working.w.flight.armed, false);
  assert.equal(working.w.journal.data.session, original);
  assert.equal(working.w.snapshot().session, null);
  assert.equal(working.w.snapshot().flight.point, null);
  assert(working.w.snapshot().inputBlocked && waiting.w.snapshot().inputBlocked);
  assert(!waiting.w.snapshot().pendingPermission);
  waiting.w.isForeground = () => true;
  assert.equal(waiting.w.pty.reviewPending(ticket), false);
  assert.equal(waiting.calls.find((m) => m.id === 909).result.decision, 'decline');
  assert(separate.w.flight.armed && !separate.w.inputBlocked);
  // A new, valid shared observation must not release either old session.
  await source.w.refreshAccount();
  assert(!meter.unverified);
  const held = waiting.w.entry('peer', 0);
  assert.equal(held.signals[0], 'account');
  assert.equal(held.pulse.phase, 'held');
  assert(!held.permissionUntil && !held.signals.includes('approval'));
  assert(waiting.w.snapshot().flight.view.rows.every((row) => row.status === 'unknown'));
  const windows = structuredClone(meter.windows);
  waiting.push('account/rateLimits/updated', sample(waiting.now, 91));
  waiting.push('account/rateLimits/updated', { ordinaryUsageAllowed: false });
  waiting.push('error', { willRetry: true, error: { codexErrorInfo: 'usageLimitExceeded' } });
  assert.deepEqual(meter.windows, windows);
  assert(!meter.limited);
  const before = working.calls.length;
  working.push('item/agentMessage/delta', { itemId: 'one', delta: ' · 계속 읽기' });
  await working.done();
  assert.match(working.logs, /기존 출력 · 계속 읽기/);
  await assert.rejects(peer.submit('보류'), /계정|구독 확인/);
  assert.throws(working.arm);
  assert.equal(working.calls.length, before);
  assert.equal(meter.spent, 0);
  assert.equal(working.w.journal.data.policy.charges.length, 0);
  waiting.w.codexConfirm = () => assert.fail('revoked permission');
  permission(waiting, 910);
  assert.equal(waiting.calls.find((m) => m.id === 910).result.decision, 'decline');
  waiting.w.input('\x1b');
  assert(waiting.calls.some((m) => m.method === 'turn/interrupt'));
  await working.w.refreshAccount();
  assert.equal(working.w.snapshot().session, original);
  assert(!working.w.inputBlocked && !working.w.flight.armed);
  assert(waiting.w.inputBlocked);
  await peer.submit('다시 보냄');
  await working.done();
  assert.equal(working.prompts().length, 2);
  assert.equal(working.prompts()[1], '다시 보냄');
  assert.equal(meter.spent, 0);
  working.w.dispose();
  const reopened = working.reopen();
  t.after(() => reopened.dispose());
  await route({ w: reopened });
  assert.equal(reopened.snapshot().session, null);
  await reopened.refreshAccount();
  assert.equal(reopened.snapshot().session, original);
  assert(!reopened.flight.armed && !reopened.snapshot().pendingPermission);
});
test('quota lookup failure leaves peer authorization intact, logout revokes it during confirmation', async (t) => {
  const meter = new Meter('codex');
  const source = await personalProject(t, meter);
  const peer = await personalProject(t, meter);
  source.now = peer.now;
  await peer.w.pty.submit('권한');
  peer.w.isForeground = () => false;
  permission(peer, 935);
  const ticket = peer.w.snapshot().pendingPermissionId;
  source.limits = null;
  await assert.rejects(source.w.refreshAccount(), /한도/);
  source.limits = {};
  await assert.rejects(source.w.refreshAccount(), /한도/);
  assert(!peer.w.inputBlocked);
  assert.equal(peer.w.snapshot().pendingPermissionId, ticket);
  source.account = { account: null };
  const logout = source.w.refreshAccount();
  peer.w.isForeground = () => true;
  peer.w.codexConfirm = () => true;
  assert(peer.w.pty.reviewPending(ticket));
  await assert.rejects(logout, /로그인/);
  await wait();
  assert(peer.w.inputBlocked);
  assert.deepEqual(peer.calls.filter((m) => m.id === 935).map((m) => m.result.decision), ['decline']);
  assert(!peer.w.snapshot().pendingPermission);
});
test('an observed logout retires even a parked grant that has no live transport', async (t) => {
  const x = await parked(t);
  const meter = x.w.meters.codex;
  const source = setup(t, { codexMeter: meter });
  source.account = { account: null };
  await assert.rejects(source.w.refreshAccount(), /로그인/);
  assert(!x.w.flight.armed);
  source.account = acct();
  source.now = x.now;
  source.limits = sample(x.now, 1);
  await source.w.refreshAccount();
  x.w.flight.tick();
  assert.equal(x.children.length, 1);
  assert.equal(x.prompts().length, 1);
  assert.equal(meter.spent, 0);
});
test('Codex assistant consent does not survive a missed logout and same-owner recheck', async (t) => {
  const { assistantHost } = require('../src/core/assistant-host.cjs');
  const meter = new Meter('codex');
  const source = await personalProject(t, meter);
  const peer = await personalProject(t, meter);
  source.now = peer.now;
  let paired;
  const host = assistantHost({
    server: ({ dispatch }) => {
      paired = dispatch;
      return { start() {}, pair: () => ({}), devices: () => [], close() {} };
    },
  });
  t.after(() => host.release(peer.w));
  const call = (op) => host.handle(peer.w, { op }, () => true, () => true);
  await call('pair');
  assert(paired('view', {}, 'assist'));
  source.push('account/updated', { reason: 'logout', authMode: null });
  await source.w.refreshAccount();
  await peer.w.refreshAccount();
  assert.throws(() => paired('view', {}, 'assist'), { status: 403 });
  assert.equal((await call('view')).enabled, false);
});
test('Codex logout clears its inactive account without suspending the Claude terminal', async (t) => {
  const meter = new Meter('codex');
  const source = await personalProject(t, meter);
  const { w } = await personalProject(t, meter);
  w.kill();
  w.selectProvider('claude');
  w.routing.same = (a, b) => a === b;
  w.routing.actor = { kind: 'personal' };
  w.coreAuthority = w.routing.pinClaude();
  w.closing = false;
  const typed = [];
  w.pty = { write: (s) => typed.push(s), kill() {} };
  const cancel = t.mock.method(w.flight, 'cancel');
  source.push('account/updated', { reason: 'logout', authMode: null });
  await source.w.refreshAccount();
  assert.equal(w.snapshot().account.state, 'changed');
  assert.equal(cancel.mock.callCount(), 0);
  assert(!w.inputBlocked);
  w.input('한글');
  assert.deepEqual(typed, ['한글']);
  w.pty = null;
  w.selectProvider('codex');
  assert.equal(w.snapshot().session, null);
  assert.equal(w.snapshot().account.state, 'changed');
});
for (const method of ['account/read', 'account/rateLimits/read']) {
  test('losing focus cannot hide a login change during permission recheck · ' + method, async (t) => {
    const meter = new Meter('codex');
    const source = await personalProject(t, meter);
    const peer = await personalProject(t, meter);
    source.now = peer.now;
    peer.arm();
    await source.w.pty.submit('권한');
    source.w.isForeground = () => false;
    permission(source, 937);
    const ticket = source.w.snapshot().pendingPermissionId;
    source.w.isForeground = () => true;
    source.allow = true;
    if (method === 'account/read') source.account = { account: null };
    else source.limits.accountId = 'different';
    source.calls.length = 0;
    assert(source.w.pty.reviewPending(ticket));
    await until(() => source.calls.some((m) => m.method === method));
    source.w.isForeground = () => false;
    await until(() => source.calls.some((m) => m.id === 937));
    assert.equal(source.calls.find((m) => m.id === 937).result.decision, 'decline');
    assert(source.w.inputBlocked && peer.w.inputBlocked && !peer.w.flight.armed);
  });
}
for (const change of ['logout', 'other', 'initial']) {
  test('account notice before the first direct read · ' + change, async (t) => {
    const meter = new Meter('codex');
    const peer = await personalProject(t, meter);
    const source = setup(t, { codexMeter: meter });
    await route(source);
    peer.arm();
    const opening = source.start();
    await until(() => source.calls.some((m) => m.method === 'initialize'));
    if (change === 'initial') {
      source.push('account/updated', { authMode: 'chatgpt', planType: 'plus' });
      await opening;
      assert(peer.w.flight.armed && !peer.w.inputBlocked);
      return;
    }
    if (change === 'logout') source.push('account/updated', { reason: 'logout', authMode: null });
    else source.push('account/rateLimits/updated', { accountId: 'other' });
    await assert.rejects(opening);
    assert(peer.w.inputBlocked && !peer.w.flight.armed);
    assert(!source.calls.some((m) => m.method?.startsWith('thread/')));
  });
}
for (const [at, planType] of [
  ['account/read', 'team'],
  ['account/rateLimits/read', 'pro'],
  ['account/rateLimits/read', 'plus'],
]) {
  test('the first quota notification constrains the login · ' + at + ' · ' + planType, async (t) => {
    const x = setup(t);
    await route(x);
    const pending = x.start();
    x.child.stdin.on('data', (chunk) => {
      const { method, id } = JSON.parse(chunk);
      if (method !== at) return;
      // In the second case the notice follows a successful reply in the
      // very same packet, before its Promise continuation runs.
      const result = x.limits;
      const notice = {
        method: 'account/rateLimits/updated',
        params: { ...result, rateLimits: { ...result.rateLimits, planType } },
      };
      const packet = at === 'account/read' ? [notice] : [{ id, result }, notice];
      x.child.stdout.write(packet.map((m) => JSON.stringify(m) + '\n').join(''));
    });
    if (planType === 'plus') await pending;
    else await assert.rejects(pending, /계정/);
    assert.equal(x.calls.some((m) => m.method === 'thread/start'), planType === 'plus');
  });
}
test('unsupported personal identity cannot be sent to thread/start or overridden by consent', async (t) => {
  for (const change of [
    (x) => (x.account.account.planType = 'team'),
    (x) => (x.account.account.planType = 'enterprise'),
    (x) => (x.account.account.planType = 'unknown'),
    (x) => (x.account.userId = '  '),
    (x) => (x.account.userId = {}),
    (x) => {
      x.account.userId = null;
      x.account.account.email = null;
    },
    (x) => {
      x.account.userId = null;
      x.account.account.email = 'not-an-email';
    },
    (x) => (x.limits.accountId = {}),
    (x) => (x.limits.rateLimits.planType = 'business'),
  ]) {
    const x = setup(t);
    await route(x);
    x.w.codexConfirm = () => assert.fail('no cost override for invalid identity');
    change(x);
    await assert.rejects(x.start(), /계정/);
    assert.equal(x.w.meters.codex.owner, undefined);
    assert(!x.calls.some((m) => m.method?.startsWith('thread/')));
    assert(!JSON.stringify(x.calls).includes(x.w.cwd));
  }
});
test('a personal project can open only the original pinned user and workspace', async (t) => {
  const a = setup(t),
    b = setup(t);
  b.w.meters.codex = a.w.meters.codex;
  b.w.bindProvider();
  await route(a);
  await route(b);
  await a.start();
  const owner = a.w.meters.codex.owner;
  b.limits.accountId = 'different';
  await assert.rejects(b.start(), /계정/);
  assert.equal(b.w.meters.codex.owner, owner);
  assert(!b.calls.some((m) => m.method?.startsWith('thread/')));
  assert(!JSON.stringify(b.w.snapshot()).includes(owner));
});
test('account-only query remains local to the provider with direct mode blocked', async (t) => {
  for (const scope of ['work', 'unset']) {
    const x = setup(t);
    await route(x, scope);
    await x.w.refreshAccount();
    assert.equal(x.w.account.state, 'connected');
    assert.throws(x.start, /개인 프로젝트/);
    x.w.journal.set({ session: x.thread.thread.id });
    assert.throws(() => x.w.start({ resume: true }), /개인 프로젝트/);
    assert.equal(x.children.length, 1);
    assert(!JSON.stringify(x.calls).includes(x.w.cwd));
  }
});
test('switch to protected project during handshake or submit stops at the account read', async (t) => {
  const x = setup(t);
  await route(x);
  const pending = x.start();
  changeScope(x, 'work');
  await assert.rejects(pending, /개인 프로젝트/);
  assert(!x.calls.some((m) => m.method?.startsWith('thread/')));
  changeScope(x, 'personal');
  await x.start();
  const request = x.w.pty.submit('private');
  changeScope(x, 'work');
  await assert.rejects(request, /개인 프로젝트/);
  assert.equal(x.prompts().length, 0);
  assert(!x.logs.includes('private'));
});
function denyProject(x) {
  x.w.routing.assertDirectProject = () => {
    throw Error('프로젝트 확인 필요');
  };
}
test('direct project verification covers opening, resuming and accepting a thread', async (t) => {
  for (const stage of ['launch', 'start', 'resume', 'reply']) {
    const x = setup(t);
    await route(x);
    if (stage === 'launch') {
      denyProject(x);
      await assert.rejects(async () => x.start(), /프로젝트 확인/);
      assert.equal(x.children.length, 0);
      continue;
    }
    if (stage === 'resume') {
      await x.start();
      x.w.kill();
      x.calls.length = 0;
    }
    const before = x.w.journal.data.session;
    const pending = x.w.start({ resume: stage === 'resume' });
    if (stage === 'reply') await until(() => x.calls.some((m) => m.method === 'thread/start'));
    denyProject(x);
    await assert.rejects(pending, /프로젝트 확인/);
    const threads = x.calls.filter((m) => m.method?.startsWith('thread/'));
    assert.equal(threads.length, stage === 'reply' ? 1 : 0);
    assert.equal(x.w.journal.data.session, before);
    assert(!x.w.pty);
  }
});
test('manual and automatic turns require a valid project after the usage read', async (t) => {
  for (const automatic of [false, true]) {
    const x = setup(t);
    await route(x);
    await x.start();
    if (automatic) {
      x.arm();
      await x.w.pty.submit('first');
    }
    x.calls.length = 0;
    const pending = automatic ? x.done() : x.w.pty.submit('second');
    denyProject(x);
    if (automatic) await pending;
    else await assert.rejects(pending, /프로젝트 확인/);
    assert.deepEqual(
      x.calls.map((m) => m.method),
      ['account/read', 'account/rateLimits/read']
    );
    assert.equal(x.w.journal.data.policy.charges.length, 0);
    assert.equal(x.w.flight.meter.spent, 0);
    assert(!x.w.flight.armed);
    assert(!x.logs.includes('second'));
  }
});
test('stream and timer updates use no folder checks, a late expiry keeps the debit', async (t) => {
  const x = setup(t);
  await route(x);
  await x.start();
  x.arm();
  await x.w.pty.submit('first');
  const { routing, flight } = x.w;
  const verify = routing.assertDirectProject.bind(routing);
  const boundary = t.mock.method(routing, 'assertDirectProject', () => {
    verify();
    if (flight.meter.spent) x.now = flight.grant.until;
  });
  x.push('item/agentMessage/delta', { itemId: 'one', delta: '진행 중' });
  flight.tick();
  x.w.snapshot();
  assert.equal(boundary.mock.callCount(), 0);
  await x.done();
  assert.equal(x.w.journal.data.policy.charges.length, 1);
  assert.equal(flight.meter.spent, 1);
  assert.equal(x.prompts().length, 1);
  assert(!flight.armed);
});
test('project verification brackets a one-use approval and counts against its deadline', async (t) => {
  for (const stage of ['review', 'reply', 'expired']) {
    const x = setup(t);
    await route(x);
    await x.start();
    await x.w.pty.submit('run');
    x.w.isForeground = () => false;
    permission(x, 956);
    const ticket = x.w.snapshot().pendingPermissionId;
    x.w.isForeground = () => true;
    x.w.codexConfirm = () => {
      assert.notEqual(stage, 'review');
      return true;
    };
    if (stage === 'review') denyProject(x);
    assert.equal(x.w.pty.reviewPending(ticket), stage !== 'review');
    if (stage === 'reply') denyProject(x);
    if (stage === 'expired')
      x.w.routing.assertDirectProject = () => {
        x.now += 120000;
      };
    await until(() => !x.w.snapshot().pendingPermission);
    assert.deepEqual(
      x.calls.filter((m) => m.id === 956).map((m) => m.result.decision),
      ['decline']
    );
  }
});
test('permission to spend cannot override a changed account, project or hard hold', async (t) => {
  for (const change of ['owner', 'route', 'limit', 'none']) {
    const x = setup(t);
    await route(x);
    await x.start();
    x.limits.ordinaryUsageAllowed = null;
    x.w.codexConfirm = () => {
      if (change === 'owner') x.account.userId = 'other';
      if (change === 'route') changeScope(x, 'work');
      if (change === 'limit') x.limits.ordinaryUsageAllowed = false;
      return true;
    };
    const sending = x.w.pty.submit('dispatch');
    if (change === 'none') await sending;
    else await assert.rejects(sending, /계정|개인 프로젝트|한도/);
    assert.deepEqual(x.prompts(), change === 'none' ? ['dispatch'] : []);
  }
});
test('recheck account and project after native permission, with one-use and expiry preserved', async (t) => {
  for (const change of ['owner', 'route', 'expired', 'withdrawn', 'none']) {
    const x = setup(t);
    await route(x);
    await x.start();
    await x.w.pty.submit('run');
    x.w.isForeground = () => false;
    permission(x, 907);
    const ticket = x.w.snapshot().pendingPermissionId;
    x.w.isForeground = () => true;
    x.w.codexConfirm = () => {
      if (change === 'owner') x.account.userId = 'other';
      return true;
    };
    assert(x.w.pty.reviewPending(ticket));
    assert(!x.w.pty.reviewPending(ticket));
    if (change === 'route') changeScope(x, 'work');
    if (change === 'expired') x.now += 120000;
    if (change === 'withdrawn') x.push('serverRequest/resolved', { requestId: 907 });
    await until(() => !x.w.snapshot().pendingPermission);
    await wait();
    const decisions = x.calls.filter((m) => m.id === 907).map((m) => m.result.decision);
    assert.deepEqual(
      decisions,
      change === 'withdrawn' ? [] : [change === 'none' ? 'accept' : 'decline']
    );
  }
});
test('same-owner routing notification cannot silently change to a business plan', async (t) => {
  const x = setup(t);
  await route(x);
  await x.start();
  const note = { reason: 'workspaceRoutingReady', authMode: 'chatgpt' };
  x.push('account/updated', { ...note, planType: 'plus' });
  assert(x.w.pty);
  x.push('account/updated', { ...note, planType: 'business' });
  assert.equal(x.w.pty, null);
  assert.equal(x.w.account.state, 'changed');
});
test('routing discovery during the initial account read must agree with its result', async (t) => {
  for (const planType of ['plus', 'business']) {
    const x = setup(t);
    await route(x);
    const open = x.start();
    await until(() => x.calls.some((c) => c.method === 'account/read'));
    x.push('account/updated', { reason: 'workspaceRoutingReady', authMode: 'chatgpt', planType });
    if (planType === 'plus') {
      await open;
      x.push('account/rateLimits/updated', { rateLimits: { limitId: 'codex', planType: 'business' } });
      assert.equal(x.w.pty, null);
      assert.equal(x.w.account.state, 'changed');
    } else {
      await assert.rejects(open, /계정/);
      assert(!x.calls.some((m) => m.method?.startsWith('thread/')));
    }
  }
});
test('a protected project does not wake or debit an old direct Codex reservation', async (t) => {
  const x = await parked(t);
  await route(x, 'work');
  x.w.flight.tick();
  assert.equal(x.children.length, 1);
  assert.equal(x.prompts().length, 1);
  assert.equal(x.w.journal.data.policy.charges.length, 0);
  assert(!x.w.flight.armed);
});
test('automatic follow-up stops before debit after the project becomes protected', async (t) => {
  const x = setup(t);
  await route(x);
  await x.start();
  x.arm();
  await x.w.pty.submit('first');
  changeScope(x, 'work');
  await x.done();
  assert.equal(x.prompts().length, 1);
  assert.equal(x.w.journal.data.policy.charges.length, 0);
  assert(!x.w.flight.armed);
});

test('a fresh Codex process verifies the original personal owner before sending a resume id', async (t) => {
  for (const change of [
    'none',
    'plan',
    'user',
    'workspace',
    'account',
    'corrupt',
    'missing',
    'thread',
  ]) {
    const x = setup(t);
    await route(x);
    await x.start();
    const file = x.w.journal.file + '.codex.session.enc';
    const id = x.w.journal.data.session;
    x.w.kill();
    const bytes = fs.readFileSync(file);
    const proof = cipher.decryptString(bytes);
    assert.doesNotMatch(proof, /private-id|private-team|never-share/);
    assert(!proof.includes(id));
    assert(!bytes.equals(Buffer.from(proof)));
    x.w.dispose();

    if (change === 'user') x.account.userId = 'another-user';
    if (change === 'workspace') x.account.account.workspaceName = 'other';
    if (change === 'account') x.limits.accountId = 'other';
    if (change === 'plan') x.account.account.planType = 'pro';
    if (change === 'corrupt') fs.writeFileSync(file, 'damaged');
    if (change === 'missing') fs.unlinkSync(file);

    const reopened = x.reopen();
    t.after(() => reopened.dispose());
    await route({ w: reopened });
    if (change === 'thread') reopened.journal.set({ session: randomUUID() });
    x.calls.length = 0;
    const resume = reopened.start({ resume: true });
    if (change === 'none' || change === 'plan') {
      await resume;
      assert.equal(x.calls.find((q) => q.method === 'thread/resume').params.threadId, id);
      assert.equal(reopened.phase, 'ready');
      assert.equal(reopened.flight.armed, false);
    } else {
      await assert.rejects(resume, /이전 Codex 대화/);
      assert(!x.calls.some((q) => q.method?.startsWith('thread/')));
      assert(!JSON.stringify(x.calls).includes(reopened.cwd));
      assert.equal(reopened.pty, null);
      if (change !== 'missing' && change !== 'corrupt') assert.deepEqual(fs.readFileSync(file), bytes);
    }
    assert.equal(x.prompts().length, 0);
    assert.equal(reopened.journal.data.policy.charges.length, 0);
    assert.doesNotMatch(JSON.stringify(reopened.snapshot()), /private-id|private-team|never-share/);
  }
});

test('no keyring keeps resume available in memory only, and project erasure removes sidecars', async (t) => {
  const x = setup(t);
  await route(x);
  x.w.seal = null;
  await x.start();
  const file = x.w.journal.file + '.codex.session.enc';
  assert(!fs.existsSync(file));
  x.w.kill();
  await x.w.start({ resume: true });
  x.w.kill();
  x.w.seal = cipher;
  await x.start();
  x.w.kill();
  assert(fs.existsSync(file));
  const tmp = file + '.0123456789abcdef.tmp';
  fs.copyFileSync(file, tmp);
  fs.writeFileSync(file + '.txt', 'keep');
  x.w.forgetProfiles();
  assert(!fs.existsSync(file) && !fs.existsSync(tmp));
  assert.equal(fs.readFileSync(file + '.txt', 'utf8'), 'keep');
});

test('a Codex response cannot settle another project debit made after its quota read began', async (t) => {
  const x = setup(t);
  await x.start();
  const meter = x.w.flight.meter;
  const issued = x.now;
  x.limits.rateLimits.primary.usedPercent = 15;
  x.child.stdin.on('data', (line) => {
    if (JSON.parse(line).method !== 'account/rateLimits/read') return;
    x.now += 1100;
    meter.take('normal', 15, x.now);
  });
  await x.w.refreshAccount();
  assert.equal(meter.windows.five_hour.at, issued);
  assert.deepEqual(meter.pending, [8, 2]);
});

test('account-id change on a same-plan usage notification revokes the session immediately', async (t) => {
  const x = setup(t);
  await route(x);
  await x.start();
  x.arm();
  x.push('account/rateLimits/updated', { ...x.limits, accountId: 'changed-private-account' });
  assert.equal(x.w.account.state, 'changed');
  assert(!x.w.pty && !x.w.flight.armed);
  assert.equal(x.w.flight.meter.unverified, true);
  assert(!JSON.stringify(x.w.snapshot()).includes('changed-private-account'));
});

test('approvals reject changed bodies, additional permissions, reused ids and missing quota proof', async (t) => {
  for (const change of ['body', 'additional', 'replay', 'missing', 'decisions']) {
    const x = setup(t);
    await route(x);
    await x.start();
    await x.w.pty.submit('one');
    x.w.isForeground = () => false;
    const method = 'item/commandExecution/requestApproval';
    const p = { itemId: 'command', cwd: x.w.cwd, command: 'npm test' };
    permission(x, 904);
    const ticket = x.w.snapshot().pendingPermissionId;
    assert(ticket);
    if (change === 'body') x.push(method, { ...p, command: 'other' }, 904);
    if (change === 'additional')
      x.push(method, { ...p, additionalPermissions: { network: true } }, 904);
    if (change === 'decisions') x.push(method, { ...p, availableDecisions: ['decline'] }, 904);
    if (change === 'missing') x.limits.ordinaryUsageAllowed = undefined;
    if (change === 'replay') {
      x.push('serverRequest/resolved', { requestId: 904 });
      x.push(method, p, 904);
    }
    x.w.isForeground = () => true;
    x.w.codexConfirm = () => true;
    assert.equal(x.w.pty.reviewPending(ticket), change === 'missing');
    await until(() => !x.w.snapshot().pendingPermission);
    assert.deepEqual(
      x.calls.filter((q) => q.id === 904).map((q) => q.result.decision),
      ['decline']
    );
    assert.equal(x.w.phase, 'busy');
  }
});

test('a retrying usage error immediately blocks approvals and the entire shared quota', async (t) => {
  const x = setup(t);
  await x.start();
  await x.w.pty.submit('one');
  x.w.isForeground = () => false;
  permission(x, 913);
  x.push('error', { willRetry: true, error: { codexErrorInfo: 'organizationSpendLimitExceeded' } });
  assert(!x.w.snapshot().pendingPermission);
  assert.equal(x.w.flight.view().level, 'limited');
  assert.equal(x.calls.find((q) => q.id === 913).result.decision, 'decline');
  permission(x, 914);
  assert.equal(x.calls.find((q) => q.id === 914).result.decision, 'decline');
  assert.equal(x.prompts().length, 1);
});

test('no approval or additional debit on a turn that completes before its conflicting acknowledgement', async (t) => {
  const x = setup(t);
  await x.start();
  x.arm();
  x.stall = true;
  const sent = x.w.pty.submit('one');
  await until(() => !!x.turn);
  const request = x.calls.find((q) => q.method === 'turn/start');
  x.push('turn/started', { turn: { id: x.turn } });
  x.w.codexConfirm = () => assert.fail('unbound turn');
  permission(x, 911);
  x.push('turn/completed', { turn: { id: x.turn, status: 'completed' } });
  x.child.emitJSON({ id: request.id, result: { turn: { id: randomUUID() } } });
  await assert.rejects(sent, /검증/);
  assert.equal(x.calls.find((q) => q.id === 911).result.decision, 'decline');
  assert.equal(x.prompts().length, 1);
  assert.equal(x.w.journal.data.policy.charges.length, 0);
  assert(!x.w.pty);
});

test('an acknowledged interrupt without turn completion cannot leave a busy session forever', async (t) => {
  const x = setup(t);
  await x.start();
  await x.w.pty.submit('one');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  x.w.pty.interrupt();
  await wait();
  assert(x.w.pty);
  t.mock.timers.tick(20000);
  assert.equal(x.w.pty, null);
  assert.match(x.w.problem, /중단 결과/);
  assert.equal(x.prompts().length, 1);
});

test('a subscription check reveals the original thread after restart, then a failed identity pair hides it', async (t) => {
  const x = setup(t);
  await route(x);
  await x.start();
  const id = x.w.journal.data.session;
  x.w.kill();
  x.w.dispose();
  const reopened = x.reopen();
  t.after(() => reopened.dispose());
  await route({ w: reopened });
  assert.equal(reopened.snapshot().session, null);
  assert.match(reopened.snapshot().resumeBlocked, /구독 확인/);
  x.calls.length = 0;
  await reopened.refreshAccount();
  assert.equal(reopened.snapshot().session, id);
  assert.equal(reopened.snapshot().resumeBlocked, '');
  x.account.userId = 'another-user';
  x.limits = null;
  await assert.rejects(reopened.refreshAccount(), /한도/);
  assert.equal(reopened.snapshot().session, null);
  assert(reopened.snapshot().resumeBlocked);
  assert(!x.calls.some((q) => q.method?.startsWith('thread/')));
});

test('a conflicting usage identity in the first read prevents even the initial thread request', async (t) => {
  const x = setup(t);
  await route(x);
  const pending = x.start();
  await until(() => x.calls.some((q) => q.method === 'account/rateLimits/read'));
  x.push('account/rateLimits/updated', { ...x.limits, accountId: 'different' });
  await assert.rejects(pending, /계정/);
  assert(!x.calls.some((q) => q.method?.startsWith('thread/')));
  assert.equal(x.w.account.state, 'changed');
  assert(!x.w.pty);
});
test('a lower Codex reading in the same period recovers once a later full read confirms it', async (t) => {
  const x = setup(t);
  await route(x);
  await x.start();
  const base = x.now;
  const meter = x.w.flight.meter;
  // Reads a minute apart; a confirmation must repeat at least that much later.
  const read = async (p) => {
    x.now += 61000;
    x.limits = sample(base, p);
    await x.w.refreshAccount();
  };
  await read(50);
  assert(!meter.unverified);
  // One lower reading is not trusted on its own.
  await read(40);
  assert(meter.unverified);
  assert.equal(meter.windows.five_hour.used, 50);
  // A different lower value is a new candidate, not a confirmation.
  await read(39);
  assert(meter.unverified);
  assert.equal(meter.windows.five_hour.used, 50);
  // A partial notification never confirms a drop.
  x.now += 61000;
  x.push('account/rateLimits/updated', sample(base, 39));
  await wait();
  assert(meter.unverified);
  assert.equal(meter.windows.five_hour.used, 50);
  await read(39);
  assert(!meter.unverified);
  assert.equal(meter.windows.five_hour.used, 39);
  // A rise in the same period is accepted as before.
  await read(45);
  assert(!meter.unverified);
  assert.equal(meter.windows.five_hour.used, 45);
});
test('a deferred or non-boolean spend answer is awaited before dispatch', async (t) => {
  for (const answer of [false, 'yes', true]) {
    const x = setup(t);
    await route(x);
    await x.start();
    x.limits.ordinaryUsageAllowed = null;
    x.w.codexConfirm = async () => answer;
    const sending = x.w.pty.submit('dispatch');
    if (answer === true) await sending;
    else await assert.rejects(sending, /구독/);
    assert.deepEqual(x.prompts(), answer === true ? ['dispatch'] : []);
  }
});
test('a deferred permission answer settles once, after the question, and only while the request is current', async (t) => {
  for (const answer of ['refuse', 'other', 'expired', 'withdrawn', 'accept']) {
    const x = setup(t);
    await route(x);
    await x.start();
    await x.w.pty.submit('run');
    x.w.isForeground = () => false;
    permission(x, 911);
    const ticket = x.w.snapshot().pendingPermissionId;
    x.w.isForeground = () => true;
    const reply = Promise.withResolvers();
    let open;
    x.w.codexConfirm = (title, detail, action, live) => {
      open = live;
      return reply.promise;
    };
    assert(x.w.pty.reviewPending(ticket));
    assert(!x.w.pty.reviewPending(ticket));
    await wait();
    // Nothing is answered while the question is open.
    assert.equal(x.w.snapshot().pendingPermissionId, ticket);
    assert.deepEqual(
      x.calls.filter((m) => m.id === 911),
      []
    );
    assert(open());
    if (answer === 'expired') x.now += 120000;
    if (answer === 'withdrawn') {
      x.push('serverRequest/resolved', { requestId: 911 });
      await until(() => !x.w.snapshot().pendingPermission);
      // A question for a withdrawn request can close itself.
      assert(!open());
    }
    reply.resolve(answer === 'other' ? 'yes' : answer !== 'refuse');
    await until(() => !x.w.snapshot().pendingPermission);
    await wait();
    assert.deepEqual(
      x.calls.filter((m) => m.id === 911).map((m) => m.result.decision),
      answer === 'withdrawn' ? [] : [answer === 'accept' ? 'accept' : 'decline']
    );
    assert(!open());
  }
});
