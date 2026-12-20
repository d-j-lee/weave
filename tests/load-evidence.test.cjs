'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { observeLoad } = require('../tools/load-evidence.cjs');

function fixture() {
  const app = new EventEmitter();
  const win = new EventEmitter();
  const wc = new EventEmitter();
  const log = [],
    exits = [];
  win.isDestroyed = () => false;
  wc.id = 7;
  wc.isDestroyed = () => false;
  app.exit = (code) => exits.push(code);
  const trace = observeLoad(
    app,
    {
      frames: [wc],
      hosts: [{ pty: { writes: 0 } }],
      samples: { journalSave: [1.2, 2.4], focusSwitch: [], worklist: [5] },
    },
    (_, json) => log.push(JSON.parse(json))
  );
  app.emit('web-contents-created', {}, wc);
  app.emit('browser-window-created', {}, win);
  return { trace, app, wc, win, log, exits };
}

test('load timeout stays first when exit closes views and rejects a pending switch', () => {
  const { trace, wc, win, log, exits } = fixture();
  trace.step('switch', { pass: 1, block: 5, front: 0, dest: 1, switchIndex: 20 });
  trace.fail('time limit');
  win.emit('closed');
  wc.emit('destroyed');
  trace.fail(new TypeError('Object has been destroyed'));
  assert.throws(() => trace.step('worklist'));
  trace.succeed();
  assert.deepEqual(exits, [1]);
  assert.deepEqual(
    log.map((e) => e.event),
    ['failure', 'window-closed', 'destroyed', 'secondary-error']
  );
  assert.equal(log[0].cause, 'time limit');
  assert.equal(log[0].switchIndex, 20);
  assert.deepEqual(log[0].ptyWrites, [0]);
  assert.deepEqual(log[0].completed, {
    journalSave: { n: 2, totalMs: 4 },
    focusSwitch: { n: 0, totalMs: 0 },
    worklist: { n: 1, totalMs: 5 },
  });
  assert.ok(log.slice(1).every((e) => e.phase === 'teardown'));
  assert.equal(log[3].cause, 'object destroyed');
});

test('renderer loss before failure stays distinct and excludes raw errors and paths', () => {
  const { trace, wc, log } = fixture();
  wc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 2, url: 'private' });
  wc.isDestroyed = () => true;
  wc.emit('destroyed');
  trace.fail({
    code: 'ERR_ASSERTION',
    message: 'private',
    stack: '    at run (/private/load-test.cjs:88:7)',
  });
  assert.deepEqual(
    log.map((e) => e.event),
    ['render-process-gone', 'destroyed', 'failure']
  );
  assert.ok(log.every((e) => e.phase === 'running'));
  assert.equal(log[0].reason, 'crashed');
  assert.equal(log[0].frame, 0);
  assert.equal(log[2].lostFrame.event, 'render-process-gone');
  assert.equal(log[2].line, '88');
  assert.deepEqual(log[2].framesDestroyed, [true]);
  assert.doesNotMatch(JSON.stringify(log), /private/);
});

for (const event of ['destroyed', 'render-process-gone']) {
  test(`tracked ${event} during the final settle prevents a passing result`, () => {
    const { trace, wc, log, exits } = fixture();
    trace.step('settle', { pass: 1, front: 0 });
    wc.emit(event, {}, { reason: 'crashed', exitCode: 2 });
    assert.throws(() => trace.step('round-result'));
    trace.succeed();
    assert.deepEqual(exits, [1]);
    assert.equal(log[1].event, 'failure');
    assert.equal(log[1].operation, 'settle');
    assert.equal(log[1].lostFrame.event, event);
    assert.equal(log[1].lostFrame.frame, 0);
  });
}

test('success itself cannot override a lost frame without another step', () => {
  const { trace, wc, log, exits } = fixture();
  trace.step('result');
  wc.emit('destroyed');
  trace.succeed();
  assert.deepEqual(exits, [1]);
  assert.equal(log[1].cause, 'frame lost');
});

test('an unrelated view can close and normal exit can dispose tracked renderers', () => {
  const { trace, wc, app, log, exits } = fixture();
  const other = new EventEmitter();
  other.id = 8;
  app.emit('web-contents-created', {}, other);
  other.emit('destroyed');
  trace.step('result');
  trace.succeed();
  wc.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
  wc.emit('destroyed');
  assert.deepEqual(exits, [0]);
  assert.equal(log.length, 1);
  assert.equal(log[0].webContentsId, 8);
});
