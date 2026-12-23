'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DirectorStore } = require('../src/core/director-store.cjs');

// Models safeStorage's interface, not the Windows protection mechanism.
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
  decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
};
const entry = {
  at: 100,
  actor: 'pilot',
  choice: '재개 보류',
  context: '주간 사용량 확인 필요',
  reason: '갱신 대기',
  impact: 'medium',
  evidence: ['주간 잔여량 부족'],
  outcome: '사람에게 확인 요청',
};
const record = {
  direction: '결제 흐름 검토\r\n배포 전에 합의',
  level: 4,
  revision: 1,
  history: [entry],
};
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave 기록 '));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const ws = {
    journal: { file: path.join(dir, 'project.json') },
    provider: 'claude',
    routing: {
      folder: 'folder',
      profileFolder: 'profile',
      meterKey: () => 'key',
      settings: { scope: 'work', domain: 'example.org' },
      actor: { email: 'never@example.org' },
    },
  };
  return { dir, ws, store: new DirectorStore(ws, cipher) };
}

test('director restores bounded newest-first decisions without restoring runtime authority', (t) => {
  const { dir, ws, store } = setup(t);
  assert.equal(store.available, true);
  assert.equal(store.load(), null);
  assert.deepEqual(fs.readdirSync(dir), []);
  const history = Array.from({ length: 81 }, (_, i) => ({
    ...entry,
    at: 100 - i,
    actor: i % 2 ? 'pilot' : 'user',
    ...(i % 2 ? {} : { goal: '검토 완료' }),
  }));
  const direction = record.direction.padEnd(2400, '가');
  store.save({
    ...record,
    direction,
    armed: true,
    grant: { id: 'internal' },
    session: 'secret',
    history: history.map((row) => ({ ...row, ticket: 'internal', raw: 'terminal' })),
  });
  const bytes = fs.readFileSync(store.file);
  assert.equal(bytes.includes(record.direction), false);
  assert.doesNotMatch(
    cipher.decryptString(bytes),
    /internal|armed|secret|terminal|example.org|project.json/
  );
  assert.deepEqual(new DirectorStore(ws, cipher).load(), {
    ...record,
    direction,
    history: history.slice(0, 80),
  });
  store.save({ ...record, level: 0, revision: 2 });
  assert.deepEqual(store.load(), { ...record, level: 0, revision: 2 });
  assert.deepEqual(fs.readdirSync(dir), [path.basename(store.file)]);
});

// A real-time scanner can briefly hold a just-written record on Windows,
// and a failed rename here used to disarm the autopilot.
test('director saves through a transient Windows sharing error on the published record', (t) => {
  const { store } = setup(t);
  store.save(record);
  const original = fs.renameSync;
  let held = 1;
  const trap = t.mock.method(fs, 'renameSync', (src, dst) => {
    if (dst === store.file && held-- > 0) throw Object.assign(Error('held'), { code: 'EPERM' });
    return original(src, dst);
  });
  try {
    store.save({ ...record, revision: 2 });
  } finally {
    trap.mock.restore();
  }
  assert.equal(held, -1);
  assert.deepEqual(store.load(), { ...record, revision: 2 });
});

test('director refuses stale scopes and replay across projects, providers, profiles and domains', (t) => {
  const { ws, store } = setup(t);
  store.save(record);
  const { routing } = ws;
  const replacements = [
    { provider: 'codex' },
    { journal: { file: ws.journal.file + '-other' } },
    { routing: { ...routing, folder: 'recreated' } },
    { routing: { ...routing, profileFolder: 'recreated' } },
    { routing: { ...routing, meterKey: () => 'another' } },
    ...['scope', 'domain'].map((field) => ({
      routing: {
        ...routing,
        settings: {
          ...routing.settings,
          [field]: field === 'scope' ? 'personal' : 'other.example.org',
        },
      },
    })),
  ];
  const original = { ...ws };
  for (const replacement of replacements) {
    Object.assign(ws, original, replacement);
    assert.equal(store.available, false);
    assert.throws(() => store.save(record));
    const other = new DirectorStore(ws, cipher);
    assert.equal(other.load(), null);
    fs.copyFileSync(store.file, other.file);
    assert.throws(() => other.load(), /기존 기록/);
    assert.equal(other.available, false);
    assert.throws(() => other.save(record));
  }
  Object.assign(ws, original);
  assert.deepEqual(store.load(), record);
  ws.routing.broken = true;
  assert.equal(store.available, false);
});

