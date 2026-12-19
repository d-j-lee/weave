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
  const make = (invoke) =>
    new Batch(ws, invoke || (async (key) => ({ data: data(key), cost: 0.05 })));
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
test('parse errors override unanimous agent clearance and block write', async (t) => {
  const { make } = setup(t);
  const b = make(async (key) => {
    const d = data(key);
    if (key === 'build') d.edits[0].after = '  const = ;';
    return { data: d };
  });
  await b.launch(req, () => true);
  const r = await waitFor(b);
  assert.equal(r.verdict, 'block');
  assert.equal(r.syntax.errors[0].file, file);
  await assert.rejects(b.integrate(r.id, false, () => true));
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
    const result = cp.spawnSync(
      process.execPath,
      ['--test', '--test-reporter=tap', 'once.test.cjs'],
      { cwd, env, encoding: 'utf8', timeout: 10000 }
    );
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
