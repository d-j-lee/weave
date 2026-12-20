'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { Workspace } = require('../src/core/workspace.cjs');
const { Routing } = require('../src/core/routing.cjs');
const { launchDirector } = require('../src/core/director-launch.cjs');
const { directorPrompt } = require('../src/core/hook.cjs');

const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
  decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
};
const goal = '비공개 목표';
const direction = '비공개 방향\n' + '가'.repeat(2392);

async function setup(t, runtime = false) {
  const base = fs.mkdtempSync(path.join(tmpdir(), 'Weave 시작 '));
  let offset = 0;
  const clock = () => Date.now() + offset;
  const actor = Object.freeze({ kind: 'company' });
  const routing = new Routing({
    base,
    cwd: base,
    exe: 'claude.exe',
    same: (a, b) => a === b && a.kind !== 'unknown',
    probe: async () => actor,
  });
  routing.reset(Object.freeze({ scope: 'work', domain: 'corp.example', profile: '' }));
  await routing.refresh();
  const authority = routing.pinClaude();
  const children = [];
  const w = new Workspace({
    base,
    cwd: base,
    bin: { claude: 'claude.exe', node: process.execPath },
    cap: { hooks: true, batch: true },
    send() {},
    ptyFactory(exe, args, opts) {
      const p = {
        exe,
        args,
        opts,
        onExit(fn) {
          this.exit = fn;
        },
        onData() {},
        write() {
          assert.fail('No PTY input');
        },
        kill() {
          this.exit({ exitCode: 0 });
        },
      };
      children.push(p);
      return p;
    },
    cipher,
    clock,
    routing,
  });
  const x = { w, children, routing, actor, dispatched: 0, gates: 0, hold: '' };
  if (!runtime)
    w.director.beforeTurn = (e) => {
      assert.equal(e.kind, 'Stop');
      x.gates++;
      return x.hold;
    };
  t.after(() => {
    w.dispose();
    fs.rmSync(base, { recursive: true, force: true });
  });
  w.setGoal(goal);
  const sample = (used = 10) => {
    const rate = { used_percentage: used, resets_at: Math.floor(clock() / 1000) + 900 };
    w.flight.meter.sample({ five_hour: rate, seven_day: rate }, clock());
  };
  sample();
  const options = {
    authority,
    max: 3,
    reserve: 15,
    direction,
    level: 4,
    until: clock() + 3600000,
    valid: () => true,
    onDispatch: () => {
      x.dispatched++;
    },
  };
  const launch = (overrides) => launchDirector(w, { ...options, ...overrides });
  function post(kind, fields = {}) {
    const observedAt = clock();
    const filename = observedAt + '-' + randomUUID() + '.json';
    fs.writeFileSync(
      path.join(w.inbox, filename),
      JSON.stringify({ kind, session: w.pending, observedAt, ...fields })
    );
    w.drain();
  }
  function fire(kind, fields = {}) {
    return w.flight.observe({
      kind,
      session: w.pending,
      ticket: randomUUID(),
      at: clock(),
      chain: false,
      ...fields,
    });
  }
  const advance = (ms) => {
    offset += ms;
  };
  const command = (op, fields) =>
    w.director.command({ op, revision: w.director.revision, ...fields }, () => true);
  return Object.assign(x, { sample, launch, options, post, fire, advance, command });
}

// Exercise the real one-shot Node helper and encrypted host reply. Claude
// itself is a fixture, not a live provider, native Windows or billing test.
function hook(w, kind, fields) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      require.resolve('../src/core/hook.cjs'),
      w.inbox,
      'observe',
    ]);
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (s) => {
      out += s;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(Error('Hook exit ' + code));
      else resolve(out);
    });
    child.stdin.end(JSON.stringify({ hook_event_name: kind, session_id: w.pending, ...fields }));
  });
}

