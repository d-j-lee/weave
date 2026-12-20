'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { CodexRPC } = require('../src/core/codex-rpc.cjs');

function fixture(t) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stdin: new PassThrough(),
    kill() {},
  });
  const ended = [];
  const rpc = new CodexRPC(
    'codex.exe',
    () => {},
    (reason) => ended.push(reason),
    () => child
  );
  t.after(() => rpc.close());
  const reply = (id) => child.stdout.write(JSON.stringify({ id, result: {} }) + '\n');
  return { child, ended, rpc, reply };
}
test('transport closes once on Windows process exit or half-closed pipes without waiting for child close', async (t) => {
  for (const source of ['child', 'stdout', 'stdin']) {
    const { rpc, child, ended } = fixture(t);
    const pending = rpc.request('account/read', {});
    if (source === 'child') child.emit('exit', 1, null);
    else if (source === 'stdout') child.stdout.end();
    else child.stdin.destroy();
    await assert.rejects(pending, /종료/);
    child.emit('close');
    assert.equal(ended.length, 1);
    assert.equal(rpc.pending.size, 0);
    assert(rpc.closed);
  }
});
test('synchronous writes and reply-validation failures settle every pending request', async (t) => {
  for (const source of ['write', 'reply']) {
    const { rpc, child, reply, ended } = fixture(t);
    const first = rpc.request('account/read', {});
    const fail = () => {
      throw Error('private fixture value');
    };
    if (source === 'write') child.stdin.write = fail;
    const second = rpc.request('turn/start', {}, 5000, fail);
    if (source === 'reply') reply(2);
    const results = await Promise.allSettled([first, second]);
    assert(
      results.every(
        (r) => r.status === 'rejected' && !r.reason.message.includes('private fixture value')
      )
    );
    assert.equal(ended.length, 1);
    assert.equal(rpc.pending.size, 0);
  }
});
test('a pipe response delivered before a delayed timeout callback cannot authorize an expired request', async (t) => {
  for (const delta of [-1, 20000]) {
    const { rpc, reply } = fixture(t);
    let now = Date.now();
    const clock = t.mock.method(Date, 'now', () => now);
    let bound = false;
    const result = rpc.request('turn/start', {}, 20000, () => {
      bound = true;
    });
    now += delta;
    reply(1);
    clock.mock.restore();
    await assert.rejects(result, /시간 초과/);
    assert.equal(bound, false);
    assert.equal(rpc.pending.size, 0);
  }
});
