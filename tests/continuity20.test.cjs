'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { setImmediate: tick } = require('node:timers/promises');
const { Workspace } = require('../src/core/workspace.cjs');

function workspace(t, options = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-continuity-'));
  const output = [];
  const w = new Workspace({
    cwd: base,
    base,
    bin: { claude: 'claude.exe', node: process.execPath, codex: 'codex.exe' },
    cap: { hooks: true, review: true },
    send: (kind, text) => {
      if (kind === 'data') output.push(text);
    },
    ptyFactory: () => ({
      writes: [],
      onData(cb) {
        this.data = cb;
      },
      onExit(cb) {
        this.exit = cb;
      },
      write(s) {
        this.writes.push(s);
      },
      kill() {},
    }),
    ...options,
  });
  t.after(() => {
    w.dispose();
    fs.rmSync(base, { recursive: true, force: true });
  });
  function post(kind, session, fields = {}) {
    const file = path.join(w.inbox, Date.now() + '-' + randomUUID() + '.json');
    fs.writeFileSync(file, JSON.stringify({ kind, session, ...fields }));
    w.drain();
  }
  return { w, output, post };
}

test('late Claude output and duplicate exit cannot touch a restarted terminal or its hooks', (t) => {
  const { w, output, post } = workspace(t);
  w.start({ cols: 100, rows: 25 });
  const old = w.pty;
  post('SessionStart', w.pending);
  old.exit({ exitCode: 1 });
  assert.equal(w.seen, false);
  w.start({ cols: 100, rows: 25 });
  post('SessionStart', w.pending);
  const current = w.pty,
    inbox = w.inbox;
  old.data('old');
  current.data('new');
  old.exit({ exitCode: 1 });
  assert.deepEqual(output, ['new']);
  assert.equal(w.pty, current);
  assert(fs.existsSync(inbox));
  assert.equal(w.phase, 'ready');
  assert.equal(w.problem, '');
  w.kill();
  w.input('late');
  assert.deepEqual(current.writes, []);
});

test('a replaced Claude session drops its reserved review and late hooks, and releases the relay', (t) => {
  const { w, post } = workspace(t);
  w.start({ cols: 100, rows: 25, protect: true });
  const first = w.pending,
    second = randomUUID();
  post('SessionStart', first);
  w.arm(true);
  post('PostToolUse', first, { tool: 'Edit' });
  post('SessionStart', second);
  assert(!w.auto.armed);
  post('UserPromptSubmit', second);
  const seq = w.journal.data.seq,
    ticket = randomUUID();
  post('Stop', first, { ticket });
  assert.equal(w.phase, 'busy');
  assert.equal(w.journal.data.seq, seq);
  assert.equal(w.journal.data.session, second);
  assert.equal(fs.statSync(path.join(w.inbox, ticket + '.reply')).size, 0);
  assert.equal(w.helpers.size, 0);
});

async function codex(t) {
  const ctx = { now: Date.now(), front: true, dialogs: [], calls: [] };
  const { w } = workspace(t, {
    clock: () => ctx.now,
    isForeground: () => ctx.front,
    codexConfirm: (_, detail) => {
      ctx.dialogs.push(detail);
      return ctx.confirm ? ctx.confirm() : true;
    },
    childFactory: () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        kill() {},
      });
      ctx.child = child;
      child.emitJSON = (msg) => child.stdout.write(JSON.stringify(msg) + '\n');
      child.stdin.on('data', (data) => {
        const msg = JSON.parse(data);
        ctx.calls.push(msg);
        const { method, id } = msg;
        if (!method || !id || method === 'turn/interrupt') return;
        const cwd = w.cwd;
        const result = {
          initialize: {},
          'account/read': { userId: 'fixture', account: { type: 'chatgpt', planType: 'plus' } },
          'account/rateLimits/read': {
            ordinaryUsageAllowed: true,
            rateLimits: {
              limitId: 'codex',
              primary: {
                usedPercent: 10,
                windowDurationMins: 300,
                resetsAt: Math.floor(ctx.now / 1000) + 9000,
              },
              secondary: null,
            },
          },
          'thread/start': {
            thread: { id: randomUUID(), cwd, status: { type: 'idle' }, modelProvider: 'openai' },
            cwd,
            modelProvider: 'openai',
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
            sandbox: { type: 'workspaceWrite', networkAccess: false, writableRoots: [] },
          },
          'turn/start': { turn: { id: randomUUID(), status: 'inProgress' } },
        }[method];
        setImmediate(() => child.emitJSON({ id, result }));
      });
      return child;
    },
  });
  ctx.w = w;
  w.selectProvider('codex');
  await w.start({});
  ctx.push = (method, fields, id) =>
    ctx.child.emitJSON({
      method,
      params: {
        threadId: w.pty.id,
        turnId: w.pty.turn.id,
        ...fields,
      },
      id,
    });
  ctx.replies = (id = 500) => ctx.calls.filter((m) => m.id === id).map((m) => m.result?.decision);
  ctx.ask = (id = 500) => {
    ctx.front = false;
    const item = { id: 'c', type: 'commandExecution', command: 'npm test', cwd: w.cwd };
    ctx.push('item/started', { item });
    ctx.push(
      'item/commandExecution/requestApproval',
      { itemId: item.id, cwd: item.cwd, command: item.command },
      id
    );
    return w.snapshot().pendingPermissionId;
  };
  return ctx;
}

