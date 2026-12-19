'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { plan, draft } = require('../src/core/handoff.js');
function session() {
  return {
    name: 'ledger-api',
    goal: '중복 결제 방지',
    active: true,
    seen: true,
    phase: 'ready',
    cwd: 'DO_NOT_INCLUDE',
    session: 'DO_NOT_INCLUDE',
    terminal: 'DO_NOT_INCLUDE',
    read: 1,
    seq: 5,
    events: [
      { seq: 1, kind: 'UserPromptSubmit', message: 'DO_NOT_INCLUDE' },
      { seq: 2, kind: 'PostToolUse', tool: 'Edit', message: 'DO_NOT_INCLUDE' },
      { seq: 3, kind: 'PostToolUseFailure', tool: 'Bash' },
      { seq: 4, kind: 'Note', message: '외부 계약은 그대로 유지' },
      { seq: 5, kind: 'Stop' },
    ],
    helpers: [{ result: 'DO_NOT_INCLUDE' }],
    coach: { result: { draft: 'DO_NOT_INCLUDE' } },
    tasks: [
      { title: '승인 요청', waiting: true, reason: '계약 확인 대기' },
      { title: '회귀 검사', reason: '두 노드에서 재현', waiting: false },
    ],
  };
}
const repo = { branch: 'feat/ledger', files: [{ name: 'DO_NOT_INCLUDE', diff: 'DO_NOT_INCLUDE' }] };
test('handoff contains only selected metadata, hand-written decisions and bounded counts', () => {
  const s = session(),
    before = structuredClone(s);
  const text = draft(
    s,
    repo,
    { checks: 1, failed: 1, passed: 0, command: 'DO_NOT_INCLUDE' },
    '적용 차단'
  );
  assert.doesNotMatch(text, /DO_NOT_INCLUDE/);
  for (const item of [
    '외부 계약은 그대로 유지',
    '실패 단서 1개',
    '변경 1개 파일',
    '실패 기록 1건',
    '적용 차단',
    '두 노드에서 재현',
    '계약 확인 대기',
  ])
    assert(text.includes(item), item);
  assert.deepEqual(s, before);
});
test('omitted history, nested events, unavailable Git and paused observation remain distinguishable', () => {
  const s = session();
  s.events = s.events.slice(2);
  s.events[0].nested = true;
  s.events.push({ seq: 6, nested: true, kind: 'Note', message: 'child note' });
  s.seq = 6;
  const text = draft(s, { info: 'git error', files: [] }, null, '', true);
  assert.match(text, /보존된 기록만 집계/);
  assert.match(text, /실패 기록 0건/);
  assert.match(text, /상태 미확인/);
  assert.match(text, /예시 프로젝트/);
  assert.doesNotMatch(text, /child note|터미널 표시|git error/);
});
test('next action and waiting condition stay independent, overflow is counted', () => {
  const s = session();
  s.tasks.unshift({ title: '선행 확인', waiting: true });
  assert.deepEqual(
    plan(s).map((r) => r[0]),
    ['최근 판단', '이어 할 일', '응답 대기', '다른 할 일']
  );
  assert.equal(plan(s)[2][1], '선행 확인');
  assert.equal(plan(s)[3][1], '1건');
  assert.deepEqual(plan({ events: [], tasks: [] }), []);
});
test('approval state stays explicit, multi-line text cannot inject new fields', () => {
  const s = session();
  s.phase = 'approval';
  s.goal = '목표\n추가 텍스트\u202e';
  const text = draft(s, repo, null, '');
  assert.match(text, /권한 확인 필요/);
  assert.doesNotMatch(text, /\n추가|\u202e/);
  assert.match(text, /목표 추가 텍스트/);
});
