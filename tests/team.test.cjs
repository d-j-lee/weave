'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { Workspace } = require('../src/core/workspace.cjs');
const { validateTeam } = require('../src/core/flow.js');
const { budget } = require('../src/core/oversight.js');
const git = require('../src/core/policy.cjs').binaries().git;
const names = ['app.js', '결제.test.js'];
const files = names.map((name, i) => ({ name, content: 'export const n' + i + ' = 0;\n' }));
const plan = {
  summary: '역할 분리',
  steps: ['설계', '구현'],
  criteria: ['동일한 값'],
  assignments: names.map((name) => ({ task: '변경 ' + name, files: [name] })),
  audit: '범위',
  verify: '테스트',
};
const finding = {
  summary: '근거',
  file: names[0],
  line: 1,
  evidence: '첫 줄',
  action: '값 수정',
  verdict: 'clear',
};
const request = { team: true, checkpoint: true, goal: '값 동기화', names, cap: 1, repair: true };
const yes = () => true;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(test) {
  for (let i = 0; i < 500; i++) {
    if (test()) return;
    await sleep(15);
  }
  assert.fail('event missing');
}
const parse = (input) => JSON.parse(input.split('\n').at(-1));
// A real repository and native Batch. Only the two CLI transports are replaced.
// Force a barrier and out-of-order completion for each parallel pair.
function setup(t, opts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-team-test-'));
  const cwd = path.join(base, 'project');
  fs.mkdirSync(cwd);
  const run = (...args) => execFileSync(git, args, { cwd, stdio: 'pipe' });
  run('init', '-b', 'main');
  run('config', 'core.autocrlf', 'false');
  for (const f of files) fs.writeFileSync(path.join(cwd, f.name), f.content);
  run('add', '.');
  run('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org', 'commit', '-m', 'initial');
  const x = { claude: [], codex: [], threads: [], cancelled: [], round: 1, flow: [] };
  const queue = [];
  function factory(exe, args, options) {
    const c = new EventEmitter();
    c.stdout = new PassThrough();
    c.stdin = new PassThrough();
    c.kill = () => {
      c.killed = true;
    };
    if (exe === 'claude.exe') {
      c.stdin.once('data', (chunk) => {
        const data = parse(chunk.toString());
        x.claude.push({ data, args, options, input: chunk.toString() });
        const output = data.independentReviews
          ? { ...finding, next: opts.next || (opts.veto && x.round === 1 ? 'revise' : 'accept') }
          : opts.plan || plan;
        if (data.independentReviews) x.round++;
        setImmediate(() => {
          c.stdout.write(JSON.stringify({ structured_output: output, total_cost_usd: 0.02 }));
          c.emit('close', 0);
        });
      });
      return c;
    }
    x.server = c;
    const send = (message) => {
      if (!c.killed) c.stdout.write(JSON.stringify(message) + '\n');
    };
    const notify = (method, params) => send({ method, params });
    x.notify = notify;
    c.stdin.on('data', (chunk) => {
      const q = JSON.parse(chunk.toString());
      if (q.method === 'turn/interrupt') {
        x.cancelled.push(q.params);
        return;
      }
      setImmediate(() => {
        if (c.killed) return;
        const reply = (result) => send({ id: q.id, result });
        const p = q.params;
        switch (q.method) {
          case 'initialize':
            return reply({});
          case 'initialized':
            return;
          case 'config/read':
            return reply({
              config: {
                model_provider: 'openai',
                mcp_servers: opts.mcp ? { unexpected: {} } : {},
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
            return reply({
              account: {
                type: opts.api ? 'apiKey' : 'chatgpt',
                planType: 'plus',
                email: opts.email || 'private@example.org',
              },
            });
          case 'account/rateLimits/read':
            return reply({
              ordinaryUsageAllowed: !opts.unknown,
              rateLimits: {
                limitId: 'codex',
                primary: {
                  usedPercent: opts.used || 10,
                  windowDurationMins: 300,
                  resetsAt: Math.floor(Date.now() / 1000) + 3600,
                },
                secondary: null,
              },
            });
          case 'thread/start': {
            const id = opts.duplicate && x.threads.length ? x.threads[0].id : randomUUID();
            x.threads.push({ id, ...p });
            opts.onThread?.(x);
            return reply({
              thread: {
                id,
                ephemeral: !opts.persistent,
                status: { type: 'idle' },
                modelProvider: 'openai',
                cwd: p.cwd,
              },
              cwd: p.cwd,
              modelProvider: 'openai',
              approvalPolicy: 'never',
              approvalsReviewer: 'user',
              sandbox: { type: 'readOnly', networkAccess: false },
              instructionSources: [],
            });
          }
          case 'turn/start': {
            const input = p.input[0].text,
              data = parse(input),
              threadId = p.threadId,
              turnId = randomUUID();
            const role = data.assignment
              ? 'build'
              : input.includes('plan.audit')
                ? 'audit'
                : 'verify';
            x.codex.push({ p, data, role, round: x.round });
            reply({ turn: { id: turnId } });
            notify('turn/started', { threadId, turn: { id: turnId } });
            if (opts.hang) return;
            const end = () => {
              const f = data.files[0];
              const output =
                role === 'build'
                  ? {
                      summary: f.name,
                      edits: [
                        {
                          file: opts.wrong ? names[1] : f.name,
                          before: f.content.trim(),
                          after: f.content.trim().replace('0;', x.round + ';'),
                        },
                      ],
                    }
                  : {
                      ...finding,
                      verdict: opts.veto && x.round === 1 && role === 'audit' ? 'block' : 'clear',
                    };
              const item = { type: 'agentMessage', text: JSON.stringify(output) };
              notify('item/completed', {
                threadId,
                turnId: randomUUID(),
                item: { ...item, text: 'invalid' },
              });
              notify('item/completed', {
                threadId,
                turnId,
                item: { ...item, text: 'progress', phase: 'commentary' },
              });
              notify('item/completed', {
                threadId,
                turnId,
                item: opts.tool ? { type: 'commandExecution' } : item,
              });
              notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } });
            };
            if (role === 'build' && data.plan.assignments.length === 1) return end();
            queue.push(end);
            if (queue.length === 2) {
              queue.pop()();
              queue.pop()();
            }
            return;
          }
          default:
            assert.fail(q.method);
        }
      });
    });
    return c;
  }
  const w = (x.w = new Workspace({
    cwd,
    base,
    bin: { git, claude: 'claude.exe', codex: 'codex.exe' },
    cap: { batch: true },
    childFactory: factory,
    send: (k, r) => {
      if (k === 'flow') x.flow.push(r);
    },
  }));
  t.after(() => {
    w.dispose();
    fs.rmSync(base, { recursive: true, force: true });
  });
  w.setLimits({ limit: opts.limit ?? 20, strict: false });
  const resets = Math.floor(Date.now() / 1000);
  if (!opts.missing)
    w.meters.claude.sample({
      five_hour: { used_percentage: 10, resets_at: resets + 3600 },
      seven_day: { used_percentage: 10, resets_at: resets + 86400 },
    });
  const batch = (x.batch = w.batch);
  x.start = async (extra = {}) => {
    assert.equal(
      await batch.launch({ ...request, ...extra }, (s, c, details) => {
        x.approval = details;
        return true;
      }),
      true
    );
    await until(() => batch.run.awaiting || !batch.active);
    return batch.run;
  };
  x.done = async () => {
    await until(() => !batch.active);
    return batch.run;
  };
  x.clean = () => assert.equal(run('status', '--porcelain').length, 0);
  return x;
}
test('Claude cannot double-assign, skip files, add an outsider or invent an outcome', () => {
  for (const scope of [[names, names], [[names[0]]], [names, ['ignored.js']], [names, []], []])
    assert.throws(() =>
      validateTeam(
        'plan',
        { ...plan, assignments: scope.map((files) => ({ task: 'task', files })) },
        files
      )
    );
  assert.throws(() => validateTeam('decide', { ...finding, next: 'apply' }, files));
  assert.deepEqual(validateTeam('build', { summary: 'no change', edits: [] }, files).edits, []);
});
test('Claude allocation gate → scoped parallel Codex turns → blind reviewers → Claude decision → explicit Git apply and undo', async (t) => {
  const x = setup(t),
    r = await x.start();
  assert.equal(r.awaiting, true, r.error);
  assert.equal(x.approval.codex, 8);
  assert.equal(x.approval.claude, 3);
  assert.equal(x.claude.length, 1);
  assert.equal(x.threads.length, 0);
  assert.throws(() => x.batch.engine.release(randomUUID()));
  assert.equal(x.batch.engine.release(r.id), true);
  assert.throws(() => x.batch.engine.release(r.id));
  await x.done();
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.verdict, 'clear');
  assert.equal(r.patchOK, true);
  assert.deepEqual(r.counts, { claude: 2, codex: 4 });
  assert.equal(budget(x.w.journal.data).left, 14);
  const restored = require('../src/core/oversight.js').restore(x.w.journal.data);
  assert.deepEqual(
    budget(restored).charges.map((c) => c.team),
    ['claude', 'codex', 'codex', 'codex', 'codex', 'claude']
  );
  assert.equal(x.server.killed, true);
  assert.equal(x.claude.length, 2);
  for (const c of x.claude)
    assert(c.args.includes('--restricted') && c.args.includes('--no-session-persistence'));
  assert.deepEqual(
    x.claude[1].data.workerReports.map((w) => w.summary),
    names
  );
  assert.equal(x.claude[1].data.independentReviews.audit.line, 1);
  assert.equal(new Set(x.threads.map((t) => t.id)).size, 4);
  for (const a of x.threads) assert(a.ephemeral && a.sandbox === 'read-only' && a.cwd !== x.w.cwd);
  for (const { p, data, role } of x.codex) {
    assert.equal(p.sandboxPolicy.networkAccess, false);
    assert.equal(p.outputSchema.additionalProperties, false);
    assert(!data.independentReviews && !data.workerReports);
    if (role === 'build')
      assert.deepEqual(
        data.files.map((f) => f.name),
        data.assignment.files
      );
    else assert.equal(data.files.length, 2);
  }
  assert.deepEqual(x.codex.map((x) => x.role).sort(), ['audit', 'build', 'build', 'verify']);
  assert(!JSON.stringify(x.flow).includes('private@example.org'));
  x.clean();
  await x.batch.integrate(r.id, false, () => false);
  x.clean();
  await x.batch.integrate(r.id, false, yes);
  assert(fs.readFileSync(path.join(x.w.cwd, names[0]), 'utf8').includes('= 1;'));
  await x.batch.integrate(r.id, true, yes);
  x.clean();
});
test('rework is ordered by Claude once, preserves dissent and isolates previous patches by worker', async (t) => {
  const x = setup(t, { veto: true }),
    r = await x.start({ checkpoint: false });
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.verdict, 'clear');
  assert.equal(r.history[0].nodes.audit.data.verdict, 'block');
  assert.deepEqual(r.counts, { claude: 3, codex: 8 });
  assert.equal(r.round, 2);
  for (const { data } of x.codex.filter((x) => x.round === 2 && x.role === 'build')) {
    assert.deepEqual(
      JSON.parse(data.previousAttempt).map((d) => d.file),
      data.assignment.files
    );
    assert.match(data.feedback, /값 수정/);
  }
  x.clean();
});
test('default project cap keeps the first blocked review when all five repair calls cannot fit', async (t) => {
  const x = setup(t, { limit: 10, veto: true }),
    r = await x.start({ checkpoint: false });
  assert.equal(r.verdict, 'block', r.error);
  assert.match(r.repairHeld, /잔여량/);
  assert.equal(r.round, 1);
  assert.equal(r.calls, 6);
  await assert.rejects(x.batch.integrate(r.id, false, yes));
  x.clean();
});
test('Claude approval cannot overrule a veto', async (t) => {
  const x = setup(t, { veto: true, next: 'accept' }),
    r = await x.start({ checkpoint: false });
  assert.equal(r.verdict, 'block', r.error);
  assert.equal(r.calls, 6);
  x.clean();
});
test('Claude hold prevents integration even with clear reviews and single implementation', async (t) => {
  const x = setup(t, {
      next: 'hold',
      plan: { ...plan, assignments: [{ task: 'one', files: names }] },
    }),
    r = await x.start({ checkpoint: false });
  assert.equal(r.verdict, 'check', r.error);
  assert.equal(r.calls, 5);
  await assert.rejects(x.batch.integrate(r.id, false, yes));
  x.clean();
});
test('declined and cancelled allocation never gives Codex any file', async (t) => {
  const x = setup(t);
  assert.equal(await x.batch.launch(request, () => false), false);
  assert.equal(x.server, undefined);
  const r = await x.start();
  assert(r.awaiting, r.error);
  x.batch.engine.stop();
  assert.equal(r.status, 'cancelled');
  assert(!r.awaiting);
  assert.equal(x.server.killed, true);
  assert.equal(x.codex.length, 0);
  assert.throws(() => x.batch.engine.release(r.id));
  x.clean();
});
test('cancelling active parallel turns interrupts both, skips both reviews and closes the app server', async (t) => {
  const x = setup(t, { hang: true }),
    r = await x.start();
  assert(r.awaiting, r.error);
  x.batch.engine.release(r.id);
  await until(() => x.codex.length === 2);
  x.batch.engine.stop();
  assert.equal(x.cancelled.length, 2);
  assert.equal(x.server.killed, true);
  assert.equal(x.claude.length, 1);
  assert(r.nodes.build.sessions.every((n) => n.state === 'cancelled'));
  x.clean();
});
test('quota cannot be assumed, and a project below five requests cannot start', async (t) => {
  for (const opts of [{ missing: true }, { limit: 3 }]) {
    const x = setup(t, opts);
    await assert.rejects(x.batch.launch(request, yes));
    assert.equal(x.server, undefined);
  }
});
for (const [label, opts] of Object.entries({
  key: { api: true },
  unknown: { unknown: true },
  quota: { used: 94 },
  tools: { mcp: true },
}))
  test('no model prompt before validated subscription and config · ' + label, async (t) => {
    const x = setup(t, opts),
      r = await x.start();
    assert.equal(r.status, 'failed');
    assert.equal(r.calls, 0);
    assert.equal(x.claude.length, 0);
    x.clean();
  });
