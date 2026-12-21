'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Flow, prompt } = require('../src/core/flow.js');

const names = ['src/합계.js', 'tests/sum.test.js'];
const brief = '공개 예제의 합계와 테스트에 0 입력을 추가하세요.';
const canon = (s) => JSON.parse(s.split('\n').at(-1));
const file = (name, i) => ({ name, content: 'sample' + i });
function request(label = 'PRIVATE') {
  return {
    unit: 'shared',
    team: true,
    checkpoint: true,
    repair: false,
    brief,
    id: 'delegation',
    goal: label + '_GOAL',
    rules: label + '_RULES',
    revision: label + '_REVISION',
    files: names.map((name, i) => ({
      ...file(name, i),
      hash: label + '_HASH',
      index: label + '_INDEX',
    })),
  };
}
function allocation(label) {
  return {
    summary: label + '_SUMMARY',
    steps: [label + '_STEP'],
    criteria: [label + '_CRITERION'],
    assignments: names.map((name, i) => ({ files: [name], task: label + '_TASK' + i })),
    audit: label + '_AUDIT',
    verify: label + '_VERIFY',
  };
}
function makeFlow({ label = 'PRIVATE', assign = allocation(label), badEdit = false } = {}) {
  const sent = [];
  let gate;
  const flow = new Flow({
    notify: (r) => {
      if (r.awaiting) gate = r;
    },
    inspect: async () => ({ ok: true, stale: false }),
    call: async (key, input, schema, signal, cap, ctx) => {
      signal.throwIfAborted();
      ctx.dispatched?.();
      sent.push({ key, input, schema, ctx: JSON.parse(JSON.stringify(ctx)) });
      if (key === 'plan') return { data: assign };
      if (key === 'build') {
        const { name, content } = ctx.files[0];
        return {
          data: {
            summary: 'BUILDER_REPORT_' + ctx.assignment.slot,
            edits: [
              {
                file: badEdit ? names[1] : name,
                before: content,
                after: content + '_changed',
                note: 'UNAPPROVED_FIELD',
              },
            ],
          },
        };
      }
      const finding = {
        summary: key + '_RESULT',
        evidence: key + '_EVIDENCE',
        action: key + '_ACTION',
        verdict: key === 'verify' ? 'block' : 'clear',
        file: names[1],
        line: 1,
      };
      return { data: key === 'decide' ? { ...finding, next: 'revise' } : finding };
    },
  });
  return {
    flow,
    sent,
    get gate() {
      return gate;
    },
  };
}
async function run(options) {
  const fixture = makeFlow(options),
    { flow, sent } = fixture,
    req = request(options?.label);
  const result = flow.execute(req);
  await new Promise(setImmediate);
  try {
    assert.deepEqual(
      sent.map((r) => r.key),
      ['plan']
    );
    assert.equal(fixture.gate.unit, 'shared');
    assert.equal(fixture.gate.brief, brief);
    assert.throws(() => flow.release('not-the-current-unit'));
    // Neither the view's copy of the plan nor the launcher's original mutable
    // objects can change the approved payload while the user is reading it.
    fixture.gate.nodes.plan.data.assignments[0].files.push('PRIVATE_PATH');
    fixture.gate.brief = 'PRIVATE_BRIEF';
    req.files[0].content = 'PRIVATE_REPLACEMENT';
    req.files.push({ name: 'PRIVATE_PATH', content: 'PRIVATE_SOURCE' });
    assert(flow.release(req.id));
    const view = await result;
    return { sent, view };
  } finally {
    flow.stop();
  }
}

