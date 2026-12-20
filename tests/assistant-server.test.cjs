'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAssistantServer } = require('../src/core/assistant-server.cjs');

const start = 1800000000000;

async function fixture(t, dispatch) {
  const calls = [];
  const host = {
    dispatch(op, body, client) {
      calls.push({ op, body, client });
      if (host.error) throw Object.assign(new Error('private'), { status: host.error });
      if (op === 'export') return { prompt: '선택지', terminal: 'private' };
      return {
        revision: 'r1',
        headline: '브리핑',
        journal: 'private',
        progress: { done: 1, total: 3, note: 'private' },
        evidence: ['검증 필요', { raw: 'private' }],
        choices: [{ id: 'c1', title: '확인', detail: '근거', path: 'private' }],
        draft: { id: 'c1', confirmed: false, command: 'private' },
        notice: { id: 'n1', text: '알림', details: 'private' },
      };
    },
  };
  const server = createAssistantServer({ dispatch: dispatch || host.dispatch, port: 0 });
  const port = await server.start();
  t.after(server.close);
  const url = 'http://127.0.0.1:' + port;

  async function post(op, body, token, more = {}) {
    const headers = { 'Content-Type': 'application/json; charset=utf-8', ...more };
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch(url + '/api/' + op, {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    if (!response.ok) assert.deepEqual(Object.keys(data), ['error']);
    assert(!JSON.stringify(data).includes('private'));
    return { status: response.status, data };
  }

  const pair = (code = server.pair().code, client = 'android', more) =>
    post('pair', { code, client }, null, more);
  return { server, port, url, calls, host, post, pair };
}

test('one code redeems exactly once while the device retains its original client', async (t) => {
  const { server, pair, post, calls } = await fixture(t);
  const { code } = server.pair();
  assert.match(code, /^\d{10}$/);
  const results = await Promise.all([pair(code), pair(code)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  const { token, view } = results.find((r) => r.status === 200).data;
  assert.match(token, /^[\w-]{43}$/);
  assert.equal(view.revision, 'r1');
  assert.deepEqual(view.evidence, ['검증 필요']);
  assert.equal(server.count(), 1);
  assert.deepEqual(calls, [{ op: 'view', body: {}, client: 'android' }]);
  assert.equal((await post('view', {})).status, 401);
  assert.equal((await post('view', {}, token + 'x')).status, 401);
  assert.equal((await post('say', { text: '  첫 번째 ', revision: 'r1' }, token)).status, 200);
  assert.deepEqual(calls[1], {
    op: 'say',
    body: { text: '첫 번째', revision: 'r1' },
    client: 'android',
  });
  const second = (await pair(undefined, 'assist')).data.token;
  assert.notEqual(second, token);
  assert.equal((await post('view', {}, second)).status, 200);
  assert.equal(calls.at(-1).client, 'assist');
  assert.deepEqual((await post('logout', {}, second)).data, { ok: true });
  assert.equal((await post('view', {}, second)).status, 401);
  assert.equal((await post('view', {}, token)).status, 200);
  assert.equal(server.count(), 1);
});

test('ChatGPT returns only a prepared prompt and the shared view', async (t) => {
  const { pair, post, calls } = await fixture(t);
  const { token } = (await pair(undefined, 'chatgpt')).data;
  assert.deepEqual((await post('export', { revision: 'r1' }, token)).data, { prompt: '선택지' });
  const body = { revision: 'r1', answer: 'WEAVE-example-2' };
  const reply = await post('import', body, token);
  assert.equal(reply.data.draft.confirmed, false);
  assert.deepEqual(calls.at(-1), { op: 'import', body, client: 'chatgpt' });
});

test('old, guessed, expired or partially authenticated pairings never issue tokens', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const { server, pair, host, calls } = await fixture(t);
  const first = server.pair();
  assert.equal(first.until, start + 180000);
  const { code } = server.pair();
  assert.equal((await pair(first.code)).status, 401);
  const wrong = code === '0000000000' ? '1111111111' : '0000000000';
  for (let i = 0; i < 3; i++) assert.equal((await pair(wrong)).status, 401);
  assert.equal((await pair(wrong)).status, 429);
  assert.equal((await pair(code)).status, 401);
  const expired = server.pair();
  t.mock.timers.tick(180000);
  assert.equal((await pair(expired.code)).status, 401);
  assert.equal(calls.length, 0);
  host.error = 500;
  const failed = server.pair();
  assert.equal((await pair(failed.code)).status, 500);
  host.error = null;
  assert.equal((await pair(failed.code)).status, 401);
  assert.equal(server.count(), 0);
});

test('tokens expire after eight hours, on clock regression and on a host scope change', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const { server, post, pair, host } = await fixture(t);
  const { token } = (await pair()).data;
  t.mock.timers.tick(8 * 3600000 - 1);
  assert.equal((await post('view', {}, token)).status, 200);
  t.mock.timers.tick(1);
  assert.equal((await post('view', {}, token)).status, 401);
  const beforeReset = (await pair()).data.token;
  t.mock.timers.setTime(start);
  assert.equal((await post('view', {}, beforeReset)).status, 401);
  const a = (await pair()).data.token;
  const b = (await pair()).data.token;
  const pending = server.pair();
  host.error = 409;
  assert.equal((await post('view', {}, a)).status, 409);
  host.error = 403;
  assert.equal((await post('view', {}, a)).status, 403);
  host.error = null;
  assert.equal((await post('view', {}, b)).status, 401);
  assert.equal((await pair(pending.code)).status, 401);
  assert.equal(server.count(), 0);
});

test('request shapes and payload bounds protect dispatch from unrelated operations', async (t) => {
  const { pair, calls, post } = await fixture(t);
  assert.equal((await pair('not a number')).status, 400);
  assert.equal((await pair('0000000000', 'dealer')).status, 400);
  const { token } = (await pair()).data;
  for (const [op, body] of [
    ['view', []],
    ['view', null],
    ['view', '{"__proto__":{}}'],
    ['view', '{'],
    ['view', { client: 'assist' }],
    ['export', { revision: 7 }],
    ['say', { text: '메뉴' }],
    ['say', { revision: '1', text: ' ' }],
    ['say', { text: '말'.repeat(301), revision: 'a' }],
    ['say', { text: '\ud800', revision: 'a' }],
    ['import', { answer: 'A\nB', revision: 'r1' }],
  ])
    assert.equal((await post(op, body, token)).status, 400);
  assert.equal((await post('say', '가'.repeat(1400), token)).status, 413);
  assert.equal((await post('view', {}, token, { 'Content-Type': 'text/plain' })).status, 400);
  for (const op of ['constructor', 'run', 'arm', 'view?token=private'])
    assert.equal((await post(op, {}, token)).status, 404);
  assert.equal(calls.length, 1);
});

test('the mobile page is isolated, same-origin and limited to its three assets', async (t) => {
  const { url, pair, post, server } = await fixture(t);
  for (const asset of ['/', '/mobile.css', '/mobile.js']) {
    const r = await fetch(url + asset);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(r.headers.get('permissions-policy'), /microphone=\(self\)/);
    assert((await r.text()).length > 0);
  }
  for (const route of ['/api/view', '/index.html', '/src/main.cjs', '/mobile.js?x'])
    assert.equal((await fetch(url + route)).status, 404);
  const { code } = server.pair();
  assert.equal((await pair(code, 'android', { Origin: 'null' })).status, 400);
  const Origin = 'https://local.example';
  assert.equal((await pair(code, 'android', { Origin })).status, 400);
  const headers = { Origin, 'X-Forwarded-Host': 'local.example', 'X-Forwarded-Proto': 'https' };
  const { token } = (await pair(code, 'android', headers)).data;
  assert.equal((await post('view', {}, token, { Origin: url })).status, 200);
  assert.equal((await post('view', {}, token, { Origin: 'http://other.example' })).status, 400);
});

test('a busy port cannot redirect pairing and closing discards outstanding connections', async (t) => {
  const { server, port, pair } = await fixture(t);
  const other = createAssistantServer({ port, dispatch: assert.fail });
  await assert.rejects(other.start(), { code: 'EADDRINUSE' });
  assert.throws(other.pair);
  await other.close();
  assert.equal((await pair()).status, 200);
  await server.close();
  assert.equal(server.count(), 0);
  assert.throws(server.pair);
});

test('host revocation during dispatch returns the fixed re-pair response and closes the port', async (t) => {
  const { server, pair } = await fixture(t, () => {
    void server.close();
    throw Object.assign(new Error('private'), { status: 403 });
  });
  const { status, data } = await pair();
  assert.equal(status, 403);
  assert.match(data.error, /PC/);
  assert.equal(server.count(), 0);
  assert.throws(server.pair);
});

test('a host object in place of a public label fails closed before token issuance', async (t) => {
  const { pair, server } = await fixture(t, () => ({
    choices: [{ title: { path: 'private' } }],
    evidence: [],
    progress: { done: 0, total: 1 },
  }));
  assert.equal((await pair()).status, 500);
  assert.equal(server.count(), 0);
});

test('the device limit and request budget do not block another device or logout', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const { server, post, pair } = await fixture(t);
  const tokens = [];
  for (let i = 0; i < 8; i++) tokens.push((await pair()).data.token);
  assert.throws(server.pair, { status: 429 });
  for (let i = 0; i < 120; i++) assert.equal((await post('view', {}, tokens[0])).status, 200);
  assert.equal((await post('view', {}, tokens[0])).status, 429);
  assert.equal((await post('view', {}, tokens[1])).status, 200);
  assert.equal((await post('logout', {}, tokens[0])).status, 200);
  assert.equal((await pair()).status, 200);
});

test('HA, mobile and ChatGPT share a revision, never the private workspace facts', async (t) => {
  const dialog = require('../src/core/assistant-dialog.js').create();
  const facts = {
    key: 'private',
    phase: 'Claude',
    headline: '검증 대기',
    summary: '아직 검증하지 않았어요.',
    advice: '범위를 먼저 확인하세요.',
    evidence: ['검증 0건'],
    progress: { done: 0, total: 1 },
    choices: [
      { id: 'one', title: '검증 범위', detail: '범위를 확인합니다.' },
      { id: 'two', title: '계획 요청', detail: '계획을 요청할 초안을 만듭니다.' },
    ],
  };
  const { post, pair } = await fixture(t, (op, body, client) =>
    dialog.dispatch(op, body, facts, client)
  );
  const mobile = (await pair()).data;
  const ha = (await pair(undefined, 'assist')).data;
  const initial = { revision: ha.view.revision };
  const exported = (await post('export', initial, mobile.token)).data;
  const answer = /WEAVE-[A-F0-9]{16}-2/.exec(exported.prompt)[0];
  const imported = (await post('import', { ...initial, answer }, mobile.token)).data;
  assert.equal(imported.draft.id, 'two');
  assert.equal(imported.draft.confirmed, false);
  assert.equal((await post('import', { ...initial, answer }, mobile.token)).status, 409);
  assert.equal((await post('say', { ...initial, text: '확정' }, ha.token)).status, 409);
  const { revision } = (await post('view', {}, ha.token)).data;
  const corrected = (await post('say', { revision, text: '아니 첫 번째' }, ha.token)).data;
  assert.equal(corrected.draft.id, 'one');
  assert.equal(corrected.listen, true);
  await post('say', { revision: corrected.revision, text: '확정' }, ha.token);
  const { draft } = (await post('view', {}, mobile.token)).data;
  assert.equal(draft.id, 'one');
  assert.equal(draft.confirmed, true);
});
