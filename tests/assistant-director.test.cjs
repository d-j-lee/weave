'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { execFile } = require('node:child_process');
const { Workspace } = require('../src/core/workspace.cjs');
const { Routing } = require('../src/core/routing.cjs');
const { prepare } = require('../src/core/assistant-director.cjs');

const goal = '검색 응답 시간 측정';
const direction = '인덱스 성능을 한 단계씩 확인한다.';
const allow = () => true;

// Real Director, Flight, restricted advisor, store and mailbox. The Windows
// account probe, encryption, Claude CLI and terminal are local fixtures.
async function setup(t, level = 4) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-assistant-director-'));
  const state = {
    actor: { kind: 'personal' },
    spawns: [],
    launches: 0,
    advice: {
      action: 'investigate',
      impact: 'low',
      consensus: false,
      goal,
      done: '확인 전',
      current: '검토 중',
      remaining: '측정',
      reason: '비공개 모델 원문',
      next: '측정값을 확인하세요.',
    },
  };
  const routing = new Routing({
    base,
    cwd: base,
    exe: 'claude.exe',
    same: (a, b) => a === b,
    probe: async () => {
      await state.onProbe?.();
      return state.actor;
    },
  });
  routing.reset({ scope: 'personal', domain: '', profile: '' });
  await routing.refresh();
  const ws = new Workspace({
    base,
    cwd: base,
    routing,
    bin: { claude: 'claude.exe', node: process.execPath },
    cap: { batch: true, hooks: true },
    cipher: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
      decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
    },
    send() {},
    childFactory(file, argv, opts) {
      state.spawns.push({ file, argv, opts });
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.kill = () => {};
      child.stdin.on('data', () => {
        setImmediate(() => {
          state.onReply?.();
          child.stdout.end(JSON.stringify({ structured_output: state.advice }));
          child.emit('close', 0);
        });
      });
      return child;
    },
    ptyFactory(file, args) {
      state.launches++;
      return {
        args,
        onExit(exit) {
          this.exit = exit;
        },
        onData() {},
        kill() {
          this.exit({ exitCode: 0 });
        },
        write() {
          assert.fail('Never type into a terminal');
        },
      };
    },
  });
  clearInterval(ws.pace);
  t.after(() => {
    ws.dispose();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 4 });
  });
  const save = () =>
    ws.director.command({ op: 'save', revision: ws.director.revision, direction, goal, level });
  await save();
  const point = { used_percentage: 4, resets_at: Math.floor(Date.now() / 1000) + 1800 };
  ws.flight.meter.sample({ five_hour: point, seven_day: point }, ws.flight.clock());
  function post(kind, fields = {}) {
    const ticket = randomUUID();
    const at = ws.flight.clock();
    fs.writeFileSync(
      path.join(ws.inbox, at + '-' + randomUUID() + '.json'),
      JSON.stringify({ kind, session: ws.pending, at, observedAt: at, ticket, chain: false, ...fields })
    );
    ws.drain();
    return path.join(ws.inbox, ticket + '.reply');
  }
  return Object.assign(state, { ws, save, post });
}

test('PC captures the exact one-shot terms without a reservation or outstanding dialog', async (t) => {
  const { ws } = await setup(t);
  const d = ws.director;
  const revision = d.revision;
  for (const op of ['brief', 'start']) {
    const plan = await prepare(ws, op);
    const terms = d.consent(op, 1, (...args) => args, op === 'start' ? d.adaptation(d.facts()) : null);
    assert.equal(plan.detail, terms.join('\n\n'));
    assert.equal(plan.valid(), true);
    assert.equal(d.revision, revision);
    assert.ok(!d.pendingApproval && !d.active && !ws.flight.armed);
  }
  for (const op of ['arm', 'connect', 'save', 'stop']) await assert.rejects(prepare(ws, op));
  assert.equal(ws.journal.data.policy.charges.length, 0);
});

test('a restricted advice result is charged once and only approved vocabulary is returned', async (t) => {
  const x = await setup(t);
  const plan = await prepare(x.ws, 'brief');
  const pending = plan.run(allow);
  assert.equal((await plan.run(allow)).ok, false);
  const receipt = await pending;
  assert.equal(receipt.ok, true, receipt.summary);
  assert.match(receipt.summary, /근거 보강.*낮음/);
  assert.doesNotMatch(JSON.stringify(receipt), /비공개|측정|검색|인덱스/);
  assert.equal(plan.valid(), false);
  assert.equal(x.spawns.length, 1);
  const { argv, opts } = x.spawns[0];
  assert.ok(argv.includes('--restricted'));
  assert.equal(argv[argv.indexOf('--tools') + 1], '');
  assert.notEqual(opts.cwd, x.ws.cwd);
  assert.equal(x.ws.journal.data.policy.charges.length, 1);
  assert.equal(x.ws.meters.claude.spent, 1);
  assert.equal(x.ws.meters.codex.spent, 0);
  assert.equal(x.launches, 0);
});

