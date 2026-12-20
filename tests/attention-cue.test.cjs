'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createAttentionCue } = require('../src/core/attention-cue.cjs');

function host(focused = false) {
  return Object.assign(new EventEmitter(), {
    focused,
    calls: [],
    isDestroyed() {
      return !!this.destroyed;
    },
    isFocused() {
      return this.focused;
    },
    isMinimized() {
      return !!this.minimized;
    },
    flashFrame(...args) {
      this.calls.push(args);
    },
    change(value) {
      this.focused = value;
      this.emit(value ? 'focus' : 'blur');
    },
  });
}

function request(window, remaining = 120000) {
  const permission = {
    at: Date.now() + remaining - 120000,
    deferred: true,
    nonce: 'opaque',
    get detail() {
      assert.fail('Operation content is private');
    },
  };
  const ws = {
    provider: 'codex',
    phase: 'approval',
    routing: { settings: { scope: 'personal' } },
    pty: {
      permission,
      canReview: () => true,
      get pendingPermissionId() {
        return this.permission?.deferred ? this.permission.nonce : null;
      },
      get pendingPermissionUntil() {
        return this.permission.at + 120000;
      },
    },
  };
  return { ws, window };
}

function setup(t, platform = 'win32') {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1800000000000 });
  const cue = createAttentionCue({ platform });
  t.after(cue.dispose);
  const main = host();
  const side = host();
  const update = (requests, enabled = true, windows = [main, side]) =>
    cue.update({ enabled, windows, requests });
  return { main, side, update, cue, tick: (ms) => t.mock.timers.tick(ms) };
}

test('taskbar cue requires Windows and an explicit opt-in for this app instance', (t) => {
  const { main, update, cue } = setup(t);
  const row = request(main);
  const other = createAttentionCue({ platform: 'linux' });
  other.update({ enabled: true, windows: [main], requests: [row] });
  cue.update({ windows: [main], requests: [row] });
  update([row], 'true');
  assert.deepEqual(main.eventNames(), []);
  assert.deepEqual(main.calls, []);
  update([row]);
  update([row], false);
  assert.deepEqual(main.eventNames(), []);
  update([row]);
  assert.deepEqual(main.calls, [[true], [false]]);
});

test('only live deferred personal Codex requests qualify, never output or roster hints', (t) => {
  const { main, update } = setup(t);
  for (const change of [
    { provider: 'claude' },
    { phase: 'busy' },
    { closing: true },
    { disposed: true },
    { routing: { settings: { scope: 'work' } } },
    { routing: undefined },
    { pty: null, pendingPermission: true, output: 'PermissionRequest' },
  ]) {
    const row = request(main);
    Object.assign(row.ws, change);
    update([row]);
  }
  const row = request(main);
  const driver = row.ws.pty;
  driver.permission.deferred = false;
  update([row]);
  driver.permission.deferred = driver.permission.reviewing = true;
  update([row]);
  driver.permission.reviewing = false;
  driver.canReview = () => false;
  update([row, request(main, 0), request(main, 120001), request(main, NaN), request(host())]);
  assert.deepEqual(main.calls, []);
});

test('one Boolean per change, no repeat after returning to either Weave window', (t) => {
  const { main, side, update, tick } = setup(t);
  const row = request(side);
  for (let i = 0; i < 20; i++) update([row]);
  assert.deepEqual(main.calls, []);
  assert.deepEqual(side.calls, [[true]]);
  assert.equal(main.listenerCount('focus'), 1);
  main.change(true);
  main.change(false);
  tick(500);
  update([row]);
  assert.deepEqual(side.calls, [[true], [false]]);
  update([row, request(side, 1000)]);
  tick(1000);
  // The earlier request remains pending but was acknowledged on focus.
  assert.deepEqual(side.calls, [[true], [false], [true], [false]]);
});

test('a pending request follows the user out of the app, never between its windows', (t) => {
  const { main, side, update, tick } = setup(t);
  main.focused = true;
  const row = request(main);
  update([row]);
  main.change(false);
  update([row]);
  tick(50);
  side.change(true);
  tick(500);
  assert.deepEqual(main.calls, []);
  side.change(false);
  tick(500);
  assert.deepEqual(main.calls, [[true]]);
  assert.deepEqual(side.calls, []);
  row.ws.pty.permission = null;
  update([row]);
  assert.deepEqual(main.calls, [[true], [false]]);
});

