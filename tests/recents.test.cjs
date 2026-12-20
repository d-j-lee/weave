'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Recents } = require('../src/core/recents.cjs');

// Reversible fixture for the safeStorage contract. No OS secrets or real workspace data.
const encode = (s) => Buffer.from(Buffer.from(s).toString('base64'));
const decode = (b) => Buffer.from(b.toString(), 'base64').toString();
const cipher = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (s) => encode(s),
  decryptStringAsync: async (b) => ({ result: decode(b), shouldReEncrypt: true }),
  isEncryptionAvailable: () => assert.fail('synchronous fallback'),
};
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'Weave 최근 '));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const profile = path.join(dir, 'profile');
  const cwd = path.join(dir, '테스트 프로젝트');
  const index = new Recents(profile, cipher);
  return { profile, cwd, index, file: index.file };
}

test('recent entries contain only the encrypted path, stable UUID and open time', async (t) => {
  const { profile, cwd, index, file } = await fixture(t);
  assert.deepEqual(await index.list(), []);
  await assert.rejects(fs.stat(profile), { code: 'ENOENT' });
  await index.remember(cwd);
  const bytes = await fs.readFile(file);
  assert(!bytes.includes(Buffer.from(cwd)));
  const [row] = await index.list();
  assert.deepEqual(Object.keys(row).sort(), ['at', 'cwd', 'id']);
  assert.equal(row.cwd, cwd);
  assert.match(row.id, /^[0-9a-f-]{36}$/);
  assert(Number.isSafeInteger(row.at) && row.at > 0);
  assert.deepEqual(JSON.parse(decode(bytes)), [row]);
  row.cwd = 'changed caller copy';
  const reopened = new Recents(profile, cipher);
  assert.equal((await reopened.list())[0].cwd, cwd);
  assert.deepEqual(await fs.readFile(file), bytes);
  assert.deepEqual((await fs.readdir(profile)).sort(), [
    'recents.enc',
    'recents.enc.head',
    'recents.enc.mirror',
  ]);
  assert.deepEqual(await fs.readFile(file + '.mirror'), bytes);
  assert(!(await fs.readFile(file + '.head')).includes(Buffer.from(cwd)));
  await assert.rejects(fs.stat(cwd), { code: 'ENOENT' });
});

test('Windows paths are local, canonical and case insensitive, even during purge', async (t) => {
  const { profile } = await fixture(t);
  const index = new Recents(profile, cipher, path.win32);
  const root = 'D:\\서비스\\결제';
  for (const invalid of [
    null,
    1,
    '',
    'C:api',
    '\\repo',
    '\\\\server\\share',
    '\\\\?\\C:\\api',
    '\\\\.\\C:\\api',
    'C:\\a\\..\\b',
    'C:\\api\\.',
    'C:\\a:stream',
    'C:\\service\\NUL',
    'C:\\COM1.test\\src',
    'C:\\CONOUT$',
    'C:\\a.\\b',
    'C:\\a \\b',
    'C:\\a\u202eb',
    'C:\\a\nb',
    'C:\\a\0b',
    'C:\\' + 'a'.repeat(32768),
  ]) {
    await assert.rejects(index.remember(invalid), /로컬 절대 경로/);
  }
  await index.remember(root);
  const [first] = await index.list();
  await index.remember('C:\\same\\결제');
  await index.remember(root.toLowerCase());
  const list = await index.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, first.id);
  assert.equal(list[0].cwd, root.toLowerCase());
  await index.forget(root);
  assert.deepEqual(await index.list(), [list[1]]);
  await assert.rejects(index.remove('../file'));
  await index.remove(first.id);
  assert.deepEqual(await index.list(), [list[1]]);
  await index.remove(list[1].id.toUpperCase());
  assert.deepEqual(await fs.readdir(profile), []);
});

