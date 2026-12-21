'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { assistantHost } = require('../src/core/assistant-host.cjs');
const { createAssistantServer } = require('../src/core/assistant-server.cjs');
const voice = require('../src/core/assistant-voice.js');

const yes = () => true;
const turn = 'a'.repeat(32);
const other = 'b'.repeat(32);
const pin = { epoch: 1, scope: 'personal', kind: 'personal', privateClaude: true };

async function fixture(t, { prepare, ws } = {}) {
  let port,
    count = 0;
  ws ??= {
    cwd: 'private-path',
    routing: {},
    batch: {},
    state: {
      provider: 'claude',
      active: true,
      phase: 'ready',
      routing: { ...pin },
      seen: true,
      goal: 'private-goal',
      seq: 1,
      events: [],
      criteria: [],
      checks: [],
      tasks: [],
    },
    snapshot() {
      return this.state;
    },
  };
  const host = assistantHost({
    port: 0,
    server(opts) {
      const service = createAssistantServer(opts);
      return {
        ...service,
        start: async () => {
          port = await service.start();
        },
      };
    },
    prepare:
      prepare === null
        ? undefined
        : (prepare ??
          (async (_, action) => ({
            detail: 'private-files',
            valid: yes,
            async run(check) {
              assert(check());
              count++;
              return { ok: true, summary: action + ' 결과입니다.' };
            },
          }))),
  });
  t.after(() => host.release(ws));
  const pc = (op, body = {}, ask = yes) => host.handle(ws, { op, ...body }, ask, yes);
  const post = async (op, body = {}, token = '', status = 200) => {
    const res = await fetch('http://127.0.0.1:' + port + '/api/' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (status === null) return res.status;
    assert.equal(res.status, status, data.error);
    return data;
  };
  async function pair(client = 'assist') {
    const {
      pairing: { code },
    } = await pc('pair');
    const { view, token } = await post('pair', { client, code });
    const get = () => post('view', {}, token);
    const say = async (text, base, who = turn, status) =>
      post(
        'say',
        {
          text,
          revision: (base || (await get())).revision,
          ...(client === 'assist' && who ? { turn: who } : {}),
        },
        token,
        status
      );
    const grant = (body = {}, ask) =>
      pc('delegate', { device: view.device, actions: ['verify'], limit: 1, minutes: 15, ...body }, ask);
    return { token, id: view.device, get, say, grant };
  }
  const device = await pair();
  return { device, pair, post, pc, ws, host, count: () => count };
}

test('pairing, review, or a declined or malformed native grant never arm execution', async (t) => {
  const { device, pc, count, post } = await fixture(t);
  assert.match((await device.say('실행 확정')).spoken, /위임이 없/);
  for (const arg of [
    { actions: ['verify', 'verify'] },
    { actions: ['constructor'] },
    { actions: [, 'start'] },
    { actions: ['shell'] },
    { minutes: 90 },
    { limit: 10 },
    { device: 'invalid' },
    { extra: 'option' },
  ])
    await assert.rejects(device.grant(arg));
  assert.equal(await device.grant({}, () => false), null);
  assert.equal((await device.get()).voice, null);
  await post('delegate', {}, device.token, 404);
  await device.grant({}, (_, detail) => {
    assert(detail.includes(device.id) && detail.includes('private-files'));
    return true;
  });
  await assert.rejects(device.grant());
  const v = await device.get();
  await post(
    'say',
    { text: '실행 확정', revision: v.revision, turn, command: 'anything' },
    device.token,
    400
  );
  assert(!JSON.stringify(v).includes('private-'));
  assert.equal((await pc('view')).delegate.device, device.id);
  assert.equal(count(), 0);
});

test('a private menu supports correction, one exact commitment, and a repeatable spoken receipt', async (t) => {
  const { device, count, pair } = await fixture(t);
  const second = await pair();
  await device.grant({ actions: ['brief', 'verify', 'start'] });
  assert.equal((await second.get()).voice, null);
  assert.match((await device.say('위브야, 브리핑')).spoken, /위임/);
  const delta = await device.say('변경사항');
  assert.doesNotMatch(delta.spoken, /첫 브리핑/);
  assert.match((await device.say('근거')).spoken, /위임 목록.*검토 선택지/);
  await device.say('위임 목록');
  assert.equal((await device.say('첫 번째')).voice.pending.id, 'brief');
  const changed = await device.say('아니 두 번째');
  assert.equal(changed.voice.pending.id, 'verify');
  assert.match(changed.spoken, /테스트 재실행.*1회.*실행 확정/);
  assert.equal((await device.say('확정')).voice.pending.id, 'verify');
  await second.say('실행 확정', changed, turn, 409);
  await second.say('실행 확정');
  assert.equal(count(), 0);
  const confirm = () => device.say('실행 확정', changed, turn, null);
  assert.deepEqual((await Promise.all([confirm(), confirm()])).sort(), [200, 409]);
  assert.equal(count(), 1);
  const view = await device.say('결과 알려줘');
  assert.equal(view.voice.job.status, 'succeeded');
  assert.equal(view.spoken, 'verify 결과입니다.');
  assert.deepEqual(
    view.voice.actions.map((e) => e.left),
    [1, 0, 1]
  );
  assert.equal((await device.say('테스트 재실행')).voice.pending, null);
  assert.equal((await second.get()).voice, null);
  assert.equal(count(), 1);
});

test('Assist requires one conversation and a new read-back after an intervening change or cancellation', async (t) => {
  const { device, count, ws, host } = await fixture(t);
  await device.grant();
  assert.equal((await device.say('테스트 재실행', null, null)).voice.pending, null);
  await device.say('테스트 다시 돌려줘');
  await device.say('실행 확정', null, other);
  for (const text of [
    '실행 확정?',
    '실행 확정 취소',
    '실행 확정하지 마',
    '그만',
    '실행 취소',
    '잠깐',
    '결과 알려줘',
    'AI 브리핑?',
  ]) {
    await device.say('테스트 재실행');
    await device.say(text);
    await device.say('실행 확정');
    assert.equal(count(), 0, text);
  }
  const old = await device.say('테스트 재실행');
  ws.state.goal = 'changed';
  host.sync(ws);
  await device.say('실행 확정', old, turn, 409);
  await device.say('실행 확정');
  assert.equal(count(), 0);
});

test('disconnection and explicit revocation invalidate an unfinished desktop grant', async (t) => {
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const { device, pc } = await fixture(t, {
    prepare: async () => {
      started.resolve();
      await resume.promise;
      return { valid: yes, detail: '' };
    },
  });
  const approval = device.grant();
  await started.promise;
  await pc('revoke');
  resume.resolve();
  await assert.rejects(approval);
  assert.equal((await device.get()).voice, null);
});

for (const stop of ['revoke', 'logout', 'change account']) {
  test(stop + ' cancels execution before the last handoff', async (t) => {
    const started = Promise.withResolvers(),
      resume = Promise.withResolvers(),
      done = Promise.withResolvers();
    const { device, pair, pc, post, ws } = await fixture(t, {
      prepare: async () => ({
        valid: yes,
        detail: '',
        run: async (allowed, lifetime) => {
          started.resolve(lifetime);
          await resume.promise;
          done.resolve(allowed());
          return { ok: false, held: true, summary: '보류' };
        },
      }),
    });
    const { delegate } = await device.grant();
    await device.say('테스트 재실행');
    await device.say('실행 확정');
    const { signal, until } = await started.promise;
    assert.equal(until, delegate.voice.until);
    if (stop === 'logout') await post('logout', {}, (await pair()).token);
    assert.equal(signal.aborted, false);
    if (stop === 'revoke') await pc('revoke');
    else if (stop === 'logout') await post('logout', {}, device.token);
    else ws.state.routing.epoch++;
    if (stop !== 'change account') assert.equal(signal.aborted, true);
    resume.resolve();
    assert.equal(await done.promise, false);
    assert.equal(signal.aborted, true);
    assert.equal((await pc('view')).delegate, null);
  });
}

function speaker(dialog) {
  const base = { revision: 'initial' };
  const get = () => dialog.dispatch('view', {}, base);
  return (text, v = get()) =>
    dialog.dispatch('say', { text, revision: v.revision }, base, null, 'android');
}

test('a quiet voice grant expires once and directs an unfinished job back to the PC', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const started = Promise.withResolvers();
  const result = Promise.withResolvers();
  const scope = {
    valid: yes,
    run(_, { signal }) {
      started.resolve(signal);
      return result.promise;
    },
  };
  const dialog = voice.create({
    plans: [{ action: 'verify', scope, limit: 3 }],
    until: Date.now() + 60000,
    authorized: yes,
  });
  const say = speaker(dialog);
  say('테스트 재실행');
  say('실행 확정');
  const signal = await started.promise;
  t.mock.timers.tick(59999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  const ended = dialog.snapshot();
  assert.equal(ended.job.status, 'held');
  assert.match(ended.job.summary, /PC에서 확인/);
  assert.equal(ended.actions[0].left, 0);
  result.resolve({ ok: true, summary: '완료' });
  await new Promise(setImmediate);
  assert.equal(say('결과 알려줘').spoken, ended.job.summary);
});

test('the read-back expires at 90s and grant expiry retains a completed receipt without another attempt', async () => {
  let time = 1000,
    called = 0;
  const dialog = voice.create({
    plans: [
      {
        action: 'verify',
        scope: {
          valid: yes,
          run: () => {
            called++;
            return { ok: true, summary: '완료' };
          },
        },
        limit: 3,
      },
    ],
    now: () => time,
    until: 100000,
    authorized: yes,
  });
  const say = speaker(dialog);
  const v = say('테스트 재실행');
  time += 90000;
  assert.throws(() => say('실행 확정', v), { status: 409 });
  assert.equal(called, 0);
  say('테스트 재실행');
  say('실행 확정');
  await delay(0);
  time = 100000;
  assert.equal(say('결과 알려줘').spoken, '완료');
  assert.equal(say('테스트 재실행').voice.actions[0].left, 0);
  assert.equal(called, 1);
});

test('paired HTTP voice confirmation runs the real project validator without further PC interaction', async (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { binaries } = require('../src/core/policy.cjs');
  const { createPilot } = require('../src/core/pilot.cjs');
  const { Workspace } = require('../src/core/workspace.cjs');
  const base = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'Weave voice '));
  const bin = binaries();
  const cwd = await createPilot(base, bin.git);
  let update = () => {};
  const ws = new Workspace({
    base,
    cwd,
    bin,
    cap: {},
    send(event, state) {
      if (event === 'state') update(state);
    },
  });
  t.after(() => {
    ws.dispose();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  await ws.validation.execute({ names: ['once.cjs', 'once.test.cjs'], entry: 'once.test.cjs' }, yes);
  ws.routing = { snapshot: () => ({ ...pin }) };
  const { device, host } = await fixture(t, { ws, prepare: null });
  update = (s) => host.sync(ws, s);
  await device.grant({ limit: 3 });
  await device.say('위임 목록');
  const v = await device.say('1번');
  assert.match(v.spoken, /실행 확정/);
  assert.equal(ws.journal.data.checks.length, 1);
  const start = await device.say('실행 확정', v);
  assert.equal(start.voice.job.status, 'running');
  let view;
  for (let i = 0; i < 500; i++) {
    await delay(20);
    view = await device.get();
    if (view.voice.job.status !== 'running') break;
  }
  assert.match(view.voice.job.summary, /5건 중 3건 통과, 2건 실패/);
  assert.equal((await device.say('결과 알려줘')).spoken, view.voice.job.summary);
  assert.equal(view.voice.actions[0].left, 2);
  assert.equal(ws.journal.data.checks.length, 2);
  assert(!JSON.stringify(view).includes('once.cjs'));
});

test('a deferred native answer is awaited before arming voice execution', async (t) => {
  const { device, pc } = await fixture(t);
  assert.equal(await device.grant({}, async () => false), null);
  assert.equal(await device.grant({}, () => 'yes'), null);
  assert.equal((await device.get()).voice, null);
  await device.grant({}, async () => true);
  assert.equal((await pc('view')).delegate.device, device.id);
});