test('Claude receives only an inert launch request, then one privately bound direction and one follow-up', async (t) => {
  const x = await setup(t);
  const { w } = x;
  assert.equal(await x.launch({ max: 2 }), true);
  assert.equal(x.dispatched, 1);
  assert.equal(w.flight.meter.spent, 1);
  assert.equal(w.flight.grant.left, 1);
  const { args, exe, opts } = w.pty;
  const nonce = w.flight.grant.initial.nonce;
  assert.equal(exe, 'claude.exe');
  assert.deepEqual(args.slice(0, 5), [
    '--session-id',
    w.pending,
    '--permission-mode',
    'default',
    '--settings',
  ]);
  assert.equal(args.at(-1), directorPrompt(nonce));
  assert.doesNotMatch(JSON.stringify([args, opts.env, fs.readFileSync(args[5], 'utf8')]), /비공개/);
  assert.ok(fs.existsSync(path.join(w.inbox, 'relay.active')));
  x.post('SessionStart');
  const raw = await hook(w, 'UserPromptSubmit', { prompt: args.at(-1) });
  const ctx = JSON.parse(raw).hookSpecificOutput.additionalContext;
  assert.ok(ctx.includes(goal) && ctx.includes(direction));
  assert.equal(w.flight.grant.initial, undefined);
  assert.doesNotMatch(
    cipher.decryptString(fs.readFileSync(w.flight.file)),
    /비공개 방향|nonce|authority/
  );
  assert.ok(!JSON.stringify(w.journal.data).includes(nonce));
  x.post('PostToolUse', { tool: 'Read' });
  const follow = JSON.parse(await hook(w, 'Stop', {}));
  assert.equal(follow.decision, 'block');
  assert.ok(follow.reason.includes(direction));
  assert.equal(x.gates, 1);
  assert.equal(x.fire('Stop', { chain: true }), undefined);
  assert.equal(w.flight.armed, false);
  assert.equal(w.journal.data.policy.charges.length, 2);
  assert.equal(w.flight.meter.spent, 2);
});

test('same conversation can consume the final project turn without a second debit', async (t) => {
  const { w, launch, post, fire } = await setup(t);
  const id = randomUUID();
  require('../src/core/claude-owner.cjs').remember(w, id);
  w.journal.set({ session: id, policy: { limit: 1, strict: false, charges: [] } });
  await launch({ level: 3, resume: true, max: 1 });
  assert.deepEqual(w.pty.args.slice(0, 2), ['--resume', id]);
  post('SessionStart');
  const directorNonce = w.flight.grant.initial.nonce;
  assert.ok(fire('UserPromptSubmit', { directorNonce }).hookSpecificOutput);
  assert.equal(fire('Stop'), undefined);
  assert.equal(w.flight.armed, false);
  assert.equal(w.journal.data.policy.charges.length, 1);
});

test('missing consent, changed scope, unsupported mode or quota prevents any dispatch', async (t) => {
  const x = await setup(t);
  for (const input of [
    { valid: () => false },
    { authority: { ...x.options.authority } },
    { resume: true },
    { until: Date.now() - 1 },
    { level: 2 },
    { level: 3 },
    { wake: true },
    { max: 11 },
    { direction: '관찰만' },
    { direction: direction + 'extra' },
  ])
    await assert.rejects(x.launch(input));
  x.w.cap.hooks = false;
  await assert.rejects(x.launch());
  x.w.cap.hooks = true;
  x.sample(92);
  await assert.rejects(x.launch());
  x.routing.probe = async () => ({ kind: 'personal' });
  await assert.rejects(x.launch(), /계정/);
  assert.equal(x.w.flight.meter.spent, 0);
  assert.equal(x.children.length + x.dispatched, 0);
});

test('async account checks cannot survive consent, generation, goal, expiry or quota changes', async (t) => {
  for (const change of ['stop', 'generation', 'goal', 'expired', 'quota']) {
    const x = await setup(t);
    let allowed = true;
    x.routing.probe = async () => {
      if (change === 'stop') allowed = false;
      if (change === 'generation') x.w.generation++;
      if (change === 'goal') x.w.setGoal('새 목표');
      if (change === 'expired') x.advance(3600001);
      if (change === 'quota') x.sample(99);
      return x.actor;
    };
    await assert.rejects(x.launch({ valid: () => allowed }));
    assert.equal(x.children.length + x.dispatched, 0);
    assert.equal(x.w.flight.armed, false);
  }
});