for (const cause of ['source', 'account', 'quota'])
  test('recheck before first worker · ' + cause, async (t) => {
    const opts = {},
      x = setup(t, opts),
      r = await x.start();
    assert(r.awaiting, r.error);
    if (cause === 'source') fs.appendFileSync(path.join(x.w.cwd, names[0]), '// user edit\n');
    if (cause === 'account') opts.email = 'changed@example.org';
    if (cause === 'quota') opts.used = 95;
    x.batch.engine.release(r.id);
    await x.done();
    assert.equal(r.status, 'failed');
    assert.equal(x.codex.length, 0);
    assert.equal(r.calls, 1);
  });
for (const [label, opts] of Object.entries({
  persistent: { persistent: true },
  duplicate: { duplicate: true },
  tool: { tool: true },
  outside: { wrong: true },
}))
  test('stop unsafe worker · ' + label, async (t) => {
    const x = setup(t, opts),
      r = await x.start({ checkpoint: false });
    assert.equal(r.status, 'failed');
    assert(x.codex.length <= 2);
    assert.equal(x.claude.length, 1);
    assert.equal(r.patchOK, undefined);
    x.clean();
  });
test('a lost app server immediately releases the waiting gate without authorizing workers', async (t) => {
  const x = setup(t),
    r = await x.start();
  assert(r.awaiting, r.error);
  x.server.emit('close', 1);
  await x.done();
  assert.equal(r.status, 'failed');
  assert.match(r.error, /연결/);
  assert(!r.awaiting);
  assert.equal(x.codex.length, 0);
  assert.throws(() => x.batch.engine.release(r.id));
  x.clean();
});
test('a live account change cancels both workers and invalidates the Codex meter only', async (t) => {
  const x = setup(t, { hang: true }),
    r = await x.start();
  x.batch.engine.release(r.id);
  await until(() => x.codex.length === 2);
  x.notify('account/updated', { reason: 'login', authMode: 'chatgpt' });
  await x.done();
  assert.equal(r.status, 'failed');
  assert.equal(x.cancelled.length, 2);
  assert.equal(x.w.meters.codex.unverified, true);
  assert(!x.w.meters.claude.unverified);
  assert.equal(x.w.account.state, 'changed');
  x.clean();
});
for (const [label, at] of [
  ['before either builder', 1],
  ['before either reviewer', 3],
]) {
  test('another project uses the last Codex margin ' + label, async (t) => {
    const opts = {
      used: 65,
      onThread({ threads, w }) {
        // A concurrent project leaves exactly reserve + the remaining turns.
        // One request still fits but completing both independent reviews does not.
        if (threads.length === at) w.meters.codex.take('delegate', w.flight.config.reserve);
      },
    };
    const x = setup(t, opts),
      r = await x.start({ checkpoint: false });
    assert.equal(r.status, 'failed');
    assert.deepEqual(r.counts, { claude: 1, codex: at - 1 });
    assert.match(r.error, new RegExp('Codex.*' + (5 - at) + '회.*여유'));
    assert.equal(x.codex.length, at - 1);
    assert.equal(budget(x.w.journal.data).charges.length, at);
    assert.equal(x.server.killed, true);
    assert.equal(r.patchOK, undefined);
    x.clean();
  });
}
test('a smaller project cap mid-round protects the final Claude decision before starting reviews', async (t) => {
  const x = setup(t, {
    onThread({ threads, w }) {
      if (threads.length === 3) w.setLimits({ limit: 5, strict: false });
    },
  });
  const r = await x.start({ checkpoint: false });
  assert.equal(r.status, 'failed');
  assert.match(r.error, /프로젝트.*잔여량 2회.*최소 3회/);
  assert.deepEqual(r.counts, { claude: 1, codex: 2 });
  assert.deepEqual(
    x.codex.map((c) => c.role),
    ['build', 'build']
  );
  assert.equal(budget(x.w.journal.data).left, 2);
  x.clean();
});
test('a live Codex reading during approval cannot be undone by a delayed full read', async (t) => {
  const x = setup(t),
    r = await x.start();
  assert(r.awaiting);
  const meter = x.w.meters.codex;
  const window = meter.windows.five_hour;
  x.notify('account/rateLimits/updated', {
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 82, windowDurationMins: window.minutes, resetsAt: window.reset / 1000 },
    },
  });
  assert.equal(meter.windows.five_hour.used, 82);
  assert.equal(x.batch.engine.release(r.id), true);
  await x.done();
  assert.equal(r.status, 'failed');
  assert.equal(meter.windows.five_hour.used, 82);
  assert.equal(x.codex.length, 0);
  assert.equal(x.threads.length, 0);
  assert.deepEqual(r.counts, { claude: 1, codex: 0 });
  x.clean();
});
test('an explicit usage stop interrupts both active workers without starting any reviews', async (t) => {
  const x = setup(t, { hang: true }),
    r = await x.start();
  x.batch.engine.release(r.id);
  await until(() => x.codex.length === 2);
  x.notify('account/rateLimits/updated', {
    ordinaryUsageAllowed: false,
    rateLimits: { limitId: 'codex' },
  });
  await x.done();
  assert.equal(r.status, 'failed');
  assert.equal(x.cancelled.length, 2);
  assert.equal(x.w.meters.codex.limited, true);
  assert.equal(x.w.meters.claude.limited, false);
  assert.deepEqual(r.counts, { claude: 1, codex: 2 });
  assert.equal(r.patchOK, undefined);
  x.clean();
});
for (const [name, options] of Object.entries({
  project: { limit: 5 },
  subscription: { used: 71 },
})) {
  test(
    'tight ' + name + ' budget asks Claude for one builder and retains both independent reviews',
    async (t) => {
      const x = setup(t, {
          ...options,
          plan: { ...plan, assignments: [{ task: 'one', files: names }] },
        }),
        r = await x.start({ checkpoint: false });
      assert.equal(r.status, 'ready', r.error);
      assert.match(x.claude[0].input, /구현 세션 한 개/);
      assert.equal(r.verdict, 'clear');
      assert.deepEqual(r.counts, { claude: 2, codex: 3 });
      x.clean();
    }
  );
}
test('reject a plan over its budget even before manual allocation approval', async (t) => {
  const x = setup(t, { limit: 5 }),
    r = await x.start();
  assert.equal(r.status, 'failed');
  assert.equal(r.calls, 1);
  assert.equal(x.threads.length, 0);
  x.clean();
});

