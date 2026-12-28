'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os'),
  crypto = require('node:crypto');
const R = require('../src/core/runway.js'),
  { Meter, holdDelegation } = require('../src/core/meter.cjs');
const { Workspace } = require('../src/core/workspace.cjs');
const work = require('../src/core/worklist.js');
const { Routing } = require('../src/core/routing.cjs');
const { config, relayBudget, replyWindow, hookTimeout } = require('../src/core/hook.cjs');
const { suspend } = require('../src/core/projects.cjs');
const { wakePrompt } = require('../src/core/flight.cjs');
const { launch } = require('../src/core/policy.cjs');
const now = () => Date.now();
const plan = {
  max: 3,
  reserve: 15,
  wake: true,
  direction: 'PRIVATE checkout · 작업 방향',
  fallback: '인덱스 경합만 조사',
};
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
  decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
};
const rate = (p, t) => ({ used_percentage: p, resets_at: Math.floor(t / 1000) });
const sample = (time, five = 25, seven = 50, delay = 1800000, week = 86400000) => ({
  five_hour: rate(five, time + delay),
  seven_day: rate(seven, time + week),
});
function setup(t, real = false, meter = new Meter()) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 자동 '));
  let elapsed = 0,
    start = now();
  const clock = () => (real ? now() : start + elapsed);
  const children = [];
  const spawnPty = (exe, args, opts) => {
    const p = {
      exe,
      args,
      opts,
      onExit(cb) {
        this.exit = cb;
      },
      onData() {},
      write() {
        throw Error('No PTY input allowed');
      },
      kill() {
        this.killed = true;
        this.exit({ exitCode: 1 });
      },
    };
    children.push(p);
    return p;
  };
  const construct = () =>
    new Workspace({
      base,
      cwd: base,
      bin: { claude: 'claude.exe', node: process.execPath },
      cap: { hooks: true, batch: true, review: true },
      send() {},
      ptyFactory: spawnPty,
      cipher,
      clock,
      meter,
    });
  const desk = construct();
  t.after(() => {
    desk.dispose();
    fs.rmSync(base, { recursive: true, force: true });
  });
  desk.setGoal('검증');
  desk.start({ cols: 100, rows: 20, protect: true });
  const id = desk.pending,
    fl = desk.flight;
  function post(kind, extras = {}) {
    const observedAt = clock();
    const name = observedAt + '-' + crypto.randomUUID() + '.json';
    fs.writeFileSync(
      path.join(desk.inbox, name),
      JSON.stringify({ kind, session: id, observedAt, ...extras })
    );
    desk.drain();
  }
  post('SessionStart');
  post('Meter', { rates: sample(clock()) });
  const arm = (opt = {}) => fl.arm({ ...plan, ...opt }, () => true);
  const fire = (kind, extra = {}) =>
    fl.observe({
      kind,
      session: id,
      ticket: crypto.randomUUID(),
      at: clock(),
      chain: false,
      idle: true,
      ...extra,
    });
  const begin = () => {
    arm();
    fire('UserPromptSubmit');
    fire('PostToolUse', { tool: 'Read' });
  };
  const advance = (ms) => {
    elapsed += ms;
    fl.tick();
  };
  return { desk, fl, children, clock, post, arm, fire, begin, advance, construct, id, meter };
}

