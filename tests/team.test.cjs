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
const { validateTeam, editShares, roles } = require('../src/core/flow.js');
const { Routing } = require('../src/core/routing.cjs');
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
  const x = { claude: [], codex: [], rpc: [], threads: [], cancelled: [], round: 1, flow: [] };
  if (opts.routed) {
    x.actor = Object.freeze({ kind: 'personal', reason: 'gmail' });
    x.routing = new Routing({
      base,
      cwd,
      exe: 'claude.exe',
      probe: async () => x.actor,
      // Object identity simulates the private account fingerprint, not its label.
      same: (a, b) => a?.kind !== 'unknown' && a === b,
    });
  }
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
        let output = opts.plan || plan;
        if (data.independentReviews) {
          output = {
            ...finding,
            next: opts.next || (opts.veto && x.round === 1 ? 'revise' : 'accept'),
          };
        } else if (data.proposedEdits) output = finding;
        else if (data.plan) {
          // A private unit runs all five stages through Claude.
          const { name, content } = data.files[0];
          output = {
            summary: name,
            edits: [{ file: name, before: content.trim(), after: content.trim().replace('0;', '1;') }],
          };
        }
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
      x.rpc.push(chunk.toString());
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
              accountId: opts.accountId,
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
              : input.includes(roles.audit.task)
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
                      summary: opts.workerReport || f.name,
                      edits: opts.edits?.(f, data) || [
                        {
                          file: opts.wrong ? names[1] : f.name,
                          before: f.content.trim(),
                          after: opts.generated || f.content.trim().replace('0;', x.round + ';'),
                        },
                      ],
                    }
                  : {
                      ...finding,
                      evidence: opts.reviewEvidence || finding.evidence,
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
            if (role === 'build' && (opts.plan || plan).assignments.length === 1) return end();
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
    meter: opts.meters?.claude,
    codexMeter: opts.meters?.codex,
    routing: x.routing,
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
  test('a competing local call cannot spend the last Codex margin ' + label, async (t) => {
    let denied = false;
    const opts = {
      used: 65,
      onThread({ threads, w }) {
        if (threads.length !== at) return;
        const meter = w.meters.codex;
        assert.equal(meter.view(15).rows[0].held, (5 - at) * 4);
        assert.throws(() => meter.take('delegate', w.flight.config.reserve));
        denied = true;
      },
    };
    const x = setup(t, opts),
      r = await x.start({ checkpoint: false });
    assert(denied);
    assert.equal(r.status, 'ready', r.error);
    assert.deepEqual(r.counts, { claude: 2, codex: 4 });
    assert.equal(x.w.meters.codex.spent, 4);
    assert.equal(x.w.meters.codex.pending[0], 16);
    assert.equal(budget(x.w.journal.data).charges.length, 6);
    assert.equal(x.w.meters.codex.holds.size + x.w.meters.claude.holds.size, 0);
    assert.equal(r.patchOK, true);
    x.clean();
  });
  test('a fresh external usage increase still blocks the team ' + label, async (t) => {
    const opts = {
      used: 65,
      onThread({ threads }) {
        if (threads.length === at) opts.used = 89;
      },
    };
    const x = setup(t, opts);
    const r = await x.start({ checkpoint: false });
    assert.equal(r.status, 'failed');
    assert.deepEqual(r.counts, { claude: 1, codex: at - 1 });
    assert.match(r.error, /Codex.*한도/);
    assert.equal(x.w.meters.codex.holds.size + x.w.meters.claude.holds.size, 0);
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
test('a malformed merged candidate ends before Codex reviews and the Claude decision', async (t) => {
  const x = setup(t, { generated: 'const = ;' });
  const r = await x.start({ checkpoint: false, repair: false });
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.precheck, 'syntax');
  assert.equal(r.verdict, 'block');
  assert.equal(r.diffs.length, 2);
  assert.deepEqual(r.syntax.checked, names);
  assert(r.syntax.errors.length > 0);
  assert.deepEqual(r.counts, { claude: 1, codex: 2 });
  assert.equal(r.calls, 3);
  assert.equal(x.claude.length, 1);
  assert.deepEqual(
    x.codex.map(({ role }) => role),
    ['build', 'build']
  );
  assert.equal(x.threads.length, 2);
  assert.equal(budget(x.w.journal.data).charges.length, 3);
  assert.equal(x.w.meters.claude.holds.size, 0);
  assert.equal(x.w.meters.codex.holds.size, 0);
  for (const key of ['audit', 'verify', 'decide']) {
    assert.deepEqual(r.nodes[key], { state: 'cancelled' });
  }
  await assert.rejects(x.batch.integrate(r.id, false, yes));
  x.clean();
});
test('edit shares follow the assigned file counts and always sum to the merged limit', () => {
  const group = (...counts) =>
    counts.map((n) => ({ files: Array.from({ length: n }, (_, i) => i + '.js') }));
  assert.deepEqual(editShares(group(1)), [15]);
  assert.deepEqual(editShares(group(1, 1)), [8, 7]);
  assert.deepEqual(editShares(group(3, 1)), [11, 4]);
  assert.deepEqual(editShares(group(1, 7)), [2, 13]);
  for (let a = 1; a < 8; a++)
    for (let b = 1; a + b <= 8; b++) {
      const shares = editShares(group(a, b));
      assert.equal(shares[0] + shares[1], 15);
      assert(shares.every((x) => x >= 1));
    }
});
test('each builder is told its share of the merged edit limit and an overflow names both totals', async (t) => {
  // Each worker may return up to 15 edits on its own, but the merged candidate
  // keeps the single-proposal limit of 15. Eight from each worker exceeds it.
  const eight = (f) =>
    Array.from({ length: 8 }, (_, i) => ({ file: f.name, before: 'line ' + i, after: 'next ' + i }));
  const x = setup(t, { edits: eight });
  const r = await x.start({ checkpoint: false, repair: false });
  await x.done();
  const builds = x.codex.filter(({ role }) => role === 'build');
  assert.deepEqual(builds.map(({ data }) => [data.assignment.slot, data.assignment.editLimit]).sort(), [
    [1, 8],
    [2, 7],
  ]);
  for (const { p } of builds) assert.match(p.input[0].text, /assignment\.editLimit개 이하/);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /편집 합 16개.*상한 15개/);
  assert.deepEqual(
    x.codex.map(({ role }) => role),
    ['build', 'build']
  );
  for (const key of ['audit', 'verify', 'decide']) assert.notEqual(r.nodes[key].state, 'done');
  x.clean();
});
test('a round where every builder reports no change ends with that reason', async (t) => {
  const x = setup(t, { edits: () => [] });
  const r = await x.start({ checkpoint: false, repair: false });
  await x.done();
  assert.equal(r.status, 'failed');
  assert.match(r.error, /모든 구현 세션이 변경 없음/);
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

// These cases keep the actual Git capture, authorization, workspace, DAG and
// app-server protocol. No user profile, logged-in CLI or network is involved.
const publicBrief = '두 상수의 초기값을 1로 바꾸세요.';
const shared = {
  unit: 'shared',
  repair: false,
  brief: publicBrief,
  goal: 'PRIVATE_GOAL at billing.office.example',
  rules: 'PRIVATE_RULES',
};
async function routed(t, scope = 'work', opts = {}) {
  const x = setup(t, { ...opts, routed: true });
  const routing = await x.routing.load();
  routing.reset(Object.freeze({ scope, domain: 'office.example', profile: '' }));
  await routing.refresh();
  x.preview = () => routing.preview({ names, brief: publicBrief }, (paths) => x.batch.snapshot(paths));
  return x;
}

test('unclassified work and unknown Claude identity cannot start either team transport', async (t) => {
  const x = await routed(t, 'unset');
  let confirmations = 0;
  const deny = () => {
    confirmations++;
    return false;
  };
  await assert.rejects(x.batch.launch({ ...request, unit: 'personal' }, deny));
  x.routing.reset(Object.freeze({ scope: 'work', domain: 'office.example', profile: '' }));
  x.actor = Object.freeze({ kind: 'unknown', reason: 'unmatched' });
  await x.routing.refresh();
  await assert.rejects(x.preview());
  await assert.rejects(x.batch.launch({ ...request, ...shared, ticket: randomUUID() }, deny));
  assert.equal(confirmations, 0);
  assert.equal(x.server, undefined);
  assert.equal(x.claude.length, 0);
  assert.equal(budget(x.w.journal.data).charges.length, 0);
});

test('work units need a matching preview, fresh consent and a mandatory Claude assignment gate', async (t) => {
  const x = await routed(t);
  const req = { ...request, ...shared };
  for (const invalid of [{}, { ticket: randomUUID() }, { unit: 'personal' }, { unit: 'private' }])
    await assert.rejects(x.batch.launch({ ...req, ...invalid }, yes));
  for (const changed of [
    { checkpoint: false },
    { repair: true },
    { feedback: 'private' },
    { brief: 'another brief' },
  ]) {
    const { ticket } = await x.preview();
    await assert.rejects(x.batch.launch({ ...req, ticket, ...changed }, yes));
  }
  const { ticket } = await x.preview();
  assert.equal(await x.batch.launch({ ...req, ticket }, () => false), false);
  await assert.rejects(x.batch.launch({ ...req, ticket }, yes));
  const stale = await x.preview();
  fs.appendFileSync(path.join(x.w.cwd, names[0]), '// changed after preview\n');
  await assert.rejects(x.batch.launch({ ...req, ticket: stale.ticket }, yes));
  assert.equal(x.server, undefined);
  assert.equal(x.claude.length, 0);
  assert.equal(budget(x.w.journal.data).charges.length, 0);
});

test('Gmail Claude orchestrates work without leaking internal context to any Codex RPC', async (t) => {
  const x = await routed(t, 'work', {
    plan: {
      summary: 'PRIVATE_SUMMARY',
      steps: ['PRIVATE_PLAN'],
      criteria: ['PRIVATE_CRITERIA'],
      audit: 'PRIVATE_AUDIT',
      verify: 'PRIVATE_VERIFY',
      assignments: names.map((name) => ({ files: [name], task: 'PRIVATE_TASK ' + name })),
    },
  });
  x.w.journal.set({ goal: 'PRIVATE_PROJECT' });
  x.w.record('Note', { message: 'PRIVATE_NOTE' });
  const preview = await x.preview();
  assert.deepEqual(preview.files, files);
  const r = await x.start({ ...shared, ticket: preview.ticket });
  assert(r.awaiting, r.error);
  assert.equal(x.approval.actor, 'personal');
  assert.equal(x.approval.brief, publicBrief);
  assert.equal(x.approval.goal, publicBrief);
  assert.equal(x.approval.rules, '');
  assert.equal(x.claude[0].data.goal, publicBrief);
  assert.equal(x.claude[0].data.rules, '');
  assert.equal(x.threads.length, 0);
  assert(!x.rpc.join('').includes(publicBrief));
  assert.equal(x.batch.engine.release(r.id), true);
  await x.done();
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.verdict, 'clear');
  assert.equal(r.patchOK, true);
  assert.deepEqual(r.counts, { claude: 2, codex: 4 });
  assert.equal(x.claude[1].data.plan.summary, 'PRIVATE_SUMMARY');
  assert.equal(x.claude[1].data.goal, publicBrief);
  assert.equal(x.claude[1].data.rules, '');
  for (const item of [...x.claude, ...x.flow, x.approval])
    assert.doesNotMatch(
      JSON.stringify(item.data || item),
      /PRIVATE_(GOAL|RULES|PROJECT|NOTE)|office\.example/
    );
  assert.equal(x.claude[1].data.workerReports.length, 2);
  assert.deepEqual(x.codex.map(({ role }) => role).sort(), ['audit', 'build', 'build', 'verify']);
  for (const s of x.rpc) {
    assert.doesNotMatch(s, /PRIVATE_|office\.example/);
    assert(!s.includes(preview.ticket));
    assert(!s.includes(r.revision));
  }
  const turns = x.rpc.map((s) => JSON.parse(s)).filter((q) => q.method === 'turn/start');
  assert.equal(turns.length, 4);
  for (const q of turns) {
    assert.equal(q.params.input.length, 1);
    const body = parse(q.params.input[0].text);
    assert.equal(body.goal, publicBrief);
    if (body.assignment) {
      assert.deepEqual(Object.keys(body).sort(), ['assignment', 'files', 'goal']);
      // Only the host-computed share of the merged edit limit joins the file scope.
      assert.deepEqual(Object.keys(body.assignment).sort(), ['editLimit', 'files', 'slot']);
      assert.equal(body.assignment.editLimit, body.assignment.slot === 1 ? 8 : 7);
      assert.deepEqual(body.files, [files[body.assignment.slot - 1]]);
    } else {
      assert.deepEqual(Object.keys(body).sort(), ['files', 'goal', 'proposedEdits', 'reviewScope']);
      assert.deepEqual(
        body.files.map((f) => f.name),
        names
      );
      assert.equal(body.proposedEdits.length, 2);
    }
  }
  x.clean();
});

for (const stage of ['approval', 'worker initialization']) {
  test(
    'another Gmail login at ' + stage + ' invalidates delegation before Codex gets a prompt',
    async (t) => {
      const change = (x) => {
        x.actor = Object.freeze({ ...x.actor });
      };
      const x = await routed(t, 'work', {
        onThread: stage === 'worker initialization' ? change : undefined,
      });
      const { ticket } = await x.preview();
      const r = await x.start({ ...shared, ticket });
      assert(r.awaiting, r.error);
      if (stage === 'approval') change(x);
      x.batch.engine.release(r.id);
      await x.done();
      assert.equal(r.status, 'failed');
      assert.equal(x.routing.snapshot().kind, 'unknown');
      assert.equal(x.server.killed, true);
      assert.deepEqual(r.counts, { claude: 1, codex: 0 });
      assert(!x.rpc.some((s) => JSON.parse(s).method === 'turn/start'));
      assert.equal(budget(x.w.journal.data).charges.length, 1);
      x.clean();
    }
  );
}

test('sensitive generated edits are stopped before the shared audit and test threads', async (t) => {
  const x = await routed(t, 'work', { generated: '// PRIVATE_RETURN at finance.office.example' });
  const { ticket } = await x.preview();
  const r = await x.start({ ...shared, ticket });
  assert(r.awaiting, r.error);
  x.batch.engine.release(r.id);
  await x.done();
  assert.equal(r.status, 'failed');
  assert.deepEqual(r.counts, { claude: 1, codex: 2 });
  assert.equal(x.threads.length, 2);
  assert(!x.rpc.join('').includes('PRIVATE_RETURN'));
  assert(!r.error.includes('PRIVATE_RETURN'));
  x.clean();
});

for (const field of ['workerReport', 'reviewEvidence']) {
  test('generated markers cannot reach the public-only Gmail judgment · ' + field, async (t) => {
    const marker = 'generated.finance.office.example';
    const x = await routed(t, 'work', { [field]: marker });
    const { ticket } = await x.preview();
    const r = await x.start({ ...shared, ticket });
    x.batch.engine.release(r.id);
    await x.done();
    assert.equal(r.status, 'failed');
    assert.match(r.error, /개인 Claude 전송 차단/);
    assert(!r.error.includes(marker));
    assert.equal(x.claude.length, 1);
    assert.deepEqual(r.counts, { claude: 1, codex: 4 });
    assert(!x.rpc.join('').includes(marker));
    assert.equal(budget(x.w.journal.data).charges.length, 5);
    assert.equal(x.w.meters.codex.holds.size + x.w.meters.claude.holds.size, 0);
    await assert.rejects(x.batch.integrate(r.id, false, yes));
    x.clean();
  });
}

test('disconnect during the final local check invalidates the run even after the last model response', async (t) => {
  const x = setup(t);
  const gate = Promise.withResolvers();
  const pending = Promise.withResolvers();
  x.batch.engine.inspect = async () => {
    gate.resolve();
    return pending.promise;
  };
  const r = await x.start();
  x.batch.engine.release(r.id);
  await gate.promise;
  assert.equal(r.nodes.decide.state, 'done');
  assert.equal(r.status, 'running');
  x.server.emit('close', 1);
  pending.resolve({
    ok: true,
    stale: false,
    patch: 'fake',
    rehearsal: { forward: true, reverse: true },
  });
  await new Promise(setImmediate);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /연결/);
  assert(!r.patchOK);
  assert.deepEqual(r.counts, { claude: 2, codex: 4 });
  await assert.rejects(x.batch.integrate(r.id, false, yes));
  x.clean();
});

test('a private company unit stays with Claude through build, both reviews and final decision', async (t) => {
  const x = await routed(t);
  x.actor = Object.freeze({ kind: 'company', reason: 'domain' });
  await x.routing.refresh();
  fs.appendFileSync(path.join(x.w.cwd, names[1]), '// confidential · billing.office.example\n');
  await assert.rejects(x.preview());
  const r = await x.start({ team: false, unit: 'private', repair: false, goal: shared.goal });
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.patchOK, true);
  assert.equal(x.claude.length, 5);
  assert.equal(x.server, undefined);
  assert(x.claude.every((c) => c.input.includes(shared.goal)));
});

