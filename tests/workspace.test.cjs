'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { Workspace } = require('../src/core/workspace.cjs');
const { PassThrough } = require('node:stream'),
  { EventEmitter } = require('node:events');
const os = require('node:os'),
  fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { setImmediate: tick } = require('node:timers/promises');
const dims = { cols: 100, rows: 25 };
function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-test-'));
  const messages = [],
    children = [];
  const proc = {
    onData(cb) {
      this.data = cb;
    },
    onExit(cb) {
      this.exit = cb;
    },
    write(s) {
      this.written = s;
    },
    resize(...size) {
      this.size = size;
    },
    kill() {
      this.exit({ exitCode: 1 });
    },
  };
  const desk = new Workspace({
    cwd: base,
    base,
    bin: { claude: 'claude.exe', node: process.execPath },
    cap: { hooks: true, review: true },
    ptyFactory: (exe, args, opts) => {
      Object.assign(proc, { exe, args, opts });
      return proc;
    },
    childFactory: (exe, args, opts) => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        kill() {
          this.killed = true;
        },
        args,
        opts,
      });
      children.push(child);
      return child;
    },
    send: (type, data) => messages.push([type, structuredClone(data)]),
  });
  t.after(() => {
    desk.dispose();
    fs.rmSync(base, { force: true, recursive: true });
  });
  function post(event) {
    fs.writeFileSync(
      path.join(desk.inbox, Date.now() + '-' + crypto.randomUUID() + '.json'),
      JSON.stringify(event)
    );
    desk.drain();
  }
  return { desk, proc, post, messages, children };
}
test('manual notes reject invalid or credential-like drafts before persisting either copy', (t) => {
  const { desk } = setup(t);
  const j = desk.journal;
  const full = '한글'.repeat(400);
  desk.saveNote(full);
  assert.equal(j.data.events.at(-1).message, full);
  const before = fs.readFileSync(j.file);
  for (const value of [null, '', '  \n ', full + '가', '끊김\0', '\ud800', 'token=fixture', '암호：예시']) {
    assert.throws(() => desk.saveNote(value), /입력|인증 정보/);
    assert.equal(j.data.seq, 1);
    assert.deepEqual(fs.readFileSync(j.file), before);
    assert.deepEqual(fs.readFileSync(j.file + '.mirror'), before);
  }
});

test('manual notes distinguish storage failure from failure to refresh a committed note', (t) => {
  const { desk } = setup(t);
  const j = desk.journal;
  desk.saveNote('기존 판단');
  const before = fs.readFileSync(j.file);
  const rename = fs.renameSync;
  let failed = false;
  const trap = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === j.file + '.mirror') {
      failed = true;
      throw Error('private path');
    }
    return rename(from, to);
  });
  assert.throws(() => desk.saveNote('추가 판단'), /저장하지 못했습니다/);
  trap.mock.restore();
  assert(failed);
  assert.equal(j.data.seq, 1);
  assert.deepEqual(fs.readFileSync(j.file), before);
  assert.deepEqual(fs.readFileSync(j.file + '.mirror'), before);
  const send = t.mock.method(desk, 'send', () => {
    throw Error('detached');
  });
  const result = desk.saveNote('  추가 판단  ');
  send.mock.restore();
  assert.match(result.warning, /저장했습니다.*화면/);
  assert.equal(j.data.seq, 2);
  assert.equal(j.data.events.at(-1).message, '추가 판단');
  assert.deepEqual(JSON.parse(fs.readFileSync(j.file)).events, j.data.events);
  assert.deepEqual(fs.readFileSync(j.file), fs.readFileSync(j.file + '.mirror'));
});

test('a second failure during rollback requires reopening before retrying a note', (t) => {
  const { desk } = setup(t);
  desk.saveNote('첫 기록');
  const j = desk.journal;
  const rename = fs.renameSync;
  let rollingBack = false;
  const trap = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === j.file + '.mirror') rollingBack = true;
    if (rollingBack) throw Error('private path');
    return rename(from, to);
  });
  assert.throws(() => desk.saveNote('새 기록'), /저장 결과를 확인할 수 없습니다/);
  trap.mock.restore();
  assert(rollingBack && j.uncertain);
  assert.throws(() => desk.saveNote('재시도'), /다시 열어/);
  const reopened = new (require('../src/core/journal.cjs').Journal)(
    path.dirname(j.file), desk.cwd
  );
  assert.equal(reopened.data.events.at(-1).message, '새 기록');
  assert.equal(reopened.data.seq, 2);
});

