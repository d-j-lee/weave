'use strict';
const { test } = require('node:test'),
  assert = require('node:assert/strict');
const path = require('node:path'),
  os = require('node:os'),
  fs = require('node:fs'),
  cp = require('node:child_process');
const { Batch, args, execute, capture, allowed, catalog } = require('../src/core/batch.cjs');
const { Flow, view, propose, validate } = require('../src/core/flow.js');
const recall = require('../src/core/recall.cjs');
const { binaries } = require('../src/core/policy.cjs');
const git = binaries().git;
const file = 'src/결제 서비스.ts',
  before = '  return charge(key);',
  after = '  return once(key, charge);';
const delay = (n) => new Promise((r) => setTimeout(r, n));
function data(role, verdict = 'clear') {
  const summary = '결제 검토';
  if (role === 'plan') return { summary, steps: ['확인'], criteria: ['한 번'] };
  if (role === 'build') return { summary, edits: [{ file, before, after }] };
  return { summary, verdict, file, line: 2, evidence: '키 사용', action: '확인' };
}
function setup(t, eol = '\n') {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'weave 검증 ')),
    target = path.join(cwd, file);
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }));
  const run = (...args) =>
    cp.execFileSync(git, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
  run('init', '-b', 'main');
  run('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.dirname(target));
  const content = ['function main(key) {', before, '}', ''].join(eol);
  fs.writeFileSync(target, content);
  run('add', '.');
  run('-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-m', 'initial');
  const send = [],
    notes = [];
  const ws = {
    cwd,
    bin: { git },
    helpers: new Map(),
    send: (_, r) => send.push(r),
    record: (_, n) => notes.push(n),
  };
  const make = (invoke) => new Batch(ws, invoke || (async (key) => ({ data: data(key), cost: 0.05 })));
  return { cwd, run, target, content, make, ws, send, notes };
}
const req = { goal: '중복 승인 방지', names: [file], cap: 1 };
async function waitFor(batch) {
  for (let i = 0; i < 500 && batch.active; i++) await delay(20);
  assert(!batch.active);
  return batch.run;
}
for (const eol of ['\n', '\r\n'])
  test(
    'Git patch and reverse preserve existing edits, unicode paths and ' + JSON.stringify(eol),
    async (t) => {
      const { target, content, make, run, send, notes, ws } = setup(t, eol);
      const invalidations = [];
      ws.invalidateCriteria = (why) => invalidations.push(why);
      const dirty = content + '// user' + eol;
      fs.writeFileSync(target, dirty);
      const b = make();
      assert(await b.launch(req, () => true));
      const r = await waitFor(b);
      assert.equal(r.status, 'ready', r.error);
      assert(r.patchOK, r.patch);
      assert.equal(r.calls, 5);
      assert(!JSON.stringify(send).includes('// user'));
      assert(!Object.hasOwn(send.at(-1), 'patch'));
      assert.equal(fs.readFileSync(target, 'utf8'), dirty);
      assert(await b.integrate(r.id, false, () => true));
      assert.equal(fs.readFileSync(target, 'utf8'), dirty.replace(before, after));
      assert.equal(run('diff', '--cached'), '');
      assert(await b.integrate(r.id, true, () => true));
      assert.equal(fs.readFileSync(target, 'utf8'), dirty);
      assert.equal(notes.length, 2);
      assert.deepEqual(invalidations, ['patch', 'patch']);
    }
  );
test('a changed source between confirmation and apply cannot be overwritten', async (t) => {
  const { target, make } = setup(t);
  const b = make();
  await b.launch(req, () => true);
  const r = await waitFor(b);
  await assert.rejects(
    b.integrate(r.id, false, () => {
      fs.appendFileSync(target, '// outside');
      return true;
    }),
    /중단/
  );
  assert(fs.readFileSync(target, 'utf8').endsWith('// outside'));
  assert(r.stale);
});

test('a late clean refresh cannot overwrite a newer stale result or an apply boundary', async (t) => {
  const { make } = setup(t);
  const b = make();
  await b.launch(req, () => true);
  const r = await waitFor(b);
  const snapshot = b.snapshot.bind(b);
  const first = Promise.withResolvers();
  b.snapshot = () => first.promise;
  const older = b.refresh(r.id);
  b.snapshot = async () => ({ revision: 'different' });
  assert.equal(await b.refresh(r.id), false);
  first.resolve({ revision: r.revision });
  assert.equal(await older, false);
  assert.equal(r.stale, true);
  const second = Promise.withResolvers();
  b.snapshot = () => second.promise;
  const beforeApply = b.refresh(r.id);
  b.snapshot = snapshot;
  assert(await b.integrate(r.id, false, () => true));
  second.resolve({ revision: r.revision });
  assert.equal(await beforeApply, false);
  assert.equal(r.stale, false);
  assert.equal(r.applied, true);
  assert(await b.integrate(r.id, true, () => true));
});

test('a rejected candidate cannot become applicable by changing edit context or retrying after a different proposal', async (t) => {
  const { make, target, content } = setup(t);
  const heading = content.split('\n')[0];
  let pass = 0;
  const b = make(async (role) => {
    if (role === 'plan') pass++;
    const value = data(role, role === 'audit' && pass === 1 ? 'block' : 'clear');
    if (role === 'audit') value.evidence = pass === 1 ? 'original veto' : 'new opinion';
    if (role === 'build') {
      if (pass === 2) value.edits[0].after = '  return check(key);';
      if (pass > 2) {
        value.edits[0].before = heading + '\n' + before;
        value.edits[0].after = heading + '\n' + after;
      }
    }
    return { data: value };
  });
  for (let i = 1; i <= 4; i++) {
    await b.launch({ ...req, previous: b.run?.id }, () => true);
    const r = await waitFor(b);
    assert.equal(r.status, 'ready', r.error);
    assert.equal(r.verdict, i === 2 ? 'clear' : 'block');
    if (i > 2) {
      assert.equal(r.unchanged, true);
      assert.equal(r.blockedRound, 1);
      assert.equal(r.blockedFinding.evidence, 'original veto');
      assert.equal(r.nodes.audit.data.evidence, 'new opinion');
      assert.equal(r.nodes.decide.data.verdict, 'clear');
      await assert.rejects(b.integrate(r.id, false, () => true));
    }
  }
  assert.equal(fs.readFileSync(target, 'utf8'), content);
});
test('reverse cannot overwrite an intervening user edit', async (t) => {
  const { target, make } = setup(t);
  const b = make();
  await b.launch(req, () => true);
  const r = await waitFor(b);
  await b.integrate(r.id, false, () => true);
  fs.appendFileSync(target, '// new');
  await assert.rejects(b.integrate(r.id, true, () => true));
  assert(fs.readFileSync(target, 'utf8').includes(after));
});
test('independent veto survives optimistic chair and prevents integration', async (t) => {
  const { make } = setup(t);
  const b = make(async (k) => ({ data: data(k, k === 'audit' ? 'block' : 'clear') }));
  await b.launch(req, () => true);
  const r = await waitFor(b);
  assert.equal(r.verdict, 'block');
  await assert.rejects(b.integrate(r.id, false, () => true));
});
test('parallel branch barrier, one repair, bounded calls, retained dissent', async (t) => {
  let active = 0,
    high = 0,
    reviews = 0;
  const { make } = setup(t);
  const b = make(async (k) => {
    if (k === 'audit') reviews++;
    if (k === 'audit' || k === 'verify') {
      active++;
      high = Math.max(active, high);
      await delay(20);
      active--;
    }
    if (k === 'decide') assert.equal(active, 0);
    return { data: data(k, k === 'audit' && reviews === 1 ? 'block' : 'clear'), cost: 0.25 };
  });
  await b.launch({ ...req, repair: true }, (_, total) => total === 9);
  const r = await waitFor(b);
  assert.equal(high, 2);
  assert.equal(r.calls, 9);
  assert.equal(r.round, 2);
  assert.equal(r.history[0].verdict, 'block');
  assert.equal(r.spent, 2.25);
  assert.equal(r.verdict, 'block');
  assert.equal(r.unchanged, true);
});
test('a declined job sends nothing and a superseded id is rejected', async (t) => {
  let calls = 0;
  const { make } = setup(t);
  const b = make(async () => {
    calls++;
  });
  assert(!(await b.launch(req, () => false)));
  assert.equal(calls, 0);
  assert.throws(() => b.match('unknown'));
});
test('cancellation stops follow-up stages even after a late result', async (t) => {
  const { make } = setup(t);
  const b = make(async (k) => {
    await delay(50);
    return { data: data(k) };
  });
  await b.launch(req, () => true);
  b.dispose();
  await delay(100);
  assert.equal(b.run.calls, 1);
  assert.equal(b.run.status, 'cancelled');
});
test('tracked files only, no duplicate, secret, traversal, symlink, binary, hidden or non-source paths', async (t) => {
  const { cwd, run, target } = setup(t);
  for (const name of [
    '.env.ts',
    'src/../file.ts',
    'C:/x.ts',
    'CON.ts',
    'secret.js',
    'src/.ci/y.ts',
    'foo/../x.js',
    'src/private_key.js',
    'app.exe',
    'src/nul.ts',
    './x.py',
  ])
    assert(!allowed(name), name);
  assert((await catalog(git, cwd)).has(file));
  await assert.rejects(capture(git, cwd, [file, file]));
  fs.writeFileSync(path.join(cwd, 'new.ts'), 'hello');
  await assert.rejects(capture(git, cwd, ['new.ts']));
  fs.writeFileSync(target, 'one\0two');
  await assert.rejects(capture(git, cwd, [file]));
  if (process.platform !== 'win32') {
    fs.unlinkSync(target);
    fs.symlinkSync('../new.ts', target);
    await assert.rejects(capture(git, cwd, [file]));
  }
});
test('scope hash includes the branch even at the same commit', async (t) => {
  const { cwd, run } = setup(t);
  const a = await capture(git, cwd, [file]);
  run('switch', '-c', 'other');
  const b = await capture(git, cwd, [file]);
  assert.notEqual(a.revision, b.revision);
});
test('invalid review lines and overlapping, ambiguous, out-of-scope edits fail', () => {
  const fs = [{ name: file, content: 'A\nB\nA' }];
  assert.throws(() => validate('audit', { ...data('audit'), line: 9 }, fs));
  assert.throws(() => validate('build', data('build'), []));
  assert.throws(() => propose(fs, [{ file, before: 'A', after: 'C' }]));
  assert.throws(() =>
    propose(fs, [
      { file, before: 'B', after: 'C' },
      { file, before: 'B\nA', after: 'D' },
    ])
  );
});
test('real subprocess stdin, JSON envelope and abort behavior', async () => {
  const input = '한글과 "따옴표"',
    signal = new AbortController();
  const r = await execute(
    process.execPath,
    [
      '-e',
      "process.stdin.setEncoding('utf8');process.stdin.on('data',text=>console.log(JSON.stringify({structured_output:{text},total_cost_usd:0.25})))",
    ],
    input,
    signal.signal
  );
  assert.equal(r.data.text, input);
  assert.equal(r.cost, 0.25);
  await assert.rejects(execute(process.execPath, ['-e', 'console.log("{}")'], '', signal.signal));
  const wait = execute(process.execPath, ['-e', 'setTimeout(()=>{},5000)'], '', signal.signal);
  signal.abort();
  await assert.rejects(wait);
});
test('bound CLI settings and schema', () => {
  const x = args({ type: 'object' }, 0.5);
  assert.equal(x[x.indexOf('--tools') + 1], '');
  assert(x.includes('--restricted'));
  assert(x.includes('--strict-mcp-config'));
  assert(x.includes('mcp__*'));
  assert(x.includes('--json-schema'));
  assert.throws(() => args({}, 20));
});
test('opt-in recall does not restore the executable patch or raw inputs', async (t) => {
  const { make, cwd } = setup(t);
  const b = make();
  await b.launch(req, () => true);
  const r = await waitFor(b);
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  };
  const archive = path.join(cwd, 'archive');
  recall.save(archive, cipher, r);
  const result = recall.load(archive, cipher);
  assert(result.archived);
  assert(!result.files && !result.patch && !result.controller);
  recall.remove(archive);
  assert.equal(recall.load(archive, cipher), null);
  assert.throws(() => recall.save(archive, { isEncryptionAvailable: () => false }, r));
});
test('parse errors preserve the local evidence and block write before any model reviews', async (t) => {
  const { make, content, target } = setup(t);
  const calls = [];
  const b = make(async (key) => {
    calls.push(key);
    const d = data(key);
    if (key === 'build') d.edits[0].after = '  const = ;';
    return { data: d };
  });
  await b.launch(req, () => true);
  const r = await waitFor(b);
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.precheck, 'syntax');
  assert.equal(r.calls, 2);
  assert.deepEqual(calls, ['plan', 'build']);
  assert(r.patchOK && r.rehearsal.forward && r.rehearsal.reverse);
  assert.equal(r.diffs[0].name, file);
  assert.equal(r.verdict, 'block');
  assert.equal(r.syntax.errors[0].file, file);
  assert.equal(view(r).precheck, 'syntax');
  await assert.rejects(b.integrate(r.id, false, () => true));
  assert.equal(fs.readFileSync(target, 'utf8'), content);
});
test('a single builder that needs no change ends with its reason before any review', async (t) => {
  const { make, content, target } = setup(t);
  const calls = [];
  const b = make(async (key) => {
    calls.push(key);
    return {
      data: key === 'build' ? { summary: '이미 한 번만 호출합니다.', edits: [] } : data(key),
    };
  });
  await b.launch(req, () => true);
  const r = await waitFor(b);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /^구현이 변경 없음으로 답했습니다\. 이미 한 번만 호출합니다\./);
  assert.deepEqual(calls, ['plan', 'build']);
  assert.equal(fs.readFileSync(target, 'utf8'), content);
});
test('a missing reverse result blocks review even if the inspector reports ok', async (t) => {
  const { make, target, content } = setup(t);
  const b = make();
  const inspect = b.engine.inspect;
  b.engine.inspect = async (...args) => {
    const local = await inspect(...args);
    assert(local.ok);
    delete local.rehearsal.reverse;
    return local;
  };
  await b.launch(req, () => true);
  const r = await waitFor(b);
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.verdict, 'block');
  assert.equal(r.precheck, 'rehearsal');
  assert.equal(r.calls, 2);
  assert.equal(r.patchOK, false);
  assert(r.rehearsal.forward);
  await assert.rejects(b.integrate(r.id, false, () => true));
  assert.equal(fs.readFileSync(target, 'utf8'), content);
});
test('every finding reaches the second build whole, what blocks first', async (t) => {
  const { make } = setup(t);
  let builds = 0;
  let feedback = '';
  const long = (name) => name + ' ' + '근거 '.repeat(270) + name + '-끝';
  const b = make(async (key, input) => {
    const d = data(key);
    if (key === 'build' && ++builds === 2) feedback = JSON.parse(input.split('\n').at(-1)).feedback;
    if (builds === 1 && ['audit', 'verify', 'decide'].includes(key))
      Object.assign(d, {
        verdict: key === 'decide' ? 'block' : 'check',
        evidence: long(key),
        action: '조치 '.repeat(190) + key + '-조치끝',
      });
    return { data: d };
  });
  await b.launch({ ...req, repair: true }, () => true);
  const r = await waitFor(b);
  assert.equal(r.status, 'ready', r.error);
  for (const key of ['audit', 'verify', 'decide'])
    assert(feedback.includes(key + '-끝') && feedback.includes(key + '-조치끝'), key);
  assert(feedback.indexOf('decide-끝') < feedback.indexOf('audit-끝'));
});
test('repair keeps both reviews and sends parse errors into the second build', async (t) => {
  const { make } = setup(t);
  let builds = 0;
  const b = make(async (key, input) => {
    const d = data(key);
    if (key === 'build') {
      if (++builds === 1) d.edits[0].after = '  const = ;';
      else assert.match(JSON.parse(input.split('\n').at(-1)).feedback, /L2 TS\d+/);
    }
    return { data: d };
  });
  await b.launch({ ...req, repair: true }, () => true);
  const r = await waitFor(b);
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.calls, 9);
  assert.equal(r.history[0].verdict, 'block');
  assert.equal(r.history[0].nodes.decide.data.verdict, 'clear');
  assert.equal(r.history[0].syntax.errors[0].file, file);
  assert.equal(r.verdict, 'clear');
  assert.equal(r.syntax.errors.length, 0);
});
for (const [role, calls] of [
  ['build', 2],
  ['audit', 5],
]) {
  test('workspace changes during ' + role + ' block a non-repair patch', async (t) => {
    const { make, target } = setup(t);
    const b = make(async (key) => {
      if (key === role) fs.appendFileSync(target, '// external');
      return { data: data(key) };
    });
    await b.launch(req, () => true);
    const r = await waitFor(b);
    assert.equal(r.status, 'ready', r.error);
    assert.equal(r.calls, calls);
    assert.equal(r.precheck, role === 'build' ? 'stale' : undefined);
    assert.equal(r.stale, true);
    assert.equal(r.patchOK, false);
    assert(!Object.hasOwn(r, 'recheck'));
    await assert.rejects(b.integrate(r.id, false, () => true));
    assert(fs.readFileSync(target, 'utf8').endsWith('// external'));
  });
}
test('a cancelled local check cannot launch reviewers after a delayed result', async () => {
  const started = Promise.withResolvers(),
    inspected = Promise.withResolvers();
  const flow = new Flow({
    call: async (key) => ({ data: data(key) }),
    inspect: () => {
      started.resolve();
      return inspected.promise;
    },
    notify() {},
  });
  const done = flow.execute({ ...req, files: [{ name: file, content: before }] });
  await started.promise;
  flow.stop();
  inspected.resolve({ ok: true });
  await done;
  assert.equal(flow.current.status, 'cancelled');
  assert.equal(flow.current.calls, 2);
});
test('a routed single-provider request counts actual dispatches only', async () => {
  const flow = new Flow({
    trackDispatch: true,
    notify() {},
    call: async (key, input, schema, signal, cap, ctx) => {
      if (key === 'build') throw Error('account changed before dispatch');
      ctx.dispatched();
      assert.throws(() => ctx.dispatched(), /중복/);
      return { data: data(key) };
    },
  });
  const r = await flow.execute({ ...req, unit: 'private', files: [{ name: file, content: before }] });
  assert.equal(r.status, 'failed');
  assert.match(r.error, /account changed/);
  assert.equal(r.calls, 1);
});
test('grammar exclusions still run both reviews and retain the skipped path', async (t) => {
  const { make, cwd, run } = setup(t);
  const name = 'other.py';
  fs.writeFileSync(path.join(cwd, name), 'n = 1\n');
  run('add', name);
  const b = make(async (key) => {
    const d = data(key);
    if (key === 'build') d.edits = [{ file: name, before: 'n = 1', after: 'n = 2' }];
    else if (key !== 'plan') Object.assign(d, { file: name, line: 1 });
    return { data: d };
  });
  await b.launch({ ...req, names: [name] }, () => true);
  const r = await waitFor(b);
  assert.equal(r.status, 'ready', r.error);
  assert.equal(r.calls, 5);
  assert.equal(r.verdict, 'clear');
  assert.deepEqual(r.syntax, { checked: [], skipped: [name], errors: [] });
  assert.equal(r.nodes.audit.state, 'done');
  assert.equal(r.nodes.verify.state, 'done');
});
test('unsupported file types are marked skipped without claiming success', async () => {
  const d = await require('../src/core/syntax.cjs').examine([
    { name: 'input.py', content: 'bad', changes: [1] },
  ]);
  assert.equal(d.checked.length, 0);
  assert.deepEqual(d.skipped, ['input.py']);
});
test('integrated diagnosis uses nine real child processes and full Git round trip', async () => {
  const summary = await require('../src/core/selftest.cjs').fixture(git, process.execPath);
  assert.match(summary, /9회/);
});
test('every automatically repaired result gets rechecked against current workspace content', async (t) => {
  const { make, target } = setup(t);
  let count = 0;
  const b = make(async (k) => {
    count++;
    if (k === 'audit') fs.appendFileSync(target, '// external');
    return { data: data(k, k === 'audit' ? 'block' : 'clear') };
  });
  await b.launch({ ...req, repair: true }, () => true);
  const r = await waitFor(b);
  assert.equal(count, 5);
  assert.equal(r.stale, true);
  assert.equal(r.patchOK, false);
  assert(!r.applied);
});
test('new decision must still be confirmed and can be declined at the final checkpoint', async (t) => {
  const { target, make, content } = setup(t);
  const b = make();
  await b.launch(req, () => true);
  const r = await waitFor(b);
  assert.equal(await b.integrate(r.id, false, () => false), false);
  assert.equal(fs.readFileSync(target, 'utf8'), content);
  assert(!r.applied);
});
test('reviewers see before and after, but do not prime each other', async (t) => {
  const { make } = setup(t);
  const sent = {};
  const b = make(async (k, input) => {
    sent[k] = JSON.parse(input.split('\n').at(-1));
    return { data: data(k) };
  });
  await b.launch(req, () => true);
  const r = await waitFor(b);
  assert.equal(r.status, 'ready', r.error);
  for (const k of ['audit', 'verify']) {
    assert.equal(sent[k].proposedEdits[0].before, before);
    assert(sent[k].files[0].content.includes(after));
    assert.equal(sent[k].independentReviews, undefined);
  }
  assert.equal(sent.decide.independentReviews.audit.verdict, 'clear');
});
test('reject a proposed file that would no longer be eligible for post-write capture or undo', async (t) => {
  const { make, target, content } = setup(t);
  const original = content + '//' + 'x'.repeat(65400);
  fs.writeFileSync(target, original);
  const b = make(async (k) => {
    const answer = data(k);
    if (k === 'build') answer.edits[0].after = after + ' // ' + '한'.repeat(80);
    return { data: answer };
  });
  await b.launch(req, () => true);
  const r = await waitFor(b);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /크기/);
  await assert.rejects(b.integrate(r.id, false, () => true));
  assert.equal(fs.readFileSync(target, 'utf8'), original);
});
test('pilot starts at 3/5, a reviewed reference patch reaches 5/5, reverse restores both failures', async (t) => {
  const { createPilot, seed } = require('../src/core/pilot.cjs');
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'Weave 교육 '));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true, maxRetries: 3 }));
  const cwd = await createPilot(parent, git);
  assert.deepEqual(fs.readdirSync(parent), [path.basename(cwd)]);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = (pass) => {
    const result = cp.spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'once.test.cjs'], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(result.status, pass === 5 ? 0 : 1, result.stderr);
    assert(result.stdout.includes('# pass ' + pass), result.stdout);
    assert(result.stdout.includes('# fail ' + (5 - pass)), result.stdout);
  };
  run(3);
  const before =
    '    const value = await charge(key);\n    results.set(key, value);\n    return value;';
  const after = [
    '    const pending = Promise.resolve().then(() => charge(key));',
    '    results.set(key, pending);',
    '    try {',
    '      return await pending;',
    '    } catch (error) {',
    '      results.delete(key);',
    '      throw error;',
    '    }',
  ].join('\n');
  // This deterministic patch is checked in. The test never runs an external model's output.
  const b = new Batch(
    { cwd, bin: { git }, helpers: new Map(), send() {}, record() {} },
    async (key) => {
      const response = data(key);
      if (key === 'build') response.edits = [{ file: 'once.cjs', before, after }];
      else if (key !== 'plan') response.file = 'once.cjs';
      return { data: response };
    }
  );
  await b.launch({ ...seed, cap: 0.5 }, () => true);
  const result = await waitFor(b);
  assert.equal(result.status, 'ready', result.error);
  assert.equal(result.verdict, 'clear');
  assert(await b.integrate(result.id, false, () => true));
  run(5);
  assert(await b.integrate(result.id, true, () => true));
  run(3);
  assert.equal(cp.execFileSync(git, ['status', '--porcelain'], { cwd, encoding: 'utf8' }), '');
});

