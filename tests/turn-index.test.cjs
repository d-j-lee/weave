'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/core/lens.js');
const S = require('../src/core/story.js');
const index = (lines) => S.build(L.digest(lines)).turns.map(S.outline);
const log = (n) => Array.from({ length: n }, (_, i) => 'detail-' + i);

test('Codex trailers preserve the failure even after a positive line and separate output from the next response', () => {
  const lines = [
    '❯ 상태 확인',
    '$ npm test',
    'PASS 9 passed',
    '↳ completed · 7',
    '테스트 재실행이 필요합니다. 진행할까요?',
    '편집 · src/index.ts',
    '파일 검증은 보류합니다.',
  ];
  const groups = L.digest(lines);
  assert.deepEqual(
    groups.map((g) => g.kind),
    ['ask', 'test', 'reply', 'edit', 'reply']
  );
  const [row] = index(lines);
  assert.equal(row.turn.checks, 1);
  assert.equal(row.turn.failed, 1);
  assert.equal(row.turn.passed, 0);
  assert.equal(row.failure.id, 2);
  assert.equal(row.failure.main, '명령 종료 코드 7');
  assert.equal(row.cue.cue, '파일 검증은 보류합니다.');
  assert.equal(row.edit.id, 6);
  assert.deepEqual(row.edit.paths, []);
  const signal = L.assess({ active: true, phase: 'ready', goal: '실행' }, groups, L.defaults());
  assert.equal(signal.code, 'risk');
  assert.equal(L.shade('↳ completed · 0'), '');
  for (const status of ['completed · -1', 'failed', 'declined', 'cancelled', 'interrupted'])
    assert.equal(L.shade('↳ ' + status), 'neg', status);
  assert.equal(L.shade('↳ completed · 1 does not match'), '');
});

test('signals across long command chunks compare the exact invocation, even when retrying in a later turn', () => {
  const cmd = '● Bash(npm test -- payment)';
  const lines = [
    '❯ 재현',
    cmd,
    ...log(155),
    'FAIL key',
    'Expected 1',
    'Received 2',
    ...log(141),
    'PASS unrelated',
    '❯ 재검증',
    cmd,
    ...log(192),
    'PASS fixed',
    '● 테스트 환경은 달라졌습니다.',
  ];
  const [a, b] = index(lines);
  assert.equal(a.turn.checks, 1);
  assert.equal(a.turn.failed, 1);
  assert.equal(a.turn.passed, 0);
  assert.equal(a.retry, undefined);
  assert.equal(a.failure.measure, '기대 1 / 실제 2');
  assert.equal(b.retry.cmd, 'npm test -- payment');
  assert.equal(b.retry.before, a.failure.id);
  assert.equal(b.retry.change, '실패 → 통과 표시');
  assert.equal(b.retry.id, b.check.id);
  assert.ok(b.retry.id > b.turn.first + 1);
  const [, different] = index(
    lines.map((l, i) => (l === cmd && i > 10 ? '● Bash(npm test -- cache)' : l))
  );
  assert.equal(different.retry, undefined);
});

test('a rewritten or expired command cannot transfer its failure to a later chunk using old line IDs', () => {
  const lines = ['❯ 처음', '$ npm test', ...log(130), 'FAIL 2', '❯ 재실행', '$ npm test', 'PASS 4'];
  const read = L.reader(),
    build = S.reader();
  const before = build(read(lines));
  assert.equal(S.outline(before.turns.at(-1)).retry.before, 122);
  for (const redraw of [
    lines.slice(121),
    lines.slice(1),
    lines.map((l, i) => (i === 1 ? '$ other test' : l)),
    lines.slice(100),
    lines.slice(-3),
  ]) {
    const groups = read(redraw),
      next = build(groups);
    assert.deepEqual(groups, L.digest(redraw));
    assert.deepEqual(next, S.build(L.digest(redraw)));
    if (redraw[0] !== '$ npm test') assert.equal(S.outline(next.turns.at(-1)).retry, undefined);
  }
});

test('a multi-line response may carry an earlier caveat, never screen permission or a completion grant', () => {
  const lines = [
    '❯ 작업',
    '● 검증 중',
    '추가 권한을 허용할까요?',
    '● Read(module.js)',
    '● 작업 요약입니다.',
  ];
  const [entry] = index(lines);
  assert.equal(entry.cue.id, 2);
  assert.equal(entry.cue.cue, '추가 권한을 허용할까요?');
  assert.equal(entry.reply.id, 5);
  assert.equal(entry.failure, undefined);
  assert.equal(L.assess({ active: true, phase: 'ready' }, L.digest(lines), L.defaults()).code, 'quiet');
  assert.equal(
    L.assess({ active: true, phase: 'approval' }, L.digest(lines), L.defaults()).code,
    'hold'
  );
  assert.ok(!JSON.stringify(entry).includes('"approval"'));
  assert.ok(!JSON.stringify(entry).includes('"lines"'));
  const [bounded] = index(['❯ 작업', '● 보류 ' + '가'.repeat(5000)]);
  assert.ok(bounded.cue.cue.length <= 138);
});