test('an interrupted turn returns the session to ready, from work and from a permission prompt', (t) => {
  const { desk, post } = setup(t);
  desk.start(dims);
  post({ kind: 'SessionStart' });
  // ESC ends the turn without Stop. Weave records it as Interrupt.
  for (const kind of ['UserPromptSubmit', 'PermissionRequest']) {
    post({ kind });
    assert.notEqual(desk.phase, 'ready');
    post({ kind: 'Interrupt' });
    assert.equal(desk.phase, 'ready', kind);
  }
});
test('interactive process does not pass terminal or input strings to journal', (t) => {
  const { desk, proc, post, messages } = setup(t);
  desk.start(dims);
  assert.throws(() => desk.start(dims));
  assert(proc.opts.useConpty);
  proc.data('SECRET_OUT');
  desk.input('SECRET_IN');
  desk.resize({ cols: 62, rows: 11 });
  assert.deepEqual(proc.size, [62, 11]);
  assert.equal(proc.written, 'SECRET_IN');
  assert(messages.some(([k, v]) => k === 'data' && v === 'SECRET_OUT'));
  post({ kind: 'SessionStart' });
  post({ kind: 'PermissionRequest', message: 'SECRET' });
  assert.equal(desk.phase, 'approval');
  post({ kind: 'PostToolUse', tool: 'Read' });
  assert.equal(desk.phase, 'busy');
  assert(!fs.readFileSync(desk.journal.file, 'utf8').includes('SECRET'));
  const original = desk.journal.data.session,
    dir = desk.dir;
  desk.kill();
  assert(!desk.active);
  assert(!fs.existsSync(dir));
  desk.start({ ...dims, resume: true });
  assert.deepEqual(proc.args.slice(0, 2), ['--resume', original]);
});
test('helper results stay in memory, never auto-write to the main PTY', async (t) => {
  const { desk, proc, post, children } = setup(t);
  desk.start(dims);
  post({ kind: 'SessionStart' });
  desk.arm(true);
  post({ kind: 'PostToolUse', tool: 'Edit' });
  post({ kind: 'Stop' });
  post({ kind: 'Stop' });
  await tick();
  assert.equal(children.length, 1);
  const child = children[0];
  assert(!child.opts.shell);
  child.stdout.write(JSON.stringify({ result: 'SECRET_REPORT', is_error: false }));
  child.emit('close', 0);
  assert.equal(desk.snapshot().helpers[0].result, 'SECRET_REPORT');
  assert(!fs.readFileSync(desk.journal.file, 'utf8').includes('SECRET_REPORT'));
  assert.equal(proc.written, undefined);
  assert.equal(desk.auto.armed, false);
});
test('concurrent reviews link to their own completion events in the owner view only', async (t) => {
  const { desk, children, messages } = setup(t);
  const first = await desk.review('review', 'first');
  const second = await desk.review('test', 'second');
  children[1].stdout.write(JSON.stringify({ result: 'SECOND_RESULT' }));
  children[1].emit('close', 0);
  children[0].emit('close', 1);
  const state = messages.at(-1)[1];
  assert.deepEqual(
    state.helpers.map((h) => [h.id, state.events.find((e) => e.seq === h.completedSeq)?.kind]),
    [
      [first, 'ReviewFailed'],
      [second, 'ReviewDone'],
    ]
  );
  const exported = JSON.stringify(desk.entry('owner')) + fs.readFileSync(desk.journal.file, 'utf8');
  for (const value of [first, second, 'completedSeq', 'SECOND_RESULT'])
    assert(!exported.includes(value));

  const third = await desk.review('map', 'third');
  desk.record('ReviewFailed');
  desk.journal.add = () => {
    throw Error('disk full');
  };
  children[2].emit('close', 1);
  assert.equal(desk.helpers.get(third).completedSeq, undefined);
});
test('limits concurrent helpers, cancels and rejects malformed output', async (t) => {
  const { desk, children } = setup(t);
  const first = await desk.review('review', 'test');
  await desk.review('map', 'test');
  await assert.rejects(desk.review('test', 'test'));
  desk.helpers.get(first).cancel();
  assert(children[0].killed);
  children[0].emit('close', 1);
  assert.equal(desk.helpers.get(first).status, 'cancelled');
  children[1].stdout.write('{}');
  children[1].emit('close', 0);
  assert.equal(desk.snapshot().helpers[1].status, 'failed');
  assert(!desk.active);
});
test('does not silently downgrade when restricted mode is unavailable', async (t) => {
  const { desk, children } = setup(t);
  desk.cap.review = false;
  await assert.rejects(desk.review('review', 'inspect'));
  assert(!children.length);
});
test('failed session start without hooks preserves previous resume target', (t) => {
  const { desk, proc, post } = setup(t);
  desk.start(dims);
  post({ kind: 'SessionStart' });
  desk.kill();
  const old = desk.journal.data.session;
  desk.start(dims);
  proc.exit({ exitCode: 1 });
  assert.equal(desk.journal.data.session, old);
});
test('restores new session id after a main-session reset, not a child', (t) => {
  const { desk, post } = setup(t);
  desk.start(dims);
  const id = crypto.randomUUID();
  post({ kind: 'SessionStart', session: id });
  post({ kind: 'SessionStart', session: crypto.randomUUID(), nested: true });
  assert.equal(desk.journal.data.session, id);
});
test('terminal-only fallback does not inject any settings or arm a review', (t) => {
  const { desk, proc } = setup(t);
  desk.start({ ...dims, observer: false });
  assert(!proc.args.includes('--settings'));
  assert(!desk.inbox);
  assert.throws(() => desk.arm(true));
});
test('observed turn through a real JSON child process to the scoped read-only helper, no PTY injection', async (t) => {
  const { desk, proc, post, children } = setup(t);
  desk.cap.batch = true;
  desk.start(dims);
  post({ kind: 'SessionStart' });
  proc.data('DO_NOT_SEND_THIS');
  desk.journal.set({ goal: '확인할 목표' });
  const { execute } = require('../src/core/batch.cjs');
  const data = {
    decision: 'prepare',
    summary: '미확인 변경',
    risk: '검증 누락',
    action: '검토 요청',
    alternative: '다음 턴 대기',
    draft: 'DRAFT_ONLY',
    follow: 'test',
  };
  let observed = '';
  desk.coach.invoke = (input, signal) => {
    observed = input;
    return execute(
      process.execPath,
      [
        '-e',
        "process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({structured_output:" +
          JSON.stringify(data) +
          '})))',
      ],
      input,
      signal
    );
  };
  desk.coach.configure({
    scope: 'session',
    policy: { mode: 'prepare', trigger: 'edit', direction: '예외 먼저' },
  });
  desk.coach.reserve(1, () => true, Date.now(), true);
  post({ kind: 'UserPromptSubmit' });
  post({ kind: 'PostToolUse', tool: 'Edit' });
  post({ kind: 'Stop' });
  for (let n = 0; n < 250 && desk.coach.busy; n++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(desk.coach.status, 'done', desk.coach.note);
  assert(
    observed.includes('확인할 목표') &&
      observed.includes('예외 먼저') &&
      !observed.includes('DO_NOT_SEND_THIS')
  );
  assert.equal(children.length, 1);
  const child = children[0];
  assert.equal(child.opts.shell, false);
  assert(child.args.includes('Read,Glob,Grep'));
  const sent = child.stdin.read().toString();
  assert(sent.includes('예외 먼저') && !sent.includes('DRAFT_ONLY'));
  child.stdout.end(JSON.stringify({ result: 'PRIVATE_HELPER' }));
  child.emit('close', 0);
  assert.equal(desk.helpers.get(desk.coach.result.helper).status, 'done');
  assert.deepEqual(
    desk.snapshot().policy.charges.map((c) => c.kind),
    ['coach', 'follow']
  );
  assert.equal(proc.written, undefined);
  const log = fs.readFileSync(desk.journal.file, 'utf8');
  assert(!/DO_NOT_SEND_THIS|예외 먼저|DRAFT_ONLY|PRIVATE_HELPER/.test(log));
  post({ kind: 'UserPromptSubmit' });
  assert(!desk.coach.result);
  desk.kill();
  assert.equal(desk.coach.override, null);
});

test('editing a criterion aborts the in-flight advisor and suppresses late investigation', async (t) => {
  const { desk: w, children } = setup(t);
  let finish, signal;
  w.coach.invoke = (_, abort) =>
    new Promise((r) => {
      finish = r;
      signal = abort;
    });
  w.cap.batch = true;
  w.pty = { kill() {} };
  w.phase = 'ready';
  w.seen = true;
  const change = (op, extra) =>
    w.criterion({ op, seq: w.journal.data.seq, goal: w.journal.data.goal, ...extra });
  await change('add', { title: 'private' });
  const id = w.journal.data.criteria[0].id;
  const c = w.coach;
  c.configure({ scope: 'session', policy: { mode: 'prepare', trigger: 'turn', direction: '' } });
  c.reserve(3, () => true, Date.now(), true);
  for (const kind of ['UserPromptSubmit', 'Stop']) {
    w.record(kind);
    c.observe({ kind });
  }
  assert(c.busy);
  await change('blocked', { id, note: '승인 대기' });
  assert(signal.aborted);
  finish({
    data: {
      decision: 'prepare',
      summary: 'ok',
      action: '확인',
      alternative: '보류',
      risk: '낮음',
      draft: '진행',
      follow: 'test',
    },
  });
  await tick();
  assert.equal(c.snapshot().result, null);
  assert.equal(c.snapshot().remaining, 0);
  assert.equal(children.length, 0);
});
test('concurrent automatic jobs share one remaining call, while manual actions stay independent', async (t) => {
  const { desk, post, children } = setup(t);
  desk.start(dims);
  post({ kind: 'SessionStart' });
  desk.setLimits({ strict: false, limit: 1 });
  desk.arm(true, 3);
  const ids = await Promise.all([desk.review('review', 'one', true), desk.review('test', 'two', true)]);
  assert.deepEqual(ids.map((id) => desk.helpers.get(id).status).sort(), ['cancelled', 'running']);
  assert.equal(children.length, 1);
  assert.equal(desk.auto.armed, false);
  assert.throws(() => desk.arm(true), /한도/);
  children[0].emit('close', 1);
  assert.deepEqual(
    desk.snapshot().policy.charges.map((x) => x.kind),
    ['review']
  );
  await desk.review('review', 'manual');
  assert.equal(children.length, 2);
  assert.equal(desk.snapshot().policy.charges.length, 1);
  children[1].emit('close', 1);
});
test('changing limits invalidates queued automatic work and negative test evidence holds reserved advice', async (t) => {
  const { desk, post, children } = setup(t);
  desk.cap.batch = true;
  desk.start(dims);
  post({ kind: 'SessionStart' });
  const request = desk.review('review', 'one', true);
  desk.setLimits({ strict: false, limit: 3 });
  assert.equal(desk.helpers.get(await request).status, 'cancelled');
  assert.equal(children.length, 0);
  desk.coach.configure({
    scope: 'session',
    policy: { mode: 'prepare', trigger: 'turn', direction: '변경 검토' },
  });
  let calls = 0;
  desk.coach.invoke = async () => {
    calls++;
    throw Error('Unexpected');
  };
  desk.coach.reserve(1, () => true);
  desk.journal.set({ checks: [{ id: '1', status: 'failed' }] });
  post({ kind: 'UserPromptSubmit' });
  post({ kind: 'Stop' });
  await tick();
  assert.equal(calls, 0);
  assert.equal(desk.coach.arm, null);
  assert.throws(() => desk.coach.reserve(1, () => true), /검증/);
  assert.equal(desk.snapshot().policy.charges.length, 0);
});

function enqueue(desk, ...kinds) {
  return kinds.map((kind, index) => {
    const file = path.join(desk.inbox, 1700000000000 + index + '-' + crypto.randomUUID() + '.json');
    fs.writeFileSync(file, JSON.stringify({ kind, tool: 'Read' }));
    return file;
  });
}

for (const [method, code] of [
  ['readdirSync', 'EACCES'],
  ['lstatSync', 'EBUSY'],
  ['readFileSync', 'EPERM'],
  ['unlinkSync', 'EACCES'],
]) {
  test('local queue resumes in order after a file conflict · ' + method, (t) => {
    const { desk, post } = setup(t);
    desk.start(dims);
    post({ kind: 'SessionStart' });
    desk.arm(true);
    const before = desk.journal.data.seq;
    const kinds = ['SubagentStart', 'PostToolUse', 'SubagentStop'];
    const paths = enqueue(desk, ...kinds);
    const listing = method === 'readdirSync';
    const target = listing ? desk.inbox : paths[1];
    const original = fs[method];
    let attempts = 0;
    t.mock.method(fs, method, (name, ...args) => {
      if (name === target && ++attempts === 1) throw Object.assign(Error('private'), { code });
      return original(name, ...args);
    });
    desk.drain();
    assert.equal(attempts, 1);
    assert.equal(desk.journal.data.seq, before + (listing ? 1 : 2));
    assert.equal(desk.journal.data.events.at(-1).kind, 'Disarmed');
    assert.deepEqual(paths.map((file) => fs.existsSync(file)), [listing, true, true]);
    assert.ok(desk.observerMuted && !desk.auto.armed);
    assert.match(desk.problem, /다시 읽/);
    assert.doesNotMatch(desk.problem, /private/);
    desk.drain();
    assert.equal(attempts, 2);
    assert.equal(desk.observerMuted || desk.auto.armed, false);
    assert.equal(desk.problem, '');
    const expected = kinds.toSpliced(listing ? 0 : 1, 0, 'Disarmed');
    assert.equal(desk.journal.data.seq, before + expected.length);
    assert.deepEqual(desk.journal.data.events.slice(-4).map((e) => e.kind), expected);
    assert.ok(!paths.some((file) => fs.existsSync(file)));
  });
}

test('persistent file conflict stops polling until a fresh connection and keeps direct input', (t) => {
  const { desk, post, proc } = setup(t);
  desk.start(dims);
  post({ kind: 'SessionStart' });
  const [first, last] = enqueue(desk, 'PreCompact', 'PostCompact');
  const original = fs.readFileSync;
  let attempts = 0;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === first) {
      attempts++;
      throw Object.assign(Error('busy'), { code: 'EBUSY' });
    }
    return original(file, ...args);
  });
  const before = desk.journal.data.seq;
  desk.drain();
  for (let i = 0; i < 5; i++) {
    // Delayed files can have an earlier timestamp than the blocked record.
    const earlier = path.join(desk.inbox, 1600000000000 + i + '-' + crypto.randomUUID() + '.json');
    fs.writeFileSync(earlier, JSON.stringify({ kind: 'PreCompact' }));
    desk.drain();
  }
  assert.equal(desk.journal.data.seq, before);
  assert.equal(attempts, 4);
  assert.ok(fs.existsSync(first) && fs.existsSync(last));
  assert.match(desk.problem, /다시 연결/);
  assert.ok(desk.observerMuted);
  assert.throws(() => desk.arm(true));
  desk.input('직접 입력');
  assert.equal(proc.written, '직접 입력');
  desk.kill();
  desk.start(dims);
  post({ kind: 'SessionStart' });
  assert.equal(desk.problem, '');
  assert.equal(desk.phase, 'ready');
  assert.ok(!desk.observerMuted && !desk.auto.armed);
});