test('competing launches cannot spend the same first turn twice', async (t) => {
  const x = await setup(t);
  const attempts = await Promise.allSettled([x.launch(), x.launch()]);
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1);
  assert.equal(x.children.length, 1);
  assert.equal(x.dispatched, 1);
  assert.equal(x.w.flight.meter.spent, 1);
});

test('missing, altered or replayed bootstrap never attaches authorization to another prompt', async (t) => {
  for (const name of ['changed', 'account', 'replay']) {
    const x = await setup(t);
    await x.launch();
    x.post('SessionStart');
    const prompt = x.w.pty.args.at(-1);
    if (name === 'account') x.routing.probe = async () => ({ kind: 'personal' });
    if (name === 'replay') assert.ok(await hook(x.w, 'UserPromptSubmit', { prompt }));
    const raw = await hook(x.w, 'UserPromptSubmit', {
      prompt: name === 'changed' ? '다른 내용 ' + prompt : prompt,
    });
    assert.equal(raw, '');
    assert.equal(x.w.flight.armed, false);
    assert.equal(x.w.flight.meter.spent, 1);
  }
});

test('startup timeout, unknown permission state or lost reserve cancels with no further turn', async (t) => {
  for (const event of ['expired', 'stale', 'session', 'permission', 'quota']) {
    const x = await setup(t);
    await x.launch();
    x.post('SessionStart');
    const directorNonce = x.w.flight.grant.initial.nonce;
    if (event === 'permission') x.post('PermissionRequest');
    if (event === 'quota') x.sample(95);
    if (event === 'expired' || event === 'stale') x.advance(120001);
    if (event === 'expired') x.w.flight.tick();
    const session = event === 'session' ? randomUUID() : x.w.pending;
    assert.equal(x.fire('UserPromptSubmit', { session, directorNonce }), undefined);
    assert.equal(x.w.flight.armed, false);
    assert.equal(x.w.flight.meter.spent, 1);
  }
});

test('Director consensus gate runs before follow-up debit on new and already active sessions', async (t) => {
  for (const mode of ['new', 'ready', 'busy']) {
    const x = await setup(t);
    const { w, options, post } = x;
    if (mode === 'new') {
      await x.launch();
      post('SessionStart');
      x.fire('UserPromptSubmit', { directorNonce: w.flight.grant.initial.nonce });
    } else {
      w.start({ protect: true, cols: 100, rows: 20 }, undefined, options.authority);
      post('SessionStart');
      if (mode === 'busy') post('UserPromptSubmit');
      assert.ok(w.flight.arm(options, () => true, true));
      if (mode === 'ready') assert.ok(x.fire('UserPromptSubmit').hookSpecificOutput);
    }
    x.hold = '사용자와 합의 필요';
    x.advance(1);
    post('PostToolUse', { tool: 'Read' });
    assert.equal(x.fire('Stop'), undefined);
    assert.equal(x.gates, 1);
    assert.equal(w.flight.note, x.hold);
    assert.equal(w.flight.armed, false);
    assert.equal(w.flight.meter.spent, mode === 'new' ? 1 : 0);
  }
});

test('revocation between debit and spawn or before the first hook cannot deliver the direction', async (t) => {
  const x = await setup(t);
  let valid = true;
  await assert.rejects(
    x.launch({
      valid: () => valid,
      onDispatch: () => {
        valid = false;
      },
    })
  );
  assert.equal(x.children.length, 0);
  assert.equal(x.w.flight.armed, false);
  assert.equal(x.w.flight.meter.spent, 1);
  const { w, command, post } = await setup(t, true);
  await command('save', { goal, level: 4, direction });
  await command('start');
  assert.equal(w.flight.grant.owner, w.director.grant);
  const prompt = w.pty.args.at(-1);
  post('SessionStart');
  await command('stop');
  assert.equal(w.flight.armed, false);
  assert.equal(await hook(w, 'UserPromptSubmit', { prompt }), '');
  assert.equal(w.flight.meter.spent, 1);
});

