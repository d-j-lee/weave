'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { probe, same, normalizeDomain, workerEnv } = require('../src/core/identity.cjs');

const temp = os.tmpdir();
const exe = path.join(temp, 'Claude Suite', 'claude.exe');
const home = path.join(temp, '개인 계정');
const office = path.join(temp, '회사 계정');
const active = {
  loggedIn: true,
  authMethod: 'claude.ai',
  apiProvider: 'firstParty',
  email: 'person+fixture@GMail.com',
  subscriptionType: 'max',
  orgName: 'private organization',
  orgId: 'private-org-id',
  accountId: 'private-account-id',
  configDirectory: home,
  loginExpiresAt: null,
};

// Never run a real provider, inherit a developer's credentials or inspect a
// configured profile. The probe itself still creates and removes a clean cwd.
function fixture(t, env = {}) {
  const calls = [];
  const output = { status: active };
  t.mock.property(process, 'env', { TMPDIR: temp, TMP: temp, TEMP: temp, ...env });
  t.mock.method(cp, 'execFile', (program, args, options, cb) => {
    const call = { program, args, options, files: fs.readdirSync(options.cwd) };
    calls.push(call);
    if (output.throws) throw Error(active.email);
    const body = output.raw ?? Buffer.from(JSON.stringify(output.status));
    queueMicrotask(() => cb(output.error || null, body, Buffer.from(active.orgName)));
    return {
      stdin: {
        end() {
          call.ended = true;
        },
      },
    };
  });
  return { calls, output };
}

test('company domains must be exact DNS names and cannot override personal Gmail', () => {
  assert.equal(normalizeDomain('  Department.Example.COM '), 'department.example.com');
  assert.equal(normalizeDomain('  '), '');
  for (const input of [
    null,
    false,
    1,
    {},
    'gmail.com',
    ' GoOgLeMaIl.COM ',
    '@example.org',
    '*.*',
    '*.example.com',
    'https://example.org',
    'dept..example',
    'foo.-corp.org',
    'group-.example',
    'test.local.',
    'localhost',
    '127.0.0.1',
    'a@b.com',
    'ｇmail.com',
    'a'.repeat(64) + '.com',
    Array(130).fill('xx').join('.'),
  ])
    assert.throws(() => normalizeDomain(input), /도메인/);
});

test('only the exact two Gmail domains and a user-approved company domain are classified', async (t) => {
  const { output } = fixture(t);
  for (const domain of ['GmAiL.cOM', 'googlemail.com']) {
    output.status = { ...active, email: 'fixture@' + domain };
    assert.deepEqual(await probe(exe, 'corp.example'), { kind: 'personal', reason: 'gmail' });
  }
  output.status = { ...active, email: 'employee@CORP.example', subscriptionType: 'enterprise' };
  assert.deepEqual(await probe(exe, 'Corp.Example'), { kind: 'company', reason: 'domain' });
  assert.deepEqual(await probe(exe), { kind: 'unknown', reason: 'unmatched' });
  for (const site of [
    'corp.example.attacker.invalid',
    'sub.corp.example',
    'notcorp.example',
    'gmail.com.attacker.invalid',
    'sub.gmail.com',
    'outlook.com',
  ]) {
    output.status = { ...active, email: 'fixture@' + site };
    assert.deepEqual(await probe(exe, 'corp.example'), { kind: 'unknown', reason: 'unmatched' });
  }
});

test('a login outside the local company domain can contradict a peer but cannot grant access', async (t) => {
  const { output } = fixture(t);
  const { Routing } = require('../src/core/routing.cjs');
  const { recordProof } = require('../src/core/identity.cjs');
  const personal = await probe(exe);
  output.status = { ...active, email: 'fixture@corp.example' };
  const company = await probe(exe, 'corp.example');
  const other = await probe(exe);
  const route = new Routing({});
  assert.deepEqual(other, { kind: 'unknown', reason: 'unmatched' });
  assert(!same(company, other) && !same(other, other));
  assert.equal(recordProof(other, 'weave:record:v1:' + '1'.repeat(64) + ':' + '2'.repeat(32)), null);
  assert(route.conflicts(personal, other));
  assert(!route.conflicts(company, other));
  output.status = { ...output.status, accountId: 'other' };
  assert(route.conflicts(company, await probe(exe)));
});

test('a profile selected explicitly and as the default can share a login observation only', async (t) => {
  const { output } = fixture(t);
  const { Routing } = require('../src/core/routing.cjs');
  const route = new Routing({});
  const first = await probe(exe);
  const explicit = await probe(exe, '', home);
  assert(!same(first, explicit));
  assert(!route.conflicts(first, explicit) && !route.conflicts(explicit, first));
  output.status = { ...active, orgId: 'changed' };
  assert(route.conflicts(first, await probe(exe, '', home)));
});