test('an incomplete local publication requires a fresh connection', (t) => {
  const { desk } = setup(t);
  desk.start(dims);
  fs.writeFileSync(path.join(desk.inbox, 'observation.gap'), '');
  desk.drain();
  assert.ok(desk.observerMuted);
  assert.match(desk.problem, /다시 연결/);
});

test('a retired connection stays retired until a new session opens', (t) => {
  const { desk } = setup(t);
  desk.start(dims);
  const marker = path.join(desk.inbox, 'observation.ready');
  assert.equal(fs.statSync(marker).size, 0);
  fs.unlinkSync(marker);
  desk.drain();
  desk.drain();
  assert.ok(desk.observerMuted && !fs.existsSync(marker));
  assert.match(desk.problem, /다시 연결/);
});

test('an unreadable local record stops the queue without skipping ahead', (t) => {
  const { desk } = setup(t);
  desk.start(dims);
  const [first, last] = enqueue(desk, 'PreCompact', 'PostCompact');
  fs.writeFileSync(first, '{');
  const before = desk.journal.data.seq;
  desk.problem = '기존 안내';
  desk.drain();
  assert.match(desk.snapshot().problem, /기존 안내.*다시 연결/);
  assert.equal(desk.journal.data.seq, before);
  assert.ok(fs.existsSync(last));
});

