'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { since } = require('../src/desk/ui/since.js');

const T = Date.parse('2026-12-22T05:00:00Z');
const min = (n) => T + n * 60000;
const item = (n, kind, more) => ({ id: n * 10 + ':0', at: min(n), kind, ...more });
const items = [
  item(1, 'say', { text: '봤던 말' }),
  item(5, 'me', { text: '다른 창에서 한 말' }),
  item(6, 'tool', { family: 'edit', target: 'a.cpp', state: 'ok' }),
  item(7, 'tool', { family: 'edit', target: 'a.cpp', state: 'ok' }),
  item(8, 'tool', { family: 'edit', target: 'b.md', state: 'denied' }),
  item(9, 'tool', { family: 'shell', target: 'x', state: 'failed' }),
  item(10, 'agent', { state: 'ok' }),
  item(11, 'say', { report: true, text: '끝' }),
  item(12, 'ask', { state: 'run' }),
];
const steps = [
  { off: 10, at: min(1), kind: 'report', text: '옛 보고' },
  { off: 50, at: min(5), kind: 'me', text: '다른 창에서 한 말' },
  { off: 110, at: min(11), kind: 'report', text: '원인을 찾았습니다' },
];

test('what came while away is counted from the moment reading stopped', () => {
  const s = since({ steps, items, seen: min(3), now: min(45) });
  assert.deepEqual({ ...s, away: s.away / 60000 }, { away: 42, seen: min(3), first: { off: 60, at: min(6) }, reports: ['원인을 찾았습니다'], files: ['a.cpp'], part: false, failed: 1, asks: 1, agents: 1, ends: 0 });
});

test('no news, no line', () => {
  // A short look elsewhere, a session never seen before, nothing new, and only
  // the person's own words from another window.
  assert.equal(since({ steps, items, seen: min(3), now: min(3) + 60000 }), null);
  assert.equal(since({ steps, items, seen: 0, now: min(45) }), null);
  assert.equal(since({ steps, items, seen: min(20), now: min(45) }), null);
  assert.equal(since({ steps: steps.slice(0, 2), items: items.slice(0, 2), seen: min(3), now: min(45) }), null);
});

test('a long absence starts before what the lane holds, and says so', () => {
  const s = since({ steps, items: items.slice(7), from: 90, seen: min(3), now: min(45) });
  assert.equal(s.part, true);
  // The outline reaches further back than the lane.
  const far = since({ steps: [{ off: 20, at: min(4), kind: 'report', text: '먼저 온 보고' }, ...steps.slice(1)], items: items.slice(7), from: 90, seen: min(3), now: min(45) });
  assert.deepEqual(far.first, { off: 20, at: min(4) });
});

const { over } = require('../src/desk/ui/over.js');
const tab = (key, state, more = {}) => ({ key, now: { state, since: 10, open: [] }, asked: 5, ...more });

test('whoever needs the person stands on top, the longest waiting first', () => {
  const list = [tab('쉼', 'done', { asked: 9 }), tab('일', 'work'), tab('닫힘', 'closed'), tab('끝', 'done', { unseen: true }), tab('늦은 질문', 'wait', { now: { state: 'wait', since: 30 } }), tab('먼저 온 질문', 'wait', { now: { state: 'wait', since: 20 } }), tab('한도', 'halt')];
  assert.deepEqual(over.order(list).map((t) => t.key), ['먼저 온 질문', '늦은 질문', '한도', '끝', '일', '쉼', '닫힘']);
});

test('an answer from before the last words is not shown as their answer', () => {
  const told = { at: 20, text: '옛 보고' };
  assert.equal(over.came(tab('a', 'done', { said: { at: 10 }, told })), '옛 보고');
  assert.equal(over.came(tab('a', 'done', { said: { at: 30 }, told })), '');
  assert.equal(over.came(tab('a', 'work', { said: { at: 30 }, told, now: { state: 'work', open: [{ name: 'Bash', target: '시험' }] } })), '지금 Bash 시험');
  const doing = { at: 40, text: '원인을 좁히는 중' };
  assert.equal(over.came(tab('a', 'work', { said: { at: 30 }, told, doing })), '원인을 좁히는 중');
  assert.equal(over.came(tab('a', 'work', { said: { at: 50 }, told, doing })), '');
  assert.equal(over.came(tab('a', 'done', { said: { at: 10 }, told, away: { at: 25, text: '요약' } })), '요약');
  assert.equal(over.came(tab('a', 'done', { said: { at: 30 }, told, away: { at: 25, text: '옛 요약' } })), '');
  assert.equal(over.came(tab('a', 'wait', { told }), '배포할까요?'), '배포할까요?');
});

test('a question shows what there is to choose from', () => {
  const ask = { kind: 'question', steps: { of: 3, done: 1 }, questions: [{ question: '어디에?', many: true, options: [{ label: '서버' }, { label: '문서' }] }] };
  assert.equal(over.picks(ask), '1 서버   2 문서 · 여러 개 고르기 · 물음 3개 가운데 1개 답함');
  assert.equal(over.picks({ kind: 'question', questions: [{ question: 'a', options: [{ label: '예' }] }] }), '1 예');
  assert.deepEqual([over.picks({ kind: 'permission', tool: 'Bash' }), over.picks(undefined)], ['', '']);
});