test('a repeated status line is not a new usage observation until another API response', (t) => {
  const x = setup(t);
  x.post('Meter', { rates: sample(x.clock(), 30), api: 100 });
  const { at } = x.meter.windows.five_hour;
  x.advance(60000);
  x.post('Meter', { rates: sample(x.clock() - 60000, 30), api: 100 });
  assert.equal(x.meter.windows.five_hour.at, at);
  x.post('Meter', { rates: sample(x.clock() - 60000, 31), api: 180 });
  assert.equal(x.meter.windows.five_hour.at, at + 60000);
  assert.equal(x.meter.windows.five_hour.used, 31);
  // A cleared conversation restarts the total but still shows the old limits.
  x.advance(60000);
  x.post('Meter', { rates: sample(x.clock() - 120000, 31), api: 0 });
  assert.equal(x.meter.windows.five_hour.at, at + 60000);
  x.post('Meter', { rates: sample(x.clock() - 120000, 32), api: 40 });
  assert.equal(x.meter.windows.five_hour.used, 32);
});
test('pointer moves and scrolling over a full-screen TUI are not direct input, clicks and keys are', (t) => {
  const x = setup(t);
  const sent = [];
  x.children[0].write = (s) => sent.push(s);
  const mouse = (button, end = 'M') => '\x1b[<' + button + ';10;3' + end;
  // Move, move with modifiers, wheel up and down, several in one chunk, focus and a device reply.
  const quiet = [35, 39, 51, 64, 65, 69].map((b) => mouse(b));
  quiet.push(mouse(35) + mouse(35) + mouse(65), '\x1b[I', '\x1b[O', '\x1b[?1;2c');
  x.begin();
  for (const s of quiet) {
    x.desk.input(s);
    assert(x.fl.armed, JSON.stringify(s));
  }
  assert.deepEqual(sent, quiet);
  // Press, drag, release, a mixed chunk, Escape, Ctrl+C and text.
  for (const s of [mouse(0), mouse(32), mouse(0, 'm'), mouse(35) + 'x', '\x1b', '\x03', 'a', '\r']) {
    const y = setup(t);
    y.children[0].write = () => {};
    y.begin();
    y.desk.input(s);
    assert(!y.fl.armed, JSON.stringify(s));
  }
});
test('someone at the terminal keeps it open while a limit wait is about to close it', (t) => {
  for (const button of [35, 64, 65]) {
    const x = low(t);
    x.children[0].write = () => {};
    x.desk.input('\x1b[<' + button + ';10;3M');
    assert.equal(x.fl.armed, false);
    x.advance(8001);
    assert(!x.children[0].killed);
  }
  // A usage sample from a status line timer is not activity.
  const x = low(t);
  fs.writeFileSync(
    path.join(x.desk.inbox, x.clock() + '-' + crypto.randomUUID() + '.json'),
    JSON.stringify({ kind: 'Meter', session: x.id, rates: sample(x.clock(), 94) })
  );
  x.advance(8001);
  assert.equal(x.fl.status, 'parked');
});
test('an automatic return reopens the session in the mode it was approved in', async (t) => {
  for (const mode of ['auto', 'acceptEdits', '']) {
    const x = await managed(t);
    if (mode) x.post('Stop', { mode });
    x.park();
    await x.wake();
    const { args } = x.children[1];
    assert.equal(args[args.indexOf('--permission-mode') + 1], mode || 'default');
    assert.equal(args.at(-1), wakePrompt);
  }
  assert.throws(() => launch({ claude: 'c' }, crypto.randomUUID(), true, '', false, 'x', 'bypassPermissions'));
});
test("Claude Code's own helper after a turn does not interrupt the account check or the grant", (t) => {
  const x = setup(t, true);
  const stop = (agent_type) => {
    const r = spawnSync(process.execPath, [require.resolve('../src/core/hook.cjs'), x.desk.inbox, 'observe'], {
      input: JSON.stringify({
        hook_event_name: 'SubagentStop',
        session_id: x.id,
        agent_id: 'a29b34b5240eb24ef',
        agent_type,
        last_assistant_message: 'PRIVATE suggestion',
      }),
      encoding: 'utf8',
    });
    assert.equal(r.status, 0);
    return fs.readdirSync(x.desk.inbox).filter((name) => name.endsWith('.json'));
  };
  assert.deepEqual(stop(''), []);
  assert(!fs.existsSync(path.join(x.desk.inbox, 'observation.gap')));
  // A named subagent is session work and still arrives.
  const [name] = stop('Explore');
  assert.equal(JSON.parse(fs.readFileSync(path.join(x.desk.inbox, name), 'utf8')).kind, 'SubagentStop');
});
test('autopilot follows the session mode but never runs where permission checks can be skipped', (t) => {
  for (const mode of ['bypassPermissions', 'plan']) {
    const x = setup(t);
    assert(!x.children[0].args.includes('--permission-mode'));
    x.arm();
    assert.equal(x.fire('UserPromptSubmit', { mode }), undefined);
    assert(!x.fl.armed);
    assert.match(x.fl.note, /bypassPermissions/);
    // A mode entered during the turn stops it at the next event too.
    const y = setup(t);
    y.begin();
    assert.equal(y.fire('Stop', { mode }), undefined);
    assert(!y.fl.armed);
    x.post('PostToolUse', { tool: 'Read', mode });
    assert.throws(() => x.arm(), /bypassPermissions/);
    x.post('PostToolUse', { tool: 'Read', mode: 'auto' });
    x.arm();
    assert(x.fl.armed);
  }
});
test('an action refused by auto mode hands back instead of asking for another step', (t) => {
  const x = setup(t);
  x.begin();
  x.post('PermissionDenied', { tool: 'Bash', mode: 'auto' });
  assert(!x.fl.armed);
  assert.match(x.fl.note, /거부/);
  assert.equal(x.fire('Stop', { mode: 'auto' }), undefined);
  assert.equal(x.desk.journal.data.events.at(-1).kind, 'PermissionDenied');
});
test('the real hook reads the mode and stops a request Weave typed itself in an unsafe one', (t) => {
  const x = setup(t, true);
  const run = (fields) => {
    const r = spawnSync(process.execPath, [require.resolve('../src/core/hook.cjs'), x.desk.inbox, 'observe'], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: x.id, ...fields }),
      encoding: 'utf8',
    });
    assert.equal(r.status, 0);
    const [name] = fs.readdirSync(x.desk.inbox).filter((f) => f.endsWith('.json'));
    const file = path.join(x.desk.inbox, name);
    const event = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.unlinkSync(file);
    return { out: r.stdout && JSON.parse(r.stdout), mode: event.mode };
  };
  const { directorPrompt } = require('../src/core/hook.cjs');
  for (const prompt of [wakePrompt, directorPrompt(crypto.randomUUID())]) {
    for (const mode of ['bypassPermissions', 'plan']) {
      const { out, mode: seen } = run({ prompt, permission_mode: mode });
      assert.equal(out.decision, 'block');
      assert.equal(seen, mode);
    }
    assert.deepEqual(run({ prompt, permission_mode: 'auto' }), { out: '', mode: 'auto' });
  }
  // The user's own request is never blocked, and an unknown mode is not invented.
  assert.equal(run({ prompt: '직접 요청', permission_mode: 'bypassPermissions' }).out, '');
  assert.equal(run({ prompt: '직접 요청', permission_mode: 'future' }).mode, undefined);
});
test('reject malformed, expired, milliseconds, impossible or absent rate windows without extrapolation', () => {
  const t = now();
  for (const v of [
    undefined,
    {},
    { five_hour: rate(-1, t + 10000) },
    { five_hour: rate(101, t + 10000) },
    { five_hour: rate('4', t + 10000) },
    { five_hour: rate(4, t) },
    { five_hour: rate(4, t + 24 * 3600000) },
    { five_hour: { used_percentage: 2, resets_at: t } },
  ])
    assert.deepEqual(R.normalize(v, t), {});
  const m = new Meter();
  m.sample({ five_hour: rate(5, t + 20000) }, t);
  assert.equal(m.view(15, t).level, 'unknown');
  assert.throws(() => m.take('normal', 15, t));
});
test('respect both periods, strict boundary, multiple simultaneous holds and stale telemetry', () => {
  const t = now();
  for (const [five, week, state] of [
    [76, 20, 'normal'],
    [77, 10, 'short'],
    [82, 10, 'wait'],
    [2, 84, 'wait'],
    [10, 100, 'wait'],
  ]) {
    const m = new Meter();
    m.sample(sample(t, five, week), t);
    assert.equal(m.view(15, t).level, state);
  }
  const m = new Meter();
  m.sample(sample(t, 91, 95), t);
  assert.equal(m.view(15, t).wake, Math.floor((t + 86400000) / 1000) * 1000);
  const x = new Meter();
  x.sample(sample(t), t);
  assert.equal(x.view(15, t + 600000).level, 'unknown');
  assert.equal(x.view(15, t + 86400000).level, 'unknown');
});
test('debits do not vanish on a redraw or backwards sample and measured changes raise headroom', () => {
  const t = now(),
    m = new Meter();
  m.sample(sample(t, 74), t);
  m.take('normal', 15, t);
  assert.throws(() => m.take('short', 15, t));
  m.sample(sample(t, 42), t + 100);
  assert.equal(m.view(15, t + 100).rows[0].left, 18);
  m.sample(sample(t, 74), t + 200);
  assert.equal(m.view(15, t + 200).rows[0].pending, 8);
  m.sample(sample(t, 85), t + 300);
  assert.equal(m.view(15, t + 300).rows[0].pending, 0);
  assert.equal(m.view(15, t + 300).actions[0].estimate[0], 11);
});
test('a shared account pool arbitrates between simultaneous projects and main drafts', (t) => {
  const m = new Meter();
  m.sample(sample(now(), 78));
  const x = setup(t, true, m),
    y = setup(t, true, m);
  x.fl.guard('review');
  assert.throws(() => y.fl.guard('delegate'));
  assert.equal(y.fl.view().rows[0].pending, 3);
});
test('bad plans, missing Windows encryption or declined confirmation never arm', (t) => {
  const { fl, arm } = setup(t);
  for (const input of [
    { max: 0 },
    { reserve: 0 },
    { direction: '' },
    { fallback: 'a\0s' },
    { wake: 'no' },
    { direction: '관찰만' },
  ])
    assert.throws(() => arm(input));
  assert.equal(
    fl.arm(plan, () => false),
    false
  );
  assert(!fl.armed);
  fl.cipher = null;
  assert.throws(() => arm());
  assert(!fl.armed);
});
test('Stop follows only the matching session, budgets each step and rejects repeated stops', (t) => {
  const x = setup(t);
  x.begin();
  const answer = x.fire('Stop');
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /작업 방향/);
  assert.equal(x.fl.snapshot().remaining, 2);
  assert.deepEqual(
    x.desk.journal.data.policy.charges.map((v) => v.kind),
    ['turn']
  );
  assert.equal(x.fire('Stop', { chain: true }), undefined);
  assert.equal(x.fl.armed, false);
  assert.equal(x.desk.journal.data.policy.charges.length, 1);
  assert(!fs.readFileSync(x.desk.journal.file, 'utf8').includes('PRIVATE'));
  assert(!fs.readFileSync(x.fl.file, 'utf8').includes('PRIVATE'));
});
test('tool failure fallback, reduced turn and final stop cannot become an unbounded loop', (t) => {
  const x = setup(t);
  x.begin();
  x.fire('PostToolUseFailure');
  const d = x.fire('Stop');
  assert.match(d.reason, /인덱스 경합/);
  assert.match(d.reason, /한 가지만/);
  x.fire('PostToolUseFailure');
  assert.equal(x.fire('Stop', { chain: true }), undefined);
  assert.equal(x.fl.armed, false);
  assert.equal(x.fl.snapshot().point.failures, 2);
  const y = setup(t);
  y.arm({ fallback: '' });
  y.fire('UserPromptSubmit');
  y.fire('PostToolUseFailure');
  assert.equal(y.fire('Stop'), undefined);
  assert(!y.fl.armed);
});
test('approval, interruption, user change, different session, completion markers and global disarm stop the plan', (t) => {
  for (const [kind, detail] of [
    ['PermissionRequest'],
    ['Interrupt'],
    ['UserPromptSubmit'],
    ['Stop', { session: crypto.randomUUID() }],
    ['Stop', { halt: true }],
    ['Stop', { at: 0 }],
  ]) {
    const x = setup(t);
    x.begin();
    assert.equal(x.fire(kind, detail), undefined);
    assert(!x.fl.armed);
    assert.equal(x.desk.journal.data.policy.charges.length, 0);
  }
  const x = setup(t);
  x.begin();
  suspend([{ ws: x.desk }]);
  assert(!x.fl.armed);
  const y = setup(t);
  y.begin();
  y.desk.setGoal('변경');
  assert(!y.fl.armed);
});
function low(t) {
  const x = setup(t);
  x.begin();
  x.post('Meter', { rates: sample(x.clock(), 94) });
  assert.equal(x.fire('Stop'), undefined);
  assert.equal(x.fl.status, 'cooldown');
  return x;
}
async function managed(t, scope = 'work') {
  const x = setup(t);
  x.actor = Object.freeze({ kind: scope === 'work' ? 'company' : 'personal' });
  x.route = new Routing({
    base: x.desk.base,
    cwd: x.desk.cwd,
    exe: 'claude.exe',
    same: (a, b) => a === b && a.kind !== 'unknown',
    probe: async () => x.actor,
  });
  x.route.reset(Object.freeze({ scope, domain: 'corp.example', profile: '' }));
  await x.route.refresh();
  x.desk.routing = x.route;
  if (scope === 'unset') return x;
  x.desk.coreAuthority = x.route.pinClaude();
  require('../src/core/claude-owner.cjs').remember(x.desk, x.id);
  x.park = () => {
    x.begin();
    x.post('Meter', { rates: sample(x.clock(), 94) });
    x.fire('Stop');
    x.advance(8001);
    assert.equal(x.fl.status, 'parked');
    assert.equal(x.desk.pty, null);
  };
  x.wake = () => {
    x.advance(x.fl.wakeAt - x.clock() + 100);
    return x.fl.tick(); // simultaneous scheduler ticks must share one check
  };
  return x;
}