test('project erasure also clears inactive profiles and interrupted writes, preserving other projects and journal files', (t) => {
  const { ws, store, dir } = setup(t);
  const sibling = new DirectorStore({ ...ws, journal: { file: ws.journal.file + '-other' } }, cipher);
  sibling.save(record);
  store.save(record);
  ws.provider = 'codex';
  new DirectorStore(ws, cipher).save(record);
  ws.routing.meterKey = () => 'another';
  new DirectorStore(ws, cipher).save(record);
  for (const file of [
    ws.journal.file,
    store.file + '.tmp',
    store.file + '.0123456789abcdef.tmp',
    store.file + '.keep',
  ])
    fs.writeFileSync(file, 'fixture');
  store.forget();
  assert.deepEqual(
    fs.readdirSync(dir).sort(),
    [ws.journal.file, sibling.file, store.file + '.keep'].map((f) => path.basename(f)).sort()
  );
});

test('no plaintext fallback, failed encryption, decryption and replacement leave no temporary file', (t) => {
  const { ws, dir, store } = setup(t);
  store.save(record);
  const bytes = fs.readFileSync(store.file);
  for (const bad of [
    null,
    { ...cipher, isEncryptionAvailable: () => false },
    { ...cipher, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
    { ...cipher, decryptString: () => 'mismatch' },
    {
      ...cipher,
      encryptString: () => {
        throw Error('internal');
      },
    },
    ...(process.platform === 'linux'
      ? [{ ...cipher, getSelectedStorageBackend: () => 'basic_text' }]
      : []),
  ]) {
    const locked = new DirectorStore(ws, bad);
    assert.throws(() => locked.save({ ...record, revision: 2 }), /오토파일럿 기록/);
    assert.deepEqual(fs.readFileSync(store.file), bytes);
  }
  const blocked = new DirectorStore(ws, null);
  assert.throws(() => blocked.load(), /기존 기록/);
  blocked.forget();
  fs.mkdirSync(store.file);
  assert.throws(() => store.save(record), /기존 기록/);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(store.file)]);
});

test('invalid values are rejected both ways and a failed read blocks overwrite until explicit erasure', (t) => {
  const { ws, store } = setup(t);
  store.save(record);
  const envelope = JSON.parse(cipher.decryptString(fs.readFileSync(store.file)));
  for (const bad of [
    { direction: '가'.repeat(2401) },
    { direction: '금지\u001b' },
    { level: 1.2 },
    { level: 5 },
    { revision: -1 },
    { history: {} },
    ...[
      { at: -1 },
      { actor: 'provider' },
      { impact: 'critical' },
      { choice: '가'.repeat(901) },
      { evidence: Array(9).fill('A') },
      { evidence: ['A'.repeat(401)] },
      { goal: '가'.repeat(301) },
    ].map((field) => ({ history: [{ ...entry, ...field }] })),
  ]) {
    assert.throws(() => store.save({ ...record, ...bad }));
    fs.writeFileSync(store.file, cipher.encryptString(JSON.stringify({ ...envelope, ...bad })));
    assert.throws(() => new DirectorStore(ws, cipher).load());
  }
  for (const bytes of [
    Buffer.from('broken'),
    Buffer.alloc(4 * 1024 * 1024 + 1),
    cipher.encryptString(JSON.stringify({ ...envelope, v: 99 })),
  ]) {
    const locked = new DirectorStore(ws, cipher);
    fs.writeFileSync(locked.file, bytes);
    assert.throws(() => locked.load(), /기존 기록/);
    assert.throws(() => locked.save(record));
    assert.deepEqual(fs.readFileSync(locked.file), bytes);
    locked.forget();
    assert.equal(locked.load(), null);
    assert.equal(locked.available, true);
  }
});