test('background approval stays private and requires an explicit matching foreground review', async (t) => {
  const x = await codex(t),
    w = x.w;
  await w.pty.submit('test');
  const id = x.ask();
  assert.equal(w.phase, 'approval');
  assert(w.snapshot().pendingPermission && id);
  assert.equal(w.snapshot().pendingPermissionUntil, w.pty.permission.at + 120000);
  assert(!JSON.stringify(w.entry('slot', true)).includes(id));
  assert(!JSON.stringify(w.snapshot()).includes('npm test'));
  assert(!fs.readFileSync(w.journal.file, 'utf8').includes(id));
  assert(!w.pty.reviewPending(id));
  x.front = true;
  assert(!w.pty.reviewPending(randomUUID()));
  assert.deepEqual(x.dialogs, []);
  assert.deepEqual(x.replies(), []);
  assert(w.pty.reviewPending(id));
  assert.match(x.dialogs[0], /npm test/);
  assert.equal(w.phase, 'busy');
  assert.equal(w.snapshot().pendingPermissionId, null);
  assert.equal(w.snapshot().pendingPermissionUntil, null);
  assert(!w.pty.reviewPending(id));
  assert.deepEqual(x.replies(), ['accept']);
});

test('interrupt, item replacement, timeout and focus loss invalidate the exact permission', async (t) => {
  const x = await codex(t),
    w = x.w;
  await w.pty.submit('test');
  const first = x.ask(),
    second = x.ask(501);
  x.front = true;
  assert.notEqual(first, second);
  assert(!w.pty.reviewPending(first));
  assert.deepEqual(x.replies(), ['decline']);
  x.now += 120000;
  assert(!w.pty.reviewPending(second));
  assert.deepEqual(x.replies(501), ['decline']);
  assert.deepEqual(x.dialogs, []);
  const third = x.ask(502);
  x.front = true;
  x.confirm = () => {
    x.front = false;
    return true;
  };
  w.pty.reviewPending(third);
  assert.deepEqual(x.replies(502), ['decline']);
  const fourth = x.ask(503);
  w.pty.interrupt();
  x.front = true;
  assert(!w.pty.reviewPending(fourth));
  assert.deepEqual(x.replies(503), ['decline']);
  assert.equal(w.phase, 'busy');
});

test('a disconnected Codex request cannot be reviewed after another connection takes over', async (t) => {
  const x = await codex(t),
    w = x.w;
  await w.pty.submit('test');
  const old = w.pty,
    id = x.ask();
  x.child.emit('close', 1);
  assert.equal(w.phase, 'idle');
  assert(!w.snapshot().pendingPermission);
  x.front = true;
  await w.start({});
  assert(!old.reviewPending(id));
  assert(!w.pty.reviewPending(id));
  assert.deepEqual(x.dialogs, []);
  assert.deepEqual(x.replies(), []);
});

test('an interrupt error from an old turn cannot disconnect a new one', async (t) => {
  const x = await codex(t),
    w = x.w;
  await w.pty.submit('first');
  w.pty.interrupt();
  const id = x.calls.at(-1).id;
  x.push('turn/completed', { turn: { id: w.pty.turn.id, status: 'interrupted' } });
  await w.pty.submit('next');
  x.child.emitJSON({ id, error: { message: 'already completed' } });
  await tick();
  assert.equal(w.phase, 'busy');
  assert(w.pty);
});

