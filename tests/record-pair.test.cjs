'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { Journal, initial } = require('../src/core/journal.cjs');
const { Recents } = require('../src/core/recents.cjs');
const { RecordPair } = require('../src/core/record-pair.cjs');

const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')),
  decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
};
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 복구 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const open = (id = '한국어') => new Journal(dir, id);
  const recent = () => new Recents(dir, cipher);
  return { dir, open, recent };
}

test('truncated project recovers only the committed charges, cursors and independent provider records', (t) => {
  const { open } = fixture(t);
  const j = open();
  const { file } = j;
  j.set({ goal: '기존', session: randomUUID() });
  const previous = fs.readFileSync(file);
  j.add({ kind: 'PostToolUse', tool: 'Read', input: 'DO_NOT_COPY' });
  j.add({ kind: 'Note', message: '검증 후 인계' });
  j.set({
    goal: '수정된 목표',
    read: 1,
    provider: 'codex',
    session: randomUUID(),
    alternate: { ...j.data.alternate, session: j.data.session },
    policy: { strict: true, limit: 1, charges: [{ time: Date.now(), kind: 'turn' }] },
  });
  const valid = fs.readFileSync(file);
  assert(!valid.includes('DO_NOT_COPY'));
  assert.deepEqual(fs.readFileSync(file + '.mirror'), valid);
  for (const bad of [
    Buffer.alloc(0),
    previous,
    valid.subarray(0, 40),
    Buffer.alloc(2 * 1024 * 1024 + 1),
  ]) {
    fs.writeFileSync(file, bad);
    const restored = open();
    assert(restored.recovered);
    assert.deepEqual(restored.data, j.data);
    assert.deepEqual(fs.readFileSync(file), bad); // Opening alone never rewrites evidence.
  }
  const saved = open();
  saved.add({ kind: 'Note', message: '다시 확인' });
  assert.equal(open().recovered, false);
  assert.equal(open().data.events.at(-1).message, '다시 확인');
  assert.deepEqual(fs.readFileSync(file), fs.readFileSync(file + '.mirror'));
});

test('silent cross-project copies, both damaged replicas and unsupported legacy records do not load', (t) => {
  const { open } = fixture(t);
  const j = open();
  j.set({ goal: '비공개' });
  const other = open('other').file;
  const unknown = () => open('other');
  fs.copyFileSync(j.file, other);
  assert.throws(unknown, /원본/);
  for (const suffix of ['.head', '.mirror']) fs.copyFileSync(j.file + suffix, other + suffix);
  assert.throws(unknown, /원본/);
  for (const suffix of ['.head', '.mirror']) fs.unlinkSync(other + suffix);
  for (const patch of [
    { format: 10 },
    { seq: -1 },
    { read: 1 },
    { provider: 'other' },
    { events: [{ kind: 'Stop', seq: 2, time: 1 }] },
    { seq: 5, events: [{ kind: 'Stop', seq: 1, time: -2 }] },
    { seq: 5, events: Array(2).fill({ kind: 'Stop', seq: 4, time: 1 }) },
    { events: Array(301).fill({}) },
  ]) {
    fs.writeFileSync(other, JSON.stringify({ ...initial(), ...patch }));
    assert.throws(unknown, /원본/);
  }
  fs.writeFileSync(j.file, '{');
  fs.writeFileSync(j.file + '.mirror', 'not the same revision');
  assert.throws(open, /원본/);
  assert.equal(fs.readFileSync(j.file, 'utf8'), '{');
});

test('forgotten tasks, discarded credentials and older charges never reappear in the recovery copy', (t) => {
  const { open } = fixture(t);
  const j = open();
  j.set({ tasks: [{ id: 'a', title: '이전업무', reason: '', waiting: false, at: 1, seq: 0 }] });
  const old = fs.readFileSync(j.file);
  j.add({ kind: 'Note', message: 'password=example-only' });
  j.set({
    tasks: [],
    policy: { strict: true, limit: 1, charges: [{ time: Date.now(), kind: 'review' }] },
  });
  for (const name of [j.file, j.file + '.mirror']) {
    const text = fs.readFileSync(name, 'utf8');
    assert.doesNotMatch(text, /이전업무|example-only/);
  }
  fs.truncateSync(j.file, 0);
  assert.deepEqual(open().data.tasks, []);
  assert.equal(open().data.policy.charges.length, 1);
  fs.writeFileSync(j.file + '.mirror', old);
  assert.throws(open, /원본/);
});

