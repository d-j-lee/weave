'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: pause } = require('node:timers/promises');
const { Workspace } = require('../src/core/workspace.cjs');
const { createPilot, seed, reference } = require('../src/core/pilot.cjs');
const { runCopy, decode, isTest, compare } = require('../src/core/test-runner.cjs');
const { binaries, gitOverrides } = require('../src/core/policy.cjs');
const O = require('../src/core/oversight.js');
const H = require('../src/core/handoff.js');
const W = require('../src/core/worklist.js');
const { Journal } = require('../src/core/journal.cjs');
const bin = binaries();
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (t) => Buffer.from(Buffer.from(t).toString('base64')),
  decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
};
const request = { entry: 'once.test.cjs', names: ['once.test.cjs', 'once.cjs'] };
const yes = () => true;
async function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 검증 '));
  const cwd = await createPilot(base, bin.git);
  const opened = [];
  function open() {
    const w = new Workspace({ cwd, base, bin, cap: {}, cipher, send() {} });
    opened.push(w);
    return w;
  }
  t.after(() => {
    for (const w of opened) w.dispose();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  const w = open();
  w.pilot = seed;
  return {
    w,
    base,
    cwd,
    open,
    file: path.join(cwd, 'once.cjs'),
    suite: path.join(cwd, 'once.test.cjs'),
  };
}
async function prepare(w) {
  assert(await reference(w, yes));
  for (let n = 0; n < 500 && w.batch.active; n++) await pause(20);
  const r = w.batch.run;
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.calls, 0);
  assert(r.reference);
  assert(r.patchOK);
  return r;
}
async function run(w, r = null) {
  assert(await w.validation.execute({ ...request, runId: r?.id }, yes));
  return w.snapshot().checks[0];
}
const JS = (body) => [{ name: 'check.test.cjs', content: body }];
const script = (code, controller = new AbortController(), timeout = 5000) =>
  runCopy(bin.node, JS(code), 'check.test.cjs', controller.signal, timeout);