test('minimizing can precede native focus updates and a repeated blur keeps an active cue', (t) => {
  const { main, update, tick } = setup(t);
  const row = request(main);
  main.focused = true;
  update([row]);
  main.minimized = true;
  main.emit('minimize');
  tick(500);
  assert.deepEqual(main.calls, [[true]]);
  main.change(false);
  update([row]);
  tick(500);
  assert.deepEqual(main.calls, [[true]]);
  main.minimized = false;
  main.change(true);
  assert.deepEqual(main.calls, [[true], [false]]);
});

test('a delayed blur rechecks the permission and account even before the next roster', (t) => {
  const { main, update, tick } = setup(t);
  for (const cancel of [
    (driver) => {
      driver.permission = null;
    },
    (driver) => {
      driver.permission.reviewing = true;
    },
    (driver) => {
      driver.canReview = () => false;
    },
  ]) {
    main.change(true);
    const row = request(main);
    update([row]);
    main.change(false);
    cancel(row.ws.pty);
    tick(500);
  }
  main.change(true);
  update([request(main, 50)]);
  main.change(false);
  tick(500);
  assert.deepEqual(main.calls, []);
});

test('overlapping deadlines and cancellation share one cue per owner without extending time', (t) => {
  const { main, side, update, tick } = setup(t);
  const first = request(main, 1000);
  const second = request(main);
  const third = request(side, 2000);
  update([first, second, third]);
  tick(1000);
  update([first, second, third]);
  assert.deepEqual(main.calls, [[true]]);
  assert.deepEqual(side.calls, [[true]]);
  update([second]);
  assert.deepEqual(side.calls, [[true], [false]]);
  tick(118999);
  assert.deepEqual(main.calls, [[true]]);
  tick(1);
  assert.deepEqual(main.calls, [[true], [false]]);
});

test('docking transfers a live cue and closing a host releases its listeners', (t) => {
  const { main, side, update, tick } = setup(t);
  const row = request(side);
  update([row]);
  row.window = main;
  update([row], true, [main, undefined]);
  assert.deepEqual(side.calls, [[true], [false]]);
  assert.deepEqual(side.eventNames(), []);
  assert.deepEqual(main.calls, [[true]]);
  main.destroyed = true;
  main.emit('closed');
  assert.deepEqual(main.eventNames(), []);
  update([row]);
  tick(120000);
  assert.deepEqual(main.calls, [[true]]);
});

test('native cue failure does not affect another owner or trigger repeated attempts', (t) => {
  const { main, side, update } = setup(t);
  const rows = [request(main), request(side)];
  let attempts = 0;
  main.flashFrame = () => {
    attempts++;
    throw Error('Window unavailable');
  };
  update(rows);
  update(rows);
  assert.equal(attempts, 1);
  assert.deepEqual(side.calls, [[true]]);
  side.isFocused = () => {
    throw Error('Focus unknown');
  };
  update(rows);
  assert.deepEqual(side.calls, [[true], [false]]);
});

test('a host lost during refresh cannot break another request or retain a listener', (t) => {
  const { main, side, update } = setup(t);
  const rows = [request(main), request(side)];
  update(rows);
  main.isDestroyed = () => {
    throw Error('Native handle was released');
  };
  update(rows);
  assert.deepEqual(main.eventNames(), []);
  assert.deepEqual(side.calls, [[true]]);
  update([]);
  assert.deepEqual(side.calls, [[true], [false]]);
});

test('shutdown clears a live cue and cancels delayed work permanently', (t) => {
  const { main, side, update, tick, cue } = setup(t);
  update([request(main)]);
  cue.dispose();
  assert.deepEqual(main.calls, [[true], [false]]);
  assert.deepEqual(main.eventNames(), []);
  assert.deepEqual(side.eventNames(), []);
  update([request(main)]);
  const delayed = createAttentionCue({ platform: 'win32' });
  main.focused = true;
  delayed.update({ enabled: true, windows: [main], requests: [request(main)] });
  main.change(false);
  delayed.dispose();
  tick(120001);
  assert.deepEqual(main.calls, [[true], [false]]);
});