test('personal Gmail teams keep their normal plan while configured corporate indicators prevent dispatch', async (t) => {
  const x = await routed(t, 'personal');
  await assert.rejects(
    x.batch.launch({ ...request, unit: 'personal', rules: 'billing.office.example' }, yes)
  );
  assert.equal(x.server, undefined);
  assert.equal(x.claude.length, 0);
  const r = await x.start({ unit: 'personal', checkpoint: false, repair: false });
  assert.equal(r.status, 'ready', r.error);
  assert.deepEqual(r.counts, { claude: 2, codex: 4 });
  assert(x.codex.every((c) => c.data.plan.summary === plan.summary && c.data.goal === request.goal));
  x.clean();
});

test('personal teams screen generated Claude instructions before the first Codex turn', async (t) => {
  const x = await routed(t, 'personal', {
    plan: { ...plan, summary: 'see docs.office.example for the design' },
  });
  const r = await x.start({ unit: 'personal', checkpoint: false, repair: false });
  assert.equal(r.status, 'failed');
  assert.deepEqual(r.counts, { claude: 1, codex: 0 });
  assert.match(r.error, /회사 도메인/);
  assert(!x.rpc.join('').includes('docs.office.example'));
  assert.equal(x.threads.length, 0);
  x.clean();
});

test('one of two approved projects gets the last review allowance, and cancellation frees only unsent work', async (t) => {
  const first = setup(t, { used: 65, hang: true });
  const meters = first.w.meters;
  const second = setup(t, { used: 65, hang: true, meters });
  const [a, b] = await Promise.all([first.start(), second.start()]);
  assert(a.awaiting && b.awaiting);
  assert.equal(meters.codex.holds.size + meters.claude.holds.size, 0);
  first.batch.engine.release(a.id);
  second.batch.engine.release(b.id);
  await until(
    () =>
      first.codex.length + second.codex.length === 2 && (!first.batch.active || !second.batch.active)
  );
  const [winner, other] = first.batch.active ? [first, second] : [second, first];
  assert.equal(other.batch.run.status, 'failed');
  assert.match(other.batch.run.error, /다른 협업/);
  assert.equal(other.threads.length, 0);
  assert.equal(budget(other.w.journal.data).charges.length, 1);
  assert.equal(winner.codex.length, 2);
  assert.equal(other.w.snapshot().otherQuota.rows[0].held, 8);
  assert.equal(meters.claude.view(15).rows[0].held, 4);
  assert.equal(meters.codex.pending[0], 8);
  winner.batch.engine.stop();
  await winner.done();
  assert.equal(meters.codex.holds.size + meters.claude.holds.size, 0);
  assert.equal(meters.codex.pending[0], 8);
  assert.equal(meters.codex.view(15).rows[0].left, 27);
  assert.equal(meters.claude.spent, 2);
  winner.clean();
  other.clean();
});

