'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Readable, PassThrough } = require('node:stream');
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { session, run } = require('./weave.cjs');
const { createAssistantServer } = require('../../src/core/assistant-server.cjs');
const { create } = require('../../src/core/assistant-dialog.js');
const { project } = require('../../src/core/assistant-facts.js');

const rpc = (method, params = {}) => ({ jsonrpc: '2.0', id: 1, method, params });
const init = rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: {}, capabilities: {} });
const ready = { jsonrpc: '2.0', method: 'notifications/initialized' };
const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });
const read = (r) => {
  assert.equal(r.result.isError, false);
  return JSON.parse(r.result.content[0].text);
};
async function client(options) {
  const connection = session(options);
  await connection.handle(init);
  await connection.handle(ready);
  return (name, args) => connection.handle(call(name, args));
}
async function host(t) {
  const dialog = create();
  const log = [];
  const state = { provider: 'codex', phase: 'idle', goal: 'PRIVATE_GOAL' };
  const server = createAssistantServer({
    port: 0,
    dispatch(op, body, caller) {
      log.push([op, caller, body.text]);
      return dialog.dispatch(op, body, project(state), caller);
    },
  });
  const port = await server.start();
  t.after(() => server.close());
  const { code } = server.pair();
  return { state, log, server, code, options: { port, prompt: async () => code } };
}

test('real stdio MCP handshake, negotiation, invalid input and discovery make no pairing request', () => {
  const input =
    [
      call('weave_connect'),
      init,
      ready,
      rpc('tools/list'),
      rpc('ping'),
      rpc('run'),
      call('weave_status'),
      call('weave_connect', { code: 'NO_ECHO' }),
      call('weave_review', { snapshot: 'a'.repeat(24), action: 'constructor' }),
    ]
      .map(JSON.stringify)
      .join('\n') +
    '\n' +
    'x'.repeat(17000) +
    '\n{\n';
  const p = spawnSync(process.execPath, [require.resolve('./weave.cjs')], {
    input,
    encoding: 'utf8',
  });
  assert.equal(p.status, 0);
  assert.equal(p.stderr, '');
  assert.doesNotMatch(p.stdout, /NO_ECHO/);
  const out = p.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(out.length, 10);
  assert.equal(out[0].error.code, -32600);
  assert.equal(out[1].result.protocolVersion, '2025-06-18');
  assert.deepEqual(
    out[2].result.tools.map((v) => v.name),
    [
      'weave_connect',
      'weave_status',
      'weave_review',
      'weave_voice_select',
      'weave_voice_cancel',
      'weave_voice_run',
      'weave_voice_result',
      'weave_disconnect',
    ]
  );
  const runTool = out[2].result.tools.find((v) => v.name === 'weave_voice_run');
  assert.equal(runTool.annotations.readOnlyHint, false);
  assert.equal(runTool.annotations.destructiveHint, true);
  assert.deepEqual(runTool.inputSchema.required, ['snapshot', 'title', 'confirmation']);
  assert.deepEqual(out[3].result, {});
  assert.equal(out[4].error.code, -32601);
  assert.equal(out[5].result.isError, true);
  assert.deepEqual(
    out.slice(6).map((v) => v.error.code),
    [-32602, -32602, -32700, -32700]
  );
});