test('Claude recovery requires a classified login and does not serialize its proof', async (t) => {
  const unset = await managed(t, 'unset');
  assert.throws(() => unset.arm(), /업무 범위/);
  assert.throws(() => unset.arm({ wake: false }), /업무 범위/);
  const missing = await managed(t);
  missing.desk.coreAuthority = null;
  assert.throws(() => missing.arm(), /로그인/);
  for (const scope of ['work', 'personal']) {
    const x = await managed(t, scope);
    x.park();
    const saved = cipher.decryptString(fs.readFileSync(x.fl.file));
    assert.doesNotMatch(saved, /authority|corp\.example|"pin"/);
    let checks = 0;
    x.route.probe = async () => {
      checks++;
      return x.actor;
    };
    await x.wake();
    assert.equal(checks, 1);
    assert.equal(x.fl.status, 'waking');
    assert.equal(x.children.length, 2);
    assert.equal(x.children[1].args.at(-1), wakePrompt);
    assert.equal(x.desk.journal.data.policy.charges.length, 1);
  }
});

test('Gmail, a different company login or missing identity at reset prevent launch and both debits', async (t) => {
  for (const kind of ['personal', 'company', 'unknown']) {
    const x = await managed(t);
    x.park();
    x.actor = Object.freeze({ kind });
    await x.wake();
    assert(!x.fl.armed);
    assert.match(x.fl.note, /계정/);
    assert.equal(x.meter.spent, 0);
    assert.equal(x.meter.waking, null);
    assert.equal(x.children.length, 1);
    assert.equal(x.desk.journal.data.policy.charges.length, 0);
    assert.equal(x.fl.point.wakes, 0);
    assert.equal(x.fl.point.session, x.id);
    assert.equal(x.fl.snapshot().point, null);
    assert.doesNotMatch(JSON.stringify(x.fl.snapshot()), /PRIVATE/);
  }
});

test('delayed login recheck never revives cancelled, late or quota-blocked recovery', async (t) => {
  for (const mode of ['cancel', 'late', 'limit', 'peer']) {
    const x = await managed(t);
    x.park();
    const probe = Promise.withResolvers();
    x.route.probe = () => probe.promise;
    const waking = x.wake();
    assert.equal(x.fl.status, 'parked');
    if (mode === 'cancel') x.fl.cancel('수동 해제');
    if (mode === 'late') x.advance(300001);
    if (mode === 'limit') x.meter.rateLimit(x.clock());
    if (mode === 'peer') x.meter.waking = x.clock() + 60000;
    probe.resolve(x.actor);
    await waking;
    assert.equal(x.fl.armed, mode === 'peer');
    assert.equal(x.meter.spent, 0);
    assert.equal(x.children.length, 1);
    assert.equal(x.desk.journal.data.policy.charges.length, 0);
  }
});

test('a refreshed login cannot rebind a live Claude session or its outstanding arm', async (t) => {
  const x = await managed(t);
  x.begin();
  x.actor = Object.freeze({ kind: 'company' });
  await x.route.refresh();
  assert.equal(x.fire('Stop'), undefined);
  assert(!x.fl.armed);
  assert.equal(x.desk.journal.data.policy.charges.length, 0);
  assert.throws(() => x.arm());
});