test('work on Gmail cannot open private delegation or use its internal fields even at the 600-char brief limit', async (t) => {
  const x = await routed(t);
  await assert.rejects(x.batch.launch({ ...request, team: false, unit: 'private' }, yes), /회사/);
  assert.equal(x.w.meters.claude.spent, 0);
  assert.equal(x.claude.length, 0);
  const brief = '가'.repeat(600);
  const { ticket } = await x.routing.preview({ names, brief }, (paths) => x.batch.snapshot(paths));
  const r = await x.start({ ...shared, brief, ticket, goal: '', rules: 'INTERNAL_ONLY' });
  assert(r.awaiting, r.error);
  x.batch.engine.release(r.id);
  await x.done();
  assert.equal(r.status, 'ready', r.error);
  assert(x.claude.every((c) => c.data.goal === brief && !c.input.includes('INTERNAL_ONLY')));
  assert(x.codex.every((c) => c.data.goal === brief));
});

test('company coordinator can use internal constraints without putting them on the Codex transport', async (t) => {
  const x = await routed(t);
  x.actor = Object.freeze({ kind: 'company', reason: 'domain' });
  await x.routing.refresh();
  const { ticket } = await x.preview();
  const r = await x.start({ ...shared, ticket });
  assert(r.awaiting, r.error);
  x.batch.engine.release(r.id);
  await x.done();
  assert.equal(r.status, 'ready', r.error);
  assert.equal(x.claude.length, 2);
  assert(x.claude.every((c) => c.data.goal === shared.goal && c.data.rules === shared.rules));
  assert.doesNotMatch(x.rpc.join(''), /PRIVATE_|office\.example/);
});