test('one local project across MCP and desktop, only draft, correction and PC review', async (t) => {
  const { options, log, server, code } = await host(t);
  const invoke = await client(options);
  const start = read(await invoke('weave_connect'));
  assert.equal(server.count(), 1);
  assert.doesNotMatch(JSON.stringify(start), /PRIVATE_GOAL|token|revision/);
  assert.ok(!JSON.stringify(start).includes(code));
  const current = read(await invoke('weave_status'));
  assert.equal(current.voice, null);
  assert.equal(
    (await invoke('weave_voice_select', { snapshot: current.snapshot, number: 1 })).result.isError,
    true
  );
  const choose = (v, action) => invoke('weave_review', { snapshot: v.snapshot, action });
  assert.equal((await choose(start, 'first')).result.isError, true);
  assert.equal((await choose(current, 'stage')).result.isError, true);
  const initial = read(await choose(current, 'first'));
  assert.equal(initial.draft.title, initial.choices[0].title);
  const correction = read(await choose(initial, 'second'));
  assert.equal(correction.draft.title, initial.choices[1].title);
  assert.equal(correction.draft.forPcReview, false);
  const final = read(await choose(correction, 'stage'));
  assert.equal(final.draft.forPcReview, true);
  assert.match(final.spoken, /PC/);
  assert.equal((await choose(final, 'stage')).result.isError, true);
  assert.equal(read(await choose(final, 'discard')).draft, null);
  assert.equal((await invoke('weave_disconnect')).result.isError, false);
  assert.equal(server.count(), 0);
  assert.equal((await invoke('weave_status')).result.isError, true);
  assert.deepEqual(log, [
    ['view', 'chatgpt', undefined],
    ['view', 'chatgpt', undefined],
    ['say', 'chatgpt', '1번'],
    ['say', 'chatgpt', '2번'],
    ['say', 'chatgpt', '확정'],
    ['say', 'chatgpt', '취소'],
  ]);
});

test('incorrect local codes and concurrent connections never reuse another process token', async (t) => {
  const { options, server, code } = await host(t);
  const wrong = await client({
    ...options,
    prompt: () => (code[0] === '0' ? '1' : '0') + code.slice(1),
  });
  const reply = await wrong('weave_connect');
  assert.equal(reply.result.isError, true);
  assert.match(reply.result.content[0].text, /인증/);
  assert.equal(server.count(), 0);
  const left = await client(options);
  const right = await client(options);
  const answers = await Promise.all([left('weave_connect'), right('weave_connect')]);
  assert.equal(answers.filter((v) => !v.result.isError).length, 1);
  const paired = answers[0].result.isError ? right : left;
  const idle = paired === left ? right : left;
  assert.equal((await idle('weave_status')).result.isError, true);
  assert.equal((await idle('weave_disconnect')).result.isError, false);
  assert.equal(server.count(), 1);
  assert.equal((await paired('weave_status')).result.isError, false);
});

test('changed facts invalidate a snapshot, no implicit resend or project handoff', async (t) => {
  const { options, log, state, server } = await host(t);
  const invoke = await client(options);
  const { snapshot } = read(await invoke('weave_connect'));
  state.goal = 'CHANGED_BUT_NOT_SHARED';
  const stale = await invoke('weave_review', { action: 'second', snapshot });
  assert.equal(stale.result.isError, true);
  assert.match(stale.result.content[0].text, /근거/);
  assert.equal((await invoke('weave_review', { action: 'second', snapshot })).result.isError, true);
  assert.equal(log.length, 2);
  assert.equal(read(await invoke('weave_status')).draft, null);
  await server.close();
  const offline = await invoke('weave_review', { action: 'first', snapshot });
  assert.equal(offline.result.isError, true);
  assert.equal((await invoke('weave_status')).result.isError, true);
});

test('stdio shutdown revokes a paired token without leaking it in output', async (t) => {
  const { options, server } = await host(t);
  const data =
    [init, ready, call('weave_connect'), call('weave_status')].map(JSON.stringify).join('\r\n') +
    '\r\n';
  const output = new PassThrough();
  let response = '';
  output.on('data', (chunk) => {
    response += chunk;
  });
  await run(Readable.from([data.slice(0, 15), data.slice(15)]), output, session(options));
  assert.equal(server.count(), 0);
  assert.doesNotMatch(response, /PRIVATE_GOAL|Bearer|token|revision/);
  assert.ok(read(JSON.parse(response.trim().split('\n').at(-1))).headline);
});