test('approved builders receive only their files, and both independent reviews use only the shared output', async () => {
  const { sent, view } = await run();
  assert.equal(view.status, 'ready');
  assert.equal(view.unit, 'shared');
  assert.equal(view.brief, brief);
  assert.equal(view.verdict, 'block');
  assert.equal(view.round, 1);
  assert.deepEqual(view.counts, { claude: 2, codex: 4 });
  assert.deepEqual(
    sent.map((s) => s.key),
    ['plan', 'build', 'build', 'audit', 'verify', 'decide']
  );
  const [plan, a, b, audit, verify, decision] = sent;
  for (const role of [plan, decision]) {
    const data = canon(role.input);
    assert.equal(data.goal, 'PRIVATE_GOAL');
    assert.equal(data.rules, 'PRIVATE_RULES');
    assert.equal(data.publicBrief, brief);
  }
  const final = canon(decision.input);
  assert.equal(final.plan.summary, 'PRIVATE_SUMMARY');
  assert.equal(final.independentReviews.audit.evidence, 'audit_EVIDENCE');
  assert.equal(final.independentReviews.verify.evidence, 'verify_EVIDENCE');
  assert.deepEqual(
    final.workerReports.map((r) => r.summary),
    ['BUILDER_REPORT_1', 'BUILDER_REPORT_2']
  );
  for (const worker of [a, b, audit, verify])
    assert.doesNotMatch(
      JSON.stringify(worker),
      /PRIVATE|UNAPPROVED_FIELD|BUILDER_REPORT|_EVIDENCE|plan\.(audit|verify)/
    );
  [a, b].forEach((worker, i) => {
    // The host-computed share of the merged 15-edit limit is the only added field.
    const files = [file(names[i], i)],
      assignment = { slot: i + 1, files: [names[i]], editLimit: [8, 7][i] };
    assert.deepEqual(canon(worker.input), { goal: brief, files, assignment });
    assert.deepEqual(worker.ctx, { team: true, unit: 'shared', brief, files, assignment });
  });
  for (const reviewer of [audit, verify]) {
    const data = canon(reviewer.input);
    assert.deepEqual(Object.keys(data).sort(), ['files', 'goal', 'proposedEdits', 'reviewScope']);
    assert.equal(data.goal, brief);
    assert.deepEqual(
      data.files,
      names.map((name, i) => ({ name, content: 'sample' + i + '_changed' }))
    );
    assert.deepEqual(
      data.proposedEdits,
      names.map((file, i) => ({ file, before: 'sample' + i, after: 'sample' + i + '_changed' }))
    );
    assert.deepEqual(reviewer.ctx, {
      team: true,
      unit: 'shared',
      brief,
      files: data.files,
      proposal: { edits: data.proposedEdits },
    });
  }
  assert.notEqual(audit.input, verify.input);
});

test('changing every private field leaves all four serialized Codex calls identical', async () => {
  const first = await run(),
    second = await run({ label: '상대-조직-내부' });
  assert.notEqual(first.sent[0].input, second.sent[0].input);
  assert.notEqual(first.sent.at(-1).input, second.sent.at(-1).input);
  assert.deepEqual(first.sent.slice(1, -1), second.sent.slice(1, -1));
});

test('shared prompt ignores foreign metadata, history, edits summaries and previous reviewer text', () => {
  const ctx = {
    ...request(),
    plan: allocation('PRIVATE'),
    files: [file(names[0], 0)],
    assignment: {
      slot: 1,
      task: 'PRIVATE_TASK',
      files: [names[0]],
      editLimit: 8,
      extra: 'PRIVATE_EXTRA',
    },
    proposal: {
      summary: 'PRIVATE_SUMMARY',
      edits: [{ file: names[0], before: 'sample0', after: 'updated', note: 'PRIVATE_NOTE' }],
    },
    previousAttempt: 'PRIVATE_PREVIOUS',
    feedback: 'PRIVATE_FEEDBACK',
    reports: ['PRIVATE_REPORTS'],
    audits: { audit: 'PRIVATE_OTHER_REVIEW' },
  };
  for (const role of ['build', 'audit', 'verify']) {
    const input = prompt(role, ctx);
    assert.doesNotMatch(input, /PRIVATE/);
    assert.equal(canon(input).goal, brief);
  }
  assert.throws(() =>
    prompt('build', { ...ctx, assignment: { slot: 1, files: [names[1]], editLimit: 8 } })
  );
  // A shared builder without a valid host share is refused, never sent unbounded.
  for (const editLimit of [undefined, 0, 16, '8', 7.5])
    assert.throws(
      () => prompt('build', { ...ctx, assignment: { slot: 1, files: [names[0]], editLimit } }),
      /편집 상한/
    );
  assert.throws(() => prompt('verify', { ...ctx, unit: 'mistyped' }));
  assert.throws(() => prompt('unexpected', ctx));
});

test('unit confusion, stale grants, mixed history and implicit sharing are rejected before any provider call', async () => {
  const { flow, sent } = makeFlow();
  for (const overrides of [
    { unit: 'private' },
    { unit: 'auto' },
    { unit: null },
    { team: false },
    { team: 1 },
    { checkpoint: false },
    { checkpoint: 'true' },
    { repair: true },
    { prior: request() },
    { prior: { unit: 'personal' } },
    { reference: () => ({}) },
    { feedback: 'PRIVATE_NOTE' },
    { brief: '' },
    { brief: 'x'.repeat(601) },
    { brief: undefined },
    { brief: 'not trimmed ' },
    { brief: '\u001b' },
    { unit: 'personal', prior: request() },
    { unit: undefined, prior: request() },
    { unit: 'personal', prior: { unit: 'private' } },
  ]) {
    await assert.rejects(flow.execute({ ...request(), ...overrides }));
  }
  assert.equal(sent.length, 0);
  assert.equal(flow.current, null);
});

