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
    await pool.refresh(w, { initial: true });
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
      ' profile with a different login or organization withholds records and session',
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

test('unclassified local intent and manual resume remain available without a login tag', async (t) => {
  const { w, count } = await fixture(t, 'unset');
  const session = randomUUID();
  w.journal.set({ session });
  w.director.store.save(policy);
  assert.equal(w.director.store.load().direction, policy.direction);
  assert.equal(w.snapshot().session, session);
  assert(!w.snapshot().director.enabled);
  await w.startChecked({ resume: true, cols: 100, rows: 24, observer: false }, () => true);
  assert.equal(count(), 1);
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
  await w.startChecked({ cols: 100, rows: 24, observer: false }, () => true);
  assert.equal(count(), 1);
  assert.notEqual(w.snapshot().session, session);
  assert(!w.snapshot().resumeBlocked);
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