test('temporary rehearsal checks all selected files including unchanged files, with no project writes or script execution', async (t) => {
  const { make, cwd, target, run, content } = setup(t, '\r\n');
  const name = 'another.cjs';
  fs.writeFileSync(path.join(cwd, name), "throw Error('must never be executed');\r\n");
  run('add', name);
  const b = make();
  await b.launch({ ...req, names: [file, name] }, () => true);
  const r = await waitFor(b);
  assert.deepEqual(r.rehearsal, { files: 2, changed: 1, forward: true, reverse: true });
  assert.deepEqual(view(r).rehearsal, r.rehearsal);
  assert.equal(fs.readFileSync(target, 'utf8'), content);
  assert.equal(run('diff'), '');
  r.rehearsal.reverse = false;
  let asked = false;
  await assert.rejects(() =>
    b.integrate(r.id, false, () => {
      asked = true;
      return true;
    })
  );
  assert(!asked);
});
test('an incorrect candidate hash fails before reverse or approval and leaves live source unchanged', async (t) => {
  const { make, target, content } = setup(t);
  const b = make();
  await b.launch(req, () => true);
  const r = await waitFor(b);
  const check = await require('../src/core/batch.cjs').rehearse(git, r.files, r.patch, [
    '0'.repeat(64),
  ]);
  assert.equal(check.forward, false);
  assert.equal(check.reverse, false);
  assert.equal(fs.readFileSync(target, 'utf8'), content);
});

