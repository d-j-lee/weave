'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { Flight } = require('../src/core/flight.cjs');
const { Meter } = require('../src/core/meter.cjs');
const R = require('../src/core/runway.js');

// The cipher double lets us inspect the checkpoint at the host storage boundary.
function setup(t, { used = 25, provider = 'claude', single = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-history-'));
  const inbox = path.join(dir, 'hooks');
  const records = path.join(dir, 'records');
  fs.mkdirSync(records);
  require('../src/core/hook-inbox.cjs').create(inbox);
  let now = 1800000000000,
    writes = 0;
  const meter = new Meter(provider);
  meter.single = single;
  const sample = (five) => {
    const rate = (value, minutes) => ({
      used_percentage: value,
      minutes,
      resets_at: Math.floor(now / 1000) + minutes * 60,
    });
    meter.sample(
      {
        five_hour: rate(five, 300),
        ...(single ? {} : { seven_day: rate(10, 10080) }),
      },
      now
    );
  };
  sample(used);
  const data = { session: randomUUID(), goal: 'PRIVATE 목표', policy: { limit: 50, charges: [] } };
  const ws = {
    journal: { file: path.join(records, 'state'), data },
    provider,
    seen: true,
    pty: {},
    phase: 'ready',
    inbox,
    auto: {},
    coach: { current: {} },
    batch: {},
    validation: {},
    helpers: new Map(),
    update() {},
    consume(kind, team, onDebit) {
      onDebit?.();
      return true;
    },
    start() {
      ws.pty = {};
    },
  };
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString(s) {
      writes++;
      return Buffer.from(Buffer.from(s).toString('base64'));
    },
    decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
  };
  const open = (provider = ws.provider) =>
    new Flight(provider === ws.provider ? ws : { ...ws, provider }, meter, cipher, () => now);
  const f = open();
  ws.pty.kill = () => {
    ws.pty = null;
    f.exited();
  };
  f.enabled = true;
  t.after(() => {
    f.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const arm = (options = {}) =>
    f.arm(
      {
        ...R.defaults(),
        direction: 'PRIVATE 작업 지시',
        fallback: 'PRIVATE 예외 처리',
        ...options,
      },
      () => true
    );
  const fire = (kind, extra = {}) =>
    f.observe({
      kind,
      session: data.session,
      chain: false,
      idle: true,
      at: now,
      ticket: randomUUID(),
      ...extra,
    });
  const read = () => JSON.parse(cipher.decryptString(fs.readFileSync(f.file)));
  const write = (obj) => fs.writeFileSync(f.file, cipher.encryptString(JSON.stringify(obj)));
  const tick = (ms) => {
    now += ms;
    f.tick();
  };
  return {
    f,
    arm,
    fire,
    data,
    open,
    sample,
    meter,
    read,
    write,
    tick,
    writes: () => writes,
    history: () => f.snapshot().history,
  };
}

test('record pre-reservation evidence and ongoing intent, with no additional saves per tool', (t) => {
  const { f, arm, fire, history, writes, data, read } = setup(t);
  arm();
  assert.deepEqual(f.snapshot().intent, {
    failed: false,
    handled: false,
    progress: true,
    reduced: false,
    finish: false,
  });
  fire('UserPromptSubmit', { prompt: 'PRIVATE input' });
  for (let i = 0; i < 8; ++i) fire('PostToolUse', { tool: 'Read', output: 'PRIVATE terminal' });
  assert.equal(writes(), 2);
  for (let i = 0; i < 6; ++i) fire('PostToolUse', { tool: 'Write' });
  assert.equal(writes(), 8);
  assert.deepEqual(
    history().map((x) => x.kind),
    ['arm', 'start']
  );
  assert.equal(fire('Stop').decision, 'block');
  const row = history().at(-1);
  assert.equal(row.kind, 'normal');
  assert.equal(row.steps, 14);
  assert.equal(row.left, 2);
  assert.deepEqual(row.rows[0], { status: 'fresh', left: 75, need: 23, short: 18 });
  assert.equal(f.view().rows[0].left, 67);
  assert.equal(f.snapshot().intent.progress, false);
  fire('Stop', { chain: true });
  assert.equal(history().at(-1).reason, 'noProgress');
  assert.equal(f.snapshot().intent, null);
  assert.deepEqual(read().history, history());
  assert(!JSON.stringify(history()).includes(data.session));
  assert.doesNotMatch(JSON.stringify(history()), /PRIVATE|Write|Read|\.flight|ticket/);
  assert(!Object.hasOwn(f.snapshot().point, 'history'));
  assert(!fs.readFileSync(f.file, 'utf8').includes('history'));
  assert.deepEqual(fs.readdirSync(path.dirname(f.file)), [path.basename(f.file)]);
});

test('distinguish a short verification, a one-time fallback and permission or limit stops', (t) => {
  const s = setup(t, { used: 79 });
  s.arm({ wake: true });
  s.fire('UserPromptSubmit');
  s.fire('Stop');
  assert.equal(s.history().at(-1).kind, 'short');
  assert.equal(s.history().at(-1).rows[0].left, 21);
  assert.equal(s.f.snapshot().intent.reduced, true);
  s.fire('PermissionRequest');
  assert.equal(s.history().at(-1).reason, 'permission');
  const x = setup(t);
  x.arm();
  x.fire('UserPromptSubmit');
  x.fire('PostToolUseFailure', { tool: 'Edit' });
  assert.equal(x.f.snapshot().intent.failed, true);
  x.fire('Stop');
  assert.equal(x.history().at(-1).kind, 'fallback');
  assert.equal(x.history().at(-1).failures, 1);
  assert.deepEqual(x.f.snapshot().intent, {
    failed: false,
    handled: true,
    progress: false,
    reduced: false,
    finish: true,
  });
  x.fire('StopFailure', { limited: true });
  assert.equal(x.history().at(-1).reason, 'limit');
  assert.equal(x.history().at(-1).level, 'limited');
  assert.equal(x.f.snapshot().intent, null);
});

test('pause, probe and actual resumed decision are distinct even when the probe fails', (t) => {
  for (const refreshed of [true, false]) {
    const x = setup(t);
    x.arm({ wake: true });
    x.fire('UserPromptSubmit');
    x.sample(94);
    x.fire('PostToolUse', { tool: 'Read' });
    x.fire('PostToolUse', { tool: 'Read' });
    x.fire('Stop');
    const wakeAt = x.f.wakeAt;
    assert.equal(x.history().at(-1).wakeAt, wakeAt);
    x.tick(8100);
    x.tick(wakeAt - x.f.clock() + 100);
    assert.deepEqual(
      x.history().map((a) => a.kind),
      ['arm', 'start', 'warning', 'cooldown', 'parking', 'parked', 'probe']
    );
    assert.equal(x.history().at(-1).rows[0].left, null);
    x.fire('SessionStart');
    x.fire('UserPromptSubmit');
    if (refreshed) {
      x.sample(4);
      x.f.grant.refreshed = true;
    }
    const next = x.fire('Stop');
    const last = x.history().at(-1);
    if (refreshed) {
      assert.equal(next.decision, 'block');
      assert.equal(last.kind, 'resume');
      assert.equal(last.rows[0].left, 93); // Includes the pending 3-point probe.
      assert.equal(last.left, 2);
    } else {
      assert.equal(next, undefined);
      assert.equal(last.kind, 'hold');
      assert.equal(last.reason, 'freshness');
      assert.equal(last.left, 3);
    }
  }
});

test('newest 12 decisions only, retained across restart without authorizing a new run', (t) => {
  const x = setup(t, { used: 0 });
  x.arm({ max: 12, reserve: 5 });
  x.fire('UserPromptSubmit');
  for (let n = 0; n < 12; ++n) {
    x.fire('PostToolUse', { tool: 'Read' });
    assert.equal(x.fire('Stop', { chain: n > 0 }).decision, 'block');
  }
  x.fire('Stop', { chain: true });
  assert.equal(x.history().length, 12);
  assert.equal(x.history()[0].left, 9);
  assert.deepEqual(
    x
      .history()
      .slice(-3)
      .map((row) => row.kind),
    ['warning', 'short', 'hold']
  );
  assert.equal(x.history().at(-1).reason, 'exhausted');
  const restarted = x.open();
  assert.equal(restarted.status, 'saved');
  assert.equal(restarted.armed, false);
  assert.equal(restarted.snapshot().intent, null);
  assert.deepEqual(restarted.snapshot().history, x.history());
  restarted.forget();
  assert.deepEqual(restarted.snapshot().history, []);
  assert.deepEqual(x.open().snapshot().history, []);
});

test('history cannot cross project goals, provider files, session IDs or new authorizations', (t) => {
  const x = setup(t, { provider: 'codex', single: true });
  x.arm();
  x.fire('UserPromptSubmit');
  x.f.cancel('PRIVATE note');
  assert.equal(x.history().at(-1).reason, 'external');
  assert.equal(x.history().at(-1).rows.length, 1);
  assert.doesNotMatch(JSON.stringify(x.history()), /PRIVATE/);
  assert.deepEqual(x.open('claude').snapshot().history, []);
  const original = { ...x.data };
  x.data.goal = 'changed';
  assert.deepEqual(x.history(), []);
  assert.deepEqual(x.open().snapshot().history, []);
  x.data.goal = original.goal;
  x.data.session = randomUUID();
  assert.deepEqual(x.history(), []);
  x.arm();
  assert.deepEqual(
    x.history().map((x) => x.kind),
    ['arm']
  );
  assert.deepEqual(x.read().history, x.history());
});

test('legacy and invalid history never prevent checkpoint recovery or leak through point', (t) => {
  const x = setup(t);
  x.arm();
  x.f.cancel('done');
  const checkpoint = x.read();
  for (const corrupt of [
    (p) => delete p.history,
    (p) => (p.history = null),
    (p) => (p.history[0].note = 'PRIVATE'),
    (p) => (p.history.at(-1).reason = 'PRIVATE'),
    (p) => (p.history[0].kind = 'PRIVATE'),
    (p) => (p.history[0].rows[0].used = 50),
    (p) => (p.history[0].rows[0].left = -1),
    (p) => (p.history[0].rows[0].status = 'stale'),
    (p) => (p.history[0].rows[0].short = 'PRIVATE'),
    (p) => (p.history = Array(13).fill(p.history[0])),
  ]) {
    const row = structuredClone(checkpoint);
    corrupt(row);
    x.write(row);
    const restored = x.open().snapshot();
    assert.equal(restored.status, 'saved');
    assert.equal(restored.point.goal, x.data.goal);
    assert.deepEqual(restored.history, []);
    assert(!Object.hasOwn(restored.point, 'history'));
  }
});

test('stale observations retain the hold reason but no stale percentage', (t) => {
  const x = setup(t);
  x.arm();
  x.fire('UserPromptSubmit');
  x.tick(600000);
  x.fire('Stop');
  const row = x.history().at(-1);
  assert.equal(row.kind, 'hold');
  assert.equal(row.reason, 'freshness');
  assert(row.rows.every((r) => r.status === 'stale' && r.left === null));
});

test('a failed encrypted save cannot publish a decision that was never checkpointed', (t) => {
  const x = setup(t);
  x.arm();
  x.fire('UserPromptSubmit');
  const before = x.history();
  x.f.cipher = { isEncryptionAvailable: () => false };
  assert.throws(() => x.fire('Stop'));
  assert(!x.f.armed);
  assert.equal(x.f.status, 'error');
  assert.deepEqual(x.history(), before);
  assert.deepEqual(x.open().snapshot().history, before);
});

function profile(x, name = 'work', scope = 'work') {
  const w = x.f.ws;
  w.routing = {
    folder: 'project',
    settings: { scope, domain: scope === 'work' ? 'company.example' : '' },
    meterKey: () => 'PRIVATE-folder-' + name,
    privateClaude: true,
    assert() {},
    assertDirect() {
      assert.equal(scope, 'personal');
    },
  };
  w.coreAuthority = { pin: {}, unit: 'private' };
  w.account = { state: 'connected' };
}

test('a profile-bound checkpoint survives a round trip without disclosing it to other profiles or scopes', (t) => {
  const x = setup(t);
  profile(x);
  x.arm({ reserve: 23 });
  x.f.cancel('PRIVATE note');
  const file = x.f.file;
  assert.doesNotMatch(file, /PRIVATE|company\.example/);
  assert.doesNotMatch(JSON.stringify(x.read()), /PRIVATE-folder|company\.example/);
  for (const [name, scope] of [
    ['personal', 'personal'],
    ['work', 'personal'],
    ['alternative', 'work'],
  ]) {
    profile(x, name, scope);
    const other = x.open();
    assert.notEqual(other.file, file);
    assert.equal(other.snapshot().point, null);
    assert.deepEqual(other.config, R.defaults());
    assert.doesNotMatch(JSON.stringify(x.f.snapshot()), /PRIVATE/);
    assert.doesNotMatch(JSON.stringify(other.snapshot()), /PRIVATE/);
    other.dispose();
  }
  profile(x);
  const restored = x.open();
  assert.equal(restored.file, file);
  assert.equal(restored.armed, false);
  assert.equal(restored.config.reserve, 23);
  assert.equal(restored.snapshot().point.goal, x.data.goal);
  assert.deepEqual(restored.snapshot().history, x.history());
  assert.doesNotMatch(JSON.stringify(restored.snapshot()), /"scope"/);
  restored.dispose();
});

test('legacy and copied flight files never import directives into a routed context, erasure covers all scoped files', (t) => {
  const x = setup(t);
  const legacy = x.f.file;
  profile(x);
  x.arm();
  x.f.cancel('done');
  const saved = fs.readFileSync(x.f.file);
  const { scope, ...oldRecord } = x.read();
  fs.writeFileSync(legacy, x.f.cipher.encryptString(JSON.stringify(oldRecord)));
  const oldBytes = fs.readFileSync(legacy);
  profile(x, 'other');
  const next = x.open();
  assert.equal(next.status, 'hold');
  assert.equal(next.snapshot().point, null);
  assert(!next.config.direction);
  assert.deepEqual(fs.readFileSync(legacy), oldBytes);
  fs.writeFileSync(next.file, saved); // Still encrypted and valid, but owned by the previous profile.
  const corrupt = x.open();
  assert.equal(corrupt.status, 'error');
  assert.equal(corrupt.snapshot().point, null);
  corrupt.enabled = true;
  assert.throws(() => corrupt.arm({ ...R.defaults(), direction: '새 지시' }, () => true));
  assert.deepEqual(fs.readFileSync(next.file), saved);
  const codex = x.open('codex');
  const stale = codex.file + '.aaaaaaaaaaaaaaaa.tmp';
  fs.writeFileSync(stale, saved);
  const neighbor = x.f.file + '.keep';
  fs.writeFileSync(neighbor, 'leave');
  next.forget();
  for (const p of [next.file, legacy, x.f.file, stale]) assert(!fs.existsSync(p));
  assert.equal(fs.readFileSync(neighbor, 'utf8'), 'leave');
  next.dispose();
  corrupt.dispose();
  codex.dispose();
});

test('the personal Codex checkpoint ignores Claude profile names and stays hidden outside personal mode', (t) => {
  const x = setup(t, { provider: 'codex' });
  profile(x, 'default', 'personal');
  x.arm();
  x.f.cancel('done');
  profile(x, 'other', 'personal');
  const next = x.open();
  assert.equal(next.file, x.f.file);
  assert.equal(next.snapshot().point.goal, x.data.goal);
  x.f.ws.account = { state: 'changed' };
  assert.doesNotMatch(JSON.stringify(next.snapshot()), /PRIVATE/);
  for (const scope of ['work', 'unset']) {
    profile(x, 'work', scope);
    assert.doesNotMatch(JSON.stringify(next.snapshot()), /PRIVATE/);
    const blocked = x.open();
    assert.notEqual(blocked.file, next.file);
    assert.equal(blocked.point, undefined);
    assert.equal(blocked.config.direction, '');
    blocked.dispose();
  }
  profile(x, 'default', 'personal');
  assert.equal(next.snapshot().point.goal, x.data.goal);
  next.dispose();
});