test('the live Director connects the first turn and accounts for the same-session continuation', async (t) => {
  const { w, command, post } = await setup(t, true);
  await command('save', { goal, level: 4, direction });
  w.director.advise = async (_, { onDispatch }) => {
    onDispatch();
    return {
      action: 'continue',
      impact: 'low',
      consensus: false,
      goal,
      done: '근거 기록',
      current: '작업 전',
      remaining: '다음 단계',
      reason: '점검 필요',
      next: 'MODEL_TEXT',
    };
  };
  await command('arm', { limit: 3 });
  assert.ok(w.pty, w.director.note);
  assert.equal(w.director.grant.left, 1);
  assert.equal(w.flight.grant.left, 1);
  post('SessionStart');
  const raw = await hook(w, 'UserPromptSubmit', { prompt: w.pty.args.at(-1) });
  assert.ok(JSON.parse(raw).hookSpecificOutput.additionalContext.includes(direction));
  assert.doesNotMatch(raw, /MODEL_TEXT/);
  post('PostToolUse', { tool: 'Read' });
  const reply = await hook(w, 'Stop', {});
  assert.equal(JSON.parse(reply).decision, 'block');
  assert.doesNotMatch(reply, /MODEL_TEXT/);
  assert.equal(w.director.grant.left, 0);
  assert.equal(w.flight.grant.left, 0);
  post('Stop', { chain: true });
  assert.equal(w.director.armed, false);
  assert.equal(w.flight.armed, false);
});

test('investigation uses fixed wording and ends after one verification', async (t) => {
  const { w, launch, fire, post, advance } = await setup(t);
  await launch({ investigate: true, next: 'MODEL_TEXT' });
  post('SessionStart');
  const ctx = fire('UserPromptSubmit', { directorNonce: w.flight.grant.initial.nonce })
    .hookSpecificOutput.additionalContext;
  assert.match(ctx, /확인 전용/);
  assert.doesNotMatch(ctx, /MODEL_TEXT/);
  advance(1);
  post('PostToolUse', { tool: 'Read' });
  assert.ok(w.flight.armed);
  assert.equal(fire('Stop'), undefined);
  assert.equal(w.flight.armed, false);
  assert.equal(w.flight.meter.spent, 1);
});

test('joining a busy Claude session requires evidence from this turn and never creates another PTY', async (t) => {
  for (const evidence of [false, true]) {
    const { w, command, post, options, children, advance } = await setup(t, true);
    await command('save', { goal, level: 4, direction });
    w.start({ protect: true, cols: 100, rows: 20 }, undefined, options.authority);
    post('SessionStart');
    post('UserPromptSubmit');
    await command('arm', { limit: 1 });
    assert.equal(w.flight.grant?.owner, w.director.grant);
    assert.equal(w.flight.meter.spent, 0);
    advance(1);
    if (evidence) post('PostToolUse', { tool: 'Read' });
    const out = await hook(w, 'Stop', {});
    if (evidence) assert.ok(JSON.parse(out).reason.includes(direction));
    else assert.equal(out, '');
    assert.equal(w.flight.meter.spent, Number(evidence));
    assert.equal(children.length, 1);
  }
});

test('losing authorization during the shared meter notification suppresses the Stop reply', async (t) => {
  const { w, launch, fire, post, advance } = await setup(t);
  await launch();
  post('SessionStart');
  fire('UserPromptSubmit', { directorNonce: w.flight.grant.initial.nonce });
  advance(1);
  post('PostToolUse', { tool: 'Read' });
  assert.ok(w.flight.armed);
  w.flight.meter.listeners.add(() => w.flight.cancel('위임 해제'));
  assert.equal(fire('Stop'), undefined);
  assert.equal(w.flight.armed, false);
});