test('traces share the private history cap, preserve legacy rows and bind to the saved revision', (t) => {
  const { ws, store } = setup(t);
  const trace = {
    v: 1,
    revision: 1,
    phase: 'busy',
    action: 'wait',
    target: '',
    level: 4,
    permission: false,
    criteria: [{ id: 'condition', seq: 10, status: 'blocked' }],
    tasks: 1,
    waiting: 0,
    check: { id: 'test', time: 2, status: 'failed' },
    quota: 'short',
    grant: { used: 2, limit: 3 },
  };
  const point = { kind: 'send', span: 42, grant: 16, slot: 'follow', era: 2, used: 2 };
  const newest = { ...entry, at: 1, goal: '작업', trace, point };
  const prior = { ...entry, goal: '작업', at: 100, trace: { ...trace, revision: 99001 } };
  const history = [newest, prior, ...Array(79).fill(entry)];
  store.save({
    ...record,
    history: [
      {
        ...newest,
        point: { ...point, session: 'private', authority: 'private' },
        trace: {
          ...trace,
          account: 'private',
          grant: { ...trace.grant, session: 'private' },
          criteria: [{ ...trace.criteria[0], note: 'private' }],
          check: { ...trace.check, names: ['private'] },
        },
      },
      ...history.slice(1),
    ],
  });
  const decoded = cipher.decryptString(fs.readFileSync(store.file));
  assert.doesNotMatch(decoded, /private/);
  assert.deepEqual(new DirectorStore(ws, cipher).load().history, history.slice(0, 80));

  for (const bad of [
    { revision: 2 },
    { level: 1 },
    { history: [{ ...newest, trace: null }] },
    { history: [{ ...newest, trace: { ...trace, waiting: 2 } }] },
    { history: [{ ...newest, point: { ...point, used: 3 } }] },
    { history: [{ ...newest, point: { ...point, kind: 'estimate' } }] },
    { history: [{ ...entry, trace }] },
  ]) {
    assert.throws(() => store.save({ ...record, history, ...bad }));
    const damaged = cipher.encryptString(JSON.stringify({ ...JSON.parse(decoded), ...bad }));
    fs.writeFileSync(store.file, damaged);
    const locked = new DirectorStore(ws, cipher);
    assert.throws(() => locked.load());
    assert.throws(() => locked.save(record));
    assert.deepEqual(fs.readFileSync(store.file), damaged);
  }
});

const effect = {
  v: 1,
  id: 15,
  grant: 12,
  at: 92,
  era: 5,
  goalEpoch: 3,
  slot: 'follow',
  style: 'inspect',
  tools: 3,
  errors: 1,
};
const observation = { ...entry, goal: '결제 검증', at: 93, effect, adjustment: 'inspect' };
const assessment = {
  ...entry,
  goal: observation.goal,
  actor: 'user',
  at: 95,
  rating: { id: effect.id, value: 'timing' },
};

