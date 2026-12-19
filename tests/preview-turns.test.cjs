'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../src/ui/preview-turns.js');
const { reasonFor } = require('../src/core/criteria.js');
const { digest, signal } = require('../src/core/lens.js');
const { build } = require('../src/core/story.js');

const setup = (decide = () => false) => {
  const state = {
    session: 'demo',
    provider: 'claude',
    phase: 'ready',
    active: true,
    routing: { epoch: 1 },
    goal: '안내서 링크 확인',
  };
  const events = [],
    hooks = [],
    output = [];
  const turns = create({
    state,
    write: (chunk) => output.push(chunk),
    emit() {},
    push(kind, message, tool) {
      events.push({ kind, tool, message, seq: events.length + 1 });
    },
    onEvent(e) {
      assert.equal(hooks.length + 1, events.length);
      assert.equal(events.at(-1).kind, e.kind);
      assert.equal(e.tool, events.at(-1).tool);
      assert.equal(
        state.phase,
        e.kind === 'PermissionRequest'
          ? 'approval'
          : ['Stop', 'Interrupt'].includes(e.kind)
            ? 'ready'
            : 'busy'
      );
      hooks.push(e);
      return e.kind === 'Stop' && decide(e);
    },
  });
  function drain() {
    let guard = 10;
    while (turns.step()) assert.ok(guard-- > 0);
    assert.ok(!turns.running);
  }
  return { turns, state, hooks, events, drain, screen: () => output.join('') };
};

test('manual prompt starts immediately, stepping reschedules the next event, no automatic continuation by default', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { turns, state, hooks, screen, events } = setup();
  assert.equal(turns.start({ prompt: '링크를 확인해 줘' }), true);
  assert.match(screen(), /❯ 링크를 확인해 줘/);
  assert.equal(state.phase, 'busy');
  assert.deepEqual(
    hooks.map((e) => e.kind),
    ['UserPromptSubmit']
  );
  assert.equal(turns.start({ prompt: '두 번째' }), false);
  t.mock.timers.tick(1000);
  turns.step();
  t.mock.timers.tick(1199);
  assert.equal(hooks.length, 2);
  t.mock.timers.tick(1);
  assert.equal(hooks.length, 3);
  t.mock.timers.tick(1200);
  assert.deepEqual(
    hooks.map((e) => e.kind),
    ['UserPromptSubmit', 'PostToolUse', 'PostToolUse', 'Stop']
  );
  assert.equal(turns.running, false);
  assert.equal(state.phase, 'ready');
  assert.match(hooks.at(-1).summary, /내부 링크 4개/);
  assert.match(hooks[1].summary, /링크 5개/);
  assert.equal(hooks.at(-1).chain, false);
  assert.equal(hooks.at(-1).progress, true);
  assert.doesNotMatch(JSON.stringify(events), /링크|두 번째/);
  t.mock.timers.tick(20000);
  assert.equal(hooks.length, 4);
});

test('two authorized follow-ups keep one user request, five tool events and no proof mutation', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { turns, state, hooks, screen, events, drain } = setup(() => true);
  const secret = '저장된개인방향';
  state.goal += ' ' + secret;
  assert.ok(turns.start({ automatic: true, prompt: secret, resume: true }));
  assert.match(screen(), /작업 재개/);
  drain();
  t.mock.timers.tick(12000);
  const stops = hooks.filter((e) => e.kind === 'Stop');
  assert.deepEqual(
    stops.map((e) => e.done),
    [false, false, true]
  );
  assert.deepEqual(
    stops.map((e) => e.chain),
    [false, true, true]
  );
  assert.ok(stops.at(-1).halt && stops.every((e) => e.progress));
  assert.equal(hooks.filter((e) => e.kind === 'UserPromptSubmit').length, 1);
  assert.equal(signal(events).steps, 5);
  assert.ok(events.every((e) => e.message === '' && !reasonFor(e)));
  assert.doesNotMatch(JSON.stringify([events, hooks, screen()]), /저장된개인방향/);
  assert.match(screen(), /외부 링크 1개 미검증/);
  const groups = digest(screen().split('\r\n'));
  assert.equal(build(groups).turns.length, 1);
  assert.ok(groups.some((g) => g.kind === 'read'));
  assert.equal(state.phase, 'ready');
});

