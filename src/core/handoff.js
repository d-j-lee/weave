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
      .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\p{Bidi_Control}]/gu, ' ')
      .trim()
      .slice(0, n)
      .toWellFormed();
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
        : s.phase === 'approval' || s.pendingPermission
          ? '권한 확인 필요'
          : s.phase === 'failed' || s.problem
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
    const check = latest(s);
    if (check === null) add('최근 검증', '판정 근거 미확인');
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
  // This key is kept inside the private modal and never sent or exported.
  function boundary(s) {
    const r = s.routing;
    return JSON.stringify([
      s.cwd,
      s.provider,
      s.session,
      r?.scope,
      r?.epoch,
      r?.kind,
      r?.custom,
      r?.domain,
      s.provider === 'codex' && s.account?.state,
    ]);
  }
  function changes(s, run) {
    const d = s.director,
      x = s.checks?.[0];
    return {
      목표: s.goal,
      '완료 기준': JSON.stringify(s.criteria?.map((c) => [c.id, c.title, c.status, c.reason, c.seq])),
      '할 일': JSON.stringify(s.tasks?.map((t) => [t.id, t.waiting, t.title, t.reason])),
      검증: JSON.stringify([x?.id, x?.status, x?.reviewed, s.testMatch]),
      '위임 검토': JSON.stringify([
        run?.id,
        run?.status,
        run?.awaiting,
        run?.stale,
        run?.applied,
        run?.archived,
      ]),
      세션: JSON.stringify([
        s.active,
        s.phase,
        !!s.problem,
        !!s.pendingPermission,
        s.seen,
        s.observerMuted,
      ]),
      개입: JSON.stringify([
        d?.revision,
        d?.armed,
        d?.busy,
        d?.needsReview,
        !!d?.interruption,
        d?.history?.[0]?.actor,
        d?.history?.[0]?.at,
        s.flight?.armed,
        s.flight?.status,
        quotaHold(s),
      ]),
      기록: JSON.stringify([s.seq, s.read]),
    };
  }
  // Compare metadata only. A normal redraw, meter tick or hidden terminal
  // chunk must not invalidate edits. The caller receives labels, not values.
  function watch(s, run) {
    const baseline = changes(s, run);
    return (current, latestRun) => {
      const latest = changes(current, latestRun);
      return Object.keys(baseline).filter((k) => baseline[k] !== latest[k]);
    };
  }
  function latest(s) {
    const x = s.checks?.[0];
    if (!x) return;
    try {
      const record = O.restore({ checks: [x] }).checks[0];
      if (x.status === 'running') {
        record.status = 'running';
        delete record.result;
        delete record.delta;
      }
      return record;
    } catch {
      return null;
    }
  }
  const stamp = (at) =>
    Number.isSafeInteger(at) && at > 0 && at < 253402300800000
      ? new Date(at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
      : '시각 미확인';
  function quotaHold(s) {
    return (
      !!(s.director?.armed || s.flight?.enabled) && ['limited', 'wait'].includes(s.flight?.view?.level)
    );
  }
  function followUp(s, x, gap) {
    const d = s.director;
    if (s.pendingPermission || s.phase === 'approval') return '권한 요청 범위를 직접 확인하세요.';
    if (s.problem || s.phase === 'failed') return '세션 연결 상태와 오류를 점검하세요.';
    if (d?.interruption) return '중복 실행 전에 변경 파일과 이전 작업 결과를 대조하세요.';
    if (s.phase === 'busy' || x?.status === 'running' || d?.busy)
      return '진행 중인 작업의 종료와 결과를 확인하세요.';
    if (x === null || (x && x.status !== 'passed')) return '검증 범위와 최신 실행 결과를 확인하세요.';
    if (x && s.testMatch !== 'target') return '통과한 사본과 현재 작업 파일을 대조하세요.';
    if (d?.needsReview) return '최근 개입 결과와 남은 완료 기준을 확인하세요.';
    if (gap.complete)
      return s.tasks?.length
        ? '완료 기준과 남은 업무의 범위를 대조하세요.'
        : '변경 범위와 인수 대상을 최종 확인하세요.';
    if (gap.blocked) return '막힌 기준의 선행 조건을 확인하세요.';
    return gap.hold || (gap.total ? '남은 기준의 근거를 확인하세요.' : '완료 기준을 정하세요.');
  }
  // Explicitly selected, private-only status block. Use fixed phrases and
  // bounded counts, never an instruction, model response, proof note or path.
  function checkpoint(s, { now = Date.now(), example = false } = {}) {
    const d = s.director,
      x = latest(s),
      gap = C.summary(s);
    const verified = (s.criteria || []).filter((c) => c.status === 'verified');
    const test = verified.filter((c) => c.proof).length;
    const file = verified.filter((c) => c.source).length;
    const lines = [
      '[' + (example ? '예시 ' : '') + '검증·개입 상태 · ' + stamp(now) + ']',
      '완료 기준 · ' + (gap.total ? gap.text : '미등록'),
      verified.length &&
        '확인 근거 · 테스트 연결 ' +
          test +
          '건 · 파일 연결 ' +
          file +
          '건 · 직접 판단 ' +
          (verified.length - test - file) +
          '건',
      '최근 검증 · ' +
        (x === null
          ? '판정 근거 미확인'
          : x
            ? O.excerpt({ checks: [x], testMatch: s.testMatch })
            : '미실행'),
    ];
    const actor = d?.history?.[0];
    if (actor?.actor === 'user' || actor?.actor === 'pilot')
      lines.push(
        '최근 판단 · ' + (actor.actor === 'user' ? '사용자' : '오토파일럿') + ' · ' + stamp(actor.at)
      );
    lines.push(
      '자동 개입 · ' +
        (d?.interruption
          ? '이전 위임 중단 · 결과 미확인'
          : d?.busy
            ? '프로젝트 판단 중'
            : d?.armed
              ? '프로젝트 위임 중'
              : s.flight?.armed
                ? '세션 자동 진행 예약 중'
                : d?.needsReview
                  ? '판단 결과 확인 필요'
                  : '프로젝트 위임 없음')
    );
    if (quotaHold(s)) lines.push('구독 한도 · 자동 진행 전 사용 여유와 저장된 진행 지점을 확인하세요.');
    lines.push('다음 확인 · ' + followUp(s, x, gap), '이 기록에는 실행 권한이 없습니다.');
    return lines.filter(Boolean).join('\n');
  }
  return { plan, draft, boundary, watch, checkpoint };
});
