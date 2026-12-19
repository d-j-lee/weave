'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { Meter } = require('../src/core/meter.cjs');
const R = require('../src/core/runway.js');
const A = require('../src/core/adapt.js');
const { create } = require('../src/ui/preview-meter.js');

const start = 1767859200000;
const left = (meter, provider) => meter.view(provider).rows.map((x) => x.left);
const sample = {
  five_hour: { used_percentage: 32, resets_at: start / 1000 + 75 * 60 },
  seven_day: { used_percentage: 50, resets_at: start / 1000 + 26 * 3600 },
};
function learnedUsage() {
  let learning = A.empty();
  for (let i = 0; i < 8; i++)
    learning = A.record(learning, 'cost', 's' + i, 14, 1, start - (8 - i) * 1200000);
  return learning;
}

test('preview and native scheduler agree on both pending windows through full, short and stop decisions', () => {
  const native = new Meter();
  native.sample(sample, start);
  const state = { provider: 'claude', learning: A.empty() };
  const preview = create(state, () => start);
  for (const kind of ['coach', ...Array(6).fill('normal'), 'short']) {
    assert.deepEqual(preview.view(), native.view(15, start, A.profile(state.learning, start).normal));
    assert.ok(preview.can(kind));
    preview.take(kind);
    native.take(kind, 15, start);
  }
  assert.equal(preview.view().level, 'wait');
  assert.deepEqual(left(preview), [16, 36.75]);
  for (const kind of Object.keys(R.costs)) {
    assert.equal(preview.can(kind), false);
    assert.throws(() => preview.take(kind));
  }
  assert.deepEqual(preview.view(), native.view(15, start));
});

test('missing, exhausted and restored readings never refund pending charges or alter the other provider', () => {
  const state = { provider: 'claude' };
  const meter = create(state, () => start);
  const peer = create(state, () => start);
  meter.take('coach');
  meter.take('normal');
  assert.deepEqual(left(meter), [59, 47.75]);
  const claude = meter.view();
  const codex = meter.view('codex');
  assert.deepEqual(left(peer), [68, 50]);
  assert.deepEqual(left(meter, 'codex'), [81, 62]);
  for (const [mode, level] of [
    ['cold', 'unknown'],
    ['limited', 'limited'],
  ]) {
    meter.setScenario(mode);
    assert.equal(meter.view().level, level);
    assert.equal(meter.can('coach'), false);
    assert.throws(() => meter.take('coach'));
    assert.deepEqual(meter.view('codex'), codex);
    assert.deepEqual(left(peer), [68, 50]);
    if (mode === 'cold') {
      assert.deepEqual(
        meter.view().rows.map((x) => x.status),
        ['unknown', 'unknown']
      );
      assert.ok(meter.sample());
    } else {
      assert.equal(left(meter)[0], 0);
      meter.setScenario('normal');
    }
    assert.deepEqual(meter.view(), claude);
  }
  for (const mode of ['failure', 'stalled', 'approval', 'normal']) {
    meter.setScenario(mode);
    assert.deepEqual(meter.view(), claude);
  }
  state.provider = 'codex';
  meter.take('normal');
  assert.deepEqual(left(meter), [73, 60]);
  assert.deepEqual(meter.view('claude'), claude);
  assert.deepEqual(left(peer), [81, 62]);
});

test('preview respects learned floors and stale measurements, including a refresh before the reset', () => {
  let now = start;
  const state = { provider: 'claude', learning: A.empty() };
  const meter = create(state, () => now);
  state.learning = learnedUsage();
  assert.deepEqual(meter.view().actions[0].estimate, [14, 2]);
  assert.deepEqual(meter.view('codex').actions[0].estimate, [8, 2]);
  meter.take('normal');
  assert.deepEqual(left(meter), [54, 48]);
  now += 600000;
  assert.equal(meter.view().level, 'unknown');
  assert.throws(() => meter.take('normal'));
  assert.ok(meter.sample());
  assert.deepEqual(left(meter), [54, 48]);
  assert.equal(meter.view().level, 'normal');
  assert.equal(meter.view('codex').level, 'unknown');
  meter.reset();
  assert.deepEqual(left(meter), [68, 50]);
  assert.equal(meter.view('codex').level, 'normal');
});

test('browser assets load without a desktop bridge and handle numeric timer IDs', () => {
  let cleared;
  const ctx = vm.createContext({
    setTimeout: () => 12,
    clearTimeout: (id) => {
      cleared = id;
    },
  });
  for (const name of ['core/runway.js', 'core/meter.cjs', 'core/adapt.js', 'ui/preview-meter.js'])
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src', name), 'utf8'), ctx);
  const quota = ctx.WeavePreviewMeter.create(
    { provider: 'claude', learning: ctx.WeaveAdapt.empty() },
    () => start
  );
  quota.take('coach');
  assert.equal(quota.view().rows[0].left, 67);
  const meters = { claude: new ctx.WeaveMeter.Meter(), codex: new ctx.WeaveMeter.Meter('codex') };
  meters.claude.sample(sample, start);
  meters.codex.sample(
    {
      five_hour: { ...sample.five_hour, minutes: 300 },
      seven_day: { ...sample.seven_day, minutes: 10080 },
    },
    start
  );
  const hold = ctx.WeaveMeter.holdDelegation(meters, { claude: 1, codex: 1 }, 15, start);
  assert.equal(meters.codex.view(15, start).rows[0].held, 4);
  hold.release();
  assert.equal(cleared, 12);
  assert.equal(meters.codex.view(15, start).rows[0].held, undefined);
});