test('approval never follows up or starts a new request. A stalled turn has no tool evidence', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { turns, state, hooks, drain } = setup(() => true);
  turns.start({ mode: 'stalled' });
  t.mock.timers.tick(3600);
  assert.equal(hooks.at(-1).kind, 'Stop');
  assert.equal(hooks.at(-1).progress, false);
  assert.equal(hooks.at(-1).done, false);
  turns.start({ mode: 'approval' });
  drain();
  assert.equal(state.phase, 'approval');
  assert.equal(turns.cancel(), false);
  assert.equal(turns.start({ automatic: true }), false);
  t.mock.timers.tick(24000);
  assert.equal(hooks.length, 4);
  assert.equal(hooks.at(-1).kind, 'PermissionRequest');
  assert.equal(hooks.at(-1).tool, 'Read');
  assert.equal(state.phase, 'approval');
  state.phase = 'ready';
  assert.ok(turns.start({ automatic: true }));
  state.phase = 'approval';
  t.mock.timers.tick(3600);
  assert.equal(turns.running, false);
  assert.equal(hooks.at(-1).kind, 'UserPromptSubmit');
  assert.equal(state.phase, 'approval');
});

test('a failed tool can lead to a single read-only diagnostic when the controller permits it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const permit of [true, false]) {
    const { turns, state, hooks, screen, events, drain } = setup(() => permit);
    turns.start({ mode: 'failure' });
    drain();
    assert.equal(hooks[1].kind, 'PostToolUseFailure');
    assert.ok(hooks[2].failed && hooks[2].progress);
    assert.equal(signal(events).failures, 1);
    assert.ok(digest(screen().split('\r\n')).some((g) => g.hits > 0));
    assert.equal(hooks.length, permit ? 5 : 3);
    assert.equal(hooks.at(-1).done, permit);
    assert.equal(hooks.at(-1).failed, !permit);
    assert.equal(state.phase, 'ready');
    assert.ok(events.every((e) => !reasonFor(e)));
  }
});

test('cancel, logout, provider changes and replacement sessions leave no pending output', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const change of ['cancel', 'active', 'provider', 'session', 'routing']) {
    const { turns, state, hooks, screen } = setup(() => true);
    turns.start({ automatic: true });
    turns.step();
    if (change === 'cancel') {
      assert.ok(turns.cancel());
      assert.equal(hooks.at(-1).kind, 'Interrupt');
      assert.equal(state.phase, 'ready');
    } else
      state[change] = { active: false, provider: 'codex', session: 'other', routing: { epoch: 2 } }[
        change
      ];
    const before = [screen(), hooks.length, state.phase];
    t.mock.timers.tick(30000);
    assert.equal(turns.running, false);
    assert.equal(turns.step(), false);
    assert.equal(turns.cancel(), false);
    assert.deepEqual([screen(), hooks.length, state.phase], before);
    if (change === 'provider' || change === 'active') assert.equal(turns.start(), false);
  }
});

test('manual prompt cannot inject terminal controls or markup. Credentials are omitted', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { turns, state, hooks, screen, events, drain } = setup();
  state.goal = '측정 항목 확인';
  for (const prompt of ['<img src="x">', '\x1b[2J악성표시', 'password: do-not-display']) {
    turns.start({ prompt });
    drain();
  }
  assert.doesNotMatch(
    JSON.stringify([events, hooks, screen()]),
    /img|악성표시|do-not-display|docs\/guide/
  );
  assert.match(screen(), /내용 생략/);
  assert.match(screen(), /example\/plan/);
});
