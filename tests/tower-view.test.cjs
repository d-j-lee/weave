'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { invitation } = require('../src/core/tower-view.cjs');
const { url } = require('../src/core/policy.cjs');

const ticket = 'A1-_'.repeat(8);
const origin = 'http://127.0.0.1:8123';
const link = origin + '/#ticket=' + ticket;
const pad = '&next=%2Fpad';
const refused = (value) =>
  assert.throws(
    () => invitation(value),
    (error) => !error.message.includes(ticket) && !error.message.includes('http')
  );

test('only Tower page invitations land on the pad, without relaxing the HTTPS reader', () => {
  assert.equal(invitation(link), link + pad);
  assert.equal(invitation(link + pad), link + pad);
  assert.equal(invitation(link.replace('8123', '65535')), link.replace('8123', '65535') + pad);
  assert.throws(() => url(link), /HTTPS/);
  assert.throws(() => url(link + pad), /HTTPS/);
});

test('the exact printed loopback address and explicit port are required before URL normalization', () => {
  for (const host of [
    'localhost', '[::1]', '127.0.0.2', '127.1', '2130706433', '0x7f000001', '127.0.00.1',
    '127.0.0.1.', '127.0.0.1@host', 'name:secret@127.0.0.1', '@127.0.0.1', '%31%32%37.0.0.1',
    '127.0.\n0.1', '127.0.0.1\\@host', '192.168.0.1', '0.0.0.0',
  ]) refused(link.replace('127.0.0.1', host));
  for (const port of ['', ':0', ':0001', ':08123', ':65536', ':888888', ':+8123', ':8\t123', ':8.1'])
    refused(link.replace(':8123', port));
  for (const scheme of ['file', 'https', 'HTTP', 'javascript', 'ws']) refused(link.replace('http', scheme));
});

test('a token, terminal ticket, query or additional destination cannot be pasted as a page link', () => {
  for (const value of [
    null, false, {}, [link], 8123, ticket, ' ' + link, link + '\n', link + '\0', link + '#', link + '=',
    link.slice(0, -1), link + 'a', link.slice(0, -1) + '/', link.slice(0, -1) + '+',
    link.replace('/#', '#'), link.replace('/#', '/?q=1#'), link.replace('/#', '/pad#'),
    link.replace('/#', '/a/../#'), link.replace('/#', '/?'), link.replace('#ticket', '#token'),
    link + '&ticket=' + ticket, link + '&token=' + ticket, link + '&next=/pad', link + '&next=%2F',
    link + '&next=%2fpad', link + pad + pad, link + pad + '&', link + pad + '%2Fmore',
  ]) refused(value);
});
