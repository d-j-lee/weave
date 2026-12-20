'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { observation, deadline } = require('../src/core/turn-window.cjs');

test('turn timeline keeps the first observation distinct from the response window', () => {
  const submit = { kind: 'UserPromptSubmit', observedAt: 20, at: 40 };
  assert.equal(observation(submit, 41, 50, 10), 20);
  assert.equal(observation({ ...submit, at: 19 }, 41, 50, 10), null);
  assert.equal(observation(submit, 39, 50, 10), null);
  assert.equal(observation(submit, 51, 50, 10), null);
  assert.equal(observation({ kind: 'PermissionRequest' }, 41, 50, 10), 41);
});

test('a reply is bounded by every participating owner', () => {
  const session = { until: 50 };
  assert.equal(deadline(session, 60), 50);
  assert.equal(deadline({ ...session, initialDeadline: 30 }, 60), 30);
  const project = { ...session, owner: { monitor: { until: 40 } } };
  assert.equal(deadline(project, 60), 40);
  assert.equal(deadline(project, 35), 35);
});