for (const veto of [false, true]) {
  test(
    'rechecking after transient local drift preserves only real vetoes · previous block ' + veto,
    async () => {
      let stale = false,
        block = veto;
      const flow = new Flow({
        call: async (key) => ({ data: data(key, block && key === 'audit' ? 'block' : 'clear') }),
        inspect: async () => ({ ok: !stale, stale, rehearsal: { forward: true, reverse: true } }),
        notify() {},
      });
      const run = () =>
        flow.execute({ ...req, files: [{ name: file, content: before + '\n' }], prior: flow.current });
      if (veto) {
        assert.equal((await run()).verdict, 'block');
        block = false;
      }
      stale = true;
      assert.equal((await run()).precheck, 'stale');
      stale = false;
      const fresh = await run();
      assert.equal(fresh.status, 'ready', fresh.error);
      assert.equal(fresh.patchOK, true);
      assert.equal(fresh.verdict, veto ? 'block' : 'clear');
      assert.equal(!!fresh.unchanged, veto);
    }
  );
}
test('a deferred answer is awaited: a late refusal or a non-boolean answer starts and applies nothing', async (t) => {
  const { target, content, make } = setup(t);
  const b = make();
  const later = (answer) => () => delay(5).then(() => answer);
  assert.equal(await b.launch(req, later(false)), false);
  assert.equal(await b.launch(req, () => 'yes'), false);
  assert(!b.active && !b.run);
  assert(await b.launch(req, later(true)));
  const r = await waitFor(b);
  assert.equal(r.status, 'ready', r.error);
  assert.equal(await b.integrate(r.id, false, later(false)), false);
  assert.equal(await b.integrate(r.id, false, () => 1), false);
  assert.equal(fs.readFileSync(target, 'utf8'), content);
  assert(await b.integrate(r.id, false, later(true)));
  assert.equal(fs.readFileSync(target, 'utf8'), content.replace(before, after));
});
test('a file changed while the question is open is not sent', async (t) => {
  const { target, make } = setup(t);
  const calls = [];
  const b = make(async (key) => {
    calls.push(key);
    return { data: data(key), cost: 0.05 };
  });
  await assert.rejects(
    b.launch(req, async () => {
      fs.appendFileSync(target, '// edited during the question');
      return true;
    }),
    /바뀌었습니다/
  );
  assert(!b.active && !b.run);
  assert.deepEqual(calls, []);
});