test('a Git override names the variables to unset but never their values', async (t) => {
  const keys = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const k of keys) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  });
  for (const k of keys) process.env[k] = 'C:\\private-' + k;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 검증 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  await assert.rejects(createPilot(base, bin.git), (e) => {
    assert.match(e.message, /^Git 경로 재정의를 해제하세요\. \(GIT_/);
    assert.match(e.message, / 외 \d+개\)$/);
    assert(!e.message.includes('private-'));
    return true;
  });
  assert.throws(
    () => gitOverrides(/^GIT_DIR$/, '확인'),
    (e) => e.message === '확인 (GIT_DIR)'
  );
  delete process.env.GIT_DIR;
  assert.doesNotThrow(() => gitOverrides(/^GIT_DIR$/, '확인'));
});
test('Node copy runner rejects empty, skipped-only, forged and malformed success signals', async () => {
  assert(!isTest('../x.test.cjs'));
  assert(!isTest('secret.test.cjs'));
  assert(!isTest('once.cjs'));
  await assert.rejects(script("console.log('PASS 4 passed\\n# tests 4\\n# pass 4')"));
  await assert.rejects(script('process.exit(0)'));
  const x = await script("require('node:test').test.skip('pending',()=>{});");
  assert.equal(x.meta.skipped, 1);
  assert.equal(compare(x, x).passed, false);
  assert.throws(() =>
    decode('MARK{"type":"end","success":true,"node":"24.0.0","counts":{}}', 'MARK', 0, 1)
  );
});
test('copy preload removes Windows search paths and account fields before module evaluation', () => {
  const preload = require.resolve('../src/core/test-reporter.cjs');
  const env = {
    WEAVE_REPORT: 'fixture',
    Path: 'parent-search-path',
    USERNAME: 'fixture',
    USERDOMAIN: 'fixture',
    HOMEDRIVE: 'X:',
    LOGONSERVER: 'fixture',
    TZ: 'UTC',
  };
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
  const script = `const blocked = /^(PATH|USERNAME|USERDOMAIN|HOMEDRIVE|LOGONSERVER|WEAVE_REPORT)$/i;
    process.stdout.write(JSON.stringify([Object.keys(process.env).filter(k => blocked.test(k)),process.env.TZ]));`;
  const result = execFileSync(bin.node, ['--require', preload, '--input-type=module', '-e', script], {
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.deepEqual(JSON.parse(result), [[], 'UTC']);
});
test('runner strips caller environment and does not grant writes or subprocesses', async () => {
  const x = await script(String.raw`
    const test=require('node:test'), assert=require('node:assert/strict');
    const inherited = Object.keys(process.env).filter(key =>
      !['TEMP','TMP','TMPDIR','HOME','USERPROFILE','TZ','SYSTEMROOT'].includes(key.toUpperCase())
    );
    test('restricted',()=>{
      assert.deepEqual(inherited, []);
      assert.equal(process.env.PATH === undefined, true);
      assert.equal(process.env.NODE_OPTIONS,undefined);
      assert.equal(process.env.NODE_TEST_CONTEXT,undefined);
      assert.equal(process.env.WEAVE_REPORT,undefined);
      for (const name of ['HOME','USERPROFILE','TEMP']) {
        assert.equal(require('node:path').relative(process.cwd(),process.env[name]),'');
      }
      assert.equal(process.env.TZ,'UTC');
      assert.throws(()=>require('node:fs').writeFileSync('side.txt','x'),{code:'ERR_ACCESS_DENIED'});
      assert.throws(()=>require('node:child_process').spawnSync(process.execPath,['-v']),{code:'ERR_ACCESS_DENIED'});
    });
  `);
  assert.equal(x.meta.passed, 1, x.cases[0].reason);
});
test('runner kills hanging and noisy children and handles an explicit abort', async () => {
  await assert.rejects(script('setInterval(()=>{},500)', new AbortController(), 250), /시간/);
  await assert.rejects(script("process.stdout.write('x'.repeat(1200000))"), /출력/);
  const abort = new AbortController();
  const pending = script('setInterval(()=>{},500)', abort);
  setTimeout(() => abort.abort(), 75);
  await assert.rejects(pending, /중단|abort/i);
});
test('comparison identifies fixes, regressions, removed and extra test cases, rejects duplicate identities', () => {
  const cases = (items) => ({
    meta: {
      node: '24.0.0',
      passed: items.filter((x) => x.state === 'pass').length,
      total: items.length,
      skipped: 0,
    },
    cases: items,
  });
  const pass = (name) => ({ name, line: 12, state: 'pass' }),
    fail = (name) => ({ ...pass(name), state: 'fail' });
  const a = cases([fail('a'), pass('b'), pass('c')]);
  const b = cases([pass('a'), fail('b'), pass('d')]);
  const r = compare(a, b);
  assert.deepEqual(r.counts, { fixed: 1, regressed: 1, missing: 1, added: 1 });
  assert(!r.passed);
  assert(!compare(a, cases([pass('a'), pass('b'), pass('d')])).passed);
  assert.throws(() => compare(cases([fail('a'), fail('a')]), b));
});
test('preflight cancellation and file drift between approval and execution never spawn the runner', async (t) => {
  const { w, file } = await setup(t);
  let invoked = false;
  w.validation.runner = () => {
    invoked = true;
  };
  assert.equal(await w.validation.execute(request, () => false), false);
  await assert.rejects(
    w.validation.execute(request, () => {
      fs.appendFileSync(file, '\n// drift');
      return true;
    }),
    /달라졌/
  );
  assert(!invoked);
  assert.equal(w.snapshot().checks.length, 0);
  await assert.rejects(w.validation.execute({ entry: 'once.cjs', names: ['once.cjs'] }, yes));
});
test('real pilot comparison, immutable gate, explicit criterion binding, recovery after restart and original byte match', async (t) => {
  const { w, open, cwd, file, suite } = await setup(t);
  const initial = fs.readFileSync(file),
    source = fs.readFileSync(suite);
  const bad = await run(w);
  assert.equal(bad.result.passed, 3);
  assert.equal(bad.result.code, 1);
  assert.equal(bad.status, 'failed');
  assert.equal(W.attention(w.snapshot()).target, 'validation');
  assert(!JSON.stringify(W.entry('x', w.snapshot())).includes(request.entry));
  const r = await prepare(w);
  await assert.rejects(w.batch.integrate(r.id, false, yes), /검증/);
  const good = await run(w, r);
  assert.deepEqual(good.delta, { fixed: 2, regressed: 0, missing: 0, added: 0 });
  assert.equal(good.result.passed, 5);
  assert.equal(good.result.code, 0);
  assert.equal(good.status, 'passed');
  assert.equal(w.snapshot().testMatch, 'original');
  assert(O.excerpt(w.snapshot()).includes('변경안 미적용'));
  assert(!O.excerpt(w.snapshot()).includes('once'));
  assert.deepEqual(fs.readFileSync(file), initial);
  const privateName = w.snapshot().testPanel.rows[0].name;
  assert(!fs.readFileSync(w.journal.file, 'utf8').includes(privateName));
  assert(!H.draft(w.snapshot(), { files: [] }).includes(privateName));
  assert(H.draft(w.snapshot(), { files: [] }).includes('3/5 → 5/5'));
  await assert.rejects(w.validation.proof(good.id), /다릅니다/);
  await assert.rejects(
    w.batch.integrate(
      r.id,
      false,
      () => {
        fs.appendFileSync(suite, '\n// drift');
        return true;
      },
      true
    ),
    /검증/
  );
  fs.writeFileSync(suite, source);
  assert(await w.batch.integrate(r.id, false, yes, true));
  assert.equal(w.snapshot().testMatch, 'target');
  assert(!fs.readFileSync(w.recovery.file).includes('const results = new Map'));
  assert.notDeepEqual(fs.readFileSync(file), initial);
  const change = (op, fields) => w.criterion({ op, ...fields, seq: w.journal.data.seq, goal: '' });
  await change('add', { title: '동일 키 한 번' });
  await change('verified', {
    id: w.journal.data.criteria[0].id,
    note: '동시 요청 8개',
    proof: good.id,
  });
  assert.equal(w.journal.data.criteria[0].proof.total, 5);
  assert.equal((await run(w)).status, 'passed');
  w.dispose();
  const again = open();
  assert.equal(again.snapshot().checks.length, 3);
  assert.equal(again.snapshot().testPanel.rows.length, 0);
  assert.equal(again.snapshot().recovery.names[0], 'once.cjs');
  assert.equal(await again.recovery.restore(() => false), false);
  // A deferred refusal or a non-boolean answer leaves the recovery point and files untouched.
  assert.equal(await again.recovery.restore(async () => false), false);
  assert.equal(await again.recovery.restore(() => 'yes'), false);
  assert.equal(again.snapshot().recovery.names[0], 'once.cjs');
  const current = fs.readFileSync(file);
  fs.appendFileSync(file, '\n// later user change');
  await assert.rejects(again.recovery.restore(yes), /바뀌/);
  assert(fs.readFileSync(file, 'utf8').includes('later user change'));
  fs.writeFileSync(file, current);
  assert(await again.recovery.restore(async () => true));
  assert.equal(again.snapshot().criteria[0].status, 'stale');
  assert.equal(again.snapshot().recovery, null);
  assert.equal(again.snapshot().checks[0].status, 'stale');
  assert.deepEqual(fs.readFileSync(file), initial);
  assert.equal((await run(again)).result.passed, 3);
  assert.equal(execFileSync(bin.git, ['status', '--porcelain'], { cwd, encoding: 'utf8' }), '');
});
test('test proof is bound to the full selected set and becomes stale after external test changes', async (t) => {
  const { w, suite } = await setup(t);
  fs.writeFileSync(suite, "require('node:test').test('ok',()=>{})\n");
  const x = await run(w);
  await w.criterion({ op: 'add', title: '검증', seq: w.snapshot().seq, goal: '' });
  await w.criterion({
    op: 'verified',
    id: w.snapshot().criteria[0].id,
    note: '별도 확인',
    proof: x.id,
    seq: w.snapshot().seq,
    goal: '',
  });
  fs.appendFileSync(suite, '// edit');
  await Promise.all([w.checkCriteria(), w.validation.refresh()]);
  assert.equal(w.snapshot().criteria[0].reason, 'test');
  assert.equal(w.snapshot().checks[0].status, 'stale');
  await assert.rejects(w.validation.proof(x.id));
});
test('interruption recovery is metadata only, no automatic retry, parallel execution refused and cancellation stops the child', async (t) => {
  const { w, base, cwd, suite } = await setup(t);
  fs.writeFileSync(
    suite,
    "require('node:test').test('waiting',async()=>new Promise(r=>setTimeout(r,15000)))"
  );
  const promise = run(w);
  for (let n = 0; n < 500 && !w.validation.panel.phase; n++) await pause(10);
  assert.equal(w.snapshot().checks[0].status, 'running');
  const restored = new Journal(path.join(base, 'history'), cwd);
  assert.equal(restored.data.checks[0].status, 'interrupted');
  assert.equal(W.attention({ ...w.snapshot(), checks: restored.data.checks }).label, '검증 복구');
  await assert.rejects(run(w), /진행/);
  await assert.rejects(reference(w, yes), /실행/);
  w.validation.cancel();
  assert.equal((await promise).status, 'cancelled');
  assert(!w.active);
});
test('runner error and post-execution drift cannot be passed off as success', async (t) => {
  const { w, file } = await setup(t);
  const observed = w.validation.runner;
  w.validation.runner = async (...args) => {
    const x = await observed(...args);
    fs.appendFileSync(file, '// while running\n');
    return x;
  };
  assert.equal((await run(w)).status, 'stale');
  w.validation.runner = () => {
    throw Error('local detail only');
  };
  assert.equal((await run(w)).status, 'error');
  assert(!fs.readFileSync(w.journal.file, 'utf8').includes('local detail only'));
});
test('a failed or interrupted comparison cannot be bypassed by switching off the project preference', async (t) => {
  const { w } = await setup(t),
    r = await prepare(w);
  w.validation.runner = async () => {
    throw Error('failed');
  };
  assert.equal((await run(w, r)).status, 'error');
  const item = w.snapshot().checks[0];
  assert(O.hold(w.snapshot()));
  assert.throws(() => w.validation.acknowledge({ ...item, status: 'failed' }));
  assert(w.validation.acknowledge(item));
  assert(!O.hold(w.snapshot()));
  assert.equal(w.snapshot().checks[0].status, 'error');
  assert.throws(() => w.validation.acknowledge(item));
  w.setLimits({ strict: false, limit: 3 });
  await assert.rejects(w.batch.integrate(r.id, false, yes), /비교/);
  assert(O.gate({ policy: { strict: true } }, { id: 'other' }));
  assert(!O.gate({ policy: { strict: true } }, { applied: true }));
  assert(!O.gate({ policy: { strict: false } }, { id: 'other' }));
});
test('rolling project budget counts all automatic paths, survives reopening and fails closed on storage errors', async (t) => {
  const { w, open } = await setup(t);
  w.setLimits({ limit: 3, strict: true });
  for (const kind of ['coach', 'review', 'follow']) assert(w.consume(kind));
  assert(!w.consume('review'));
  assert.equal(O.budget(w.snapshot()).left, 0);
  const again = open();
  assert(again.snapshot().policy.strict);
  assert.equal(O.budget(again.snapshot()).left, 0);
  assert.equal(O.budget(again.snapshot(), Date.now() + 86400001).left, 3);
  again.setLimits({ limit: 5, strict: false });
  assert.equal(O.budget(again.snapshot()).left, 2);
  again.journal.set = () => {
    throw Error('no space');
  };
  assert(!again.consume('coach'));
  assert(again.problem);
  assert.throws(() => O.restore({ policy: { strict: false, charges: [], limit: 999 } }));
  assert.throws(() => O.restore({ checks: [{ status: 'passed' }] }));
});
test('pilot refuses an unrelated repository and altered reference code', async (t) => {
  const { w, file } = await setup(t);
  fs.appendFileSync(file, '// user');
  await assert.rejects(reference(w, yes), /원본/);
  w.pilot = null;
  await assert.rejects(reference(w, yes), /실습/);
});
test('packaged self-test reopens the encrypted pilot and verifies restoration without a model', async () => {
  const { pilotProbe } = require('../src/core/selftest.cjs');
  const summary = await pilotProbe(bin.git, bin.node, cipher);
  assert.match(summary, /3\/5 → 5\/5.*암호화 복구본 다시 열기.*복원 3\/5.*원본 일치/);
});
test('nested ESM suites retain test names and failure reasons in a Korean path with spaces', async () => {
  const name = 'tests/결제 승인.spec.mjs';
  const content =
    "import {describe,it} from 'node:test';describe('결제',()=>{it('한 번',()=>{}); it('동시 요청',()=>{throw Error('예상값 1')});});";
  const x = await runCopy(bin.node, [{ name, content }], name, new AbortController().signal);
  assert.equal(x.meta.code, 1);
  assert.equal(x.meta.total, 2);
  assert.deepEqual(
    x.cases.map((c) => c.name),
    ['결제 › 한 번', '결제 › 동시 요청']
  );
  assert.equal(x.cases[1].reason, '예상값 1');
});
test('storage failures never leave a passed check in memory after a file changes', async (t) => {
  const { w, suite } = await setup(t);
  fs.writeFileSync(suite, "require('node:test').test('ok',()=>{})\n");
  const x = await run(w);
  assert.equal(x.status, 'passed');
  fs.appendFileSync(suite, '// changed');
  w.journal.set = () => {
    throw Error('full');
  };
  await w.validation.refresh();
  assert.equal(w.snapshot().checks[0].status, 'stale');
  assert.match(w.snapshot().problem, /저장/);
  await assert.rejects(w.validation.proof(x.id));
});
test('a deferred refusal or a non-boolean approval never spawns the runner', async (t) => {
  const { w } = await setup(t);
  let invoked = false;
  w.validation.runner = () => {
    invoked = true;
  };
  assert.equal(await w.validation.execute(request, async () => false), false);
  assert.equal(await w.validation.execute(request, () => 1), false);
  assert(!invoked);
  assert.equal(w.snapshot().checks.length, 0);
});