for (const failure of ['storage', 'exit', 'dispose']) {
  test('incomplete session records leave verified criteria for recheck · ' + failure, async (t) => {
    const { desk, proc, post } = setup(t);
    desk.start(dims);
    post({ kind: 'SessionStart' });
    const criterion = (op, fields) =>
      desk.criterion({ op, seq: desk.journal.data.seq, goal: '', ...fields });
    await criterion('add', { title: '파일 확인' });
    const proof = { id: desk.journal.data.criteria[0].id, note: '대조 완료' };
    await criterion('verified', proof);
    desk.arm(true);
    if (failure === 'storage') {
      const [, last] = enqueue(desk, 'PreCompact', 'PostCompact');
      const add = t.mock.method(desk.journal, 'add', () => {
        throw Error('unavailable');
      });
      desk.drain();
      desk.drain();
      assert.equal(add.mock.callCount(), 1);
      assert.ok(fs.existsSync(last));
      assert.match(desk.problem, /저장/);
      await assert.rejects(criterion('verified', proof));
    } else if (failure === 'exit') {
      enqueue(desk, 'PreCompact', ...Array(99).fill('Meter'), 'PostCompact');
      proc.exit({ exitCode: 1 });
      assert.ok(desk.journal.data.events.some((e) => e.kind === 'PreCompact'));
      assert.match(desk.problem, /종료 코드 1/);
    } else {
      enqueue(desk, 'PostCompact');
      desk.dispose();
    }
    assert.match(desk.problem, /일부를 처리하지 못/);
    assert.ok(!desk.auto.armed && desk.observerMuted);
    const saved = JSON.parse(fs.readFileSync(desk.journal.file, 'utf8'));
    assert.equal(saved.criteria[0].status, 'stale');
    assert.equal(saved.criteria[0].reason, 'blind');
    assert.ok(!saved.events.some((e) => e.kind === 'PostCompact'));
  });
}

