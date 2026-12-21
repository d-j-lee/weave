'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assistantHost } = require('../src/core/assistant-host.cjs');
const { createAssistantServer } = require('../src/core/assistant-server.cjs');
const { project } = require('../src/core/assistant-facts.js');

function workspace(provider = 'claude') {
  const state = {
    cwd: 'private-path',
    name: 'private-name',
    session: 'private-session',
    goal: 'private-goal',
    provider,
    active: true,
    seen: true,
    phase: 'ready',
    account: { state: 'connected' },
    routing: { epoch: 1, scope: 'personal', kind: 'personal', privateClaude: true },
    events: [{ kind: 'Stop', seq: 1, provider, text: 'private-answer' }],
    seq: 1,
    read: 0,
    tasks: [],
    criteria: [],
    checks: [],
  };
  return {
    state,
    snapshot: () => state,
    cwd: state.cwd,
    routing: {},
    batch: {},
    meters: { codex: { owner: 'private-owner' } },
  };
}

function fixture(t, provider) {
  let port;
  const ws = workspace(provider);
  const marks = [];
  const host = assistantHost({
    port: 0,
    notify: (w, pending) => marks.push(pending),
    server(opts) {
      const server = createAssistantServer(opts);
      t.after(server.close);
      return {
        ...server,
        start: async () => {
          port = await server.start();
        },
      };
    },
  });
  const call = (arg, who = ws, ask = () => true, front = () => true) =>
    host.handle(who, arg, ask, front);
  async function post(op, body, token) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch('http://127.0.0.1:' + port + '/api/' + op, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.doesNotMatch(JSON.stringify(data), /private-/);
    return { status: res.status, ...data };
  }
  return { host, call, ws, marks, post };
}

test('local review needs a foreground personal workspace and no server until native consent', async (t) => {
  const { ws, call } = fixture(t);
  await assert.rejects(call({ op: 'pair' }, ws, assert.fail, () => false));
  for (const scope of ['unset', 'work']) {
    ws.state.routing.scope = scope;
    await assert.rejects(call({ op: 'view' }), { status: 403 });
  }
  ws.state.routing.scope = 'personal';
  ws.state.routing.kind = 'company';
  await assert.rejects(call({ op: 'pair' }, ws, assert.fail), { status: 403 });
  ws.state.routing.kind = 'personal';
  assert.equal(await call({ op: 'pair' }, ws, () => false), null);
  assert.equal((await call({ op: 'view' })).enabled, false);
  await assert.rejects(
    call({ op: 'pair' }, ws, () => {
      ws.state.routing.epoch++;
      return true;
    })
  );
  assert.equal((await call({ op: 'view' })).enabled, false);
});

test('one real listener, one project, Android → ChatGPT → PC with no private payload', async (t) => {
  const { ws, call, post, marks, host } = fixture(t);
  const { pairing } = await call({ op: 'pair' });
  await assert.rejects(call({ op: 'pair' }, workspace(), assert.fail), /다른 프로젝트/);
  const { view, token, status } = await post('pair', { code: pairing.code, client: 'android' });
  assert.equal(status, 200);
  const { prompt } = await post('export', { revision: view.revision }, token);
  const answer = prompt.match(/WEAVE-[A-F0-9]{16}-2/)[0];
  const draft = await post('import', { answer, revision: view.revision }, token);
  assert.equal(draft.draft.id, 'evidence');
  assert.equal(draft.draft.confirmed, false);
  const { view: pc } = await call({ op: 'view' });
  assert.equal(pc.revision, draft.revision);
  assert.equal((await post('import', { answer, revision: pc.revision }, token)).status, 409);
  const review = await post('say', { revision: pc.revision, text: '확정' }, token);
  assert.equal(review.draft.confirmed, true);
  assert.deepEqual(marks, [true]);
  ws.state.goal = 'private-change';
  host.sync(ws, ws.state);
  assert.deepEqual(marks, [true, false]);
  ws.state.goal = 'private-goal';
  assert.equal((await post('say', { revision: review.revision, text: '확정' }, token)).status, 409);
  assert.equal((await call({ op: 'view' })).view.draft, null);
  await call({ op: 'disconnect' });
  assert.equal((await call({ op: 'view' })).enabled, false);
});