test('interrupted prepare, publish and mirror updates select only the committed generation', (t) => {
  const { open } = fixture(t);
  const j = open();
  const file = j.file;
  j.set({ goal: '직전' });
  const previous = fs.readFileSync(file);
  j.set({ goal: '다음' });
  const current = fs.readFileSync(file);
  const head = fs.readFileSync(file + '.head');
  const hash = (bytes) => new RecordPair(file, 2048).digest(bytes);
  fs.writeFileSync(file + '.head', hash(previous));
  fs.writeFileSync(file + '.mirror', previous);
  assert(open().recovered);
  assert.equal(open().data.goal, '직전');
  fs.writeFileSync(file + '.head', head);
  assert.equal(open().data.goal, '다음');
  assert.deepEqual(fs.readFileSync(file), current);
  const next = open();
  next.set({ goal: '그다음' });
  assert.deepEqual(fs.readFileSync(file), fs.readFileSync(file + '.mirror'));
  fs.writeFileSync(file + '.tmp', 'not committed');
  assert.equal(open().data.goal, '그다음');
});

test('failed atomic renames preserve the previous record and never acknowledge a partial write', (t) => {
  const { open } = fixture(t);
  const j = open();
  j.set({ goal: '선택' });
  const original = fs.renameSync;
  for (const suffix of ['', '.head', '.mirror']) {
    let once = true;
    const trap = t.mock.method(fs, 'renameSync', (src, dst) => {
      if (dst === j.file + suffix && once) {
        once = false;
        throw Error('simulated unavailable file');
      }
      return original(src, dst);
    });
    try {
      assert.throws(() => j.set({ goal: '미저장' }), /저장/);
    } finally {
      trap.mock.restore();
    }
    assert(!once);
    assert.equal(j.data.goal, '선택');
    assert.equal(open().data.goal, '선택');
    assert.deepEqual(fs.readFileSync(j.file), fs.readFileSync(j.file + '.mirror'));
  }
});

test('purge removes only its own replicas and temporary files and prevents stale writer resurrection', (t) => {
  const { dir, open } = fixture(t);
  const j = open();
  j.set({ goal: '보호' });
  const sibling = open('another');
  sibling.set({ goal: '다른 프로젝트' });
  const stale = open();
  j.set({ goal: '갱신' });
  assert.throws(() => stale.set({ goal: '다른 창' }));
  const stale2 = open();
  for (const suffix of ['.tmp', '.mirror.tmp', '.head.tmp', '.keep'])
    fs.writeFileSync(j.file + suffix, 'keep');
  j.clear();
  assert.throws(() => stale2.set({ goal: '제거 후 쓴 기록' }));
  assert.deepEqual(open().data, initial());
  assert.deepEqual(
    fs.readdirSync(dir).filter((n) => n.startsWith(path.basename(j.file))),
    [path.basename(j.file) + '.keep']
  );
  assert.equal(open('another').data.goal, '다른 프로젝트');
  assert(!j.recovered);
});

