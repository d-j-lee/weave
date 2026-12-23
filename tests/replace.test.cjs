'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { replaceSync, replace, delays } = require('../src/core/replace.cjs');

function staged(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave 교체 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const from = path.join(dir, 'next.tmp');
  const to = path.join(dir, 'record');
  fs.writeFileSync(to, 'old');
  fs.writeFileSync(from, 'new');
  return { from, to };
}
// Fail the first `n` renames with `code`, then perform the real rename.
function flaky(n, code) {
  let calls = 0;
  const rename = (from, to) => {
    calls++;
    if (calls <= n) throw Object.assign(Error('held'), { code });
    return fs.renameSync(from, to);
  };
  return { rename, calls: () => calls };
}

test('a transient Windows sharing error is retried until the staged file replaces its target', (t) => {
  for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
    const { from, to } = staged(t);
    const r = flaky(2, code);
    replaceSync(from, to, r.rename);
    assert.equal(r.calls(), 3);
    assert.equal(fs.readFileSync(to, 'utf8'), 'new');
    assert.equal(fs.existsSync(from), false);
  }
});

test('a persistent sharing error surfaces after the bounded retries and keeps the old target', (t) => {
  const { from, to } = staged(t);
  const r = flaky(Infinity, 'EPERM');
  const started = Date.now();
  assert.throws(() => replaceSync(from, to, r.rename), { code: 'EPERM' });
  assert.equal(r.calls(), delays.length + 1);
  assert(Date.now() - started < 2000);
  assert.equal(fs.readFileSync(to, 'utf8'), 'old');
  assert.equal(fs.readFileSync(from, 'utf8'), 'new');
});

test('any other error surfaces at once without a retry', (t) => {
  for (const code of ['ENOSPC', 'ENOENT', undefined]) {
    const { from, to } = staged(t);
    const r = flaky(1, code);
    assert.throws(() => replaceSync(from, to, r.rename));
    assert.equal(r.calls(), 1);
    assert.equal(fs.readFileSync(to, 'utf8'), 'old');
  }
});

test('the asynchronous form retries the same codes and stops on the same bound', async (t) => {
  const ok = staged(t);
  let calls = 0;
  await replace(ok.from, ok.to, async (from, to) => {
    if (++calls === 1) throw Object.assign(Error('held'), { code: 'EBUSY' });
    return fs.promises.rename(from, to);
  });
  assert.equal(calls, 2);
  assert.equal(fs.readFileSync(ok.to, 'utf8'), 'new');
  const held = staged(t);
  calls = 0;
  await assert.rejects(
    replace(held.from, held.to, async () => {
      calls++;
      throw Object.assign(Error('held'), { code: 'EPERM' });
    }),
    { code: 'EPERM' }
  );
  assert.equal(calls, delays.length + 1);
});