test('a late model response cannot revive a revoked briefing or reuse an earlier result', async (t) => {
  const x = await setup(t);
  assert.equal((await (await prepare(x.ws, 'brief')).run(allow)).ok, true);
  let live = true;
  x.onReply = () => {
    live = false;
  };
  const receipt = await (await prepare(x.ws, 'brief')).run(() => live);
  assert.equal(receipt.ok, false);
  assert.doesNotMatch(receipt.summary, /근거 보강|비공개/);
  assert.equal(x.ws.journal.data.policy.charges.length, 2);
});

test('policy, work key, grant revision and consent parameters cannot drift', async (t) => {
  const { ws, save } = await setup(t);
  const d = ws.director;
  const first = await prepare(ws, 'start');
  await save();
  assert.equal(first.valid(), false);
  const second = await prepare(ws, 'brief');
  ws.journal.data.tasks.push({ title: '다른 일' });
  assert.equal(second.valid(), false);
  ws.journal.data.tasks.pop();
  const third = await prepare(ws, 'start');
  d.policy.level = 2;
  assert.equal(third.valid(), false);
  d.policy.level = 4;
  const fourth = await prepare(ws, 'start');
  const consent = d.consent.bind(d);
  d.consent = (op, limit, ask, bounds) =>
    consent(
      op,
      limit,
      (message, detail, label) => ask(message, detail, d.pendingApproval ? '다른 작업' : label),
      bounds
    );
  assert.equal(fourth.valid(), true);
  assert.equal((await fourth.run(allow)).ok, false);
  assert.equal(ws.journal.data.policy.charges.length, 0);
  assert.ok(!ws.pty && !d.pendingApproval && !d.active);
});

test('a lower intervention level and a lost account cannot launch a turn', async (t) => {
  const x = await setup(t, 2);
  await assert.rejects(prepare(x.ws, 'start'));
  const plan = await prepare(x.ws, 'brief');
  x.actor = { kind: 'personal' };
  assert.equal((await plan.run(allow)).ok, false);
  assert.equal(x.spawns.length, 0);
  assert.equal(x.ws.journal.data.policy.charges.length, 0);
  await assert.rejects(prepare(x.ws, 'brief'));
});

test('revocation during the asynchronous account probe prevents spawning or charging', async (t) => {
  const x = await setup(t);
  const plan = await prepare(x.ws, 'start');
  let live = true;
  x.onProbe = () => {
    live = false;
  };
  assert.equal((await plan.run(() => live)).ok, false);
  assert.equal(live, false);
  assert.equal(x.launches, 0);
  assert.equal(x.ws.journal.data.policy.charges.length, 0);
});

for (const op of ['start', 'brief']) {
  test(op + ' checks revocation again after charging, before the actual spawn', async (t) => {
    const x = await setup(t);
    const plan = await prepare(x.ws, op);
    const receipt = await plan.run(() => !x.ws.journal.data.policy.charges.length);
    assert.ok(!receipt.ok && receipt.held);
    assert.equal(x.launches + x.spawns.length, 0);
    assert.equal(x.ws.journal.data.policy.charges.length, 1);
    assert.ok(!x.ws.director.active && !x.ws.flight.armed);
  });
}

test('capabilities and current usage are required before reservation', async (t) => {
  const { ws } = await setup(t);
  const plan = await prepare(ws, 'brief');
  ws.cap.batch = false;
  await assert.rejects(prepare(ws, 'brief'));
  assert.equal(plan.valid(), false);
  ws.cap.batch = true;
  ws.flight.meter.rateLimit(ws.flight.clock());
  await assert.rejects(prepare(ws, 'start'));
  assert.equal(plan.valid(), false);
  assert.equal(ws.journal.data.policy.charges.length, 0);
});

async function start(t) {
  const x = await setup(t);
  const { ws } = x;
  ws.journal.data.learning.mode = 'off';
  x.generation = ws.generation;
  const plan = await prepare(ws, 'start');
  x.live = true;
  x.result = plan
    .run(() => x.live && ws.snapshot(false).routing.privateClaude)
    .then((result) => (x.receipt = result));
  await t.waitFor(() => assert.ok(ws.pty || x.receipt));
  assert.ok(ws.pty, JSON.stringify(x.receipt));
  assert.equal(x.receipt, undefined);
  assert.equal(ws.director.grant.left, 0);
  assert.equal(ws.flight.grant.left, 0);
  assert.equal(ws.generation, x.generation);
  assert.equal(x.launches, 1);
  assert.equal((await plan.run(allow)).ok, false);
  x.post('SessionStart');
  x.submit = () => x.post('UserPromptSubmit', { directorNonce: ws.flight.grant.initial.nonce });
  return x;
}

