'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkUnit } = require('../src/core/clearance.cjs');

const brief = '배열에서 중복을 제거하고 원래 순서를 유지하세요.';
const domain = 'acme.example';
const safe = {
  name: 'src/uniq.ts',
  content: 'export const uniq = (xs: string[]) => [...new Set(xs)];',
};
const unit = { brief, domain, files: [safe] };

function rejects(value, reason) {
  for (const candidate of [
    { ...unit, brief: value },
    { ...unit, files: [safe, { name: 'src/add.ts', content: value }] },
  ])
    assert.throws(
      () => checkUnit(candidate),
      (err) => {
        assert.match(err.message, /개인 Codex 전송 차단/);
        assert.match(err.message, reason);
        assert(!err.message.includes(value) && !err.message.includes('src/add.ts'));
        return true;
      }
    );
}

test('generic code without sensitive markers passes without rewriting instructions or files', () => {
  const files = Object.freeze([
    Object.freeze(safe),
    {
      name: 'tests/기본.test.ts',
      content: 'const url = "https://docs.example.org/demo";\nconst version = "1.2.3.4";',
    },
    { name: 'src/client.js', content: 'function tokenize(source) { return source.split(" "); }' },
    { name: 'notes.md', content: '두 수의 합. JWT parsing, cookie handling and private fields.' },
    // Package specs carry a version, not a mail domain.
    {
      name: 'pnpm-lock.yaml',
      content:
        '/lodash@4.17.21:\n  npm install lodash@4.17.21 pkg@1.10.0-rc.1 react@18.2.0\n' +
        'pkg:maven/io.netty/netty-all@4.1.100.Final bash@4.2.46-34.el7 ruff@0.6.0.dev0 ' +
        'pkg@1.0.0-alpha.beta.1 icon@1.5x.png',
    },
    { name: 'guide.md', content: 'Slack hooks guide, npm_config_cache and sk_live_ placeholders' },
    { name: 'index.ts', content: '' },
  ]);
  assert.equal(checkUnit({ brief, files }), undefined);
  assert.equal(checkUnit({ brief, domain, files }), undefined);
  assert.equal(checkUnit({ brief: 'a'.repeat(600), files }), undefined);
});

test('company domain matches full names and subdomains while respecting label boundaries', () => {
  for (const value of [
    'sso.dev.ACME.Example:443',
    'https://acme.example/guide',
    'read ＡＣＭＥ。ＥＸＡＭＰＬＥ',
    'sso.𝐚𝐜𝐦𝐞.example',
    'acme.example\u0301',
    'topic=acme.example',
  ])
    rejects(value, /회사 도메인/);
  assert.throws(
    () =>
      checkUnit({ ...unit, domain: 'ACME.EXAMPLE', files: [{ ...safe, name: 'acme.example/lib.js' }] }),
    /회사 도메인/
  );
  checkUnit({ ...unit, brief: 'https://not-acme.example/notacme.example/path, acme.example-site' });
  assert.throws(() => checkUnit({ ...unit, domain: '.*.example' }));
});

test('block credential and connection material in either brief or any source', () => {
  for (const marker of [
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'AWS_SECRET_ACCESS_KEY=fake',
    'DB_PASSWORD = "fictional example"',
    '𝐏𝐀𝐒𝐒𝐖𝐎𝐑𝐃 = "sample"',
    'const apiKey = "sample";',
    '"client_secret": "sample"',
    'GITHUB_TOKEN=fixture',
    'ghp_' + 'a'.repeat(20),
    'sk-' + 'x'.repeat(20),
    'Authorization: Basic dummy',
    'Bearer SampleToken',
    'Set-Cookie: id=sample',
    'headers: {"Cookie": "sample"}',
    'jdbc:sqlserver://example.invalid',
    'redis://example.invalid',
    'mongodb+srv://example.invalid',
    'https://user:password@example.invalid',
    'Server=database;Database=customers;',
    // Webhook addresses are bearer credentials. Each part below is a fixture.
    'https://hooks.slack.com/services/' + 'T0000/B0000/' + 'x'.repeat(24),
    'https://hooks.slack.com/workflows/' + 'T0000/A0000/1/' + 'x'.repeat(24),
    'https://discord.com/api/webhooks/' + '1'.repeat(18) + '/' + 'x'.repeat(24),
    'https://discordapp.com/api/v10/webhooks/' + '1'.repeat(18) + '/' + 'x'.repeat(24),
    '"https:\\/\\/hooks.slack.com\\/triggers\\/' + 'T0000\\/1\\/' + 'x'.repeat(24) + '"',
    'whsec_' + 'x1'.repeat(16),
    'xapp-1-' + 'x'.repeat(12),
    'gldt-' + 'x'.repeat(20),
    'sk_' + 'live_' + 'x'.repeat(24),
    'rk_' + 'test_' + 'x'.repeat(24),
    'glpat-' + 'x'.repeat(20),
    'npm_' + 'x'.repeat(36),
  ])
    rejects(marker, /인증 또는 연결 정보/);
});