for (const before of [0, 1, 2, 4]) {
  test(
    'private Claude checks the approved company principal before dispatch after ' + before + ' calls',
    async (t) => {
      const x = await routed(t);
      x.actor = Object.freeze({ kind: 'company', reason: 'domain' });
      await x.routing.refresh();
      const next = Object.freeze({ ...x.actor });
      let authorized = false;
      x.routing.probe = async () => (authorized && x.claude.length >= before ? next : x.actor);
      await x.batch.launch({ ...request, team: false, unit: 'private', repair: false }, () => {
        authorized = true;
        return true;
      });
      const r = await x.done();
      assert.equal(r.status, 'failed');
      assert.match(r.error, /계정/);
      assert.equal(x.claude.length, before);
      assert.equal(r.calls, before);
      assert.equal(x.w.meters.claude.spent, before);
      assert.equal(x.routing.snapshot().kind, 'unknown');
      assert.equal(x.server, undefined);
    }
  );
}

test('a same-plan Codex account change while waiting for Claude assignments cannot release work', async (t) => {
  const x = setup(t, { accountId: 'first-personal-account' });
  const r = await x.start();
  assert(r.awaiting);
  x.notify('account/rateLimits/updated', {
    accountId: 'second-personal-account',
    rateLimits: { limitId: 'codex', planType: 'plus' },
  });
  await x.done();
  assert.equal(r.status, 'failed');
  assert.equal(x.w.account.state, 'changed');
  assert.equal(x.w.meters.codex.unverified, true);
  assert.equal(x.w.meters.codex.holds.size, 0);
  assert.equal(x.codex.length + x.threads.length, 0);
  assert(!JSON.stringify(x.w.snapshot()).includes('personal-account'));
  x.clean();
});
