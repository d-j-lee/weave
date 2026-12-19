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