for (const replace of [false, true]) {
  test('delayed cleanup checks the retired directory again · replaced ' + replace, async (t) => {
    const { desk, post, messages } = setup(t);
    desk.start(dims);
    const retired = desk.dir;
    const cleanup = t.mock.method(desk, 'cleanup');
    const removeNow = fs.rmSync;
    const removeLater = fs.promises.rm;
    const busy = () => Object.assign(Error('busy'), { code: 'EBUSY' });
    let retries = 0;
    t.mock.method(fs, 'rmSync', (dir, options) => {
      if (dir === retired) throw busy();
      return removeNow(dir, options);
    });
    t.mock.method(fs.promises, 'rm', async (dir, options) => {
      assert.equal(dir, retired);
      if (++retries === 1) {
        if (replace) {
          fs.renameSync(retired, retired + '-moved');
          fs.mkdirSync(retired);
          fs.writeFileSync(path.join(retired, 'other'), 'unrelated');
        }
        throw busy();
      }
      return removeLater(dir, options);
    });
    desk.kill();
    desk.start(dims);
    post({ kind: 'SessionStart' });
    const current = desk.inbox;
    await cleanup.mock.calls[0].result;
    assert.equal(desk.inbox, current);
    assert.ok(fs.existsSync(current));
    assert.equal(desk.phase, 'ready');
    assert.equal(desk.problem, '');
    assert.equal(retries, replace ? 1 : 2);
    assert.equal(messages.some(([kind]) => kind === 'fault'), replace);
    if (replace) assert.equal(fs.readFileSync(path.join(retired, 'other'), 'utf8'), 'unrelated');
    else assert.ok(!fs.existsSync(retired));
  });
}

test('batched hook notifications keep every journal entry and expose an immediate approval before the next burst', (t) => {
  const { desk, messages } = setup(t);
  desk.start(dims);
  const events = [
    ...Array(24).fill('PostToolUse'),
    'PermissionRequest',
    ...Array(48).fill('PostToolUse'),
  ];
  const before = desk.journal.data.seq;
  messages.length = 0;
  enqueue(desk, ...events);
  desk.drain();
  assert.equal(desk.journal.data.seq, before + events.length);
  const states = messages.filter(([k]) => k === 'state').map(([, v]) => v);
  assert.deepEqual(
    states.map((s) => s.phase),
    ['approval', 'busy']
  );
  assert.equal(states[0].seq, before + 25);
  assert.equal(states[1].seq, before + 73);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(desk.journal.file))
      .events.slice(-73)
      .map((e) => e.kind),
    events
  );
});
test('lightweight roster agrees with full workspace state across approvals, quotas, helpers, active runs and away counts', (t) => {
  const { desk, post } = setup(t);
  const work = require('../src/core/worklist.js');
  function same() {
    const run = desk.batch.run;
    const expected = work.entry('id', desk.snapshot(), run, 0);
    const result = desk.entry('id', 0);
    assert.deepEqual(result, expected);
    assert(!JSON.stringify(result).includes('private'));
  }
  same();
  desk.start(dims);
  post({ kind: 'SessionStart' });
  same();
  post({ kind: 'PermissionRequest' });
  same();
  post({ kind: 'PostToolUseFailure', tool: 'Read' });
  same();
  post({ kind: 'UserPromptSubmit' });
  same();
  desk.helpers.set('one', { status: 'running', result: 'private' });
  same();
  desk.helpers.clear();
  desk.flight.enabled = true;
  desk.flight.meter.rateLimit(Date.now());
  same();
  desk.flight.enabled = false;
  desk.batch.engine.current = { status: 'running', team: true, awaiting: true, goal: 'private' };
  same();
  desk.batch.engine.current = { status: 'ready', verdict: 'block', patchOK: true };
  same();
  desk.batch.engine.current = null;
  desk.recovery.cipher = {
    isEncryptionAvailable() {
      throw Error('probed encrypted archive');
    },
  };
  assert.doesNotThrow(() => desk.entry('id', 0));
  desk.recovery.cipher = null;
});

