'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: sleep } = require('node:timers/promises');
const { Workspace } = require('../src/core/workspace.cjs');
const { createPilot, seed, reference } = require('../src/core/pilot.cjs');
const { binaries } = require('../src/core/policy.cjs');
const { prepare } = require('../src/core/assistant-validation.cjs');
const voice = require('../src/core/assistant-voice.js');
const { runCopy } = require('../src/core/test-runner.cjs');
const bin = binaries();
const yes = () => true;

async function fixture(t, compare = false) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 음성 재검증 '));
  const cwd = await createPilot(base, bin.git);
  const ws = new Workspace({ cwd, base, bin, cap: {}, send() {} });
  t.after(() => {
    ws.dispose();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  await assert.rejects(prepare(ws), /한 번 실행/);
  if (compare) {
    ws.pilot = seed;
    await reference(ws, yes);
    for (let i = 0; i < 500 && ws.batch.active; i++) await sleep(20);
    assert.equal(ws.batch.run.status, 'ready');
  }
  const input = {
    names: ['once.cjs', 'once.test.cjs'],
    entry: 'once.test.cjs',
    runId: ws.batch.run?.id,
  };
  const local = () => ws.validation.execute(input, yes);
  await local();
  const first = ws.journal.data.checks[0];
  const grant = await prepare(ws);
  assert.equal(ws.journal.data.checks[0], first);
  assert.equal(ws.journal.data.checks.length, 1);
  assert.match(grant.detail, /once.test.cjs/);
  assert.match(grant.detail, /네트워크/);
  assert(grant.valid());
  return { ws, grant, local, first, file: path.join(cwd, 'once.cjs') };
}

test('voice recheck runs the exact captured copy, reports actual failures, and refuses an intervening PC check', async (t) => {
  const { ws, grant, local, first } = await fixture(t);
  const pending = grant.run(yes);
  assert(!grant.valid());
  assert.match((await grant.run(yes)).summary, /보류/);
  const result = await pending;
  assert(!result.ok);
  assert.match(result.summary, /5건 중 3건 통과, 2건 실패/);
  assert.doesNotMatch(JSON.stringify(result), /once|charge|Weave/);
  const after = ws.journal.data.checks[0];
  assert.notEqual(after.id, first.id);
  assert.equal(after.revision, first.revision);
  assert.equal(ws.journal.data.checks.length, 2);
  assert(grant.valid());
  assert.deepEqual(await grant.run(yes), result);
  assert.notEqual(ws.journal.data.checks[0].id, after.id);
  await local();
  assert(!grant.valid());
  assert.match((await grant.run(yes)).summary, /보류/);
  assert.equal(ws.journal.data.checks.length, 4);
});

test('a real pair of original and proposed copies retains the worktree and detects modified proposal bytes', async (t) => {
  const { ws, grant, file } = await fixture(t, true);
  const bytes = fs.readFileSync(file);
  const result = await grant.run(yes);
  assert(result.ok, result.summary);
  assert.match(result.summary, /원본 5건 중 3건 통과.*5건 중 5건 통과/);
  assert.match(result.summary, /해소 2건, 회귀 0건/);
  assert.match(result.summary, /적용하지 않았어요/);
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert(grant.valid());
  ws.batch.run.proposal.edits[0].after += '\n// unexpected';
  ws.validation.runner = assert.fail;
  assert.match((await grant.run(yes)).summary, /보류/);
  assert(!grant.valid());
  assert.equal(ws.journal.data.checks.length, 2);
});

test('drift, model permission prompts and inactive grants block voice recheck before test launch', async (t) => {
  const { ws, grant, file } = await fixture(t);
  ws.validation.runner = assert.fail;
  ws.phase = 'approval';
  assert(!grant.valid());
  assert.match((await grant.run(yes)).summary, /보류/);
  ws.phase = 'idle';
  assert.match((await grant.run(() => false)).summary, /보류/);
  assert(!grant.valid());
  ws.closing = true; // A previous terminal has exited. Fresh local checks are still available.
  const fresh = await prepare(ws);
  fs.appendFileSync(file, '\n// later edit');
  assert.match((await fresh.run(yes)).summary, /보류/);
  assert(!fresh.valid());
  assert.equal(ws.journal.data.checks.length, 1);
  await assert.rejects(prepare(ws), /파일 또는 변경안/);
});

test('a test edited after preflight and before launch makes the comparison stale', async (t) => {
  const { ws, grant } = await fixture(t, true);
  let copies = 0;
  ws.validation.runner = (...args) => {
    if (++copies === 2) fs.appendFileSync(path.join(ws.cwd, 'once.test.cjs'), '\n// changed');
    return runCopy(...args);
  };
  const result = await grant.run(yes);
  assert(!result.ok);
  assert.match(result.summary, /파일이나 변경안이 바뀌었어요/);
  const row = ws.journal.data.checks[0];
  assert.equal(row.before.passed, 3);
  assert.equal(row.status, 'stale');
  assert(!row.result);
  assert(!grant.valid());
});

test('an edit changed while the proposed copy runs prevents a successful receipt', async (t) => {
  const { ws, grant } = await fixture(t, true);
  let copies = 0;
  ws.validation.runner = async (...args) => {
    const measured = await runCopy(...args);
    if (++copies === 2) ws.batch.run.proposal.edits[0].after += '\n// unexpected';
    return measured;
  };
  const result = await grant.run(yes);
  assert(result.held);
  assert(!result.ok);
  assert.doesNotMatch(result.summary, /통과/);
  const row = ws.journal.data.checks[0];
  assert.equal(row.result.passed, 5);
  assert.equal(row.status, 'stale');
  assert(!grant.valid());
});

test('desktop cancellation during a voice run stops it and changing provider revokes a fresh grant', async (t) => {
  const { ws, grant, local } = await fixture(t);
  ws.validation.runner = (...args) => {
    ws.validation.cancel();
    return runCopy(...args);
  };
  const result = await grant.run(yes);
  assert(!result.ok);
  assert.match(result.summary, /중단/);
  assert.equal(ws.journal.data.checks[0].status, 'cancelled');
  assert(!grant.valid());
  ws.validation.runner = runCopy;
  await local();
  const fresh = await prepare(ws);
  ws.selectProvider('codex');
  assert(!fresh.valid());
  assert((await fresh.run(yes)).held);
});

test('Korean speech turns confirm one real comparison and read back only its aggregate result', async (t) => {
  const { ws, grant, first } = await fixture(t, true);
  const dialog = voice.create({
    plans: [{ action: 'verify', limit: 1, scope: grant }],
    until: Date.now() + 60000,
    authorized: yes,
  });
  const base = { revision: 'test', spoken: '' };
  const send = (op, body) => dialog.dispatch(op, body, base, assert.fail, 'assist', 'fixture');
  const view = () => send('view', {});
  const say = (text) => send('say', { text, revision: view().revision });
  assert.match(say('테스트 다시 실행해 줘').spoken, /실행 확정/);
  assert.equal(ws.journal.data.checks[0], first);
  assert.equal(say('실행 확정').voice.job.status, 'running');
  for (let i = 0; i < 1000 && view().voice.job.status === 'running'; i++) await sleep(20);
  const receipt = say('결과 알려줘');
  assert.equal(receipt.voice.job.status, 'succeeded');
  assert.equal(receipt.voice.actions[0].left, 0);
  assert.match(receipt.spoken, /원본 5건 중 3건 통과.*5건 중 5건 통과/);
  assert.doesNotMatch(JSON.stringify(receipt), /once|charge|Node\.js/);
  assert.equal(ws.journal.data.checks.length, 2);
});

test('a grant withdrawn during copy setup prevents launch and cannot be replayed', async (t) => {
  const { ws, grant } = await fixture(t);
  // The front checks pass. The just-in-time check sees the running record
  // only after the copy exists and before the child process can be spawned.
  const result = await grant.run(() => ws.journal.data.checks[0].status !== 'running');
  assert(!result.ok);
  assert.match(result.summary, /중단/);
  const row = ws.journal.data.checks[0];
  assert.equal(row.status, 'cancelled');
  assert(!row.result);
  assert(!grant.valid());
  assert.match((await grant.run(yes)).summary, /보류/);
});

test('revocation between halves of a comparison cancels the second launch without reporting a pass', async (t) => {
  const { ws, grant } = await fixture(t, true);
  const result = await grant.run(() => ws.validation.panel.phase !== '변경안 실행');
  assert(!result.ok);
  assert.match(result.summary, /중단/);
  const row = ws.journal.data.checks[0];
  assert.equal(row.before.passed, 3);
  assert.equal(row.status, 'cancelled');
  assert(!row.result);
  assert(!grant.valid());
});