test('only an explicit local prompt can pair. No redirects, provider errors or unsolicited calls', async (t) => {
  const received = [];
  const mock = http.createServer((req, res) => {
    received.push(req.url);
    res.writeHead(307, { Location: '/private', 'Content-Type': 'application/json' });
    res.end('{"error":"HOST_PRIVATE"}');
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => mock.close());
  const port = mock.address().port;
  const invoke = await client({ port, prompt: () => '0000012345' });
  const cancel = await client({ port, prompt: () => '' });
  assert.equal((await cancel('weave_connect')).result.isError, true);
  assert.equal((await invoke('weave_connect', { url: 'http://localhost' })).error.code, -32602);
  const bad = await invoke('weave_connect');
  assert.equal(bad.result.isError, true);
  assert.doesNotMatch(JSON.stringify(bad), /HOST_PRIVATE|private|0000012345/);
  assert.deepEqual(received, ['/api/pair']);
});

// Use the same PC host, dialog, consent and loopback transport as Assist and Android.
// The only approval input in this test comes from the fixture's PC controls.
async function voiceHost(t, now) {
  const child = spawn(process.execPath, [require.resolve('../../tools/assistant-fixture.cjs')]);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(() => {
    child.stdin.end();
    child.kill();
  });
  const send = async (line) => {
    if (line) child.stdin.write(line + '\n');
    const response = await lines.next();
    assert.equal(response.done, false, 'fixture exited');
    return response.value;
  };
  const port = Number(await send());
  const connect = async () => {
    const invoke = await client({ port, now, prompt: () => send('pair') });
    const initial = read(await invoke('weave_connect'));
    assert.match(initial.device, /^[A-F0-9]{6}$/);
    assert.equal(initial.voice, null);
    return invoke;
  };
  const other = await connect(),
    invoke = await connect();
  assert.equal(await send('delegate'), 'ok');
  return { send, invoke, other };
}

const select = (invoke, view, number = 1) =>
  invoke('weave_voice_select', { snapshot: view.snapshot, number });
const confirm = (invoke, view, extra = {}) =>
  invoke('weave_voice_run', {
    snapshot: view.snapshot,
    title: '테스트 재실행',
    confirmation: '실행 확정',
    ...extra,
  });

test('only the PC-selected MCP connection can read back and run once, with spoken result', async (t) => {
  const { send, invoke, other } = await voiceHost(t);
  const untouched = read(await other('weave_status'));
  assert.equal(untouched.voice, null);
  assert.equal((await select(other, untouched)).result.isError, true);
  const initial = read(await invoke('weave_status'));
  assert.equal(initial.voice.actions[0].left, 3);
  assert.equal((await confirm(invoke, initial)).result.isError, true);
  assert.equal((await select(invoke, initial, 2)).result.isError, true);
  const choice = read(await select(invoke, initial));
  assert.equal(choice.voice.pending.title, '테스트 재실행');
  assert.match(choice.spoken, /1번.*테스트 재실행.*실행 확정/);
  assert.equal(await send('status'), '0');
  const done = read(await confirm(invoke, choice));
  assert.equal(done.voice.job.status, 'succeeded');
  assert.equal(done.voice.actions[0].left, 2);
  assert.equal(done.spoken, '테스트 3개 중 3개 통과했어요.');
  assert.equal((await confirm(invoke, choice)).result.isError, true);
  assert.equal((await confirm(invoke, done)).result.isError, true);
  assert.equal(read(await invoke('weave_voice_result')).spoken, done.spoken);
  assert.equal((await other('weave_voice_result')).result.content[0].text.includes(done.spoken), false);
  assert.equal(await send('status'), '1');
});

test('review, cancellation, malformed responses, changed facts, expiration and revocation never execute', async (t) => {
  let at = Date.now();
  const { send, invoke } = await voiceHost(t, () => at);
  const get = async () => read(await invoke('weave_status'));
  const choose = async () => read(await select(invoke, await get()));
  const review = async (view, action) =>
    read(await invoke('weave_review', { snapshot: view.snapshot, action }));
  const draft = await review(await get(), 'first');
  assert.equal(draft.voice.pending, null);
  assert.equal((await review(draft, 'stage')).draft.forPcReview, true);
  const pending = await choose();
  const cancelled = read(await invoke('weave_voice_cancel', { snapshot: pending.snapshot }));
  assert.equal(cancelled.voice.pending, null);
  assert.equal(cancelled.draft.forPcReview, true);
  assert.equal((await confirm(invoke, pending)).result.isError, true);
  for (const invalid of [
    { confirmation: '확정' },
    { confirmation: '실행 확정?' },
    { command: 'never' },
    { title: '임의 명령' },
  ]) {
    const offered = await choose();
    assert.equal((await confirm(invoke, offered, invalid)).error.code, -32602);
    assert.equal((await confirm(invoke, offered)).result.isError, true);
  }
  assert.equal((await confirm(invoke, await choose(), { title: '한 번 시작' })).result.isError, true);
  const interrupted = await choose();
  await invoke('weave_connect');
  assert.equal((await confirm(invoke, interrupted)).result.isError, true);
  const expired = await choose();
  at += 90001;
  assert.equal((await confirm(invoke, expired)).result.isError, true);
  at = Date.now();
  const changed = await choose();
  await send('change');
  assert.equal((await confirm(invoke, changed)).result.isError, true);
  const revoked = await choose();
  await send('revoke');
  assert.equal((await confirm(invoke, revoked)).result.isError, true);
  assert.equal(await send('status'), '0');
});

test('number corrections bind the new action, not the old read-back, and failed jobs are spoken', async (t) => {
  const { create: createVoice } = require('../../src/core/assistant-voice.js');
  const base = create();
  const facts = project({ phase: 'idle', provider: 'codex' });
  const executed = [];
  const voice = createVoice({
    plans: ['brief', 'start', 'verify'].map((action) => ({
      action,
      limit: 1,
      scope: {
        valid: () => true,
        run: async () => {
          executed.push(action);
          return { ok: false, summary: '시험 조건이 달라 중지했어요.' };
        },
      },
    })),
    until: Date.now() + 60000,
    authorized: () => true,
  });
  const server = createAssistantServer({
    port: 0,
    dispatch(op, body, caller) {
      return voice.dispatch(
        op,
        body,
        base.dispatch('view', {}, facts, caller),
        (input) => base.dispatch(op, input, facts, caller),
        caller
      );
    },
  });
  const port = await server.start();
  t.after(() => server.close());
  const invoke = await client({ port, prompt: () => server.pair().code });
  const initial = read(await invoke('weave_connect'));
  const brief = read(await select(invoke, initial));
  assert.equal(brief.voice.pending.title, 'AI 브리핑');
  const start = read(await select(invoke, brief, 2));
  assert.equal(start.voice.pending.title, '한 번 시작');
  assert.match(start.spoken, /2번/);
  assert.equal((await confirm(invoke, brief, { title: 'AI 브리핑' })).result.isError, true);
  const corrected = read(await select(invoke, start, 3));
  assert.equal(corrected.voice.pending.title, '테스트 재실행');
  assert.equal(executed.length, 0);
  const done = read(await confirm(invoke, corrected));
  assert.equal(done.voice.job.status, 'failed');
  assert.equal(done.spoken, '시험 조건이 달라 중지했어요.');
  assert.deepEqual(executed, ['verify']);
  assert.equal((await select(invoke, done, 3)).result.isError, true);
});

test('a read invalidates the last run snapshot, and missing results do not authorize retries', async (t) => {
  const { send, invoke } = await voiceHost(t);
  const initial = read(await invoke('weave_status'));
  const pending = read(await select(invoke, initial));
  const refresh = read(await invoke('weave_status'));
  assert.equal((await confirm(invoke, pending)).result.isError, true);
  assert.equal((await confirm(invoke, refresh)).result.isError, true);
  const last = read(await select(invoke, refresh));
  await send('slow');
  const running = confirm(invoke, last);
  for (let i = 0; i < 100; i++) {
    if ((await send('status')) === '1') break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(await send('status'), '1');
  await send('revoke');
  await send('finish');
  assert.equal((await running).result.isError, true);
  assert.equal((await confirm(invoke, last)).result.isError, true);
  assert.match(read(await invoke('weave_voice_result')).spoken, /접수됐지만 결과를 확인할 수 없어요/);
  assert.equal(await send('status'), '1');
});

test('a lost request never reports the previous success, and a lost reply recovers only the new job', async (t) => {
  const { send, invoke } = await voiceHost(t);
  const choose = async () => read(await select(invoke, read(await invoke('weave_status'))));
  const first = read(await confirm(invoke, await choose()));
  assert.equal(first.voice.job.status, 'succeeded');
  assert.equal(await send('status'), '1');

  const second = await choose();
  const request = http.request;
  const drop = t.mock.method(
    http,
    'request',
    () => {
      throw Error('offline');
    },
    { times: 1 }
  );
  assert.equal((await confirm(invoke, second)).result.isError, true);
  assert.equal(drop.mock.calls[0].arguments[0].path, '/api/say');
  for (const name of ['weave_voice_result', 'weave_status', 'weave_voice_result']) {
    const check = read(await invoke(name));
    assert.match(check.spoken, /이번 요청.*접수.*이전/);
    assert.doesNotMatch(JSON.stringify(check), /3개 중 3개 통과/);
    assert.equal(check.voice.job, null);
  }
  assert.equal(await send('status'), '1');

  // A fresh, independently confirmed choice reaches the host. Only its reply is lost.
  const next = await choose();
  await send('slow');
  t.mock.method(
    http,
    'request',
    (options, receive) =>
      request(options, (res) => {
        receive(res);
        res.destroy(Error('lost reply'));
      }),
    { times: 1 }
  );
  assert.equal((await confirm(invoke, next)).result.isError, true);
  const active = read(await invoke('weave_voice_result'));
  assert.equal(active.voice.job.status, 'running');
  assert.doesNotMatch(active.spoken, /이전|통과/);
  await send('finish');
  const recovered = read(await invoke('weave_voice_result'));
  assert.equal(recovered.voice.job.status, 'succeeded');
  assert.equal(recovered.spoken, first.spoken);
  assert.equal(await send('status'), '2');
});

for (const status of [409, 429]) {
  test('a run the PC refused with ' + status + ' is not reported as possibly accepted', async (t) => {
    const { send, invoke } = await voiceHost(t);
    const pending = read(await select(invoke, read(await invoke('weave_status'))));
    // The PC answers the run request itself with a refusal, as for a stale
    // revision or too many requests. Nothing was accepted.
    t.mock.method(
      http,
      'request',
      (options, receive) => {
        const res = new PassThrough();
        res.statusCode = status;
        res.headers = { 'content-type': 'application/json; charset=utf-8' };
        res.complete = true;
        queueMicrotask(() => {
          receive(res);
          res.end('{"error":"refused"}');
        });
        return { on() {}, end() {} };
      },
      { times: 1 }
    );
    const refused = await confirm(invoke, pending);
    assert.equal(refused.result.isError, true);
    assert.match(
      refused.result.content[0].text,
      status === 409 ? /근거가 바뀌었습니다/ : /요청이 너무 많습니다/
    );
    for (const name of ['weave_voice_result', 'weave_status']) {
      const check = read(await invoke(name));
      assert.doesNotMatch(check.spoken || '', /접수 여부|접수됐지만/);
      assert.equal(check.runNotice, undefined);
    }
    assert.equal(await send('status'), '0');
  });
}