test('credential ambiguity and expired, invalid or unsupported subscriptions never grant identity', async (t) => {
  const { output } = fixture(t);
  for (const patch of [
    { loggedIn: false },
    { loggedIn: 1 },
    { apiProvider: 'gateway' },
    { apiProvider: undefined },
    { authMethod: undefined },
    ...['oauth_token', 'api_key', 'api_key_helper', 'none', 'third_party', 'console'].map(
      (authMethod) => ({ authMethod })
    ),
    { apiKeySource: 'ANTHROPIC_API_KEY' },
    { subscriptionType: null },
    { subscriptionType: undefined },
    { subscriptionType: 'trial' },
    { loginExpiresAt: Date.now() - 1000 },
    { loginExpiresAt: '2020-01-01T00:00:00Z' },
    { loginExpiresAt: 'incorrect' },
    { accountId: {} },
    { orgId: 42 },
    ...[
      undefined,
      null,
      {},
      '@gmail.com',
      'name@googlemail.com.',
      'a..b@gmail.com',
      'a@b@gmail.com',
      'a@gn\nmail.com',
      'a@Ｇmail.com',
      'a @gmail.com',
      'a@gmail.com ',
    ].map((email) => ({ email })),
  ]) {
    output.status = { ...active, ...patch };
    const result = await probe(exe);
    assert.equal(result.kind, 'unknown');
    assert(!same(result, result));
  }
  for (const subscriptionType of ['max', 'pro', 'ultra']) {
    output.status = {
      ...active,
      subscriptionType,
      loginExpiresAt: new Date(Date.now() + 3600000).toISOString(),
    };
    assert.equal((await probe(exe)).kind, 'personal');
  }
  // An organization plan is never personal, even with a Gmail address.
  for (const subscriptionType of ['team', 'enterprise']) {
    for (const email of ['owner@gmail.com', 'owner@GoogleMail.com']) {
      output.status = { ...active, email, subscriptionType };
      assert.deepEqual(await probe(exe), { kind: 'unknown', reason: 'organization' });
    }
  }
});

test('identity proof stays process-local and tracks account, organization, subscription and directory changes', async (t) => {
  const { output } = fixture(t);
  const before = await probe(exe);
  assert(Object.isFrozen(before));
  assert.deepEqual(Reflect.ownKeys(before), ['kind', 'reason']);
  assert.equal(JSON.stringify(before), '{"kind":"personal","reason":"gmail"}');
  assert(!same(before, structuredClone(before)));
  assert(!same({}, {}));
  assert(!same(null, null));
  output.status = { ...active, orgName: 'renamed' };
  assert(same(before, await probe(exe)));
  for (const patch of [
    { email: 'another@gmail.com' },
    { subscriptionType: 'pro' },
    { configDirectory: office },
    { orgId: 'other-org' },
    { accountId: 'other-id' },
  ]) {
    output.status = { ...active, ...patch };
    const changed = await probe(exe);
    assert.equal(changed.kind, 'personal');
    assert(!same(before, changed));
  }
});

test('worker environment isolates credentials, preserves independent config roots and never mutates its input', () => {
  const inherited = Object.freeze({
    PATH: 'provided',
    cLaUdE_cOnfig_dir: home,
    ANTHROPIC_API_KEY: 'fixture',
    anthropic_auth_token: 'fixture',
    CLAUDE_CODE_OAUTH_TOKEN: 'fixture',
    CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'fixture',
    CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: 'fixture',
    CLAUDE_CODE_USE_ANTHROPIC_AWS: '1',
    claude_code_use_vertex: '1',
    ANTHROPIC_BASE_URL: 'fixture',
    OPENAI_BASE_URL: 'fixture',
    CODEX_API_KEY: 'fixture',
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: 'fixture',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '100',
  });
  const result = { PATH: 'provided', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '100', CLAUDE_CONFIG_DIR: home };
  assert.deepEqual(workerEnv(inherited), result);
  assert.deepEqual(workerEnv(inherited, office), { ...result, CLAUDE_CONFIG_DIR: office });
  assert.throws(() => workerEnv({ ...inherited, CLAUDE_CONFIG_DIR: office }));
  assert.equal(inherited.cLaUdE_cOnfig_dir, home);
  for (const dir of ['relative', './config', '//server/share', null, {}, '\x00bad'])
    assert.throws(() => workerEnv(inherited, dir));
});