test('concurrent opens, removal and clear commit in call order across index instances', async (t) => {
  const { profile, cwd, index } = await fixture(t);
  const other = new Recents(profile, cipher);
  const folders = Array.from({ length: 10 }, (_, n) => path.join(cwd, String(n)));
  await Promise.all(folders.map((folder, i) => (i % 2 ? index : other).remember(folder)));
  const list = await index.list();
  assert.deepEqual(
    list.map((e) => e.cwd),
    folders.slice(2).reverse()
  );
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const slow = new Recents(profile, {
    ...cipher,
    encryptStringAsync: async (s) => {
      entered.resolve();
      await gate.promise;
      return encode(s);
    },
  });
  const first = slow.remember(cwd);
  await entered.promise;
  const actions = [
    first,
    other.remove(list[0].id),
    index.list(),
    index.clear(),
    slow.list(),
    other.remember(folders[0]),
    index.list(),
  ];
  const beforeFlush = await fs.readFile(index.file);
  gate.resolve();
  assert.deepEqual(JSON.parse(decode(beforeFlush)), list);
  const [, , before, , empty, , after] = await Promise.all(actions);
  assert.equal(before[0].cwd, cwd);
  assert(!before.some((e) => e.id === list[0].id));
  assert.deepEqual(empty, []);
  assert.deepEqual(
    after.map((e) => e.cwd),
    [folders[0]]
  );
});

test('unavailable, failed or passthrough encryption never writes or replaces the index', async (t) => {
  const { profile, index, file, cwd } = await fixture(t);
  const disabled = new Recents(profile, { ...cipher, isAsyncEncryptionAvailable: async () => false });
  await assert.rejects(disabled.remember(cwd), /암호화/);
  if (process.platform === 'linux') {
    const plain = new Recents(profile, { ...cipher, getSelectedStorageBackend: () => 'basic_text' });
    await assert.rejects(plain.remember(cwd), /암호화/);
  }
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  const legacy = {
    isEncryptionAvailable: () => true,
    encryptString: encode,
    decryptString: decode,
  };
  await new Recents(profile, legacy).remember(cwd);
  const old = await fs.readFile(file);
  await assert.rejects(disabled.list(), /원본/);
  for (const bad of [
    { ...cipher, encryptStringAsync: async () => Buffer.from('garbage') },
    { ...cipher, encryptStringAsync: async (s) => Buffer.from(s) },
    {
      ...cipher,
      encryptStringAsync: async () => {
        throw Error(cwd);
      },
    },
  ]) {
    await assert.rejects(
      new Recents(profile, bad).remember(cwd + '2'),
      (err) => !err.message.includes(cwd)
    );
    assert.deepEqual(await fs.readFile(file), old);
  }
  assert.equal((await index.list())[0].cwd, cwd);
  await disabled.clear();
  assert.deepEqual(await fs.readdir(profile), []);
});

test('bad ciphertext and malformed or duplicate records require explicit reset', async (t) => {
  const { index, profile, file, cwd } = await fixture(t);
  await fs.mkdir(profile);
  const row = { id: randomUUID(), cwd, at: 1 };
  const values = [
    {},
    [null],
    [{ ...row, id: 'fake' }],
    [{ ...row, at: -1 }],
    [{ ...row, cwd: '../else' }],
    [{ ...row, text: 'unexpected' }],
    [row, { ...row, id: randomUUID() }],
    [row, { ...row, cwd: cwd + '2' }],
    Array.from({ length: 9 }, (_, i) => ({ id: randomUUID(), cwd: cwd + i, at: i })),
  ];
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.alloc(1024 * 1024 + 1),
    encode('invalid'),
    ...values.map((v) => encode(JSON.stringify(v))),
  ]) {
    await fs.writeFile(file, bytes);
    await assert.rejects(index.list(), /원본/);
    await assert.rejects(index.remember(cwd), /원본/);
    await assert.rejects(index.forget(cwd), /원본/);
    assert.deepEqual(await fs.readFile(file), bytes);
  }
  await fs.writeFile(file + '.tmp', encode('interrupted'));
  await fs.writeFile(path.join(profile, 'unrelated'), 'keep');
  await index.clear();
  assert.deepEqual(await fs.readdir(profile), ['unrelated']);
  await index.remember(cwd);
  assert.equal((await index.list())[0].cwd, cwd);
});
