'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Readable, PassThrough } = require('node:stream');
const { spawnSync } = require('node:child_process');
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
    ['weave_connect', 'weave_status', 'weave_review', 'weave_disconnect']
  );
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