test('a Windows sharing delay on the status folder does not hold the account result', async (t) => {
  fixture(t, { CLAUDE_CONFIG_DIR: home });
  const rm = fsp.rm;
  const later = Promise.withResolvers();
  const removals = [];
  t.mock.method(fsp, 'rm', (dir, options) => {
    removals.push(options);
    if (removals.length === 1) return Promise.reject(Object.assign(Error('busy'), { code: 'EBUSY' }));
    return later.promise.then(() => rm(dir, options));
  });
  const result = await probe(exe);
  assert.equal(result.kind, 'personal');
  // The first removal failed fast; the retrying one is still running.
  assert.equal(removals.length, 2);
  assert.equal(removals[0].maxRetries, undefined);
  assert.equal(removals[1].maxRetries, 3);
  later.resolve();
});

test('status probe uses a clean directory, bounded output, no shell, input, tokens or project environment', async (t) => {
  const { calls, output } = fixture(t, {
    CLAUDE_CONFIG_DIR: home,
    PATH: 'provided',
    PWD: 'private project',
    GIT_DIR: 'private project',
    WEAVE_CLI: 'private project',
    CLAUDE_CODE_DEBUG_LOG_FILE: 'private project',
    OTHER_SECRET: 'private credential',
    OPENAI_API_KEY: 'private credential',
  });
  const first = await probe(exe);
  assert.equal(first.kind, 'personal');
  const [{ program, args, options, files, ended }] = calls;
  assert.equal(program, exe);
  assert.deepEqual(args, ['auth', 'status']);
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  assert(options.maxBuffer > 0 && options.maxBuffer <= 65536);
  assert(options.timeout > 0 && options.timeout <= 10000);
  assert.deepEqual(files, []);
  assert(ended);
  assert(!fs.existsSync(options.cwd));
  assert.equal(options.env.CLAUDE_CODE_RESTRICTED, '1');
  assert.equal(options.env.CLAUDE_CONFIG_DIR, home);
  assert(!JSON.stringify(options).includes('private'));
  output.status = { ...active, configDirectory: office };
  assert.deepEqual(await probe(exe), { kind: 'unknown', reason: 'profile' });
  output.status = { ...active, configDirectory: undefined };
  assert.equal((await probe(exe)).reason, 'profile');
});

test('explicit profile pins the returned directory and strips overrides while unpinned credentials block lookup', async (t) => {
  const { output, calls } = fixture(t, {
    CLAUDE_CONFIG_DIR: home,
    anthropic_api_key: 'fixture',
    CLAUDE_CODE_USE_FOUNDRY: '1',
  });
  assert.deepEqual(await probe(exe), { kind: 'unknown', reason: 'credentials' });
  assert.equal(calls.length, 0);
  assert.equal((await probe(exe, 'corp.example', office)).reason, 'profile');
  output.status = {
    ...active,
    configDirectory: office,
    email: 'agent@corp.example',
    subscriptionType: 'team',
  };
  assert.deepEqual(await probe(exe, 'corp.example', office), { kind: 'company', reason: 'domain' });
  assert.equal(calls.length, 2);
  for (const { options } of calls) {
    assert.equal(options.env.CLAUDE_CONFIG_DIR, office);
    assert(!Object.keys(options.env).some((k) => /ANTHROPIC|FOUNDRY/i.test(k)));
  }
  assert.equal(process.env.CLAUDE_CONFIG_DIR, home);
});

test('invalid executables, malformed status output and process errors do not expose the account or stderr', async (t) => {
  const { output, calls } = fixture(t);
  for (const file of [null, 'claude', 'claude.cmd', '//server/share/claude.exe']) {
    assert.equal((await probe(file)).reason, 'unavailable');
  }
  assert.equal((await probe(exe, 'gmail.com')).reason, 'invalid');
  assert.equal((await probe(exe, '', 'relative')).reason, 'profile');
  assert(!calls.length);
  for (const raw of [
    Buffer.from(''),
    Buffer.from([0xff]),
    Buffer.from(active.email),
    Buffer.from(JSON.stringify(active) + '\n{}'),
    Buffer.alloc(65536),
  ]) {
    output.raw = raw;
    assert.deepEqual(await probe(exe), { kind: 'unknown', reason: 'invalid' });
  }
  delete output.raw;
  for (const code of ['ETIMEDOUT', 'ENOENT', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 1]) {
    output.error = Object.assign(Error(active.email), { code });
    assert.deepEqual(await probe(exe), {
      kind: 'unknown',
      reason: code === 1 ? 'signedOut' : 'unavailable',
    });
  }
  output.throws = true;
  assert.deepEqual(await probe(exe), { kind: 'unknown', reason: 'unavailable' });
  assert(calls.every(({ options }) => !fs.existsSync(options.cwd)));
});