test('a classified Claude hook checks the login before sending direction or charging a follow-up', async (t) => {
  for (const kind of ['UserPromptSubmit', 'Stop']) {
    const x = await managed(t);
    if (kind === 'Stop') x.begin();
    else x.arm();
    x.advance(1);
    x.actor = Object.freeze({ kind: 'personal' });
    const ticket = crypto.randomUUID();
    x.post(kind, { ticket, at: x.clock(), chain: false, idle: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fs.readFileSync(path.join(x.desk.inbox, ticket + '.reply')).length, 0);
    assert(!x.fl.armed);
    assert.equal(x.desk.journal.data.policy.charges.length, 0);
    assert.equal(x.meter.spent, 0);
  }
});

test('verified Claude hook replies are single-use even when a new turn overtakes the check', async (t) => {
  for (const mode of ['valid', 'overtaken', 'queued', 'expired']) {
    const x = await managed(t);
    x.begin();
    x.advance(1);
    const probe = Promise.withResolvers();
    x.route.probe = () => probe.promise;
    const ticket = crypto.randomUUID();
    x.post('Stop', { ticket, at: x.clock(), chain: false, idle: true });
    assert.equal(x.desk.journal.data.policy.charges.length, 0);
    if (mode === 'overtaken')
      x.post('UserPromptSubmit', { ticket: crypto.randomUUID(), at: x.clock() });
    if (mode === 'queued')
      fs.writeFileSync(
        path.join(x.desk.inbox, Date.now() + '-' + crypto.randomUUID() + '.json'),
        JSON.stringify({ kind: 'PermissionRequest', session: x.id })
      );
    if (mode === 'expired') x.advance(relayBudget + 1);
    probe.resolve(x.actor);
    await new Promise((resolve) => setImmediate(resolve));
    const file = path.join(x.desk.inbox, ticket + '.reply');
    const replied = fs.existsSync(file) && fs.readFileSync(file).length > 0;
    assert.equal(replied, mode === 'valid');
    assert.equal(x.fl.armed, mode === 'valid');
    if (mode === 'queued') assert.equal(x.desk.phase, 'approval');
    assert.equal(x.desk.journal.data.policy.charges.length, mode === 'valid' ? 1 : 0);
  }
});

test('the hook timeout covers the reply window and the host decides early enough to collect', (t) => {
  const x = setup(t);
  for (const kind of ['Stop', 'UserPromptSubmit'])
    assert.equal(
      config(process.execPath, x.desk.inbox, true).hooks[kind][0].hooks[0].timeout,
      hookTimeout
    );
  // Node start and stdin get at least two seconds besides the 350 ms Stop delay.
  assert.ok(350 + replyWindow + 2000 <= hookTimeout * 1000);
  // The hook keeps the same 850 ms to poll, decrypt, print and confirm.
  assert.equal(replyWindow - relayBudget, 850);
});

test('an account check that takes three seconds still reaches the reply', async (t) => {
  for (const kind of ['UserPromptSubmit', 'Stop']) {
    const x = await managed(t);
    if (kind === 'Stop') x.begin();
    else x.arm();
    x.advance(1);
    const probe = Promise.withResolvers();
    x.route.probe = () => probe.promise;
    const ticket = crypto.randomUUID();
    x.post(kind, { ticket, at: x.clock(), chain: false, idle: true });
    x.advance(3000);
    probe.resolve(x.actor);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(fs.readFileSync(path.join(x.desk.inbox, ticket + '.reply')).length > 0, kind);
    assert.ok(x.fl.armed, kind);
  }
});

test('a request that misses its budget names where the time went', async (t) => {
  // A check that finishes late, and one that has not finished when the timer fires.
  for (const late of [true, false]) {
    const x = await managed(t);
    x.begin();
    x.advance(1);
    const probe = Promise.withResolvers();
    x.route.probe = () => probe.promise;
    const ticket = crypto.randomUUID();
    if (late) {
      x.post('Stop', { ticket, at: x.clock(), chain: false, idle: true });
      x.advance(relayBudget + 1);
      probe.resolve(x.actor);
      await new Promise((resolve) => setImmediate(resolve));
    } else {
      // Claimed 50 ms before the budget ends, so the real timer fires almost at once.
      // The event itself still happened after the grant began.
      x.advance(relayBudget);
      const at = x.clock() - relayBudget + 50;
      x.post('Stop', { ticket, at, observedAt: at, chain: false, idle: true });
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    assert(!x.fl.armed);
    assert.equal(x.desk.journal.data.policy.charges.length, 0);
    assert.match(
      x.fl.note,
      late
        ? /시간 초과.*\(이벤트 후 4\.\d초 · 수거·기록 0\.0초 · 계정 확인·대기 4\.\d초\)/
        : /시간 초과.*\(이벤트 후 4\.\d초 · 수거·기록 4\.\d초 · 계정 확인 미완료\)/
    );
    assert.equal(fs.readFileSync(path.join(x.desk.inbox, ticket + '.reply')).length, 0);
  }
});

test('on reset park only an idle session, reconnect once with its exact ID and require new data', (t) => {
  const x = low(t);
  x.advance(8001);
  assert.equal(x.fl.status, 'parked');
  assert(!x.desk.pty);
  x.advance(x.fl.wakeAt - x.clock() - 1);
  assert.equal(x.children.length, 1);
  x.advance(1200);
  assert.equal(x.children.length, 2);
  assert.equal(x.fl.status, 'waking');
  assert.deepEqual(x.children[1].args.slice(0, 2), ['--resume', x.id]);
  assert.equal(x.children[1].args.at(-1), wakePrompt);
  assert(!JSON.stringify(x.children[1].args).includes('PRIVATE'));
  x.post('SessionStart');
  x.fire('UserPromptSubmit');
  x.post('Meter', { rates: sample(x.clock(), 2, 51) });
  const next = x.fire('Stop');
  assert.equal(next.decision, 'block');
  assert.equal(x.desk.journal.data.policy.charges.length, 2);
  x.advance(5000);
  assert.equal(x.children.length, 2);
});
test('clock alone never replenishes the balance or launches a second recovery prompt', (t) => {
  const x = low(t);
  x.advance(8100);
  x.advance(1800000);
  x.post('SessionStart');
  x.fire('UserPromptSubmit');
  assert.equal(x.fire('Stop'), undefined);
  assert(!x.fl.armed);
  assert.equal(x.children.length, 2);
  x.advance(100000);
  assert.equal(x.children.length, 2);
});
test('stale timer, missing idle proof, live user activity, missing wake consent and a blocked week fail closed', (t) => {
  for (const reason of ['late', 'busy', 'input', 'manual', 'week']) {
    const x = setup(t);
    x.arm({ wake: reason !== 'manual' });
    x.fire('UserPromptSubmit');
    x.post('Meter', {
      rates: sample(x.clock(), 94, reason === 'week' ? 96 : 50, 1800000, 2 * 86400000),
    });
    x.fire('Stop', { idle: reason !== 'busy' });
    if (reason === 'input') x.fire('PostToolUse', { tool: 'Edit' });
    x.advance(reason === 'late' ? 40000 : 8500);
    assert(!x.fl.armed, reason);
    assert(!x.children[0].killed, reason);
  }
});
test('session hard limit always cancels and leaves an encrypted checkpoint without rearming on restart', (t) => {
  const x = setup(t);
  x.begin();
  x.post('StopFailure', { limited: true });
  assert.equal(x.fl.view().level, 'limited');
  assert(!x.fl.armed);
  x.desk.dispose();
  const other = x.construct();
  t.after(() => other.dispose());
  assert.equal(other.flight.status, 'saved');
  assert(!other.flight.armed);
  assert.equal(other.flight.snapshot().point.session, x.id);
  other.flight.forget();
  assert(!fs.existsSync(x.fl.file));
});
test('failed checkpoint commit cannot continue the turn', (t) => {
  const x = setup(t);
  x.begin();
  x.fl.cipher = { isEncryptionAvailable: () => false };
  assert.throws(() => x.fire('Stop'));
  assert(!x.fl.armed);
  assert.equal(x.fl.status, 'error');
});
test('untrusted status input only forwards time and usage fields, never paths or account state', (t) => {
  const x = setup(t, true);
  const cfg = config(process.execPath, x.desk.inbox, true);
  const input = JSON.stringify({
    session_id: x.id,
    rate_limits: sample(now(), 73),
    cwd: 'PRIVATE',
    transcript_path: 'PRIVATE',
  });
  const result = spawnSync(
    process.execPath,
    [require.resolve('../src/core/hook.cjs'), x.desk.inbox, 'meter'],
    { input, encoding: 'utf8' }
  );
  assert.equal(result.status, 0);
  assert.match(result.stdout, /5h 27% left/);
  assert(!result.stdout.includes('PRIVATE'));
  const [log] = fs.readdirSync(x.desk.inbox).filter((name) => name.endsWith('.json'));
  assert(!fs.readFileSync(path.join(x.desk.inbox, log), 'utf8').includes('PRIVATE'));
  x.desk.drain();
  assert.equal(x.meter.windows.five_hour.used, 73);
  assert.equal(config(process.execPath, 'sample').statusLine, undefined);
  assert.equal(cfg.statusLine.type, 'command');
});
test('real hook subprocess returns redacted context, synchronous Stop control and an explicit completion veto', async (t) => {
  const x = setup(t, true);
  x.arm();
  const invoke = async (kind, extra = {}) => {
    const cfg = config(process.execPath, x.desk.inbox, true).hooks[kind][0].hooks[0];
    const child = spawn(cfg.command, cfg.args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let value = '';
    child.stdout.on('data', (d) => (value += d.toString()));
    child.stdin.end(
      JSON.stringify({ hook_event_name: kind, session_id: x.id, prompt: 'SECRET_INPUT', ...extra })
    );
    await new Promise((r) => child.on('close', r));
    return value ? JSON.parse(value) : null;
  };
  const a = await invoke('UserPromptSubmit');
  assert.match(a.hookSpecificOutput.additionalContext, /작업 방향/);
  // Later words win, and what the person ruled out stays ruled out in a long session.
  assert.match(a.hookSpecificOutput.additionalContext, /달리 말했으면 그 말을 따르세요\. [^\n]*미뤄 둔 것은 [^\n]*계속 지키세요\. [^\n]*WEAVE_HOLD/);
  const b = await invoke('Stop', {
    stop_hook_active: false,
    last_assistant_message: 'SECRET_OUTPUT',
  });
  assert.equal(b.decision, 'block');
  assert.equal(
    await invoke('Stop', { stop_hook_active: true, last_assistant_message: 'WEAVE_DONE' }),
    null
  );
  assert.equal(x.fl.armed, false);
  assert(!JSON.stringify(x.desk.snapshot()).includes('SECRET_'));
});

test('diminishing mid-turn capacity produces a single checkpoint request per level and no automatic command', (t) => {
  const x = setup(t);
  x.begin();
  x.post('Meter', { rates: sample(x.clock(), 94) });
  assert(fs.existsSync(path.join(x.desk.inbox, 'reserve.low')));
  const msg = x.fire('PostToolUse', { tool: 'Read' });
  assert.equal(msg.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(msg.hookSpecificOutput.additionalContext, /미완료/);
  assert.equal(x.fire('PostToolUse', { tool: 'Read' }), undefined);
  x.fl.cancel('stop');
  assert(!fs.existsSync(path.join(x.desk.inbox, 'relay.active')));
  assert.equal(x.desk.journal.data.policy.charges.length, 0);
});
test('automatic helper budget guard runs before local charge and other reservations cannot compete', (t) => {
  const x = low(t);
  assert.equal(x.desk.consume('coach'), false);
  assert.equal(x.desk.journal.data.policy.charges.length, 0);
  assert.throws(() => x.desk.arm(true));
  assert.throws(() => x.desk.coach.reserve(1, () => true));
});
test('user intervention during work or the parking grace period wins over queued actions', (t) => {
  for (const x of [setup(t), low(t)]) {
    if (!x.fl.armed) x.begin();
    const sent = [];
    x.desk.pty.write = (s) => sent.push(s);
    x.desk.input('\x1b[1;2R');
    x.desk.input('\x1b[I');
    assert(x.fl.armed);
    x.desk.input('대신 이것부터');
    assert.equal(sent.at(-1), '대신 이것부터');
    assert(!x.fl.armed);
    x.advance(9400);
    assert(!x.children[0].killed);
  }
});
test('pressure blocks all automatic choices, and a delayed or unrelated sample cannot authorize work', (t) => {
  const x = setup(t);
  x.post('Meter', { rates: sample(x.clock(), 82) });
  assert(!x.fl.view().actions.some((a) => a.ok));
  x.advance(601000);
  x.post('Meter', { at: x.clock() - 601000, rates: sample(x.clock(), 91) });
  x.post('Meter', { session: crypto.randomUUID(), rates: sample(x.clock(), 97) });
  assert.equal(x.meter.windows.five_hour.used, 82);
  assert.throws(() => x.arm());
});
test('a mismatched wake sequence, unexpected tool or confirmed background job prevents continuation', (t) => {
  for (const scenario of ['missing', 'tool', 'background']) {
    const x = low(t);
    x.advance(8200);
    x.advance(1800000);
    x.post('SessionStart');
    if (scenario !== 'missing') x.fire('UserPromptSubmit');
    x.post('Meter', { rates: sample(x.clock(), 2, 51) });
    if (scenario === 'tool') x.fire('PostToolUse', { tool: 'Read' });
    assert.equal(x.fire('Stop', { background: scenario === 'background' }), undefined);
    assert(!x.fl.armed);
    assert.equal(x.desk.journal.data.policy.charges.length, 1);
  }
});
test('one plan crosses two windows, keeps the original session and stops at the approved wake count', (t) => {
  const x = setup(t);
  x.arm({ cycles: 2, days: 3 });
  x.fire('UserPromptSubmit');
  for (let round = 0; round < 3; round++) {
    x.fire('PostToolUse', { tool: 'Read' });
    x.post('Meter', { rates: sample(x.clock(), 92, 50 + round) });
    assert.equal(x.fire('Stop', { chain: round > 0 }), undefined);
    if (round === 2) break;
    assert.equal(x.fl.status, 'cooldown');
    x.advance(8100);
    x.advance(x.fl.wakeAt - x.clock() + 1100);
    assert.equal(x.children.at(-1).args[1], x.id);
    x.post('SessionStart');
    x.fire('UserPromptSubmit');
    x.post('Meter', { rates: sample(x.clock(), 2, 51 + round) });
    assert.equal(x.fire('Stop').decision, 'block');
    assert.equal(x.fl.snapshot().wakesLeft, 1 - round);
  }
  assert(!x.fl.armed);
  assert.equal(x.children.length, 3);
  assert.equal(x.desk.journal.data.policy.charges.length, 4);
  assert.equal(x.fl.point.wakes, 2);
});
test('short verification can hand off on low usage and resume once with fresh evidence', (t) => {
  const meter = new Meter();
  meter.sample(sample(now(), 79));
  const x = setup(t, false, meter);
  x.begin();
  assert.match(x.fire('Stop').reason, /한 가지만/);
  x.fire('PostToolUse', { tool: 'Read' });
  assert.equal(x.fire('Stop', { chain: true }), undefined);
  assert.equal(x.fl.status, 'cooldown');
  x.advance(8400);
  x.advance(x.fl.wakeAt - x.clock() + 1500);
  x.post('SessionStart');
  x.fire('UserPromptSubmit');
  x.post('Meter', { rates: sample(x.clock(), 3, 51) });
  assert.equal(x.fire('Stop').decision, 'block');
  assert.equal(x.fl.snapshot().remaining, 1);
});
test('explicit longer approvals cover a weekly boundary but never survive expiry or invalid settings', (t) => {
  const x = setup(t);
  for (const a of [{ days: 30 }, { cycles: 0 }, { days: 2 }, { cycles: 4 }])
    assert.throws(() => x.arm(a));
  x.arm({ days: 3 });
  x.fire('UserPromptSubmit');
  x.post('Meter', { rates: sample(x.clock(), 94, 96, 1800000, 2 * 86400000) });
  x.fire('Stop');
  const at = x.fl.wakeAt;
  assert(at - x.clock() > 86400000);
  x.advance(8100);
  x.advance(86400000);
  assert.equal(x.children.length, 1);
  x.advance(at - x.clock() + 200);
  assert.equal(x.children.length, 2);
  const y = setup(t);
  y.arm({ days: 3 });
  y.advance(3 * 86400000);
  assert(!y.fl.armed);
});

test('a long confirmation cannot arm on stale usage or a newly blocked session', (t) => {
  for (const reason of ['sleep', 'permission']) {
    const x = setup(t);
    assert.throws(() =>
      x.fl.arm(plan, () => {
        if (reason === 'sleep') x.advance(600001);
        else x.desk.phase = 'approval';
        return true;
      })
    );
    assert(!x.fl.armed);
    assert.equal(x.fl.snapshot().history.length, 0);
    assert.equal(x.desk.journal.data.policy.charges.length, 0);
  }
});

test('Claude probe holds its own share across reset before the next short turn', (t) => {
  for (const peer of [false, true]) {
    const x = low(t);
    x.advance(8100);
    const until = x.fl.wakeAt - x.clock() + 100;
    if (peer) x.meter.sample(sample(x.clock() + until, 81, 51), x.clock() + until);
    x.advance(until);
    assert.equal(x.fl.status, 'waking');
    x.post('SessionStart');
    x.fire('UserPromptSubmit');
    x.post('Meter', { rates: sample(x.clock(), 81, 51) });
    assert.equal(x.fl.view().rows[0].left, 16);
    assert.equal(x.fl.view().level, 'wait');
    assert.equal(x.fire('Stop'), undefined);
    assert(!x.fl.armed);
    assert.equal(x.desk.journal.data.policy.charges.length, 1);
    assert.equal(x.fl.snapshot().history.at(-1).kind, 'hold');
    assert.equal(x.fl.snapshot().history.filter((x) => x.kind === 'probe').length, 1);
    assert.equal(x.children.length, 2);
  }
});

function expectWake(x, id) {
  const compact = x.desk.entry('one', 0);
  const full = work.entry('one', x.desk.snapshot(), null, 0, x.clock());
  for (const row of [compact, full]) {
    assert.deepEqual(row.signals, [id]);
    assert.equal(row.target, 'flight');
    assert.equal(row.pulse.wakeAt, id === 'wake' ? x.fl.wakeAt : undefined);
    assert.doesNotMatch(JSON.stringify(row), /PRIVATE|intent|history|direction|receipt/);
  }
  assert.equal(compact.label, full.label);
  assert.deepEqual(compact.pulse, full.pulse);
}

test('an unverified reading cannot close the terminal for a scheduled reset', (t) => {
  for (const after of [false, true]) {
    const x = setup(t);
    x.begin();
    x.post('Meter', { rates: sample(x.clock(), 94) });
    x.meter.unverified = !after;
    x.fire('Stop');
    if (after) assert.equal(x.fl.status, 'cooldown');
    x.meter.unverified = true;
    if (after) expectWake(x, 'wakeChanged');
    x.advance(8100);
    assert(!x.fl.armed);
    assert(!x.children[0].killed);
  }
});

test('a hold released during cooldown can still park, a cancelled grant cannot', (t) => {
  for (const mode of ['before', 'retain', 'release', 'laterReset']) {
    const after = mode !== 'before';
    const claude = new Meter();
    claude.sample(sample(now(), after ? 77 : 80));
    const x = setup(t, false, claude);
    const codex = new Meter('codex');
    const at = x.clock();
    codex.sample(
      {
        five_hour: { ...rate(50, at + 1800000), minutes: 300 },
        seven_day: { ...rate(30, at + 86400000), minutes: 10080 },
      },
      at
    );
    x.begin();
    if (after) {
      assert.equal(x.fire('Stop').decision, 'block');
      x.fire('PostToolUse', { tool: 'Read' });
      x.fire('Stop', { chain: true });
      assert.equal(x.fl.status, 'cooldown');
      assert.equal(x.fl.view().wake, 0);
      assert.equal(x.fl.view().normalAt, x.fl.wakeAt);
      expectWake(x, 'wake');
    }
    x.advance(1000);
    let hold;
    if (mode === 'laterReset') {
      claude.sample(sample(x.clock(), 77, 50, 5400000), x.clock());
      assert(x.fl.view().normalAt > x.fl.wakeAt);
      expectWake(x, 'wakeChanged');
    } else {
      hold = holdDelegation({ claude, codex }, { claude: 1, codex: 3 }, 15, x.clock());
      assert.equal(x.fl.view().rows[0].held, 4);
      if (after) expectWake(x, 'wakeHeld');
      else x.fire('Stop');
      if (mode === 'release') {
        hold.release();
        expectWake(x, 'wake');
      }
    }
    assert(!x.children[0].killed);
    x.advance(7100);
    assert.equal(x.fl.status, mode === 'release' ? 'parked' : 'hold');
    assert.equal(!!x.children[0].killed, mode === 'release');
    if (mode === 'retain')
      assert.deepEqual(x.desk.entry('one', 0).signals, ['quota', 'wakeReview']);
    if (mode !== 'release') hold?.release();
    if (mode === 'retain' || mode === 'laterReset') {
      expectWake(x, 'wakeReview');
      assert.equal(x.desk.entry('one', 0).reserved, 0);
    } else assert(!x.fl.snapshot().wakeReview);
    assert.equal(x.fl.armed, mode === 'release');
    assert.equal(x.desk.journal.data.policy.charges.length, after ? 1 : 0);
  }
});

test('a cancelled return notice belongs only to the current idle session', (t) => {
  for (const transition of ['cancel', 'PermissionRequest', 'UserPromptSubmit', 'SessionEnd', 'arm']) {
    const x = low(t);
    if (transition === 'cancel') {
      x.fl.cancel('직접 중지');
      assert(!x.fl.snapshot().wakeReview);
      continue;
    }
    x.meter.sample(sample(x.clock(), 94, 50, 5400000), x.clock());
    x.advance(8100);
    assert.equal(x.fl.snapshot().wakeReview, true);
    assert.equal(x.desk.entry('one', 0).reserved, 0);
    if (transition === 'arm') {
      x.advance(5400000);
      x.meter.sample(sample(x.clock()), x.clock());
      x.arm();
    } else {
      x.post(transition);
      if (transition !== 'SessionEnd') x.post('Stop');
    }
    assert(!x.fl.snapshot().wakeReview);
    assert(!x.desk.entry('one', 0).signals?.includes('wakeReview'));
  }
});

test('a session the app closed and cannot come back to waits until someone speaks in it', async (t) => {
  const { entry, waits } = require('../src/core/worklist.js');
  const missed = ['stuck wakeMissed'];
  const all = (x) => {
    const row = x.desk.entry('one', 0);
    // The page of the project judges by its own copy, and has to say the same.
    assert.deepEqual(entry('one', x.desk.snapshot()).signals, row.signals);
    return waits([row]).map((r) => (r.kind === 'done' ? r.kind : r.kind + ' ' + r.signal));
  };
  const parked = async () => {
    const x = await managed(t);
    x.park();
    assert.deepEqual(all(x), [], 'It comes back by itself');
    return x;
  };
  // The computer slept through the time of the return.
  const late = await parked();
  late.advance(late.fl.wakeAt - late.clock() + 360000);
  assert.match(late.fl.note, /직접 복귀/);
  assert.deepEqual(all(late), missed);
  // What happens elsewhere changes nothing. The person starting it does.
  late.fl.cancel('전역 방향 변경');
  late.desk.holdClaude();
  assert.deepEqual(all(late), missed);
  const hand = low(t);
  hand.advance(8001);
  hand.advance(hand.fl.wakeAt - hand.clock() + 360000);
  assert.deepEqual(all(hand), missed);
  const { ptyFactory } = hand.desk;
  hand.desk.ptyFactory = () => {
    throw Error('File not found: claude.exe');
  };
  assert.throws(() => hand.desk.start({ cols: 100, rows: 25 }), /File not found/);
  assert.deepEqual(all(hand), missed, 'It is still closed');
  hand.desk.ptyFactory = ptyFactory;
  hand.desk.start({ cols: 100, rows: 25 });
  assert.deepEqual(all(hand), []);
  // Whatever keeps it away: another login, no program, no room for the record.
  const login = await parked();
  login.actor = Object.freeze({ kind: 'personal' });
  await login.wake();
  assert.deepEqual(all(login), missed);
  const gone = await parked();
  gone.desk.ptyFactory = () => {
    throw Error('File not found: claude.exe');
  };
  await gone.wake();
  assert.equal(gone.desk.pty, null);
  assert.deepEqual(all(gone), missed);
  const full = await parked();
  full.fl.cipher = {
    ...cipher,
    encryptString() {
      throw Error('disk');
    },
  };
  await full.wake();
  assert.deepEqual(all(full), missed);
  // It came back, was spoken to and came to an end. Nothing was missed, however
  // the approval ends after that.
  const back = await parked();
  await back.wake();
  assert.deepEqual(all(back), []);
  back.post('UserPromptSubmit');
  assert.deepEqual(all(back), []);
  back.fl.cancel('복귀 응답 시간 초과', 'timing');
  assert.deepEqual(all(back), []);
  back.post('Stop');
  assert.deepEqual(all(back), ['done']);
  // It opened, and its words never arrived.
  const mute = await parked();
  await mute.wake();
  mute.advance(600000);
  assert(!mute.fl.armed && mute.desk.pty);
  assert.deepEqual(all(mute), missed);
  mute.children[1].exit({ exitCode: 0 });
  assert.deepEqual(all(mute), missed);
  // The person gave it up. src/main.cjs says so.
  const over = await parked();
  over.fl.cancel('사용자가 자동 진행을 해제했습니다.');
  over.desk.left = false;
  assert.deepEqual(all(over), []);
});

test('a return notice cannot follow a checkpoint across restart or account change', async (t) => {
  const x = await managed(t, 'personal');
  x.begin();
  x.post('Meter', { rates: sample(x.clock(), 94) });
  x.fire('Stop');
  x.meter.sample(sample(x.clock(), 94, 50, 5400000), x.clock());
  x.advance(8100);
  assert(x.fl.snapshot().wakeReview);
  assert.doesNotMatch(cipher.decryptString(fs.readFileSync(x.fl.file)), /wakeReview/);
  const { Flight } = require('../src/core/flight.cjs');
  const reopened = new Flight(x.desk, x.meter, cipher, x.clock);
  assert.equal(reopened.status, 'saved');
  assert(!reopened.snapshot().wakeReview);
  reopened.dispose();
  x.actor = Object.freeze({ kind: 'personal' });
  await x.route.refresh();
  assert(!x.fl.snapshot().wakeReview);
  assert(!x.desk.entry('one', 0).signals?.includes('wakeReview'));
});

test('a stale reading refreshes the live cooldown even when level and reset are unchanged', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const x = low(t);
  x.meter.windows.five_hour.at = x.clock() - 599000;
  const updates = [];
  x.desk.send = (kind, s) => {
    if (kind === 'state') updates.push(s.flight);
  };
  t.mock.timers.tick(1000);
  expectWake(x, 'wake');
  updates.length = 0;
  x.advance(1000);
  t.mock.timers.tick(1000);
  assert.equal(updates.at(-1).view.level, 'wait');
  assert.equal(updates.at(-1).view.wake, x.fl.wakeAt);
  expectWake(x, 'wakeChanged');
  x.advance(7100);
  assert.equal(x.fl.status, 'hold');
  assert(!x.children[0].killed);
});

test('a pending confirmation is bound to the original PTY, generation, phase and scheduler', (t) => {
  for (const transition of ['pty', 'generation', 'phase', 'helper', 'disabled', 'backwards']) {
    const x = setup(t);
    const original = x.desk.pty;
    assert.throws(
      () =>
        x.fl.arm(plan, () => {
          if (transition === 'pty') x.desk.pty = {};
          if (transition === 'generation') x.desk.generation++;
          if (transition === 'phase') x.desk.phase = 'busy';
          if (transition === 'helper') x.desk.coach.arm = {};
          if (transition === 'disabled') x.fl.enabled = false;
          if (transition === 'backwards') x.advance(-1);
          return true;
        }),
      /세션이 바뀌었습니다/
    );
    x.desk.pty = original;
    x.desk.coach.arm = null;
    assert(!x.fl.armed);
    assert(!fs.existsSync(x.fl.file));
    assert.equal(x.meter.spent, 0);
  }
});

test('an expiring receipt, cancelled grant or peer limit during local debit cannot emit a follow-up', (t) => {
  for (const transition of ['late', 'cancel', 'quota', 'listener']) {
    const x = setup(t);
    x.begin();
    const consume = x.desk.consume.bind(x.desk);
    x.desk.consume = (...args) => {
      const ok = consume(...args);
      if (transition === 'late') x.fl.clock = () => x.clock() + 600001;
      if (transition === 'cancel') x.fl.cancel('사용자 중지');
      if (transition === 'quota') x.meter.rateLimit(x.clock());
      return ok;
    };
    if (transition === 'listener') {
      const once = () => {
        x.meter.listeners.delete(once);
        x.meter.rateLimit(x.clock());
      };
      x.meter.listeners.add(once);
    }
    assert.equal(x.fire('Stop'), undefined);
    assert.equal(x.meter.spent, Number(transition === 'listener'));
    assert.equal(x.desk.journal.data.policy.charges.length, 1);
    assert(!x.fl.armed);
  }
});

test('a clock reversal or an expired slot behind a peer cannot keep a live wake', (t) => {
  for (const transition of ['reversed', 'queue', 'during']) {
    const x = low(t);
    x.advance(8200);
    const delay = x.fl.wakeAt - x.clock();
    if (transition === 'reversed') x.advance(-8300);
    else if (transition === 'queue') {
      x.meter.waking = x.fl.wakeAt + 330000;
      x.advance(delay + 300001);
    } else {
      const consume = x.desk.consume.bind(x.desk);
      x.desk.consume = (...args) => {
        const ok = consume(...args);
        x.fl.clock = () => x.clock() + 300001;
        return ok;
      };
      x.advance(delay);
    }
    assert(!x.fl.armed);
    assert.equal(x.children.length, 1);
    assert.equal(x.meter.spent, 0);
    assert.equal(x.desk.journal.data.policy.charges.length, Number(transition === 'during'));
  }
});

test('parking rechecks the ten-minute observation boundary after writing the checkpoint', (t) => {
  for (const delay of [99, 100, 120]) {
    const x = low(t);
    x.meter.windows.five_hour.at = x.clock() - 591900;
    let before;
    x.fl.cipher = {
      ...cipher,
      encryptString(s) {
        if (JSON.parse(s).status === 'parking') {
          before = x.fl.view().rows[0].status;
          x.fl.clock = () => x.clock() + delay;
        }
        return cipher.encryptString(s);
      },
    };
    x.advance(8000);
    const fresh = delay < 100;
    assert.equal(before, 'fresh');
    assert.equal(x.fl.view().rows[0].status, fresh ? 'fresh' : 'stale');
    assert.equal(x.fl.status, fresh ? 'parked' : 'hold');
    assert.equal(x.fl.armed, fresh);
    assert.equal(!!x.children[0].killed, fresh);
    assert.equal(x.desk.pty, fresh ? null : x.children[0]);
    assert.equal(x.desk.journal.data.policy.charges.length, 0);
    const item = x.desk.entry('one', 0);
    assert.deepEqual(item.signals, fresh ? ['wake'] : ['quota', 'wakeReview']);
    assert.equal(item.pulse.wakeAt, fresh ? x.fl.wakeAt : undefined);
  }
});

test('parking requires uninterrupted observation before and after saving', (t) => {
  for (const transition of ['gap', 'lost', 'queued', 'sleep']) {
    const x = low(t);
    x.fl.cipher = {
      ...cipher,
      encryptString(s) {
        if (JSON.parse(s).status === 'parking') {
          if (transition === 'gap') fs.writeFileSync(path.join(x.desk.inbox, 'observation.gap'), '');
          else if (transition === 'lost') fs.unlinkSync(path.join(x.desk.inbox, 'observation.ready'));
          else if (transition === 'queued')
            fs.writeFileSync(
              path.join(x.desk.inbox, Date.now() + '-' + crypto.randomUUID() + '.json'),
              '{}'
            );
          else x.fl.clock = () => x.clock() + 1800000;
        }
        return cipher.encryptString(s);
      },
    };
    x.advance(8200);
    assert(!x.fl.armed);
    assert(!x.children[0].killed);
    assert.equal(x.desk.pty, x.children[0]);
  }
});

test('switching logins of the same kind cannot reveal or overwrite the original checkpoint', async (t) => {
  for (const scope of ['work', 'personal']) {
    const x = await managed(t, scope);
    const first = x.actor;
    x.begin();
    x.fl.cancel('PRIVATE note');
    const saved = fs.readFileSync(x.fl.file);
    x.actor = Object.freeze({ kind: first.kind });
    await x.route.refresh();
    x.desk.coreAuthority = x.route.pinClaude();
    assert.doesNotMatch(JSON.stringify(x.desk.snapshot().flight), /PRIVATE/);
    assert.throws(() => x.arm(), /로그인 계정/);
    const { Flight } = require('../src/core/flight.cjs');
    const second = new Flight(x.desk, x.meter, cipher, x.clock);
    assert.equal(second.status, 'hold');
    assert.equal(second.point, undefined);
    assert.equal(second.config.direction, '');
    second.dispose();
    assert.deepEqual(fs.readFileSync(x.fl.file), saved);
    x.actor = first;
    await x.route.refresh();
    const original = new Flight(x.desk, x.meter, cipher, x.clock);
    assert.equal(original.snapshot().config.direction, plan.direction);
    assert.equal(original.armed, false);
    original.dispose();
  }
});

test('the last project call permits precisely one Claude dispatch or reset probe', (t) => {
  for (const wake of [true, false]) {
    const x = setup(t);
    x.desk.journal.set({ policy: { strict: false, limit: 1, charges: [] } });
    x.begin();
    if (wake) {
      x.post('Meter', { rates: sample(x.clock(), 94) });
      x.fire('Stop');
      x.advance(8001);
      x.advance(x.fl.wakeAt - x.clock());
      assert.equal(x.children.length, 2);
      assert.equal(x.children[1].args.at(-1), wakePrompt);
      x.post('SessionStart');
      x.fire('UserPromptSubmit');
      x.post('Meter', { rates: sample(x.clock(), 2, 51) });
    } else {
      assert.equal(x.fire('Stop').decision, 'block');
      x.fire('PostToolUse', { tool: 'Read' });
    }
    assert.equal(x.fire('Stop', { chain: !wake }), undefined);
    assert.equal(x.desk.journal.data.policy.charges.length, 1);
    assert.equal(x.meter.spent, 1);
    assert(!x.fl.armed);
  }
});

test('a suspended checkpoint write never replies to an expired request or stop ticket', (t) => {
  for (const kind of ['UserPromptSubmit', 'Stop']) {
    const x = setup(t);
    if (kind === 'Stop') x.begin();
    else x.arm();
    x.fl.cipher = {
      ...cipher,
      encryptString(s) {
        if (JSON.parse(s).status === 'active') x.fl.clock = () => x.clock() + relayBudget;
        return cipher.encryptString(s);
      },
    };
    assert.equal(x.fire(kind), undefined);
    assert(!x.fl.armed);
    assert.equal(x.meter.spent, Number(kind === 'Stop'));
    assert.equal(x.desk.journal.data.policy.charges.length, Number(kind === 'Stop'));
  }
});
test('a prepared plan stays inactive while its question is open and commits only an unchanged session', (t) => {
  const { fl, desk } = setup(t);
  const active = fl.config;
  // The synchronous form cannot take an asynchronous answer. It declines.
  assert.equal(
    fl.arm({ ...plan }, async () => true),
    false
  );
  const request = fl.prepareArm({ ...plan });
  assert.equal(fl.config, active);
  assert(!fl.armed);
  desk.journal.set({ goal: '다른 목표' });
  assert.throws(() => fl.commitArm(request), /세션이 바뀌었습니다/);
  assert.equal(fl.config, active);
  assert(!fl.armed);
  assert(fl.commitArm(fl.prepareArm({ ...plan })));
  assert(fl.armed);
});