async function companyDesk(t, login = { actor: Object.freeze({ kind: 'company', reason: 'domain' }) }) {
  const { Routing } = require('../src/core/routing.cjs');
  const fixture = setup(t);
  const w = fixture.desk;
  w.cap.batch = true;
  const route = (w.routing = new Routing({
    cwd: w.cwd,
    base: w.base,
    probe: async () => login.actor,
    same: (a, b) => a === b,
  }));
  route.reset(Object.freeze({ scope: 'work', domain: 'office.example', profile: '' }));
  await route.refresh();
  return { ...fixture, route, login };
}

async function sharedDesks(t) {
  const pool = new (require('../src/core/profile-meters.cjs').ProfileMeters)();
  const first = await companyDesk(t);
  const peer = await companyDesk(t, first.login);
  await pool.refresh(first.desk, { initial: true });
  await pool.refresh(peer.desk, { initial: true });
  assert.equal(first.desk.meters.claude, peer.desk.meters.claude);
  return { pool, first, peer };
}

test('a matching login or a local probe failure leaves peer input available', async (t) => {
  const { pool, first, peer } = await sharedDesks(t);
  await peer.desk.startChecked(dims, () => true);
  const grant = peer.desk.coreAuthority;
  await pool.refresh(first.desk);
  peer.route.assert(grant);
  first.route.probe = async () => ({ kind: 'unknown', reason: 'unavailable' });
  await pool.refresh(first.desk);
  assert.throws(() => first.route.pinClaude());
  peer.route.assert(grant);
  peer.desk.input('계속');
  assert.equal(peer.proc.written, '계속');
});

for (const trigger of ['refresh', 'verify']) {
  test('a shared Claude login change holds both live terminals on ' + trigger, async (t) => {
    const { pool, first, peer } = await sharedDesks(t);
    const owner = first.login.actor;
    for (const { desk, post } of [first, peer]) {
      await desk.startChecked({ ...dims, protect: true }, () => true);
      post({ kind: 'SessionStart', session: desk.pending });
      desk.coach.configure({
        scope: 'session',
        policy: { mode: 'prepare', trigger: 'edit', direction: '근거 확인' },
      });
      desk.coach.reserve(1, () => true);
      desk.arm(true);
      desk.input('기존 입력');
    }
    const probe = Promise.withResolvers();
    const started = Promise.withResolvers();
    const original = peer.route.probe;
    peer.route.probe = () => {
      started.resolve();
      return probe.promise;
    };
    const pending = peer.desk.review('review', '대기 중', true);
    await started.promise;
    const helper = [...peer.desk.helpers.values()][0];
    first.login.actor = Object.freeze({ ...owner });
    await assert.rejects(
      trigger === 'verify'
        ? first.route.verify(first.desk.coreAuthority)
        : pool.refresh(first.desk),
      /계정/
    );
    assert.equal(helper.status, 'cancelled');
    peer.route.probe = original;
    first.login.actor = owner;
    for (const { desk, proc, post, messages } of [first, peer]) {
      assert.equal(desk.pty, proc);
      assert(desk.snapshot().inputBlocked);
      assert(!desk.auto.armed && !desk.coach.arm);
      assert.throws(() => desk.privateGrant());
      assert.throws(() => desk.routing.pinClaude());
      const session = desk.journal.data.session;
      proc.data('원문 출력');
      assert.deepEqual(messages.at(-1), ['data', '원문 출력']);
      post({ kind: 'PermissionRequest', session });
      assert.equal(desk.phase, 'approval');
      const item = desk.entry('peer', 0);
      assert.equal(item.signals[0], 'account');
      assert.equal(item.pulse.phase, 'held');
      assert(!item.signals.includes('approval'));
      desk.input('y\r');
      const sample = { used_percentage: 9, resets_at: Math.floor(Date.now() / 1000) + 1200 };
      post({ kind: 'Meter', session, rates: { five_hour: sample, seven_day: sample } });
      assert.deepEqual(desk.flight.meter.windows, {});
      post({ kind: 'StopFailure', session, limited: true });
      assert(!desk.flight.meter.limited);
      post({ kind: 'SessionStart', session: crypto.randomUUID() });
      assert.equal(desk.journal.data.session, session);
      await assert.rejects(pool.refresh(desk), /계정/);
      desk.input('새 입력\r');
      assert.equal(proc.written, '기존 입력');
      assert(!fs.readFileSync(desk.journal.file, 'utf8').includes('원문 출력'));
      const prior = desk.coreAuthority;
      desk.kill();
      await pool.refresh(desk);
      assert.throws(() => desk.routing.assert(prior));
      await desk.startChecked(dims, () => true);
      desk.input('재확인');
      assert.equal(proc.written, '재확인');
      assert(!desk.auto.armed && !desk.coach.arm);
    }
    probe.resolve(owner);
    await pending;
    assert.equal(peer.children.length, 0);
    assert.equal(peer.desk.journal.data.policy.charges.length, 0);
  });
}

