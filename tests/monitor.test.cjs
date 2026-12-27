'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const L = require('../src/core/lens.js');
const { Coach, report, preferences } = require('../src/core/coach.cjs');
const { Journal } = require('../src/core/journal.cjs');
const delay = () => new Promise((r) => setImmediate(r));
const auto = { mode: 'prepare', trigger: 'risk', direction: '동시성부터 검토' };
const expected = {
  decision: 'prepare',
  summary: '검토',
  risk: '실패',
  action: '확인',
  alternative: '보류',
  draft: '검토 요청',
  follow: 'test',
};
const turn = [
  { kind: 'UserPromptSubmit', seq: 8 },
  { kind: 'PostToolUse', tool: 'Edit', seq: 9 },
  { kind: 'PostToolUseFailure', tool: 'Bash', seq: 10 },
  { kind: 'Stop', seq: 11 },
];
function setup(t, options = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-coach-'));
  const invocations = [],
    helpers = [];
  const w = {
    pty: {},
    phase: 'ready',
    cap: { batch: true, review: true },
    journal: new Journal(base, 'repo'),
    helpers: new Map(),
    seen: true,
    batch: {},
    update() {},
    drain() {},
    review: async (role, req, automatic, valid) => {
      assert(valid());
      helpers.push({ role, req, automatic });
      return 'follow-id';
    },
  };
  w.journal.add({ kind: 'Note', message: 'old-private' });
  w.coach = new Coach(w, null, async (input, signal) => {
    invocations.push({ input, signal });
    if (options.invoke) return options.invoke(input, signal);
    return { data: options.data || expected, cost: 0.12 };
  });
  const c = w.coach;
  c.configure({ scope: 'session', policy: auto });
  const push = (e) => {
    w.journal.add(e);
    c.observe(e);
  };
  const emit = () => turn.forEach(push);
  t.after(() => {
    c.end();
    fs.rmSync(base, { force: true, recursive: true });
  });
  return { c, w, helpers, invocations, emit, push };
}
test('decoded rows join a Korean wrap and retain normal/alternate boundaries', () => {
  const a = [
    ['한글 ', false],
    ['소개', true],
    ['끝', false],
    ['', false],
  ];
  const buf = {
    length: a.length,
    type: 'alternate',
    getLine: (i) => ({
      isWrapped: a[i][1],
      translateToString: (trim) => (trim ? a[i][0].trimEnd() : a[i][0]),
    }),
  };
  assert.deepEqual(L.screen(buf).lines, ['한글 소개', '끝']);
  assert.equal(L.screen(buf).type, 'alternate');
  assert.equal(L.screen(buf, 2).truncated, true);
  assert.equal(L.screen(buf, 2).lines[0], '끝');
});
test('interactive lines group, highlight test failures, and preserve the original logical rows', () => {
  const g = L.digest([
    '❯ 회귀 분석',
    '● Read(a.ts)',
    '● Read(b.ts)',
    '● Update(a.ts)',
    ' − before',
    ' + after',
    '● Bash(npm test)',
    'FAIL 2 tests',
    '  Received 4',
    '● 검토 요청',
  ]);
  assert.deepEqual(
    g.map((g) => g.kind),
    ['ask', 'read', 'edit', 'test', 'reply']
  );
  assert.equal(g[1].id, 2);
  assert.equal(g[2].add, 1);
  assert.equal(g[2].del, 1);
  assert.equal(g[3].hits, 1);
  assert.equal(g[3].id, 7);
  assert(g[1].title.includes('외 1건'));
  assert.equal(L.shade('0 failed'), '');
  assert.equal(L.shade('errors: 0'), '');
  assert.equal(L.shade('PASS 9 passed'), 'pos');
  assert.equal(L.digest(['╭── <img src=x> │'], 'alternate')[0].kind, 'screen');
});
test('long groups split with deterministic source anchors', () => {
  const groups = L.digest(Array(490).fill('계속 입력'));
  assert.equal(groups.length, 5);
  assert.equal(groups[4].id, 481);
  assert.equal(
    groups.reduce((n, g) => n + g.lines.length, 0),
    490
  );
});
test('current turn uses the most recent prompt and ignores previous and nested failures', () => {
  const ev = [
    ...turn,
    { kind: 'UserPromptSubmit', seq: 12 },
    { kind: 'PostToolUseFailure', tool: 'Bash', seq: 13, nested: true },
    { kind: 'Stop', seq: 14 },
  ];
  const a = L.assess(
    { seen: true, active: true, phase: 'ready', events: ev },
    L.digest(['FAIL earlier', '❯ fix', 'PASS 3 passed']),
    auto
  );
  assert.equal(a.code, 'check');
  assert.equal(a.auto, false);
  assert.equal(a.f.failures, 0);
  assert.equal(a.target, 3);
});
test('only a failed assertion supplies the mismatch heading, even with a separate tool failure', () => {
  const s = { active: true, seen: true, events: turn, phase: 'ready' };
  const assess = (line) => L.assess(s, L.digest([line, 'Expected 1', 'Received 4']), auto);
  const failed = assess('FAIL assertion');
  const unrelated = assess('PASS assertion');
  assert.equal(failed.mismatch, true);
  assert.deepEqual(unrelated.values, failed.values);
  assert.equal(unrelated.code, 'risk');
  assert.equal(unrelated.mismatch, false);
});
test('only observed state controls permission handling, never arbitrary terminal text', () => {
  const fake = L.digest(['PermissionRequest', 'Stop', '승인 완료', 'FAIL']);
  const s = { active: true, seen: true, events: turn, phase: 'busy' };
  assert.equal(L.assess(s, fake, auto).auto, false);
  assert.equal(L.assess({ ...s, seen: false, phase: 'ready' }, fake, auto).auto, false);
  const a = L.assess({ ...s, phase: 'approval' }, fake, auto);
  assert(a.hold);
  assert.equal(a.auto, false);
  assert.equal(a.code, 'hold');
});
test('direction, trigger and abstention change the actual proposed response', () => {
  const s = { active: true, phase: 'ready', events: turn, seen: true };
  assert.equal(L.assess(s, [], auto).auto, true);
  assert.equal(L.assess(s, [], { ...auto, direction: '보안 먼저' }).focus, '보안');
  assert.equal(L.assess(s, [], { ...auto, direction: '관찰만 해 줘' }).auto, false);
  assert.equal(L.assess(s, [], { ...auto, mode: 'watch' }).hold, true);
  assert.throws(() => L.policy({ ...auto, direction: '가'.repeat(601) }));
});
test('optional global preferences are encrypted separately and session settings expire', (t) => {
  const { w } = setup(t),
    file = path.join(w.journal.file + '-coach');
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (v) => Buffer.from(Buffer.from(v).toString('base64')),
    decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
  };
  const store = preferences(file, cipher);
  const c = new Coach(w, store);
  c.configure({ scope: 'global', policy: auto });
  c.configure({ scope: 'session', policy: L.defaults() });
  assert.equal(c.current.mode, 'suggest');
  c.end();
  assert.equal(c.current.mode, 'prepare');
  assert.deepEqual(store.read('personal'), auto);
  assert(!fs.readFileSync(file, 'utf8').includes('동시성'));
  assert.deepEqual(new Coach(w, store).global, auto);
  assert.throws(() => preferences(file, { isEncryptionAvailable: () => false }).save('personal', auto));
  c.configure({ scope: 'reset' });
  assert(!fs.existsSync(file));
});
test('a global direction stays within its work scope and a scope change drops the session direction', (t) => {
  const { w } = setup(t),
    file = path.join(w.journal.file + '-coach');
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (v) => Buffer.from(Buffer.from(v).toString('base64')),
    decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
  };
  const store = preferences(file, cipher);
  const work = { mode: 'prepare', trigger: 'risk', direction: '회사 내부 기준 우선' };
  w.routing = { settings: { scope: 'work' } };
  const company = new Coach(w, store);
  company.configure({ scope: 'global', policy: work });
  // A personal project never sees the company direction, and keeps its own.
  const other = { ...w, routing: { settings: { scope: 'personal' } } };
  const personal = new Coach(other, store);
  assert.deepEqual(personal.global, L.defaults());
  personal.configure({ scope: 'global', policy: auto });
  assert.deepEqual(store.read('work'), work);
  assert.deepEqual(store.read('personal'), auto);
  assert.deepEqual(new Coach(w, store).global, work);
  // Switching the project to personal loads the personal direction and drops
  // the session direction typed for company work.
  company.configure({ scope: 'session', policy: work });
  w.routing.settings.scope = 'personal';
  assert(company.rescope());
  assert.equal(company.override, null);
  assert.deepEqual(company.global, auto);
  assert(!company.rescope());
  // Resetting one scope keeps the other.
  company.configure({ scope: 'reset' });
  assert.deepEqual(store.read('personal'), L.defaults());
  assert.deepEqual(store.read('work'), work);
});
test('a global direction saved before work scopes applies nowhere until saved again', (t) => {
  const { w } = setup(t),
    file = path.join(w.journal.file + '-coach');
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (v) => Buffer.from(Buffer.from(v).toString('base64')),
    decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
  };
  fs.writeFileSync(file, cipher.encryptString(JSON.stringify(auto)));
  const store = preferences(file, cipher);
  for (const scope of ['personal', 'work']) {
    w.routing = { settings: { scope } };
    const c = new Coach(w, store);
    assert.deepEqual(c.global, L.defaults());
    assert.match(c.note, /업무 범위를 알 수 없어/);
  }
  new Coach(w, store).configure({ scope: 'global', policy: auto });
  assert(!store.legacy());
  assert.deepEqual(store.read('work'), auto);
  assert.deepEqual(store.read('personal'), L.defaults());
});
test('a scope change through account settings reloads the direction of the new scope', async (t) => {
  const { Workspace } = require('../src/core/workspace.cjs');
  const { Routing } = require('../src/core/routing.cjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-scope-'));
  t.after(() => fs.rmSync(base, { force: true, recursive: true }));
  const cwd = path.join(base, 'project');
  fs.mkdirSync(cwd);
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (v) => Buffer.from(Buffer.from(v).toString('base64')),
    decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
  };
  const store = preferences(path.join(base, 'direction.wvr'), cipher);
  const work = { mode: 'prepare', trigger: 'risk', direction: '회사 내부 기준 우선' };
  store.save('work', work);
  store.save('personal', auto);
  const routing = new Routing({ base, cwd, cipher: {} });
  routing.settings = Object.freeze({ scope: 'work', domain: 'corp.example', profile: '' });
  const w = new Workspace({ base, cwd, bin: {}, cap: {}, send() {}, routing, coachStore: store });
  t.after(() => w.dispose());
  assert.deepEqual(w.coach.global, work);
  w.coach.configure({ scope: 'session', policy: work });
  routing.reset(Object.freeze({ scope: 'personal', domain: '', profile: '' }));
  assert.equal(w.coach.scope, 'personal');
  assert.equal(w.coach.override, null);
  assert.deepEqual(w.coach.global, auto);
});
test('an unreadable direction file can still be replaced or cleared', (t) => {
  const { w } = setup(t),
    file = path.join(w.journal.file + '-coach');
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (v) => Buffer.from(Buffer.from(v).toString('base64')),
    decryptString: () => {
      throw Error('key changed');
    },
  };
  fs.writeFileSync(file, 'sealed with another key');
  const store = preferences(file, cipher);
  const c = new Coach(w, store);
  assert.match(c.note, /복원 실패/);
  c.configure({ scope: 'global', policy: auto });
  c.configure({ scope: 'reset' });
  assert(!fs.existsSync(file));
  // One damaged scope keeps the others.
  const plain = {
    isEncryptionAvailable: () => true,
    encryptString: (v) => Buffer.from(Buffer.from(v).toString('base64')),
    decryptString: (b) => Buffer.from(b.toString(), 'base64').toString(),
  };
  fs.writeFileSync(
    file,
    plain.encryptString(JSON.stringify({ v: 2, personal: auto, work: { mode: 'invalid' } }))
  );
  assert.deepEqual(preferences(file, plain).read('personal'), auto);
});
test('a single opt-in request includes only the chosen excerpt, goal, settings and whitelisted hook fields', async (t) => {
  const { c, w, push, invocations } = setup(t);
  w.journal.set({ goal: '명시한 목표' });
  push({ kind: 'PostToolUse', tool: 'Read', message: 'secret' });
  push({ kind: 'Note', message: 'new-private' });
  assert.equal(await c.run('발췌', () => false), false);
  assert.equal(invocations.length, 0);
  assert(await c.run('발췌', () => true));
  const input = invocations[0].input;
  assert(input.includes('명시한 목표'));
  assert(input.includes('발췌'));
  assert(!/private|secret/.test(input));
  assert.equal(c.result.cost, 0.12);
  assert(!fs.readFileSync(w.journal.file, 'utf8').includes('발췌'));
  await assert.rejects(c.run('x'.repeat(1601), () => true));
});
test('a request counts the whole session, also after a compaction, and sends what it says it sends', async (t) => {
  const { c, w, push, emit, invocations } = setup(t);
  push({ kind: 'SessionStart' });
  for (let i = 0; i < 12; i++) emit();
  // Claude Code announces a start after it compacted. A new session starts without one.
  // Something else can be written down while it compacts.
  for (const e of [{ kind: 'PreCompact' }, { kind: 'Note', message: 'x' }, { kind: 'SubagentStop' }])
    push(e);
  w.journal.data.provider = 'codex';
  w.journal.add({ kind: 'Stop' });
  w.journal.data.provider = 'claude';
  push({ kind: 'SessionStart' });
  emit();
  const sent = async () => {
    assert(await c.run('', () => true));
    return JSON.parse(invocations.at(-1).input.split('\n').at(-1));
  };
  const input = await sent();
  assert.deepEqual(
    [input.course.turns, input.course.failedCommands, input.course.compactions, input.course.partial],
    [13, 13, 1, false]
  );
  assert.deepEqual(input.criteria, { total: 0, verified: 0, blocked: 0, stale: 0, pending: 0 });
  assert.deepEqual([input.tasks, input.validation], [{ total: 0, waiting: 0 }, 'unknown']);
  // A field that is added here has to be added to the words a person agrees to.
  assert.deepEqual(Object.keys(input).sort(), [
    'allowInvestigation',
    'course',
    'criteria',
    'direction',
    'events',
    'excerpt',
    'goal',
    'mode',
    'phase',
    'tasks',
    'trigger',
    'validation',
  ]);
  for (const file of ['../src/main.cjs', '../src/ui/monitor.js'])
    assert.match(
      fs.readFileSync(path.join(__dirname, file), 'utf8'),
      /턴별 집계, [^'\n]*기준과 할 일의 개수, 마지막 검증의 상태/
    );
  push({ kind: 'SessionStart' });
  emit();
  assert.equal((await sent()).course.turns, 1);
});
test('reservation requires capability, approval, a new prompt and a qualifying main Stop', async (t) => {
  const { w, c, emit, push, invocations, helpers } = setup(t);
  assert.equal(
    c.reserve(1, () => false),
    false
  );
  w.cap.batch = false;
  assert.throws(() => c.reserve(1, () => true));
  w.cap.batch = true;
  w.seen = false;
  assert.throws(() => c.reserve(1, () => true));
  w.seen = true;
  push(turn[0]);
  c.reserve(1, () => true);
  turn.slice(1).forEach(push);
  assert.equal(invocations.length, 0);
  push(turn[0]);
  push({ ...turn[2], nested: true });
  push(turn[3]);
  assert.equal(invocations.length, 0);
  emit();
  await delay();
  assert.equal(invocations.length, 1);
  assert.equal(helpers.length, 0);
  assert.equal(c.result.automatic, true);
  emit();
  assert.equal(invocations.length, 1);
});
test('expired, cancelled, failed and edited policies disarm any pending request', (t) => {
  const { c, push, invocations, emit } = setup(t);
  c.reserve(1, () => true, 200);
  c.tick(1800200);
  emit();
  c.reserve(1, () => true);
  c.reserve(0);
  emit();
  c.reserve(1, () => true);
  push({ kind: 'StopFailure' });
  emit();
  c.reserve(1, () => true);
  c.configure({ scope: 'session', policy: { ...auto, direction: '개입 금지' } });
  emit();
  assert.throws(() => c.reserve(1, () => true));
  assert.equal(invocations.length, 0);
});
test('three briefings can issue only one expressly granted independent investigation', async (t) => {
  const { c, emit, helpers, invocations } = setup(t);
  c.reserve(3, () => true, Date.now(), true);
  for (let i = 0; i < 4; i++) {
    emit();
    await delay();
  }
  assert.equal(helpers.length, 1);
  assert.equal(invocations.length, 3);
  assert.equal(helpers[0].role, 'test');
  assert.equal(helpers[0].automatic, true);
  assert(!helpers[0].req.includes(expected.draft));
  assert(!invocations.some((x) => JSON.parse(x.input.split('\n').at(-1)).excerpt));
});
test('an AI recommendation to wait or escalate suppresses a previously granted follow-up', async (t) => {
  for (const decision of ['wait', 'human', 'suggest']) {
    const { c, helpers, emit } = setup(t, { data: { ...expected, decision } });
    c.reserve(1, () => true, Date.now(), true);
    emit();
    await delay();
    assert.equal(helpers.length, 0);
    if (decision !== 'suggest') assert.equal(c.result.draft, '');
  }
});
test('a new session event invalidates delayed recommendations and prevents follow-up', async (t) => {
  let finish;
  const { c, w, push, invocations, helpers, emit } = setup(t, {
    invoke: () => new Promise((r) => (finish = r)),
  });
  c.reserve(1, () => true, Date.now(), true);
  emit();
  assert(c.busy);
  w.phase = 'approval';
  push({ kind: 'PermissionRequest' });
  finish({ data: expected });
  await delay();
  assert(invocations[0].signal.aborted);
  assert(!c.result);
  assert.equal(helpers.length, 0);
});
test('active work, tampered responses and passive mode cannot start extra workers', async (t) => {
  assert.throws(() => report({ ...expected, follow: 'shell' }));
  assert.throws(() => report({ ...expected, draft: 'x'.repeat(801) }));
  const { c, w, helpers, emit } = setup(t);
  w.batch.active = true;
  c.reserve(1, () => true, Date.now(), true);
  emit();
  await delay();
  assert.equal(helpers.length, 0);
  c.configure({ scope: 'session', policy: { ...auto, mode: 'watch' } });
  assert.throws(() => c.reserve(1, () => true));
  await c.run('', () => true);
  assert.equal(c.result.decision, 'wait');
  assert.equal(c.result.draft, '');
});
test('repeated Stop never creates a second request for the same turn', async (t) => {
  const { c, push, emit, invocations } = setup(t);
  c.reserve(3, () => true);
  emit();
  await delay();
  push({ kind: 'Stop' });
  await delay();
  assert.equal(invocations.length, 1);
  assert.equal(c.snapshot().remaining, 2);
});
test('numeric evidence pairs and redraw progress produce charts only with matching labels', () => {
  const g = L.digest(['FAIL bad result', 'Expected: 1', 'Received: 4'])[0];
  assert.deepEqual(g.values, { expected: 1, received: 4 });
  assert.equal(L.digest(['FAIL', 'Expected 10', 'unknown', 'Actual 5'])[0].values, null);
  assert.equal(L.digest(['Loading 75%'])[0].progress, 75);
  assert.equal(L.digest(['Loading 175%'])[0].progress, undefined);
});

test('blocked, stale and fully verified sets suppress reservations while explicit one-shot input stays private', async (t) => {
  const { w, c, invocations, helpers } = setup(t);
  const item = {
    id: 'one',
    title: 'only-local-123',
    at: 123,
    seq: 1,
    note: 'private-evidence-456',
  };
  for (const status of ['blocked', 'stale', 'verified']) {
    w.journal.setCriteria([{ ...item, status, ...(status === 'stale' ? { reason: 'edit' } : {}) }]);
    let asked = false;
    assert.throws(
      () =>
        c.reserve(1, () => {
          asked = true;
          return true;
        }),
      /보류/
    );
    assert(!asked);
  }
  assert(await c.run('', () => true));
  assert.equal(invocations.length, 1);
  assert(!/only-local|private-evidence/.test(invocations[0].input));
  assert.equal(helpers.length, 0);
});
test('criteria invalidated before matching Stop cancel the reserved call even with duplicate Stop', async (t) => {
  const { c, w, invocations, emit, push } = setup(t);
  const item = { title: 'private-check', at: 123, seq: 1, note: 'private-note' };
  w.journal.setCriteria([
    { ...item, id: 'one', status: 'verified' },
    { ...item, id: 'two', title: 'next', status: 'pending' },
  ]);
  c.reserve(3, () => true, Date.now(), true);
  emit();
  push({ kind: 'Stop' });
  await delay();
  assert.equal(c.snapshot().remaining, 0);
  assert.equal(invocations.length, 0);
  assert.equal(w.journal.data.criteria[0].status, 'stale');
});
test('a deferred briefing answer is awaited, and a change while the question is open cancels it', async (t) => {
  const { c, w, invocations } = setup(t);
  w.journal.set({ goal: '명시한 목표' });
  assert.equal(await c.run('발췌', async () => false), false);
  assert.equal(await c.run('발췌', () => 'yes'), false);
  await assert.rejects(
    c.run('발췌', async () => {
      w.journal.set({ goal: '다른 목표' });
      return true;
    }),
    /조건/
  );
  await assert.rejects(
    c.run('발췌', async () => {
      c.configure({ scope: 'session', policy: { ...auto } });
      return true;
    }),
    /조건/
  );
  assert.equal(invocations.length, 0);
  assert(await c.run('발췌', async () => true));
  assert.equal(invocations.length, 1);
});
test('a reservation stays inactive while its question is open and commits only unchanged conditions', (t) => {
  const { c, w, push } = setup(t);
  push(turn[0]);
  const request = c.prepareReserve(1);
  assert.equal(request.view.mode, 'prepare');
  assert(!c.arm);
  w.journal.set({ goal: '바뀐 목표' });
  assert.throws(() => c.commitReserve(request), /바뀌/);
  const second = c.prepareReserve(1);
  c.configure({ scope: 'session', policy: { ...auto } });
  assert.throws(() => c.commitReserve(second), /바뀌/);
  const third = c.prepareReserve(1);
  w.pty = {};
  assert.throws(() => c.commitReserve(third), /바뀌/);
  assert(!c.arm);
  assert(c.commitReserve(c.prepareReserve(1)));
  assert.equal(c.arm.remaining, 1);
});
