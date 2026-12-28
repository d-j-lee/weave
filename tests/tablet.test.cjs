'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { layout, minimum } = require('../src/core/tablet.cjs');

test('the workspace takes only its part of the chosen display, in device-independent pixels', () => {
  for (const [width, height] of [[2560, 1512], [2048, 1200], [1707, 1019], [1463, 866], [1280, 752]]) {
    for (const x of [0, -width, 1920]) {
      const area = { x, y: -300, width, height };
      const right = layout(area, 'right');
      const left = layout(area, 'left');
      assert.equal(right.x + right.width, x + width);
      assert.equal(left.x, x);
      assert.equal(left.width, right.width);
      assert.ok(right.width >= minimum.width);
      assert.ok(width - left.width >= 424);
      assert.equal(right.y, -300);
      assert.equal(right.height, height);
      assert.deepEqual(layout(area, 'whole'), area);
    }
  }
});

test('tiny, rotated or inconsistent display data never places a window outside its work area', () => {
  const area = { x: 0, y: 0, width: 900, height: 1500 };
  assert.equal(layout(area, 'right'), null);
  assert.deepEqual(layout(area, 'whole'), area);
  assert.equal(layout({ ...area, width: 600 }, 'whole'), null);
  assert.equal(layout({ ...area, height: 440 }, 'whole'), null);
  for (const mode of ['none', '../x', 1, null, undefined, 'toString']) assert.equal(layout(area, mode), null);
  for (const x of [NaN, 1.5, undefined, '0', 2 ** 54]) assert.equal(layout({ ...area, x }, 'whole'), null);
  assert.equal(layout(null, 'left'), null);
});

function rig() {
  const local = { id: 1, label: 'Desktop', scaleFactor: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const pad = { id: 2, label: 'Tablet', scaleFactor: 1.5, workArea: { x: -1600, y: -50, width: 1600, height: 900 } };
  const areas = [local, pad];
  const screen = {
    getAllDisplays: () => areas,
    getDisplayMatching: (r) => r.x < 0 && areas.includes(pad) ? pad : local,
  };
  let rect = { x: 40, y: 20, width: 1200, height: 800 }, max = true, full = false, size;
  const win = {
    getBounds: () => rect,
    getNormalBounds: () => ({ ...rect }),
    isFullScreen: () => full,
    isMaximized: () => max,
    maximize: () => { max = true; },
    unmaximize: () => { max = false; },
    setBounds: (v) => { rect = v; },
    setMinimumSize: (w, h) => { size = [w, h]; },
  };
  return { win, screen, areas, pad, setFull: (v) => { full = v; }, size: () => size };
}
const { apply, position, active } = require('../src/core/tablet.cjs');

test('the picker reports scaling, rejects a stale screen and never silently moves to the primary', () => {
  const { win, screen, areas, pad } = rig();
  const before = position(win);
  const [desktop, other] = apply(win, screen, { op: 'list' });
  assert.equal(desktop.current, true);
  assert.equal(other.current, false);
  assert.equal(other.scale, 150);
  assert.equal(other.split, true);
  const stale = () => apply(win, screen, { op: 'whole', target: other.target });
  pad.scaleFactor = 2;
  assert.throws(stale);
  pad.scaleFactor = 1.5;
  pad.workArea.height--;
  assert.throws(stale);
  areas.pop();
  assert.throws(stale);
  assert.equal(active(win), false);
  assert.deepEqual(position(win), before);
});

test('tablet mode restores the first bounds and maximization per window across moves and unplug', () => {
  const { win, screen, areas, size, pad } = rig();
  const second = rig().win;
  const before = position(win);
  const target = apply(win, screen, { op: 'list' })[1].target;
  assert.equal(apply(win, screen, { op: 'here' }), true);
  assert.ok(win.isMaximized());
  for (const op of ['left', 'right', 'whole']) {
    assert.equal(apply(win, screen, { op, target }), true);
    assert.equal(win.isMaximized(), false);
    assert.deepEqual(win.getBounds(), layout(pad.workArea, op));
    assert.deepEqual(size(), [780, 600]);
    assert.equal(active(second), false);
    assert.deepEqual(position(win), before);
  }
  areas.pop();
  assert.equal(apply(win, screen, { op: 'off' }), false);
  assert.deepEqual(size(), [1030, 700]);
  assert.deepEqual(position(win), before);
  assert.equal(active(win), false);
});

test('invalid operations, fullscreen, ambiguous display ids and extra fields fail closed', () => {
  const { win, screen, setFull } = rig();
  const before = position(win);
  for (const arg of [null, {}, { op: 'bad' }, { op: 'here', x: 1 }, { op: 'off', target: 1 },
    { op: 'whole', target: 2 }, { op: 'right' }, { op: 'list', width: 5 }])
    assert.throws(() => apply(win, screen, arg));
  setFull(true);
  assert.throws(() => apply(win, screen, { op: 'here' }));
  assert.deepEqual(position(win), before);
});