test('a delayed file capture cannot carry a request across a peer login change', async (t) => {
  const { pool, first, peer } = await sharedDesks(t);
  const { desk } = peer;
  const original = first.login.actor;
  const capture = Promise.withResolvers();
  desk.batch.snapshot = () => capture.promise;
  const confirm = t.mock.fn(() => false);
  const request = desk.batch.launch({ cap: 1, goal: '검토', names: ['a.js'] }, confirm);
  first.login.actor = Object.freeze({ ...original });
  await pool.refresh(first.desk);
  first.login.actor = original;
  await pool.refresh(desk);
  capture.resolve({ files: [{ name: 'a.js', content: '1' }] });
  await assert.rejects(request, /계정/);
  assert.equal(confirm.mock.callCount(), 0);
});

test('a peer login change withdraws a team assignment awaiting approval', async (t) => {
  const { pool, first, peer } = await sharedDesks(t);
  const { desk } = peer;
  const engine = desk.batch.engine;
  const files = [{ name: 'a.js', content: '1' }];
  engine.call = t.mock.fn(async (key, input, schema, signal, cap, context) => {
    context.dispatched();
    return {
      data: {
        summary: '두 단계',
        steps: ['구현', '검증'],
        criteria: ['성공'],
        assignments: [{ task: '구현', files: ['a.js'] }],
        audit: '검토',
        verify: '검증',
      },
    };
  });
  const id = crypto.randomUUID();
  const request = engine.execute({
    id,
    files,
    team: true,
    unit: 'shared',
    checkpoint: true,
    goal: '구현',
    brief: '공유',
  });
  await tick();
  assert(desk.batch.run.awaiting);
  first.login.actor = { kind: 'unknown', reason: 'signedOut' };
  await pool.refresh(first.desk);
  assert(!desk.batch.run.awaiting);
  assert.equal(desk.batch.run.status, 'cancelled');
  assert.throws(() => engine.release(id));
  await request;
  assert.equal(engine.call.mock.callCount(), 1);
});

test('a classified Claude terminal requires the approved principal and the same foreground workspace', async (t) => {
  const { desk, proc, login, route } = await companyDesk(t);
  assert.throws(() => desk.start(dims), /계정/);
  await assert.rejects(
    desk.startChecked(dims, () => false),
    /프로젝트/
  );
  assert(!proc.exe);
  login.actor = Object.freeze({ kind: 'personal', reason: 'gmail' });
  await assert.rejects(
    desk.startChecked(dims, () => true),
    /계정/
  );
  await route.refresh();
  assert.equal(desk.snapshot().routing.privateClaude, false);
  await assert.rejects(
    desk.startChecked(dims, () => true),
    /회사/
  );
  await assert.rejects(desk.review('map', 'internal'), /회사/);
  await assert.rejects(
    desk.coach.run('internal', () => true),
    /회사/
  );
  assert.equal(desk.pty, null);
  assert.equal(desk.meters.claude.spent, 0);
});

test('terminal input stops when the original Claude grant expires and stays off after recheck', async (t) => {
  const { desk, proc, login, route } = await companyDesk(t);
  await desk.startChecked(dims, () => true);
  desk.input('기존 입력');
  assert.equal(proc.written, '기존 입력');
  assert.equal(desk.snapshot().inputBlocked, false);
  login.actor = Object.freeze({ ...login.actor });
  await route.refresh();
  assert.equal(route.privateClaude, true);
  assert.equal(desk.snapshot().inputBlocked, true);
  desk.input('추가 입력\r');
  await route.refresh();
  desk.input('\r');
  assert.equal(proc.written, '기존 입력');
  desk.kill();
  assert.equal(desk.pty, null);
  assert.equal(desk.snapshot().inputBlocked, false);
});

for (const action of ['coach', 'review']) {
  test(
    'a login change while a company terminal is open prevents a new ' + action + ' dispatch',
    async (t) => {
      const { desk, proc, login, children, route, messages } = await companyDesk(t);
      await desk.startChecked(dims, () => true);
      assert.equal(proc.exe, 'claude.exe');
      login.actor = Object.freeze({ ...login.actor });
      if (action === 'coach') {
        assert.equal(await desk.coach.run('internal', () => true), false);
        assert.match(desk.coach.note, /계정/);
      } else {
        const id = await desk.review('review', 'internal');
        assert.equal(desk.helpers.get(id).status, 'cancelled');
      }
      assert.equal(children.length, 0);
      assert.equal(desk.meters.claude.spent, 0);
      assert.equal(route.actor.kind, 'unknown');
      await route.refresh();
      // A fresh probe for another user in the same domain cannot rebind the existing terminal.
      assert.throws(() => desk.privateGrant(), /계정/);
      assert.doesNotMatch(JSON.stringify(messages), /"coreAuthority"|"authority"|"pin":/);
    }
  );
}
test('suspended helper cannot launch after cancellation while awaiting a valid account', async (t) => {
  const { desk, login, route, children } = await companyDesk(t);
  let resume;
  route.probe = () =>
    new Promise((resolve) => {
      resume = resolve;
    });
  const work = desk.review('review', 'safe');
  while (!resume) await tick();
  const helper = [...desk.helpers.values()][0];
  helper.cancel();
  resume(login.actor);
  await work;
  assert.equal(children.length, 0);
  assert.equal(helper.status, 'cancelled');
});

