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
  const ids = await Promise.all([
    desk.review('review', 'one', true),
    desk.review('test', 'two', true),
  ]);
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
  events.forEach((kind, i) =>
    fs.writeFileSync(
      path.join(desk.inbox, 1700000000000 + i + '-' + crypto.randomUUID() + '.json'),
      JSON.stringify({ kind, tool: 'Read' })
    )
  );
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