test('two Codex projects with the same RPC ids can only review their own tickets', async (t) => {
  const [a, b] = await Promise.all([codex(t), codex(t)]);
  await Promise.all([a.w.pty.submit('first'), b.w.pty.submit('second')]);
  const first = a.ask(),
    second = b.ask();
  assert.notEqual(first, second);
  a.front = true;
  assert(!a.w.pty.reviewPending(second));
  assert(!b.w.pty.reviewPending(first));
  assert(a.w.pty.reviewPending(first));
  assert.deepEqual(a.replies(), ['accept']);
  assert.deepEqual(b.dialogs, []);
  assert.deepEqual(b.replies(), []);
  assert.equal(b.w.snapshot().pendingPermissionId, second);
  b.front = true;
  b.confirm = () => false;
  assert(b.w.pty.reviewPending(second));
  assert.deepEqual(b.replies(), ['decline']);
});

test('without explicit review, real pending permission timer sends a single decline', async (t) => {
  const x = await codex(t);
  await x.w.pty.submit('test');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const id = x.ask();
  t.mock.timers.tick(119999);
  assert.equal(x.w.snapshot().pendingPermissionId, id);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(1);
  assert.equal(x.w.snapshot().pendingPermission, false);
  assert.equal(x.w.phase, 'busy');
  assert.deepEqual(x.replies(), ['decline']);
  x.front = true;
  assert(!x.w.pty.reviewPending(id));
  assert.deepEqual(x.dialogs, []);
});

test('a switched project while checking Codex quota cancels a manual request before turn start', async (t) => {
  const x = await codex(t);
  x.w.isCurrent = () => x.front;
  const pending = x.w.pty.submit('test');
  x.front = false;
  await assert.rejects(pending, /세션 전환/);
  assert(!x.calls.some((m) => m.method === 'turn/start'));
  assert.equal(x.w.phase, 'ready');
  x.front = true;
  await x.w.pty.submit('retry');
  assert.equal(x.calls.filter((m) => m.method === 'turn/start').length, 1);
});

test('a nested startup cannot arm review, and a reset queued during git status prevents a stale spend', async (t) => {
  const { w, post } = workspace(t, { childFactory: () => assert.fail('unexpected child') });
  w.start({ cols: 100, rows: 25 });
  post('SessionStart', randomUUID(), { nested: true });
  assert.equal(w.seen, false);
  assert.throws(() => w.arm(true));
  const first = w.pending;
  post('SessionStart', first);
  w.arm(true);
  post('PostToolUse', first, { tool: 'Edit' });
  post('Stop', first);
  const second = randomUUID();
  fs.writeFileSync(
    path.join(w.inbox, Date.now() + '-' + randomUUID() + '.json'),
    JSON.stringify({ kind: 'SessionStart', session: second })
  );
  await tick();
  assert.equal(w.journal.data.session, second);
  assert.equal([...w.helpers.values()][0].status, 'cancelled');
  assert.equal(w.journal.data.policy.charges.length, 0);
});

test('withdrawal, item completion and turn completion clear tickets without showing a stale dialog', async (t) => {
  const x = await codex(t),
    w = x.w;
  await w.pty.submit('test');
  const first = x.ask();
  x.push('serverRequest/resolved', { requestId: 500, threadId: randomUUID() });
  assert.equal(w.snapshot().pendingPermissionId, first);
  x.push('serverRequest/resolved', { requestId: 500 });
  assert(!w.snapshot().pendingPermission);
  assert.deepEqual(x.replies(), []);
  const second = x.ask(501);
  x.push('item/completed', { item: { id: 'c', type: 'commandExecution', status: 'declined' } });
  assert(!w.snapshot().pendingPermission);
  assert.deepEqual(x.replies(501), ['decline']);
  x.push('item/started', {
    item: {
      id: 'f',
      type: 'fileChange',
      changes: [{ path: 'a.txt', kind: 'update', diff: 'private change' }],
    },
  });
  x.push('item/fileChange/requestApproval', { itemId: 'f' }, 502);
  const third = w.snapshot().pendingPermissionId;
  assert(third);
  assert(!JSON.stringify(w.snapshot()).includes('private change'));
  x.push('turn/completed', { turn: { id: randomUUID(), status: 'interrupted' } });
  assert.equal(w.snapshot().pendingPermissionId, third);
  x.push('turn/completed', { turn: { id: w.pty.turn.id, status: 'interrupted' } });
  assert(!w.snapshot().pendingPermission);
  assert.deepEqual(x.replies(502), ['decline']);
  x.front = true;
  for (const id of [first, second, third]) assert(!w.pty.reviewPending(id));
  assert.deepEqual(x.dialogs, []);
});