test('single implementation selected under a 10-call cap retains independent reviews and fits rework', async (t) => {
  const x = setup(t, {
    limit: 10,
    veto: true,
    plan: { ...plan, assignments: [{ task: 'one', files: names }] },
  });
  const r = await x.start({ maxBuilders: 1, checkpoint: false });
  assert.equal(r.status, 'ready', r.error);
  assert.match(x.claude[0].input, /구현 세션 한 개/);
  assert.equal(x.approval.codex, 6);
  assert.equal(x.approval.builders, 1);
  assert.equal(r.round, 2);
  assert.deepEqual(r.counts, { claude: 3, codex: 6 });
  assert.equal(r.nodes.build.sessions.length, 1);
  assert.equal(r.nodes.audit.state, 'done');
  assert.equal(r.nodes.verify.state, 'done');
  x.clean();
});
test('selected implementation cap cannot be exceeded or forged before dispatch', async (t) => {
  const x = setup(t);
  await assert.rejects(x.batch.launch({ ...request, maxBuilders: 3 }, yes), /상한/);
  assert.equal(x.server, undefined);
  const r = await x.start({ maxBuilders: 1 });
  assert.equal(r.status, 'failed');
  assert.equal(r.calls, 1);
  assert.equal(x.threads.length, 0);
  x.clean();
});
