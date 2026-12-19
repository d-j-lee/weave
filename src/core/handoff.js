// Deliberately project metadata only. Terminal, diff and helper output never enter this text.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('./worklist.js'),
      require('./criteria.js'),
      require('./oversight.js')
    );
  else root.WeaveHandoff = build(root.WeaveWork, root.WeaveCriteria, root.WeaveChecks);
})(globalThis, function (W, C, O) {
  'use strict';
  const line = (s, n = 300) =>
    String(s || '')
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .trim()
      .slice(0, n);
  function plan(s) {
    const tasks = s.tasks || [];
    const next = tasks.find((t) => !t.waiting),
      waiting = tasks.find((t) => t.waiting);
    const note = s.events.findLast((e) => e.kind === 'Note' && !e.nested && e.message);
    const rows = [];
    if (note) rows.push(['최근 판단', line(note.message, 800)]);
    for (const [k, t] of [
      ['이어 할 일', next],
      ['응답 대기', waiting],
    ]) {
      if (t) rows.push([k, [line(t.title), line(t.reason)].filter(Boolean).join(' · ')]);
    }
    const extra = tasks.length - Number(!!next) - Number(!!waiting);
    if (extra) rows.push(['다른 할 일', extra + '건']);
    return rows;
  }
  function draft(s, repo, screen, review, example = false) {
    const d = W.changes(s, s.read),
      pieces = [];
    const add = (k, v) => {
      if (v) pieces.push(k + ' · ' + v);
    };
    add(example ? '예시 프로젝트' : '프로젝트', line(s.name));
    add('목표', line(s.goal));
    const outline = C.outline(s);
    if (outline) pieces.push(outline);
    add(
      '세션',
      !s.active
        ? '연결 종료 또는 시작 전'
        : s.phase === 'approval'
          ? '권한 확인 필요'
          : s.phase === 'failed'
            ? '세션 점검 필요'
            : !s.seen || s.observerMuted
              ? '터미널 연결, 세부 상태 미확인'
              : s.phase === 'ready'
                ? '입력 대기'
                : '작업 중'
    );
    add(
      '직전 확인 이후',
      d.count +
        '건' +
        (d.partial ? ' (보존된 기록만 집계)' : '') +
        ' · 편집 ' +
        d.edits +
        '회 · 턴 종료 ' +
        d.turns +
        '회 · 실패 기록 ' +
        d.failures +
        '건 · 검토 완료 ' +
        d.reviews +
        '건'
    );
    if (screen) {
      add(
        '최근 터미널 표시',
        '검증 ' +
          screen.checks +
          '개 · 실패 단서 ' +
          screen.failed +
          '개 · 통과 표시 ' +
          screen.passed +
          '개'
      );
    }
    add(
      'Git',
      repo.info || !repo.branch
        ? '상태 미확인'
        : line(repo.branch, 140) + ' · 변경 ' + repo.files.length + '개 파일'
    );
    add('위임 검토', line(review, 30));
    const check = s.checks?.[0];
    if (check)
      add(
        (example ? '예시 ' : '') + (check.runId ? '변경안 비교' : '작업 트리 검증'),
        O.summary(check) +
          ' · ' +
          check.names.length +
          '개 파일 · ' +
          check.target.slice(0, 10) +
          (O.scope(s) ? ' · ' + O.scope(s) : '')
      );
    for (const [k, v] of plan(s)) add(k, v);
    add('확인 필요', '화면 표시와 검토 의견은 실제 테스트 결과와 따로 대조하세요.');
    return pieces.join('\n');
  }
  return { plan, draft };
});