test('loss of identity or authentication withdraws the live channel, including a shared meter', async (t) => {
  const { ws, call, host, post } = fixture(t, 'codex');
  const { pairing } = await call({ op: 'pair' });
  const { token } = await post('pair', { code: pairing.code, client: 'assist' });
  ws.meters.codex.unverified = true;
  assert.equal((await post('view', {}, token)).status, 403);
  await assert.rejects(call({ op: 'view' }), { status: 403 });
  ws.meters.codex.unverified = false;
  for (const change of [
    () => {
      ws.meters.codex.owner = 'different';
    },
    () => {
      ws.state.routing.epoch++;
    },
    () => {
      ws.state.provider = 'claude';
    },
  ]) {
    await call({ op: 'pair' });
    change();
    host.sync(ws, ws.state);
    assert.equal((await call({ op: 'view' })).enabled, false);
  }
  ws.state.resumeBlocked = 'private-reason';
  await assert.rejects(call({ op: 'view' }), { status: 403 });
});

test('a different permission with the same summary changes the agenda and timeout never claims readiness', async (t) => {
  const { ws, call } = fixture(t, 'codex');
  Object.assign(ws.state, {
    phase: 'approval',
    pendingPermissionId: 'private-id',
    pendingPermissionUntil: Date.now() + 30000,
  });
  const { view } = await call({ op: 'view' });
  assert.equal(view.choices[0].id, 'term');
  assert.doesNotMatch(JSON.stringify(view), /private-/);
  ws.state.pendingPermissionId = 'private-next';
  await assert.rejects(call({ op: 'say', text: '1번', revision: view.revision }), { status: 409 });
  const expired = project(ws.state, null, ws.state.pendingPermissionUntil);
  assert.equal(expired.deadline, null);
  assert.match(expired.phase, /기한 지남/);
  assert.doesNotMatch(expired.advice, /계속하세요/);
});

test('verification describes the last observed comparison and never includes names or other-provider events', () => {
  const { state } = workspace();
  state.checks = [
    {
      id: 'private-check',
      names: ['private-code'],
      status: 'passed',
      result: { passed: 1, failed: 0, total: 1, skipped: 0, code: 0, node: '24.1.0' },
    },
  ];
  state.testMatch = 'target';
  state.events.push({ kind: 'StopFailure', provider: 'codex', seq: ++state.seq });
  const { evidence, phase } = project(state);
  assert.match(evidence.join(' '), /마지막 대조 당시/);
  assert.doesNotMatch(phase + evidence.join(' '), /private-|Codex/);
});

test('nested reads preserve a handoff, but a proposal changing and reverting between device polls revokes it', async (t) => {
  const { ws, call, host } = fixture(t);
  ws.batch.run = { id: 'r', status: 'ready', patchOK: true, verdict: 'clear' };
  const {
    view: { revision },
  } = await call({ op: 'view' });
  const { prompt } = await call({ op: 'export', revision });
  ws.state.events.push({ kind: 'PostToolUse', tool: 'Read', nested: true, seq: ++ws.state.seq });
  host.sync(ws, ws.state);
  assert.equal((await call({ op: 'view' })).view.revision, revision);
  ws.batch.run.stale = true;
  host.sync(ws);
  ws.batch.run.stale = false;
  host.sync(ws);
  const answer = prompt.match(/WEAVE-[A-F0-9]{16}-1/)[0];
  await assert.rejects(call({ op: 'import', revision, answer }), { status: 409 });
});

test('a deferred refusal or a non-boolean answer opens no listener; a deferred approval issues a code', async (t) => {
  const { ws, call } = fixture(t);
  assert.equal(await call({ op: 'pair' }, ws, async () => false), null);
  assert.equal(await call({ op: 'pair' }, ws, () => 'yes'), null);
  assert.equal((await call({ op: 'view' })).enabled, false);
  const { pairing } = await call({ op: 'pair' }, ws, async () => true);
  assert.match(pairing.code, /\S/);
});
