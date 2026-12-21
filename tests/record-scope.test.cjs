'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { Workspace } = require('../src/core/workspace.cjs');
const { Routing } = require('../src/core/routing.cjs');
const { DirectorStore } = require('../src/core/director-store.cjs');
const { profileBinding, forgetOwners } = require('../src/core/record-scope.cjs');
const R = require('../src/core/runway.js');
const Codex = require('../src/core/codex-owner.cjs');

// Round-trip double for the host OS store. Never query a user's CLI or config.
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
  decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
};
const policy = { direction: '내부 회귀 검증', level: 4, revision: 3, history: [] };
function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-owner-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true, maxRetries: 4 }));
  return dir;
}

// Each child is a completely new host, including the process-local identity
// salt, verified actor table, workspace, journal, store and meter. Exercise the
// real parser and Routing. Only the CLI status read and the PTY are doubles.
async function host(base, scope, action) {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const path = require('node:path');
  const { randomUUID } = require('node:crypto');
  const { Workspace } = require('./src/core/workspace.cjs');
  const { Routing } = require('./src/core/routing.cjs');
  const { ProfileMeters } = require('./src/core/profile-meters.cjs');
  const R = require('./src/core/runway.js');
  const cipher = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s) => cipher.encryptString(s),
    decryptStringAsync: async (b) => ({ result: cipher.decryptString(b) }),
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
    decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
  };
  for (const k of Object.keys(process.env)) if (/^CLAUDE_|^ANTHROPIC_/i.test(k)) delete process.env[k];
  const account = {
    loggedIn: true,
    authMethod: 'claude.ai',
    apiProvider: 'firstParty',
    email: 'test.private@' + (scope === 'work' ? 'company.example' : 'gmail.com'),
    accountId: action === 'changed' ? 'OTHER' : 'owner-test-account',
    orgId: action === 'org' ? 'OTHER' : 'owner-test-org',
    subscriptionType: action === 'back' ? 'max' : 'pro',
  };
  require('node:child_process').execFile = (_, args, options, cb) => {
    assert.deepEqual(args, ['auth', 'status']);
    queueMicrotask(() => cb(null, Buffer.from(JSON.stringify(account))));
    return { stdin: { end() {} } };
  };
  const routing = await new Routing({
    cwd: base,
    base,
    exe: path.join(base, 'claude.exe'),
    cipher,
  }).load();
  if (action === 'create')
    await routing.save({ scope, domain: scope === 'work' ? 'company.example' : '', profile: '' });
  const pool = new ProfileMeters();
  let launches = 0;
  const w = new Workspace({
    cwd: base,
    base,
    routing,
    cipher,
    meter: pool.get(routing),
    bin: { claude: 'claude.exe', node: process.execPath },
    cap: { hooks: true, batch: true },
    send() {},
    childFactory() {
      throw Error('unexpected model');
    },
    ptyFactory(_, args) {
      launches++;
      assert.equal(args[0], action === 'back' ? '--resume' : '--session-id');
      return { onExit() {}, onData() {}, kill() {} };
    },
  });
  clearInterval(w.pace);
  const dims = { cols: 80, rows: 22, protect: true };
  const start = (resume) => w.startChecked({ ...dims, resume }, () => true);
  const post = () => {
    fs.writeFileSync(
      path.join(w.inbox, Date.now() + '-' + randomUUID() + '.json'),
      JSON.stringify({ kind: 'SessionStart', session: w.pending })
    );
    w.drain();
  };
  try {
    if (action !== 'create') {
      assert.equal(w.snapshot().session, null);
      assert.equal(w.snapshot().director.persistent, false);
    }
    const A = require('./src/core/adapt.js');
    const checkForecast = (cost) => {
      const view = w.snapshot();
      assert(!view.learningReason && !view.flight.armed && !view.director.armed);
      if (action === 'back') {
        assert.equal(A.profile(view.learning).samples, 6);
        assert.deepEqual(w.flight.forecast(), [cost, 4]);
        return;
      }
      assert.equal(A.profile(view.learning).samples, 0);
      assert.deepEqual(w.flight.forecast(), R.costs.normal);
      let learning = view.learning;
      const value = action === 'create' ? cost : cost + 5;
      for (let i = 0; i < 6; i++) learning = A.record(learning, 'cost', 'sample' + i, value, 4);
      w.journal.set({ learning });
      assert.deepEqual(w.flight.forecast(), [value, 4]);
      const bytes = fs.readFileSync(w.journal.file + '.' + w.provider + '.learning');
      const clear = cipher.decryptString(bytes);
      assert.doesNotMatch(clear, /test.private|owner-test|company\.example|gmail\.com/);
      const { salt, rows } = JSON.parse(clear);
      for (const text of [JSON.stringify(w.snapshot()), fs.readFileSync(w.journal.file, 'utf8')]) {
        assert(!text.includes(salt));
        assert(!rows.some(({ tag }) => text.includes(tag)));
      }
    };
    assert(w.snapshot().learningReason);
    assert.deepEqual(w.flight.forecast(), R.costs.normal);
    await pool.refresh(w, { initial: true });
    checkForecast(16);
    if (scope === 'personal') {
      w.selectProvider('codex');
      assert(w.snapshot().learningReason);
      assert.deepEqual(w.flight.forecast(), R.costs.normal);
      const raw = {
        userId: account.accountId,
        account: { type: 'chatgpt', planType: action === 'back' ? 'pro' : 'plus' },
      };
      const limits = { accountId: account.orgId };
      require('./src/core/codex-usage.cjs').update(w, raw, limits);
      assert(w.snapshot().learningReason);
      require('./src/core/codex-owner.cjs').bind(w, raw, limits);
      checkForecast(21);
      w.selectProvider('claude');
      assert.deepEqual(w.flight.forecast(), [action === 'changed' || action === 'org' ? 21 : 16, 4]);
    }
    const d = w.director;
    const direction = '원래 계정의 비공개 지시';
    if (action === 'create') {
      await d.command(
        { op: 'save', revision: d.revision, goal: '구독 한도 점검', level: 4, direction },
        () => true
      );
      await start(false);
      post();
      const point = { used_percentage: 1, resets_at: Math.floor(Date.now() / 1000) + 7200 };
      w.flight.meter.sample({ five_hour: point, seven_day: point }, Date.now());
      assert(w.flight.arm({ ...R.defaults(), direction }, () => true));
      w.flight.cancel('사용자 종료');
      const files = [d.store.file, w.flight.file, w.journal.file + '.claude.session.enc'];
      const clear = files.map((file) => cipher.decryptString(fs.readFileSync(file)));
      for (const row of clear)
        assert.doesNotMatch(row, /test.private|owner-test|company\.example|gmail\.com/);
      const owner = JSON.parse(clear[0]).owner;
      assert.match(owner.tag, /^[a-f0-9]{64}$/);
      assert.notEqual(owner.tag, JSON.parse(clear[1]).owner.tag);
      assert(!JSON.stringify(w.snapshot()).includes(owner.tag));
      assert(!JSON.stringify(w.snapshot()).includes(JSON.parse(clear[1]).owner.salt));
      assert(!fs.readFileSync(w.journal.file, 'utf8').includes(owner.tag));
      assert(!JSON.stringify(files).includes(owner.tag));
      return;
    }
    if (action === 'back') {
      assert.equal(w.snapshot().director.direction, direction);
      assert.equal(w.snapshot().flight.config.direction, direction);
      assert(!d.active && !w.flight.armed);
      assert.equal(w.snapshot().session, w.journal.data.session);
      await start(true);
      post();
      assert.equal(launches, 1);
      return;
    }
    const files = [d.store.file, w.flight.file, w.journal.file + '.claude.session.enc'];
    const before = files.map((p) => fs.readFileSync(p));
    const s = w.snapshot();
    assert(s.resumeBlocked && !s.session && !s.director.enabled);
    assert.equal(s.director.direction, '');
    assert.equal(s.director.history.length, 0);
    assert.equal(s.flight.point, null);
    assert.equal(s.flight.config.direction, '');
    assert(!JSON.stringify(s).includes(direction));
    await assert.rejects(start(true), /계정/);
    await assert.rejects(
      d.command(
        { op: 'save', revision: d.revision, goal: '수정', level: 4, direction: '별도' },
        () => true
      )
    );
    await assert.rejects(d.command({ op: 'arm', limit: 3, revision: d.revision }, () => true));
    assert.equal(launches, 0);
    assert.equal(w.journal.data.policy.charges.length, 0);
    assert.deepEqual(
      files.map((p) => fs.readFileSync(p)),
      before
    );
  } finally {
    w.dispose();
  }
}
for (const scope of ['personal', 'work']) {
  test(
    'restart under the same ' +
      scope +
      ' profile isolates forecasts, records and sessions per login and organization',
    (t) => {
      const base = project(t);
      for (const action of ['create', 'changed', 'org', 'back']) {
        const args = JSON.stringify([base, scope, action]);
        execFileSync(process.execPath, ['-'], {
          input:
            '(' +
            host.toString() +
            ')(...' +
            args +
            ').catch((error)=>{ console.error(error); process.exitCode=1 })',
          cwd: path.resolve(__dirname, '..'),
          timeout: 25000,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      }
    }
  );
}

async function fixture(t, scope = 'personal') {
  const base = project(t);
  const actor = { kind: 'personal' };
  const routing = new Routing({ cwd: base, base, probe: async () => actor, same: (a, b) => a === b });
  routing.reset({ scope, domain: '', profile: '' });
  await routing.refresh();
  let count = 0;
  const w = new Workspace({
    base,
    cwd: base,
    cipher,
    routing,
    bin: { claude: 'claude.exe', node: process.execPath },
    cap: { hooks: true, batch: true },
    send() {},
    ptyFactory() {
      count++;
      return { onData() {}, onExit() {}, kill() {} };
    },
  });
  clearInterval(w.pace);
  t.after(() => w.dispose());
  return { w, count: () => count };
}

test('the roster can reopen a blocked resume without exposing its reason or session', async (t) => {
  const { w } = await fixture(t);
  for (const provider of ['claude', 'codex']) {
    if (w.provider !== provider) w.selectProvider(provider);
    const session = randomUUID();
    w.journal.set({ session, goal: '테스트' });
    const state = w.snapshot();
    assert.ok(state.resumeBlocked);
    const entry = w.entry('one', 0);
    assert.ok(entry.signals?.includes('failed'));
    assert.ok(!JSON.stringify(entry).includes(state.resumeBlocked));
    assert.ok(!JSON.stringify(entry).includes(session));
    w.journal.set({ session: null });
    assert.ok(!w.entry('one', 0).signals?.includes('failed'));
  }
});

test('unbound 0.24 records are preserved and cannot authorize a silent resume or fresh launch', async (t) => {
  const { w, count } = await fixture(t);
  const session = randomUUID();
  w.journal.set({ session, goal: '테스트' });
  const earlier = profileBinding(w);
  const files = ['director', 'flight'].map(
    (k) => w.journal.file + '.' + k + '.' + earlier.slice(0, 32) + '.enc'
  );
  const old = cipher.encryptString(
    JSON.stringify({
      v: 1,
      scope: earlier,
      ...policy,
      goal: '테스트',
      session,
      config: { ...R.defaults(), direction: policy.direction },
      note: '',
      time: Date.now(),
    })
  );
  for (const file of files) fs.writeFileSync(file, old);
  w.bindProvider();
  assert(w.snapshot().resumeBlocked);
  assert.equal(w.snapshot().session, null);
  assert.match(w.flight.note, /보존/);
  assert.match(w.director.note, /보존/);
  assert.equal(w.director.snapshot().direction, '');
  assert.equal(w.flight.config.direction, '');
  await w.director.command(
    { op: 'save', goal: '테스트', level: 4, direction: '새 지시', revision: w.director.revision },
    () => true
  );
  await assert.rejects(
    w.director.command({ op: 'arm', limit: 3, revision: w.director.revision }, () => true),
    /계정/
  );
  await assert.rejects(
    w.startChecked({ resume: true }, () => true),
    /계정/
  );
  assert.equal(count(), 0);
  assert.equal(w.journal.data.policy.charges.length, 0);
  assert(!w.director.active);
  for (const file of files) assert.deepEqual(fs.readFileSync(file), old);
  w.forgetProfiles();
  for (const file of files) assert(!fs.existsSync(file));
});

test('unclassified local intent stays accessible while legacy sessions remain closed', async (t) => {
  const { w, count } = await fixture(t, 'unset');
  const session = randomUUID();
  w.journal.set({ session });
  w.director.store.save(policy);
  assert.equal(w.director.store.load().direction, policy.direction);
  assert.equal(w.snapshot().session, null);
  assert(!w.snapshot().director.enabled);
  await assert.rejects(
    w.startChecked({ resume: true, cols: 100, rows: 24, observer: false }, () => true),
    /계정/
  );
  assert.equal(w.journal.data.session, session);
  assert.equal(count(), 0);
  assert(!fs.existsSync(w.journal.file + '.claude.session.enc'));
});

test('Codex checkpoint awaits a complete personal login, rejects mismatched owner, then restores the original', async (t) => {
  const { w } = await fixture(t);
  w.selectProvider('codex');
  const session = randomUUID();
  w.journal.set({ session, goal: '로컬 검증' });
  const login = (id) => {
    w.account = { state: 'connected' };
    w.meters.codex.owner = id;
    Codex.bind(w, { userId: id, account: { workspaceName: 'space' } }, { accountId: id });
    w.flight.restoreVerified();
    w.director = new (require('../src/core/director-runtime.cjs').Director)(w);
  };
  login('account-one');
  Codex.remember(w, session);
  w.director.store.save(policy);
  const f = w.flight;
  f.config = { ...R.defaults(), direction: policy.direction };
  f.prepareGrant({ id: session, goal: w.journal.data.goal, until: Date.now() + 100000 });
  f.save('armed', '보고 대기', 'arm');
  f.cancel('종료');
  const bytes = fs.readFileSync(f.file);
  const value = cipher.decryptString(bytes);
  assert.doesNotMatch(value, /account-one|space/);
  const owner = JSON.parse(value).owner;
  assert.match(owner.tag, /^[0-9a-f]{64}$/);
  const reopen = () => {
    forgetOwners(w);
    w.account = null;
    w.bindProvider();
    assert.equal(w.snapshot().flight.point, null);
    assert.equal(w.flight.config.direction, '');
    assert(!w.snapshot().director.persistent);
    assert(!w.snapshot().session);
  };
  reopen();
  login('account-two');
  assert(!w.snapshot().session);
  assert.equal(w.snapshot().director.direction, '');
  assert.equal(w.snapshot().flight.point, null);
  assert(!w.snapshot().director.persistent);
  assert.throws(
    () => w.flight.prepareGrant({ id: session, goal: w.journal.data.goal, until: Date.now() + 100000 }),
    /계정/
  );
  assert.deepEqual(fs.readFileSync(f.file), bytes);
  reopen();
  login('account-one');
  const s = w.snapshot();
  assert.equal(s.session, session);
  assert.equal(s.flight.config.direction, policy.direction);
  assert.equal(s.director.direction, policy.direction);
  assert.equal(s.flight.point.session, session);
  assert(!s.flight.armed && !s.director.armed);
  assert(!JSON.stringify(s).includes(owner.tag));
});

test('current activation rechecks the encrypted session owner even after a cached success', async (t) => {
  const { w, count } = await fixture(t);
  const owner = require('../src/core/claude-owner.cjs');
  const session = randomUUID();
  owner.remember(w, session);
  w.journal.set({ session, goal: '기록 보호' });
  assert.equal(w.snapshot().session, session);
  const path = w.journal.file + '.claude.session.enc';
  const before = fs.readFileSync(path);
  fs.writeFileSync(path, 'bad file');
  await assert.rejects(
    w.startChecked({ resume: true }, () => true),
    /계정/
  );
  const launch = require('../src/core/director-launch.cjs').launchDirector;
  const request = {
    authority: w.routing.pinClaude(),
    resume: true,
    until: Date.now() + 50000,
    valid: () => true,
    onDispatch: () => assert.fail('unexpected'),
    direction: '한 단계',
    level: 4,
    max: 3,
  };
  await assert.rejects(launch(w, request), /계정/);
  assert.equal(count(), 0);
  assert.equal(w.journal.data.policy.charges.length, 0);
  fs.writeFileSync(path, before);
  assert.throws(() => owner.checkResume(w, randomUUID()), /계정/);
  w.routing.reset({ ...w.routing.settings, domain: 'other.example' });
  await w.routing.refresh();
  assert.throws(() => owner.checkResume(w, session), /계정/);
  w.forgetProfiles();
  assert(!fs.existsSync(path));
});

test('missing or malformed owner envelope never loads or overwrites prior directions', async (t) => {
  const { w } = await fixture(t);
  const store = w.director.store;
  store.save(policy);
  const original = JSON.parse(cipher.decryptString(fs.readFileSync(store.file)));
  for (const owner of [
    undefined,
    null,
    { tag: original.owner.tag, salt: '' },
    { salt: original.owner.salt, tag: '0'.repeat(64) },
  ]) {
    forgetOwners(w);
    const bytes = cipher.encryptString(JSON.stringify({ ...original, owner }));
    fs.writeFileSync(store.file, bytes);
    const next = new DirectorStore(w, cipher);
    assert.throws(() => next.save(policy));
    assert(!next.available);
    assert.deepEqual(fs.readFileSync(store.file), bytes);
  }
});

test('a status recheck can return to a verified session, but an unclassified fallback cannot resume it', async (t) => {
  const { w, count } = await fixture(t);
  const { ProfileMeters } = require('../src/core/profile-meters.cjs');
  const owner = require('../src/core/claude-owner.cjs');
  const pool = new ProfileMeters();
  const original = w.routing.actor;
  await pool.refresh(w, { initial: true });
  const session = randomUUID();
  owner.remember(w, session);
  w.journal.set({ session });
  w.routing.probe = async () => ({ kind: 'personal' });
  await pool.refresh(w);
  assert(!w.snapshot().session && w.snapshot().resumeBlocked);
  await assert.rejects(
    w.startChecked({ resume: true }, () => true),
    /계정/
  );
  w.routing.probe = async () => original;
  await pool.refresh(w);
  assert.equal(w.snapshot().session, session);
  w.routing.reset({ ...w.routing.settings, scope: 'unset' });
  assert(!w.snapshot().session && w.snapshot().resumeBlocked);
  await assert.rejects(
    w.startChecked({ resume: true }, () => true),
    /계정/
  );
  assert.equal(count(), 0);
  await assert.rejects(
    w.startChecked({ cols: 100, rows: 24, observer: false }, () => true),
    /계정/
  );
  assert.equal(count(), 0);
  assert.equal(w.journal.data.session, session);
  assert(w.snapshot().resumeBlocked);
});

test('a session switch received from a hook cannot claim ownership or re-arm the prior direction', async (t) => {
  const { w } = await fixture(t);
  w.journal.set({ goal: '목표' });
  await w.startChecked({ cols: 80, rows: 25, protect: true }, () => true);
  const post = (session) => {
    fs.writeFileSync(
      path.join(w.inbox, Date.now() + '-' + randomUUID() + '.json'),
      JSON.stringify({ kind: 'SessionStart', session })
    );
    w.drain();
  };
  post(w.pending);
  assert.equal(w.snapshot().session, w.pending);
  const before = fs.readFileSync(w.journal.file + '.claude.session.enc');
  post(randomUUID());
  assert.equal(w.snapshot().session, null);
  assert(w.snapshot().resumeBlocked);
  assert(!w.snapshot().director.enabled);
  assert.throws(() => w.flight.arm({ ...R.defaults(), direction: '진행' }, () => true), /계정/);
  assert.deepEqual(fs.readFileSync(w.journal.file + '.claude.session.enc'), before);
});

const A = require('../src/core/adapt.js');
const { Journal } = require('../src/core/journal.cjs');
function costs(memory, value) {
  for (let i = 0; i < 6; i++) memory = A.record(memory, 'cost', 'turn' + i, value, 3);
  return memory;
}

for (const trigger of [
  'refresh',
  'dispatch',
  'signedOut',
  'credentials',
  'unmatched',
  'organization',
]) {
  test('Claude peer forecasts wait for a fresh profile check after ' + trigger, async (t) => {
    const { ProfileMeters } = require('../src/core/profile-meters.cjs');
    const pool = new ProfileMeters();
    const a = { kind: 'personal' };
    const b = { kind: 'personal' };
    let login = a;
    const create = async (separate = false) => {
      const { w } = await fixture(t);
      const r = w.routing;
      if (separate) r.meterKey = () => 'separate';
      r.probe = async () => (separate ? a : login);
      await pool.refresh(w, { initial: true });
      w.journal.set({ learning: costs(w.snapshot().learning, separate ? 24 : 19) });
      return w;
    };
    const first = await create();
    const peer = await create();
    const other = await create(true);
    const grant = peer.routing.pinClaude();
    const unaffected = other.routing.pinClaude();
    assert.equal(first.meters.claude, peer.meters.claude);
    assert.deepEqual(peer.flight.forecast(), [19, 3]);
    const original = peer.routing.probe;
    let finish;
    const pending = new Promise((resolve) => (finish = resolve));
    peer.routing.probe = () => pending;
    const stale = pool.refresh(peer);
    login = ['refresh', 'dispatch'].includes(trigger) ? b : { kind: 'unknown', reason: trigger };
    if (trigger === 'dispatch') {
      await assert.rejects(first.routing.verify(first.routing.pinClaude()));
    } else await pool.refresh(first);
    finish(a);
    await assert.rejects(stale);
    peer.routing.probe = original;
    assert.deepEqual(peer.flight.forecast(), R.costs.normal);
    assert(peer.snapshot().learningReason);
    assert.throws(() => peer.routing.assert(grant));
    assert.throws(() => peer.routing.pinClaude());
    other.routing.assert(unaffected);
    assert.deepEqual(other.flight.forecast(), [24, 3]);
    login = a;
    await pool.refresh(first);
    assert.deepEqual(peer.flight.forecast(), R.costs.normal);
    await pool.refresh(peer);
    assert.deepEqual(peer.flight.forecast(), [19, 3]);
    assert.throws(() => peer.routing.assert(grant));
    await peer.routing.verify(peer.routing.pinClaude());
  });
}

test('Claude profile revocation stops waiting grants, live relays and delayed consent', async (t) => {
  const pool = new (require('../src/core/profile-meters.cjs').ProfileMeters)();
  const owner = { kind: 'personal' };
  let account = owner;
  const create = async () => {
    const { w } = await fixture(t);
    w.routing.probe = async () => account;
    await pool.refresh(w, { initial: true });
    await w.director.command(
      { op: 'save', revision: w.director.revision, level: 4, direction: '검증', goal: '테스트 실행' },
      () => true
    );
    return w;
  };
  const waiting = await create();
  const active = await create();
  const pending = await create();
  const arm = (w, ask) =>
    w.director.command({ op: 'arm', revision: w.director.revision, limit: 2 }, ask);
  assert((await arm(waiting, () => true)).waiting);
  const consent = Promise.withResolvers();
  const approval = arm(pending, () => consent.promise);
  assert(pending.director.pendingApproval);
  await active.startChecked({ cols: 90, rows: 30, protect: true }, () => true);
  fs.writeFileSync(
    path.join(active.inbox, Date.now() + '-' + randomUUID() + '.json'),
    JSON.stringify({ kind: 'SessionStart', session: active.pending })
  );
  active.drain();
  const point = { used_percentage: 1, resets_at: Math.floor(Date.now() / 1000) + 7200 };
  active.flight.meter.sample({ five_hour: point, seven_day: point }, Date.now());
  assert(active.flight.arm({ ...R.defaults(), direction: '계속' }, () => true));
  const relay = path.join(active.inbox, 'relay.active');
  const checkpoint = fs.readFileSync(active.flight.file);
  assert(fs.existsSync(relay));
  const proc = active.pty;
  account = { kind: 'personal' };
  await assert.rejects(active.routing.verify(active.coreAuthority));
  assert(!active.flight.armed && !waiting.director.active && !pending.director.pendingApproval);
  assert.equal(active.pty, proc);
  assert(!fs.existsSync(relay));
  assert.deepEqual(fs.readFileSync(active.flight.file), checkpoint);
  account = owner;
  await pool.refresh(waiting);
  await pool.refresh(pending);
  consent.resolve(true);
  await assert.rejects(approval);
  for (const w of [waiting, pending]) {
    w.director.tick();
    assert(!w.director.active && !w.pty);
    assert.equal(w.journal.data.policy.charges.length, 0);
  }
  assert(active.inputBlocked);
});

test('a late first read cannot overwrite newer profile evidence from another Claude project', async (t) => {
  const pool = new (require('../src/core/profile-meters.cjs').ProfileMeters)();
  const { w: current } = await fixture(t);
  const { w: opening } = await fixture(t);
  const login = current.routing.actor;
  const old = opening.routing.actor;
  opening.routing.reset(opening.routing.settings);
  for (const response of [old, { kind: 'unknown', reason: 'signedOut' }]) {
    const pending = Promise.withResolvers();
    opening.routing.probe = () => pending.promise;
    const stale = pool.refresh(opening, { initial: true });
    await pool.refresh(current, { initial: true });
    current.journal.set({ learning: costs(current.snapshot().learning, 17) });
    pending.resolve(response);
    await assert.rejects(stale);
    assert.deepEqual(current.flight.forecast(), [17, 3]);
    assert(opening.snapshot().learningReason);
  }
  opening.routing.probe = async () => login;
  await pool.refresh(opening);
  opening.routing.probe = async () => ({ kind: 'unknown', reason: 'unavailable' });
  await pool.refresh(opening);
  assert.deepEqual(current.flight.forecast(), [17, 3]);
});

test('a peer Claude login change preserves Codex forecasts and its paired assistant', async (t) => {
  const pool = new (require('../src/core/profile-meters.cjs').ProfileMeters)();
  const { w: first } = await fixture(t);
  const { w: other } = await fixture(t);
  other.routing.probe = first.routing.probe;
  await pool.refresh(first, { initial: true });
  await pool.refresh(other, { initial: true });
  other.selectProvider('codex');
  const raw = { userId: 'worker', account: { type: 'chatgpt', planType: 'plus' } };
  const limits = {
    accountId: 'example',
    ordinaryUsageAllowed: true,
    rateLimits: {
      primary: {
        usedPercent: 5,
        windowDurationMins: 300,
        resetsAt: Math.floor(Date.now() / 1000) + 1800,
      },
      secondary: null,
    },
  };
  require('../src/core/codex-usage.cjs').update(other, raw, limits);
  Codex.bind(other, raw, limits);
  other.journal.set({ learning: costs(other.snapshot().learning, 21) });
  const cancel = t.mock.method(other.flight, 'cancel');
  let dispatch;
  const host = require('../src/core/assistant-host.cjs').assistantHost({
    server(options) {
      dispatch = options.dispatch;
      return { start() {}, close() {}, pair: () => ({}), devices: () => [] };
    },
  });
  t.after(() => host.release(other));
  other.send = (name, state) => {
    if (name === 'state') host.sync(other, state);
  };
  await host.handle(other, { op: 'pair' }, () => true, () => true);
  const view = () => dispatch('view', {}, 'assist');
  assert(view());
  first.routing.probe = async () => ({ kind: 'personal' });
  await pool.refresh(first);
  assert(!other.routing.privateClaude);
  assert(Codex.verified(other));
  assert.deepEqual(other.flight.forecast(), [21, 3]);
  assert.equal(cancel.mock.callCount(), 0);
  assert(view());
  // A project settings replacement still ends the same device connection,
  // even if it leaves the personal scope and the Codex account unchanged.
  other.routing.reset({ ...other.routing.settings, domain: 'work.example' });
  assert(Codex.verified(other));
  assert.throws(view, { status: 403 });
});

test('the first journal write preserves the learning era even before a usage sample', async (t) => {
  const { w } = await fixture(t);
  const era = w.journal.data.learning.era;
  assert.ok(era > 0);
  w.record('Note', { message: '테스트' });
  const reopened = new Journal(path.dirname(w.journal.file), w.cwd, w);
  assert.equal(reopened.learningReason, '');
  assert.equal(reopened.data.learning.era, era);
  assert.deepEqual(reopened.data, w.journal.data);
});

test('live account changes isolate forecasts across failed journal recovery and per-owner reset', async (t) => {
  const { w } = await fixture(t);
  const { ProfileMeters } = require('../src/core/profile-meters.cjs');
  const pool = new ProfileMeters();
  const a = w.routing.actor;
  const b = { kind: 'personal' };
  const login = (actor) => {
    w.routing.probe = async () => actor;
    return pool.refresh(w);
  };
  await pool.refresh(w, { initial: true });
  w.journal.set({ learning: costs(w.snapshot().learning, 16) });
  const memory = w.snapshot().learning;
  const previous = w.journal.pair.write;
  w.journal.pair.write = () => {
    throw Error('unavailable');
  };
  assert.throws(() => w.journal.set({ learning: costs(w.snapshot().learning, 27) }));
  // The in-memory recovery path replaces the journal's data object.
  w.journal.data = { ...w.journal.data, checks: [] };
  w.journal.pair.write = previous;
  await login(b);
  assert.deepEqual(w.flight.forecast(), R.costs.normal);
  w.journal.set({ learning: costs(w.snapshot().learning, 20) });
  assert.throws(() =>
    w.experience.command({ op: 'reset', revision: memory.revision, era: memory.era })
  );
  w.validation.save(
    { id: randomUUID(), target: 'test', status: 'failed', result: {} },
    'CheckFinished',
    memory.era
  );
  assert.equal(w.snapshot().learning.rows.check.length, 0);
  await login({ kind: 'unknown' });
  assert(w.snapshot().learningReason);
  assert.deepEqual(w.flight.forecast(), R.costs.normal);
  await login(a);
  assert.deepEqual(w.flight.forecast(), [16, 3]);
  w.experience.command({ op: 'reset', revision: w.snapshot().learning.revision });
  await login(b);
  assert.deepEqual(w.flight.forecast(), [20, 3]);
  await login(a);
  assert.deepEqual(w.flight.forecast(), R.costs.normal);
  assert(!w.flight.armed && !w.director.active);
});

test('a full Codex owner check gates learning after a meter mismatch and a login return', async (t) => {
  const { w } = await fixture(t);
  w.selectProvider('codex');
  const login = (userId) => {
    const raw = { userId, account: { type: 'chatgpt', planType: 'plus' } };
    const limits = { accountId: 'example' };
    require('../src/core/codex-usage.cjs').update(w, raw, limits);
    Codex.bind(w, raw, limits);
  };
  login('first');
  w.journal.set({ learning: costs(w.snapshot().learning, 19) });
  assert.throws(() => login('second'), /다시 시작/);
  assert(w.snapshot().learningReason);
  assert.deepEqual(w.flight.forecast(), R.costs.normal);
  w.journal.add({ kind: 'Note', message: '로컬 메모' });
  login('first');
  assert.deepEqual(w.flight.forecast(), [19, 3]);
  assert(!w.flight.armed && !w.director.active);
});

test('legacy samples remain unassigned on rollback, recovery and account-local reset', async (t) => {
  const { w } = await fixture(t);
  const base = path.dirname(w.journal.file);
  const legacy = costs({ ...A.empty(), mode: 'observe', muted: ['role'] }, 23);
  new Journal(base, w.cwd).set({ learning: legacy, alternate: { session: null, learning: legacy } });
  const reopen = () => {
    w.journal = new Journal(base, w.cwd, w);
  };
  reopen();
  const current = w.snapshot().learning;
  assert.equal(current.mode, 'observe');
  assert.deepEqual(current.muted, ['role']);
  assert.equal(A.profile(current).samples, 0);
  w.experience.command({ op: 'mode', mode: 'auto', revision: current.revision });
  w.journal.set({ learning: costs(w.snapshot().learning, 17) });
  const file = w.journal.file + '.claude.learning';
  const previous = fs.readFileSync(file);
  const unscoped = new Journal(base, w.cwd);
  assert.deepEqual(unscoped.data.learning.rows, legacy.rows);
  assert.deepEqual(unscoped.data.alternate.learning, legacy);
  unscoped.set({ goal: '로컬 문서', learning: costs({ ...unscoped.data.learning, mode: 'auto' }, 25) });
  fs.writeFileSync(file, 'incomplete');
  reopen();
  assert.equal(w.journal.data.goal, '로컬 문서');
  assert.deepEqual(w.flight.forecast(), [17, 3]);
  w.experience.command({ op: 'reset', revision: w.snapshot().learning.revision });
  assert.deepEqual(w.flight.forecast(), R.costs.normal);
  assert(!fs.readFileSync(file).equals(previous));
  assert.deepEqual(fs.readFileSync(file), fs.readFileSync(file + '.mirror'));
  const older = new Journal(base, w.cwd);
  assert.deepEqual(A.profile(older.data.learning).normal, [25, 3]);
  older.set({ learning: A.reset(older.data.learning) });
  reopen();
  assert(w.snapshot().learningReason);
  assert.deepEqual(w.flight.forecast(), R.costs.normal);
  w.forgetProfiles();
  for (const suffix of ['', '.mirror', '.head']) assert(!fs.existsSync(file + suffix));
});

test('a learning write failure retains the last forecast, cancels automation and preserves work', async (t) => {
  const { w } = await fixture(t);
  let fail = false;
  w.seal = {
    ...cipher,
    encryptString(value) {
      if (fail) throw Error('unavailable');
      return cipher.encryptString(value);
    },
  };
  w.journal.set({ learning: costs(w.snapshot().learning, 16) });
  const file = w.journal.file + '.claude.learning';
  const before = fs.readFileSync(file);
  const cancels = [];
  w.director.cancel = () => cancels.push('director');
  w.flight.cancel = () => cancels.push('flight');
  fail = true;
  assert.throws(() => w.experience.command({ op: 'reset', revision: w.snapshot().learning.revision }));
  assert.deepEqual(cancels, ['director', 'flight']);
  assert.deepEqual(w.flight.forecast(), [16, 3]);
  assert(w.snapshot().learningReason);
  w.journal.add({ kind: 'Note', message: '독립 저장' });
  assert.equal(w.journal.data.events.at(-1).message, '독립 저장');
  assert.deepEqual(fs.readFileSync(file), before);
  w.seal = undefined;
  assert.equal(w.snapshot().learning.mode, 'off');
  w.journal.set({ goal: '보류' });
  assert.deepEqual(fs.readFileSync(file), before);
  w.seal = cipher;
  assert.deepEqual(w.flight.forecast(), [16, 3]);
});