async function deliver(t) {
  const x = await start(t);
  const prompt = x.ws.pty.args.at(-1);
  assert.ok(!prompt.includes(goal) && !prompt.includes(direction));
  const first = JSON.parse(await hook(x.ws, 'UserPromptSubmit', { prompt }));
  assert.ok(first.hookSpecificOutput.additionalContext.includes(direction));
  // A mailbox reply alone does not prove that the hook wrote the instruction.
  await t.waitFor(() => assert.ok(x.ws.director.grant?.monitor?.delivered), { timeout: 5000 });
  assert.equal(x.receipt, undefined);
  return x;
}

function hook(ws, kind, fields = {}) {
  return new Promise((resolve, reject) => {
    const args = [require.resolve('../src/core/hook.cjs'), ws.inbox, 'observe'];
    const child = execFile(process.execPath, args, { timeout: 6000 }, (err, out) =>
      err ? reject(err) : resolve(out)
    );
    child.stdin.end(JSON.stringify({ hook_event_name: kind, session_id: ws.pending, ...fields }));
  });
}

test(
  'a launched PTY is not a completion, only a verified final Stop ends the turn',
  { timeout: 15000 },
  async (t) => {
    const x = await deliver(t);
    x.post('PostToolUse', { tool: 'Edit' });
    x.post('PostToolUse', { tool: 'Read' });
    assert.equal(x.receipt, undefined);
    assert.equal(await hook(x.ws, 'Stop'), '');
    const receipt = await x.result;
    assert.equal(receipt.ok, true, receipt.summary);
    assert.match(receipt.summary, /도구 2회.*편집 도구 1회.*실패 0회.*달성 여부는 확인되지/);
    assert.doesNotMatch(receipt.summary, /인덱스|검색|Edit|Read/);
    assert.equal(x.ws.journal.data.policy.charges.length, 1);
    assert.equal(x.ws.generation, x.generation);
    assert.ok(!x.ws.flight.armed && !x.ws.director.active);
  }
);

test('a changed work key after PTY startup prevents sending the actual instruction', async (t) => {
  const x = await start(t);
  x.ws.journal.data.tasks.push({ title: '다른 업무' });
  const reply = x.submit();
  const receipt = await x.result;
  assert.ok(!receipt.ok && receipt.held);
  assert.equal(fs.statSync(reply).size, 0);
});

test(
  'revocation while Flight verifies the first hook suppresses the instruction',
  { timeout: 5000 },
  async (t) => {
    const x = await start(t);
    x.onProbe = () => {
      x.live = false;
    };
    const reply = x.submit();
    const receipt = await x.result;
    assert.equal(receipt.ok, false);
    assert.match(receipt.summary, /전달을 확인하지 못/);
    assert.equal(fs.statSync(reply).size, 0);
    assert.equal(x.ws.journal.data.policy.charges.length, 1);
  }
);

test('revocation while the authorized turn is running ends monitoring without killing the PTY', async (t) => {
  const x = await deliver(t);
  x.live = false;
  x.ws.director.tick();
  const receipt = await x.result;
  assert.equal(receipt.ok, false);
  assert.match(receipt.summary, /전달했지만.*종료를 확인하지 못/);
  assert.ok(x.ws.pty && !x.ws.flight.armed && !x.ws.director.active);
});

for (const [kind, fields, expected] of [
  ['PermissionRequest', {}, /권한.*승인하지/],
  ['StopFailure', {}, /오류/],
  ['Interrupt', {}, /중단/],
  ['Stop', { chain: true }, /종료를 확인하지 못/],
  ['Stop', { halt: true }, /완료 또는 판단 요청/],
]) {
  test('no false success for ' + kind + ' ' + JSON.stringify(fields), { timeout: 15000 }, async (t) => {
    const x = await deliver(t);
    x.post(kind, fields);
    const receipt = await x.result;
    assert.equal(receipt.ok, false);
    assert.equal(!!receipt.held, kind !== 'StopFailure');
    assert.equal(x.ws.generation, x.generation);
    assert.match(receipt.summary, expected);
    assert.equal(x.ws.journal.data.policy.charges.length, 1);
  });
}

test('a failed tool is included in the validated turn receipt', { timeout: 15000 }, async (t) => {
  const x = await deliver(t);
  x.post('PostToolUseFailure', { tool: 'Bash' });
  x.post('Stop');
  const receipt = await x.result;
  assert.equal(receipt.ok, false);
  assert.match(receipt.summary, /도구 1회.*실패 1회/);
});