test('profile changes isolate pending estimates, while scope changes and switching back retain them', () => {
  const state = { provider: 'claude', routing: { scope: 'personal', kind: 'personal', custom: false } };
  const meter = create(state, () => start);
  meter.take('coach');
  meter.take('short', 'codex');
  state.routing.scope = 'work';
  assert.deepEqual(left(meter), [67, 49.75]);
  state.routing = { scope: 'work', kind: 'company', custom: true, domain: 'corp.example' };
  assert.deepEqual(left(meter), [68, 50]);
  meter.take('normal');
  assert.deepEqual(left(meter), [60, 48]);
  state.routing = { scope: 'personal', kind: 'personal', custom: false };
  assert.deepEqual(left(meter), [67, 49.75]);
  assert.deepEqual(left(meter, 'codex'), [78, 61]);
  assert.throws(() => meter.take('normal', 'unknown'));
});

test('shared quota uses the requesting project’s forecast and protects peers from overspending', () => {
  let changes = 0;
  const pool = { meters: new Map(), changed: () => changes++ };
  const state = { provider: 'claude', learning: learnedUsage() };
  const hidden = create(state, () => start, pool);
  const foreground = create({ provider: 'claude' }, () => start, pool);
  assert.deepEqual(hidden.view().actions[0].estimate, [14, 2]);
  assert.deepEqual(foreground.view().actions[0].estimate, [8, 2]);
  assert.equal(changes, 0);
  hidden.take('normal');
  assert.deepEqual(left(foreground), [54, 48]);
  for (let i = 0; i < 4; i++) foreground.take('normal');
  assert.deepEqual(left(hidden), [22, 40]);
  assert.equal(hidden.can('normal'), false);
  assert.throws(() => foreground.take('normal'));
  assert.equal(changes, 5);
  assert.ok(hidden.can('short'));
  hidden.take('short');
  assert.deepEqual(left(foreground), [19, 39]);
  assert.equal(changes, 6);
});

test('scenario masks and resets stay local while successful refreshes reach hidden projects', () => {
  let now = start;
  const updates = [];
  const pool = { meters: new Map(), changed: () => updates.push(left(peer)) };
  const project = create({ provider: 'claude' }, () => now, pool);
  const peer = create({ provider: 'claude' }, () => now, pool);
  project.take('coach');
  project.setScenario('limited');
  assert.throws(() => project.take('coach'));
  assert.equal(peer.view().level, 'normal');
  peer.take('normal');
  project.reset();
  assert.deepEqual(left(project), [59, 47.75]);
  peer.setScenario('cold');
  assert.equal(peer.view().level, 'unknown');
  assert.equal(project.view().level, 'normal');
  now += 600000;
  assert.equal(project.view().level, 'unknown');
  const newcomer = create({ provider: 'claude' }, () => now, pool);
  assert.equal(newcomer.view().level, 'unknown');
  assert.ok(newcomer.sample());
  assert.equal(project.view().level, 'normal');
  assert.equal(peer.view().level, 'unknown');
  assert.ok(peer.sample());
  assert.deepEqual(left(peer), [59, 47.75]);
  now -= 1;
  assert.equal(project.sample(), false);
  assert.deepEqual(updates, [
    [67, 49.75],
    [59, 47.75],
    [undefined, undefined],
    [59, 47.75],
  ]);
});

test('projects share only matching Claude accounts and the single personal Codex subscription', () => {
  const pool = { meters: new Map(), changed() {} };
  const project = (scope, domain) =>
    create(
      {
        provider: 'claude',
        routing: { scope, domain, kind: domain ? 'company' : 'personal', custom: !!domain },
      },
      () => start,
      pool
    );
  const gmail = project('personal');
  const company = project('work', 'corp.example');
  gmail.take('normal');
  company.take('coach');
  assert.deepEqual(left(project('work')), [60, 48]);
  assert.deepEqual(left(project('work', 'corp.example')), [67, 49.75]);
  assert.deepEqual(left(project('work', 'other.example')), [68, 50]);
  assert.deepEqual(left(company, 'codex'), [81, 62]);
  gmail.take('short', 'codex');
  company.reset();
  assert.deepEqual(left(company, 'codex'), [78, 61]);
  assert.deepEqual(left(company), [67, 49.75]);
  assert.deepEqual(left(gmail), [60, 48]);
});
