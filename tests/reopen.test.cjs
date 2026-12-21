'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { authorize, verify } = require('../src/core/reopen.cjs');
const yes = () => true;
function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '열기-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const rows = Array.from({ length: 6 }, (_, i) => {
    const cwd = path.join(base, '프로젝트 ' + i);
    fs.mkdirSync(cwd);
    return { id: randomUUID(), cwd, at: 1 };
  });
  return { rows, ids: rows.map((r) => r.id) };
}
test('selection preserves explicit order, confirms all paths and detects replacement before rebind', async (t) => {
  const { rows, ids } = setup(t);
  const selection = { ids: [ids[3], ids[1]] };
  let prompts = 0;
  const result = await authorize(
    selection,
    () => rows,
    (title, detail) => {
      prompts++;
      assert.ok(detail.indexOf(rows[3].cwd) < detail.indexOf(rows[1].cwd));
      assert.ok(!detail.includes(rows[0].cwd));
      return true;
    },
    yes
  );
  assert.equal(prompts, 1);
  assert.deepEqual(
    result.map((r) => r.id),
    selection.ids
  );
  result.forEach(verify);
  fs.renameSync(rows[1].cwd, rows[1].cwd + '-old');
  fs.mkdirSync(rows[1].cwd);
  assert.throws(() => verify(result[1]));
});
test('cancel never touches a missing folder and stale, oversized or injected selections never open', async (t) => {
  const { rows, ids } = setup(t);
  const choose = { ids: ids.slice(0, 2) };
  for (const bad of [
    { ids },
    { ids: [ids[0], ids[0]] },
    { ...choose, cwd: rows[2].cwd },
    { ids: [ids[0], randomUUID()] },
    { ids: [] },
    null,
  ])
    await assert.rejects(
      authorize(
        bad,
        () => rows,
        () => assert.fail(),
        yes
      )
    );
  let reads = 0;
  await assert.rejects(
    authorize(choose, () => (reads++ ? rows.slice(1) : rows), yes, yes),
    /바뀌/
  );
  await assert.rejects(
    authorize(
      choose,
      () => rows,
      yes,
      () => false
    )
  );
  fs.rmdirSync(rows[1].cwd);
  assert.equal(
    await authorize(
      choose,
      () => rows,
      () => false,
      yes
    ),
    null
  );
  await assert.rejects(
    authorize(choose, () => rows, yes, yes),
    /바뀌/
  );
});
test('one nested project blocks the entire attempt before creating a workspace', async (t) => {
  const { rows, ids } = setup(t);
  rows[1].cwd = path.join(rows[0].cwd, 'nested');
  fs.mkdirSync(rows[1].cwd);
  await assert.rejects(
    authorize({ ids: ids.slice(0, 2) }, () => rows, yes, yes),
    /하위/
  );
});
test('reopening through a linked parent or a replaced folder link fails before binding', async (t) => {
  const { rows, ids } = setup(t);
  const selected = { ids: ids.slice(0, 2) };
  const link = path.join(rows[4].cwd, 'link');
  fs.symlinkSync(rows[3].cwd, link, 'junction');
  fs.mkdirSync(path.join(rows[3].cwd, 'child'));
  const original = rows[0].cwd;
  for (const folder of [link, path.join(link, 'child')]) {
    rows[0].cwd = folder;
    await assert.rejects(authorize(selected, () => rows, yes, yes), /바뀌/);
  }
  rows[0].cwd = original;
  const [entry] = await authorize(selected, () => rows, yes, yes);
  fs.rmdirSync(original);
  fs.symlinkSync(rows[2].cwd, original, 'junction');
  assert.throws(() => verify(entry), /바뀌/);
});
test('a deferred refusal or a non-boolean answer opens nothing; a deferred approval opens the selection', async (t) => {
  const { rows, ids } = setup(t);
  const choose = { ids: ids.slice(0, 2) };
  assert.equal(
    await authorize(
      choose,
      () => rows,
      async () => false,
      yes
    ),
    null
  );
  assert.equal(
    await authorize(
      choose,
      () => rows,
      () => 'yes',
      yes
    ),
    null
  );
  const result = await authorize(
    choose,
    () => rows,
    async () => true,
    yes
  );
  assert.deepEqual(
    result.map((r) => r.id),
    choose.ids
  );
});
