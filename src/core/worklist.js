// Shared deterministic projection. Never pass a workspace or an event payload to other renderers.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('./lens.js'),
      require('./criteria.js'),
      require('./oversight.js')
    );
  else root.WeaveWork = build(root.WeaveLens, root.WeaveCriteria, root.WeaveChecks);
})(globalThis, function (lens, C, O) {
  'use strict';
  const limit = 5;
  function attention(s, run) {
    const result = (rank, label, target, detail) => ({ rank, label, target, detail });
    if (s.active && s.phase === 'approval')
      return result(0, '권한 확인', 'term', '터미널에서 요청 내용과 대상 경로를 확인하세요.');
    if (s.problem || s.phase === 'failed')
      return result(1, '세션 점검', 'term', '세션 연결과 마지막 오류를 확인하세요.');
    if (s.flight?.armed && ['cooldown', 'parking', 'parked', 'waking'].includes(s.flight.status))
      return result(
        2,
        s.flight.status === 'waking' ? '재개 확인' : '초기화 대기',
        'monitor',
        '구독 여유와 자동 복귀 시점을 확인하세요.'
      );
    if (s.flight?.enabled && ['limited', 'wait'].includes(s.flight.view?.level))
      return result(1, '한도 주의', 'monitor', '진행 지점과 구독 한도를 확인하세요.');
    if (run?.team && run.awaiting)
      return result(1, '배정 확인', 'board', 'Claude의 파일 배정과 검토 기준을 확인하세요.');
    if (run?.status === 'failed')
      return result(1, '위임 중단', 'board', '위임 중 중단된 단계와 원인을 확인하세요.');
    if (run?.status === 'ready' && !run.applied && run.stale)
      return result(
        1,
        '기준 변경',
        'board',
        '검토 이후 원본이 바뀌었습니다. 변경 범위를 다시 확인하세요.'
      );
    const recent = s.events.filter((e) => e.seq >= (s.coach?.since || 1));
    if (s.active && lens.signal(recent).failures)
      return result(
        1,
        '실패 단서',
        'monitor',
        '최근 턴에 실패 기록이 있습니다. 출력과 재실행 결과를 대조하세요.'
      );
    const issue = O.attention(s);
    if (issue)
      return result(1, issue, 'validation', '최근 검증 결과와 대상 코드의 상태를 확인하세요.');
    if (s.checks?.[0]?.status === 'running')
      return result(4, '검증 중', 'validation', '검증 진행 상황을 확인하세요.');
    if (run?.status === 'ready' && !run.applied) {
      if (run.verdict === 'block' || !run.patchOK)
        return result(1, '적용 차단', 'board', '검토 근거와 적용 조건을 확인하세요.');
      if (O.gate(s, run))
        return result(2, '비교 검증 필요', 'board', '같은 테스트로 원본과 변경안을 비교하세요.');
      return result(2, '변경안 검토', 'board', '원본과 변경안을 대조한 뒤 적용 여부를 결정하세요.');
    }
    const gap = C.summary(s);
    if (gap.blocked)
      return result(2, '기준 막힘', 'criteria', '막힌 완료 기준과 남은 조건을 확인하세요.');
    if (gap.stale)
      return result(2, '근거 재확인', 'criteria', '기준을 확인한 뒤 작업 상태가 바뀌었습니다.');
    if (s.coach?.result?.decision === 'human')
      return result(2, '판단 요청', 'monitor', 'AI가 직접 판단할 항목을 제시했습니다.');
    if (
      s.helpers?.some((h) => h.status === 'running') ||
      run?.status === 'running' ||
      s.coach?.status === 'working'
    )
      return result(
        4,
        '분석 중',
        run?.status === 'running' ? 'board' : 'monitor',
        '진행 중인 분석을 확인할 수 있습니다.'
      );
    if (s.active && s.phase === 'busy')
      return result(4, '작업 중', 'monitor', '최근 출력을 확인할 수 있습니다.');
    if (s.active && (!s.seen || s.observerMuted))
      return result(4, '터미널 연결', 'term', 'Hooks가 연결되지 않아 작업 단계를 알 수 없습니다.');
    const review = s.events.findLast((e) => e.kind === 'ReviewDone' || e.kind === 'ReviewFailed');
    if (review && review.seq > s.read)
      return result(
        3,
        review.kind === 'ReviewDone' ? '검토 도착' : '검토 오류',
        'review',
        '마지막 독립 검토 기록을 확인하세요.'
      );
    if (s.tasks?.some((t) => !t.waiting))
      return result(3, '이어 할 일', 'tasks', '남겨 둔 다음 행동을 확인하세요.');
    if (s.tasks?.length)
      return result(5, '응답 대기', 'tasks', '대기 조건과 후속 업무를 확인하세요.');
    return s.active
      ? result(5, '입력 대기', 'term', '핵심 세션에서 계속하세요.')
      : result(6, '세션 대기', 'term', '세션을 시작하거나 기존 작업을 이어가세요.');
  }
  function entry(id, s, run, away) {
    return {
      id,
      name: s.name,
      ...(s.provider === 'codex' ? { provider: 'codex' } : {}),
      ...attention(s, run),
      count: s.tasks?.length || 0,
      active: !!s.active,
      briefing: s.coach?.status === 'working',
      delta: Number.isSafeInteger(away) ? Math.max(0, s.seq - away) : 0,
      reserved:
        (s.remaining || 0) +
        (s.coach?.remaining || 0) +
        Number(!!s.coach?.investigation) +
        (s.flight?.remaining || 0) +
        (s.flight?.wakesLeft || 0),
    };
  }
  function changes(s, since) {
    const rows = s.events.filter((e) => e.seq > since);
    const count = Math.max(0, s.seq - since);
    const types = { edits: 0, failures: 0, turns: 0, reviews: 0 };
    for (const e of rows) {
      if (e.nested) continue;
      if (
        e.kind === 'PostToolUse' &&
        ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(e.tool)
      )
        types.edits++;
      if (['PostToolUseFailure', 'StopFailure', 'ReviewFailed'].includes(e.kind)) types.failures++;
      if (e.kind === 'Stop') types.turns++;
      if (e.kind === 'ReviewDone') types.reviews++;
    }
    return { count, partial: rows.length < count, ...types };
  }

  // An item has no executable form. Finishing it is a local acknowledgement only.
  function field(v, max) {
    if (
      typeof v !== 'string' ||
      v.length > max ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(v)
    )
      throw Error('입력 길이 또는 제어 문자를 확인하세요.');
    return v.trim().replace(/\s+/g, ' ');
  }
  function clean(t) {
    const title = field(t.title, 140);
    if (
      !title ||
      !/^[a-z0-9-]{1,50}$/.test(t.id) ||
      typeof t.id !== 'string' ||
      typeof t.waiting !== 'boolean' ||
      !Number.isSafeInteger(t.seq) ||
      t.seq < 0 ||
      !Number.isSafeInteger(t.at) ||
      t.at < 0
    )
      throw Error('업무 기록을 확인하세요.');
    return {
      id: t.id,
      title,
      reason: field(t.reason, 280),
      waiting: t.waiting,
      seq: t.seq,
      at: t.at,
    };
  }
  function restore(rows = []) {
    if (
      !Array.isArray(rows) ||
      rows.length > 24 ||
      new Set(rows.map((i) => i.id)).size !== rows.length
    )
      throw Error('업무 기록을 확인하세요.');
    return rows.map(clean);
  }
  function modify(s, command, createId, now = Date.now()) {
    const tasks = restore(s.tasks);
    const { op, id } = command;
    const i = tasks.findIndex((t) => t.id === id);
    if (op === 'add') {
      if (tasks.length >= 24)
        throw Error('업무를 완료하거나 정리한 뒤 추가하세요. 최대 24건입니다.');
      tasks.unshift(clean({ ...command, id: createId(), seq: s.seq, at: now }));
    } else {
      if (i < 0) throw Error('이미 변경된 항목입니다. 목록을 다시 확인하세요.');
      const [item] = tasks.splice(i, 1);
      if (op === 'edit') tasks.splice(i, 0, clean({ ...command, id, seq: s.seq, at: now }));
      else if (op === 'first') tasks.unshift({ ...item, waiting: false });
      else if (op === 'done') return { tasks, message: '업무 완료 · ' + item.title };
      else if (op !== 'remove') throw Error('알 수 없는 업무 동작입니다.');
    }
    return { tasks };
  }
  return { attention, entry, limit, changes, modify, restore };
});