test('repeating a read cursor reuses only an intact on-disk commit', (t) => {
  const { open } = fixture(t);
  const j = open();
  j.add({ kind: 'Note', message: '확인' });
  const mark = () => j.set({ read: 1 });
  const writes = t.mock.method(fs, 'writeFileSync');
  mark();
  assert.equal(writes.mock.callCount(), 3);
  const valid = fs.readFileSync(j.file);
  mark();
  assert.equal(writes.mock.callCount(), 3);
  for (const name of [j.file + '.mirror', j.file]) {
    fs.truncateSync(name, 0);
    mark();
    assert.deepEqual(fs.readFileSync(name), valid);
    assert.equal(open().recovered, false);
  }
  assert.equal(writes.mock.callCount(), 9);
  fs.writeFileSync(j.file + '.tmp', 'abandoned');
  mark();
  assert(!fs.existsSync(j.file + '.tmp'));
  open().add({ kind: 'Note', message: '다른 창' });
  assert.throws(mark, /저장/);
  assert.equal(open().data.events.at(-1).message, '다른 창');
  fs.unlinkSync(j.file);
  assert.throws(mark, /저장/);
  assert(!fs.existsSync(j.file));
});

test('missing project primary is not resurrected from an orphaned mirror', (t) => {
  const { open } = fixture(t);
  const j = open();
  j.set({ goal: '기존' });
  fs.unlinkSync(j.file);
  assert.deepEqual(open().data, initial());
  open().set({ goal: '새 프로젝트' });
  assert.equal(open().data.goal, '새 프로젝트');
});

test('hard-linked inputs and temporary paths never read or overwrite another file', (t) => {
  const { open, dir } = fixture(t);
  const j = open();
  const external = path.join(dir, 'preserve.txt');
  fs.writeFileSync(external, 'preserve');
  fs.linkSync(external, j.file + '.tmp');
  assert.throws(() => j.set({ goal: '이동' }));
  fs.unlinkSync(j.file + '.tmp');
  fs.linkSync(external, j.file);
  assert.throws(open);
  j.clear();
  assert.equal(fs.readFileSync(external, 'utf8'), 'preserve');
});

test('encrypted recent folders can recover after removal, never from stale or cleartext copies', async (t) => {
  const { dir, recent } = fixture(t);
  const r = recent();
  const secret = path.join(dir, '삭제할내용');
  const keep = path.join(dir, '계속사용');
  await r.remember(secret);
  const previous = fs.readFileSync(r.file + '.mirror');
  await r.remember(keep);
  await r.forget(secret);
  for (const name of [r.file, r.file + '.mirror']) {
    const bytes = fs.readFileSync(name);
    assert(!bytes.includes(Buffer.from(keep)));
    assert(!cipher.decryptString(bytes).includes(secret));
  }
  fs.truncateSync(r.file);
  const another = recent();
  assert.deepEqual(
    (await another.list()).map((r) => r.cwd),
    [keep]
  );
  assert.equal(another.recovered, true);
  fs.writeFileSync(r.file + '.mirror', previous);
  await assert.rejects(r.list(), /원본/);
  await assert.rejects(r.remember(secret), /원본/);
  for (const suffix of ['.tmp', '.head.tmp', '.mirror.tmp'])
    fs.writeFileSync(r.file + suffix, previous);
  await r.clear();
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(await recent().list(), []);
});

test('unknown fields and credential-like inputs cannot enter the journal or its mirror', (t) => {
  const { open } = fixture(t);
  const j = open();
  j.set({ goal: '검토' });
  const before = fs.readFileSync(j.file);
  assert.throws(() => j.set({ raw: 'terminal output' }));
  assert.throws(() => j.set({ goal: 'token=fixture' }), /인증 정보/);
  assert.throws(() => j.set({ tasks: [{ title: '수정', reason: 'api_key=fixture' }] }), /인증 정보/);
  assert.throws(() => j.setCriteria([{ title: '인증', note: 'Bearer test_only' }]), /인증 정보/);
  assert.deepEqual(fs.readFileSync(j.file), before);
  assert.deepEqual(fs.readFileSync(j.file + '.mirror'), before);
  assert.deepEqual(open().data, j.data);
});

test('an absent recent index is never restored by deleting a project and its remnants are purged', async (t) => {
  const { dir, recent } = fixture(t);
  const r = recent();
  const folder = path.join(dir, '지운 프로젝트');
  await r.remember(folder);
  fs.unlinkSync(r.file);
  await r.forget(folder);
  assert.deepEqual(await recent().list(), []);
  assert.deepEqual(fs.readdirSync(dir), []);
});