test('one Claude profile keeps separate observed capacity for each login, even with an open terminal', async (t) => {
  const { ProfileMeters } = require('../src/core/profile-meters.cjs');
  const pool = new ProfileMeters();
  const { desk, route, login } = await companyDesk(t);
  const first = login.actor;
  await pool.refresh(desk, { initial: true });
  const a = desk.meters.claude;
  assert.equal(a, desk.flight.meter);
  assert.equal(pool.get(route), a);
  const raw = { used_percentage: 22, resets_at: Math.floor(Date.now() / 1000) + 3600 };
  a.sample({ five_hour: raw, seven_day: raw });
  assert.equal(a.view(15).rows[0].left, 78);
  await desk.startChecked(dims, () => true);
  login.actor = Object.freeze({ ...first });
  await assert.rejects(pool.refresh(desk), /계정/);
  assert.equal(route.actor.kind, 'unknown');
  assert.throws(() => desk.privateGrant());
  assert.equal(desk.meters.claude, a);
  desk.kill();
  await pool.refresh(desk);
  const b = desk.meters.claude;
  assert.notEqual(a, b);
  assert.equal(b.view(15).level, 'unknown');
  assert.equal(desk.journal.data.session, null);
  assert.equal(a.listeners.size, 0);
  login.actor = first;
  await pool.refresh(desk);
  assert.equal(desk.meters.claude, a);
  assert.equal(a.view(15).rows[0].left, 78);
  assert.equal(b.listeners.size, 0);
  route.reset({ ...route.settings, scope: 'unset' });
  await pool.refresh(desk);
  assert.notEqual(desk.meters.claude, a);
  assert.equal(desk.meters.claude.view(15).level, 'unknown');
});

test('unclassified projects keep local work available with no model sessions or debits', async (t) => {
  const { desk, route, proc, children } = await companyDesk(t);
  route.reset({ ...route.settings, scope: 'unset' });
  await route.refresh();
  desk.setGoal('로컬 테스트');
  desk.record('Note', { message: '한글 메모' });
  await assert.rejects(desk.startChecked(dims, () => true), /계정/);
  await assert.rejects(desk.review('review', '검토'), /계정/);
  await assert.rejects(desk.review('review', '검토', true), /계정/);
  await assert.rejects(desk.coach.run('검토', () => true), /계정/);
  assert.throws(() => desk.arm(true), /Hooks/);
  assert.throws(() => desk.coach.reserve(1, () => true), /Hooks/);
  const state = desk.snapshot();
  assert.equal(state.goal, '로컬 테스트');
  assert.equal(state.events.at(-1).message, '한글 메모');
  assert.equal(state.policy.charges.length, 0);
  assert(!desk.auto.armed && !desk.coach.arm && !desk.pty && !proc.exe);
  assert.equal(children.length, 0);
});

test('a closed workspace cannot register another profile observer', async () => {
  const { ProfileMeters } = require('../src/core/profile-meters.cjs');
  const pool = new ProfileMeters();
  const closed = { disposed: true, routing: {} };
  await assert.rejects(pool.refresh(closed), /닫힌 프로젝트/);
  assert.equal(closed.releaseProfile, undefined);
  assert.equal(closed.routing.observed, undefined);
});

test('a session that broke off waits for the person, one they closed or cannot resume does not', (t) => {
  const { entry, waits } = require('../src/core/worklist.js');
  const all = (w) => {
    const row = w.entry('one', 0);
    // The page of the project judges by its own copy, and has to say the same.
    assert.deepEqual(entry('one', w.snapshot()).signals, row.signals);
    return waits([row]).map((r) => r.signal);
  };
  const begun = () => {
    const x = setup(t);
    x.desk.start(dims);
    return x;
  };
  const cut = begun();
  assert.deepEqual(all(cut.desk), []);
  cut.proc.exit({ exitCode: 1 });
  assert.deepEqual(all(cut.desk), ['stopped']);
  cut.desk.start(dims);
  assert.deepEqual(all(cut.desk), []);
  const ended = begun();
  ended.proc.exit({ exitCode: 0 });
  assert.deepEqual(all(ended.desk), []);
  // Some other trouble that was there before the person closed it is only to look at.
  const closed = begun();
  closed.desk.problem = '동시에 두 개의 보조 작업만 실행합니다.';
  closed.desk.kill();
  assert.equal(closed.desk.pty, null);
  assert.deepEqual(closed.desk.entry('one', 0).signals, ['failed']);
  assert.deepEqual(all(closed.desk), []);
  // Nor has a project stopped whose last conversation cannot be resumed.
  const old = setup(t).desk;
  old.routing = {
    broken: false,
    settings: { scope: 'unset' },
    snapshot: () => ({ scope: 'unset' }),
    dispose() {},
  };
  old.journal.set({ session: crypto.randomUUID() });
  assert.deepEqual(old.entry('one', 0).signals, ['failed']);
  assert.deepEqual(all(old), []);
});