test('intervention policy is recomputed from private owner-bound receipts without restoring authority', (t) => {
  const I = require('../src/core/intervention.js');
  const { ws } = setup(t);
  // Object equality models an account adapter for a single host process.
  Object.assign(ws.routing, { same: Object.is, privateClaude: true });
  const owner = ws.routing.actor;
  const store = new DirectorStore(ws, cipher);
  const setting = { ...entry, actor: 'user', goal: observation.goal };
  const history = [
    { ...setting, override: true },
    { ...setting, followup: { id: effect.id, value: 'rework' } },
    assessment,
    { ...observation, effect: { ...effect, used: 3 } },
    { ...setting, at: 90, override: false },
    { ...setting, at: 89, cut: true },
    { ...observation, at: 88, effect: { ...effect, id: 8, at: 87 } },
    entry,
  ];
  const expected = { ...record, history, paused: true };
  store.save({
    ...expected,
    grant: { id: 'private' },
    adaptation: { enabled: true, first: { policy: 'private' } },
    history: history.map((row) => ({
      ...row,
      ...(row.effect && { effect: { ...row.effect, prompt: 'private', session: 'private' } }),
      ...(row.rating && { rating: { ...row.rating, notes: 'private' } }),
      ...(row.followup && { followup: { ...row.followup, notes: 'private' } }),
    })),
  });
  const bytes = fs.readFileSync(store.file);
  assert.doesNotMatch(cipher.decryptString(bytes), /private|never@example|adaptation/);
  ws.routing.actor = { ...owner };
  assert.equal(store.available, false);
  const other = new DirectorStore(ws, cipher);
  assert.throws(() => other.load(), /기존 기록/);
  assert.throws(() => other.save(record));
  assert.deepEqual(fs.readFileSync(store.file), bytes);

  ws.routing.actor = owner;
  const restored = new DirectorStore(ws, cipher).load();
  assert.deepEqual(restored, expected);
  const state = {
    provider: 'claude',
    goal: observation.goal,
    goalEpoch: 3,
    learning: { mode: 'auto', era: 5 },
  };
  const p = I.profile(restored.history, state, restored.paused, 101);
  assert.equal(p.enabled, false);
  assert.equal(p.follow.policy, 'hold');
  assert.equal(p.follow.rework, 1);
  assert.equal(p.samples[0].outcome, 'rework');
  assert.equal(p.samples[0].used, 3);
  assert.deepEqual(
    p.samples.map((x) => x.id),
    [effect.id]
  );

  // The user's pause must outlive its individual receipt in the 80-row log.
  const full = Array(80).fill(entry);
  store.save({ ...record, paused: true, history: [...full, { ...setting, override: true }] });
  assert.deepEqual(new DirectorStore(ws, cipher).load(), { ...record, paused: true, history: full });
  const resumed = [
    { ...setting, override: false },
    { ...setting, override: true },
  ];
  store.save({ ...record, history: resumed });
  assert.deepEqual(new DirectorStore(ws, cipher).load(), { ...record, history: resumed });
});

test('invalid intervention receipts, operators and pause flags cannot be saved or silently restored', (t) => {
  const { store, ws } = setup(t);
  store.save(record);
  const saved = JSON.parse(cipher.decryptString(fs.readFileSync(store.file)));
  for (const bad of [
    { paused: false },
    { paused: 'true' },
    { history: [entry, { ...entry, actor: 'user', override: true }] },
    { paused: true, history: [entry, { ...entry, actor: 'user', override: false }] },
    ...[
      { ...observation, actor: 'user' },
      { ...observation, at: effect.at - 1 },
      { ...observation, effect: { ...effect, errors: effect.tools + 1 } },
      { ...observation, effect: { ...effect, used: 0 } },
      { ...observation, effect: { ...effect, used: 11 } },
      { ...observation, followup: { id: effect.id, value: 'accepted' } },
      { ...entry, actor: 'user', followup: { id: effect.id, value: 'timing' } },
      { ...assessment, followup: { id: effect.id, value: 'accepted' } },
      { ...observation, adjustment: 'start' },
      { ...assessment, actor: 'pilot' },
      { ...assessment, rating: { id: effect.id, value: 'constructor' } },
      { ...assessment, override: false },
      { ...entry, actor: 'user', cut: false },
      { ...entry, actor: 'user', override: 'true' },
    ].map((row) => ({ history: [row] })),
  ]) {
    assert.throws(() => store.save({ ...record, ...bad }), /기록 형식/, JSON.stringify(bad));
    const broken = cipher.encryptString(JSON.stringify({ ...saved, ...bad }));
    fs.writeFileSync(store.file, broken);
    const locked = new DirectorStore(ws, cipher);
    assert.throws(() => locked.load(), /기존 기록/, JSON.stringify(bad));
    assert.throws(() => locked.save(record));
    assert.deepEqual(fs.readFileSync(store.file), broken);
  }
});