test('a foreign assignment, unapproved release or out-of-scope edit cannot reach shared reviewers', async () => {
  const bad = allocation('PRIVATE');
  bad.assignments[0].files.push('PRIVATE_PATH');
  const invalid = makeFlow({ assign: bad });
  assert.equal((await invalid.flow.execute(request())).status, 'failed');
  assert.deepEqual(
    invalid.sent.map((s) => s.key),
    ['plan']
  );
  const cancelled = makeFlow();
  const task = cancelled.flow.execute(request());
  await new Promise(setImmediate);
  cancelled.flow.stop();
  await task;
  assert.throws(() => cancelled.flow.release('delegation'));
  assert.deepEqual(
    cancelled.sent.map((s) => s.key),
    ['plan']
  );
  const tampered = await run({ badEdit: true });
  assert.equal(tampered.view.status, 'failed');
  assert.deepEqual(
    tampered.sent.map((s) => s.key),
    ['plan', 'build', 'build']
  );
});

test('a backwards clock cannot extend a pending allocation approval', async () => {
  const { flow, sent } = makeFlow();
  let now = 10000000;
  flow.now = () => now;
  const task = flow.execute(request());
  await new Promise(setImmediate);
  assert(flow.current.awaiting);
  now--;
  assert.throws(() => flow.release('delegation'), /시간/);
  assert.equal((await task).status, 'failed');
  assert.equal(flow.current.awaiting, false);
  assert.deepEqual(
    sent.map((r) => r.key),
    ['plan']
  );
});

test('personal team prompts retain the existing full-context contract, including prior feedback', () => {
  const ctx = {
    ...request(),
    unit: 'personal',
    plan: allocation('PRIVATE'),
    feedback: '의견',
    previousAttempt: '이전',
  };
  const data = canon(prompt('build', ctx));
  assert.equal(data.goal, ctx.goal);
  assert.equal(data.rules, ctx.rules);
  assert.deepEqual(data.plan, ctx.plan);
  assert.equal(data.feedback, ctx.feedback);
  assert.equal(data.previousAttempt, ctx.previousAttempt);
  assert.equal(data.publicBrief, undefined);
});

test('shared snapshots support actual syntax, Git rehearsal, integration and reversal with unchanged context', async (t) => {
  const fs = require('node:fs'),
    path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const { Batch } = require('../src/core/batch.cjs');
  const { binaries } = require('../src/core/policy.cjs');
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'weave-unit-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const bin = binaries();
  const git = (...args) => execFileSync(bin.git, args, { cwd, stdio: 'pipe' });
  git('init', '--template=', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  const original = 'const total = 1;\r\n';
  fs.writeFileSync(path.join(cwd, 'a.js'), original);
  fs.writeFileSync(path.join(cwd, 'b.js'), 'const unchanged = 2;\n');
  git('add', 'a.js', 'b.js');
  git(
    '-c',
    'commit.gpgSign=false',
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'base'
  );
  const batch = new Batch({ cwd, bin, send() {}, helpers: new Map(), record() {} });
  const target = ['a.js', 'b.js'];
  const snap = await batch.snapshot(target);
  const { engine } = batch;
  // Keep Batch.inspect and integrate real. Stand in only for quota and providers.
  engine.beforeRound = undefined;
  engine.call = async (key, input, schema, signal, cap, ctx) => {
    ctx.dispatched();
    if (key === 'plan')
      return {
        data: { ...allocation('PRIVATE'), assignments: [{ task: 'PRIVATE_TASK', files: target }] },
      };
    if (key === 'build')
      return {
        data: {
          summary: 'change',
          edits: [{ file: 'a.js', before: original.trim(), after: 'const total = 0;' }],
        },
      };
    if (key !== 'decide') {
      assert.deepEqual(
        canon(input).files.map((f) => f.name),
        target
      );
      assert.doesNotMatch(input, /PRIVATE/);
    }
    return {
      data: {
        summary: 'ok',
        file: 'b.js',
        line: 1,
        evidence: 'context',
        action: 'none',
        verdict: 'clear',
        next: 'accept',
      },
    };
  };
  const done = engine.execute({
    ...request(),
    files: snap.files,
    revision: snap.revision,
    maxBuilders: 1,
  });
  await new Promise(setImmediate);
  engine.release('delegation');
  const run = await done;
  assert.equal(run.status, 'ready', run.error);
  assert.deepEqual(run.syntax.checked, ['a.js']);
  assert.deepEqual(run.rehearsal, { files: 2, changed: 1, forward: true, reverse: true });
  assert(await batch.integrate(run.id, false, () => true));
  assert.equal(fs.readFileSync(path.join(cwd, 'a.js'), 'utf8'), 'const total = 0;\r\n');
  assert(await batch.integrate(run.id, true, () => true));
  assert.equal(fs.readFileSync(path.join(cwd, 'a.js'), 'utf8'), original);
  assert.equal(git('status', '--porcelain').length, 0);
});
