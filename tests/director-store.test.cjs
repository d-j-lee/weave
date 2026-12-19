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
