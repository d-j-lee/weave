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
const { accountInfo, usage } = require('../src/core/codex-usage.cjs');
const { CodexRPC } = require('../src/core/codex-rpc.cjs');
const { verifyThread, decision, clean } = require('../src/core/codex.cjs');
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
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
function setup(t) {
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
  assert.deepEqual(accountInfo(acct()), { state: 'connected', plan: 'plus' });
  assert.equal(accountInfo({ account: { type: 'apiKey' } }).state, 'unsupported');
  assert.equal(accountInfo({ account: { type: 'chatgpt', planType: 'secret' } }).plan, 'ChatGPT');
  assert.equal(accountInfo({ account: null }).state, 'login');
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