test('personal details include Korean contact and identification formats', () => {
  for (const marker of [
    'person+test@example.invalid',
    'sample＠example.invalid',
    'user@163.example',
    'user@dept.2024.example',
    '12345@qq.example',
    'user@1und1.example',
    '010-0000-0000',
    '+82 10 0000 0000',
    '02 000 0000',
    '+1 202 555 0100',
    '000101-3000000',
    '0001013000000',
    '주민등록번호',
    '고객 정보',
  ])
    rejects(marker, /개인정보/);
});

test('reject private routing and nonpublic hosts without excluding ordinary public names', () => {
  for (const marker of [
    'http://devbox:443',
    'localhost:8000',
    'cache.internal',
    'cluster.local',
    'cache.corp',
    '10.12.1.2',
    '172.16.11.23:8888',
    '172.31.255.255',
    '192.168.0.1',
    '169.254.0.7',
    '127.0.0.1',
    'http://[::1]/',
    '[fd00::1234]',
    '[fe80::1]',
  ])
    rejects(marker, /내부 네트워크/);
  checkUnit({ ...unit, brief: 'https://docs.example.org links and 172.32.1.1' });
});

test('reject confidentiality markings, sensitive paths and invisible controls without exposing text', () => {
  for (const marker of [
    'STRICTLY CONFIDENTIAL',
    'internal-use only',
    'Do Not Distribute',
    '대외비',
    '사내 전용',
    '회사 기밀',
    '외부 전송 금지',
  ])
    rejects(marker, /비공개 표시/);
  for (const name of [
    '.env.local',
    'config/prod.ts',
    'keys/apiKey.ts',
    'docs/customerData.md',
    'data/고객목록.ts',
    'private/fixture.js',
    'docs/\u202eabc.md',
    'foo@sample.invalid.md',
  ]) {
    assert.throws(
      () => checkUnit({ ...unit, files: [{ ...safe, name }] }),
      (err) => err.message.includes('전송 차단') && !err.message.includes(name)
    );
  }
  for (const c of ['\u202e', '\u2068', '\u061c', '\u200b', '\0'])
    rejects('test' + c + 'end', /방향 제어/);
});

test('reject malformed, sparse and oversized units before scanning unbounded text', () => {
  for (const bad of [
    null,
    {},
    { ...unit, brief: '' },
    { ...unit, brief: ' ' },
    { ...unit, brief: 'a'.repeat(601) },
    { ...unit, domain: ['acme.example'] },
    { ...unit, files: [] },
    { ...unit, files: Array(8) },
    { ...unit, files: Array(9).fill(safe) },
    { ...unit, files: [null] },
    { ...unit, files: [{ name: 'test.ts', content: 1 }] },
    { ...unit, files: [{ ...safe, name: '../doc.md' }] },
    { ...unit, files: [{ ...safe, content: '가'.repeat(22000) }] },
    {
      ...unit,
      files: [
        { ...safe, content: 'a'.repeat(65536) },
        { name: 'b.ts', content: 'a'.repeat(32769) },
      ],
    },
  ])
    assert.throws(() => checkUnit(bad), /공개 지시/);
  checkUnit({
    ...unit,
    files: [
      { ...safe, content: 'eyJ-'.repeat(16384) },
      { name: 'b.ts', content: ' '.repeat(32768) },
    ],
  });
});
