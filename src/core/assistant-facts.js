// Only fixed descriptions and counts may enter the shared conversation.
// key stays on the host. Equal counts alone are not proof of the same decision.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(require('./worklist.js'), require('./criteria.js'), require('./share.js'));
  else root.WeaveAssistantFacts = build(root.WeaveWork, root.WeaveCriteria, root.WeaveShare);
})(globalThis, function (W, C, Share) {
  'use strict';
  const option = (id, title, detail) => ({ id, title, detail });
  const evidence = option(
    'evidence',
    '근거 대조',
    '근거 지도에서 판단과 검증 기록의 연결을 확인합니다.'
  );
  const reproduce = option(
    'reproduce',
    '재현 먼저',
    '수정 없이 실패 조건과 원인을 좁히는 요청문을 준비합니다.'
  );
  const inspect = option(
    'validation',
    '검증 범위 확인',
    '대상 파일과 누락된 검사를 확인한 뒤 재실행을 결정합니다.'
  );
  const criteria = option(
    'criteria',
    '완료 기준 점검',
    '막힌 조건과 아직 확인하지 않은 항목을 구분합니다.'
  );
  const plan = option('plan', '계획만 요청', '변경 전 대안과 예상 영향만 묻는 초안을 준비합니다.');
  const pilot = option(
    'director',
    '위임 범위 검토',
    '허용할 작업과 중단 조건, 남은 호출을 확인합니다.'
  );

  function options(item, gap) {
    if (item.id === 'approval')
      return [
        option('term', '권한 원문 확인', '요청된 동작과 경로는 PC에서 직접 판단합니다.'),
        evidence,
      ];
    if (['tool', 'validation', 'reviewFailed', 'testError', 'testStale'].includes(item.id))
      return [inspect, reproduce, evidence];
    if (item.target === 'board')
      return [option('board', '변경안 비교', '원본과 제안, 반려 사유를 대조합니다.'), inspect, plan];
    if (item.target === 'director' || item.target === 'flight')
      return [
        item.target === 'director'
          ? pilot
          : option('flight', '세션 한도 확인', '재개 조건과 사용량을 확인합니다.'),
        evidence,
        plan,
      ];
    if (gap.blocked || gap.stale) return [criteria, reproduce, evidence];
    if (item.id === 'failed' || item.id === 'expired')
      return [option('term', '터미널 확인', '마지막 응답과 연결 상태를 살핍니다.'), plan, evidence];
    return [gap.total ? criteria : plan, evidence, pilot];
  }

  function project(state, run, now = Date.now()) {
    const timedOut =
      state.provider === 'codex' &&
      state.phase === 'approval' &&
      state.pendingPermissionUntil > 0 &&
      state.pendingPermissionUntil <= now;
    const s = timedOut ? { ...state, phase: 'checking' } : state;
    const entry = W.entry('current', s, run, undefined, now);
    const queue = W.queue([entry]);
    if (timedOut) {
      entry.label = '권한 요청 기한 지남';
      queue.unshift({
        id: 'expired',
        level: 'risk',
        title: '권한 요청 상태 확인',
        target: 'term',
        detail: '권한 요청 기한이 지났습니다. PC에서 처리 결과와 현재 세션을 확인하세요.',
      });
    }
    const first = queue[0] || { title: entry.label, detail: entry.detail, target: entry.target };
    const gap = C.summary(s);
    const events = (s.events || []).filter(
      (e) => (e.provider || 'claude') === (s.provider || 'claude')
    );
    const last = W.digest({ seq: s.seq || 0, events }, s.read || 0).steps.at(-1);
    const d = s.director;
    const deadline = entry.permissionUntil > now ? entry.permissionUntil : null;
    const check = Share.testSummary(s);
    const rows = [
      gap.total ? '완료 기준 · ' + gap.text : '등록한 완료 기준 없음',
      '최근 검증 · ' + check,
    ];
    if (entry.pilot) {
      const p = entry.pilot;
      rows.push(
        '위임 · ' +
          W.pilotLabel(p.stage) +
          (p.returning
            ? ' · 자동 후속 없음 · 미사용 ' + p.left + '회'
            : p.until > now
              ? ' · 판단 포함 ' + p.left + '회 남음'
              : ' · 남은 승인 확인 필요')
      );
    }
    if (last) rows.push('미확인 기록 · ' + last.label + ' · ' + last.detail);
    if (queue.length > 1)
      rows.push(
        '이어서 확인 · ' +
          queue
            .slice(1, 4)
            .map((r) => r.title)
            .join(', ')
      );
    const summary = gap.total
      ? '완료 기준 ' + gap.total + '개 중 ' + gap.verified + '개를 확인했어요.'
      : '아직 등록된 완료 기준이 없어요.';
    const key = JSON.stringify([
      s.provider,
      s.session,
      s.pendingPermissionId,
      s.goal,
      d?.revision,
      d?.until,
      entry.pilot?.handback,
      entry.pilot?.returning,
      s.criteria?.map((c) => [c.id, c.seq, c.status]),
      s.checks?.[0]?.id,
      s.checks?.[0]?.time,
      s.tasks?.map((t) => [t.id, t.seq, t.waiting]),
      run?.id,
      run?.round,
      run?.checkId,
      queue.map((r) => r.id),
      events.findLast((e) => !(e.nested && e.kind === 'PostToolUse' && e.tool === 'Read'))?.seq,
    ]);
    return {
      key,
      deadline,
      evidence: rows,
      progress: { done: gap.verified, total: gap.total },
      phase: (s.provider === 'codex' ? 'Codex' : 'Claude') + ' · ' + entry.label,
      tone: first.level === 'risk' ? 'risk' : queue.length ? 'warn' : 'calm',
      headline: queue.length
        ? first.title + '부터 살펴보세요'
        : gap.complete
          ? '등록된 기준을 모두 확인했어요'
          : entry.label,
      summary: timedOut
        ? first.detail
        : deadline
          ? '권한 요청에 기한이 있어요. PC에서 직접 확인하세요.'
          : summary,
      advice: first.detail,
      choices: options(first, gap),
    };
  }
  return { project };
});
