// Local, read-only decision support. This projection has no bridge or model access.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('./criteria.js'),
      require('./oversight.js'),
      require('./worklist.js')
    );
  else root.WeaveFocus = build(root.WeaveCriteria, root.WeaveChecks, root.WeaveWork);
})(globalThis, (C, O, W) => {
  'use strict';
  const stages = ['목표', '탐색', '변경', '검증', '인계'];
  function project(s, turn, run, git, analysis) {
    const gap = C.summary(s),
      last = s.checks?.[0],
      warnings = O.attention(s);
    const waiting = s.active && s.phase === 'approval';
    const busy = last?.status === 'running';
    const reports = s.helpers.filter((h) => h.status === 'done');
    const current = run && !run.archived ? run : null;
    const needsReview = current && !current.applied && ['ready', 'failed'].includes(current.status);
    const reviewed =
      needsReview &&
      current.status === 'ready' &&
      current.verdict === 'clear' &&
      !current.stale &&
      current.patchOK;
    const gate = reviewed ? O.gate(s, current) : '';
    const rows = turn?.items || [];
    const match = (kind) => rows.findLast((i) => i.kind === kind);
    const evidence = [
      match('ask'),
      match('read'),
      match('edit'),
      rows.findLast((i) => i.mark === 'bad') || match('test'),
      null,
    ];
    const observed = [
      !!(s.goal || evidence[0]),
      !!evidence[1],
      !!(evidence[2] || git.files.length),
      !!(evidence[3] || last),
      false,
    ];
    const failed = analysis.code === 'risk';
    const atTest = warnings || busy || failed || observed[3] || gap.blocked || gap.stale;
    let index = atTest ? 3 : observed[2] ? 2 : observed[1] ? 1 : 0;
    let reason = '',
      target = '',
      cta = '';
    // No end-of-turn signal, passing process or written file can sign off the goal.
    if (waiting) {
      target = 'term';
      cta = '권한 요청 확인';
      reason = '권한 요청';
    } else if (s.problem) {
      target = 'term';
      cta = '환경 오류 확인';
      reason = '로컬 오류';
    } else if (current?.team && current.awaiting && current.status === 'running') {
      index = 2;
      target = 'board';
      cta = '배정안 검토';
      reason = '배정 확인';
    } else if (busy || warnings) {
      target = 'validation';
      cta = busy ? '진행 상황 보기' : '실행 결과 대조';
      reason = busy ? '검증 중' : warnings;
    } else if (failed) {
      target = analysis.target != null ? 'evidence' : 'term';
      cta = target === 'evidence' ? '근거 줄 보기' : '터미널에서 확인';
      reason = '실패 단서';
    } else if (s.active && s.phase === 'busy') {
      target = 'term';
      cta = '터미널에서 확인';
      reason = '진행 중';
      index = evidence[3] ? 3 : evidence[2] ? 2 : evidence[1] ? 1 : 0;
    } else if (needsReview) {
      index = reviewed ? 3 : 2;
      target = 'board';
      cta = gate ? '비교 조건 보기' : reviewed ? '변경안 검토' : '검토 의견 대조';
      reason = gate
        ? '비교 검증 필요'
        : current.stale
          ? '원본 변경'
          : current.status === 'failed'
            ? '위임 오류'
            : reviewed
              ? '검토 대기'
              : '검토 이견';
    } else if (gap.blocked || gap.stale) {
      target = 'criteria';
      cta = gap.blocked ? '막힌 기준 확인' : '근거 재확인';
      reason = gap.blocked ? '기준 막힘' : '재확인';
    } else if (gap.complete && gap.total) {
      index = 4;
      target = 'handoff';
      cta = '인계문 검토';
      reason = '기준 확인';
    } else if (last?.status === 'passed' && s.testMatch === 'target') {
      index = 3;
      target = 'criteria';
      cta = '완료 기준 대조';
      reason = '통과본 일치';
      if (!gap.total) {
        target = 'validation';
        cta = '검증 범위 보기';
      }
    } else if (!s.active) {
      target = 'term';
      cta = '시작 위치로 이동';
      reason = '세션 대기';
    } else if (observed[2]) {
      index = 3;
      target = 'validation';
      cta = '테스트 범위 확인';
      reason = '검증 대기';
    } else {
      target = 'term';
      cta = '터미널로 이동';
      reason = s.seen ? '입력 대기' : '연결 확인';
    }
    const links = stages.map((label, i) => ({
      label,
      observed: observed[i],
      now: i === index,
      target: ['goal', evidence[1] ? 'read' : 'search', 'git', 'validation', 'handoff'][i],
      source: evidence[i]?.id,
    }));
    const changes = W.changes(s, s.read || 0);
    // Keep a measured failure visible even after a session ends or a later screen prints PASS.
    const notice =
      priorityNotice(s, reason, gate, waiting) || (!failed && !waiting ? projectNotice(s) : null);
    const origin =
      notice?.origin ||
      (analysis.code === 'risk' || analysis.code === 'check' ? '터미널 분석' : '로컬 분석');
    const locked = waiting || !!s.problem || !!O.hold(s) || reason === '배정 확인';
    const blockDelivery =
      !s.active ||
      locked ||
      analysis.hold ||
      !analysis.ready ||
      ['human', 'wait'].includes(s.coach?.result?.decision);
    const overview = [
      { label: '변경 파일', amount: git.info ? '–' : git.files.length, target: 'git' },
      { label: '검토 완료', amount: reports.length, target: 'worker' },
      { label: '미확인 기록', amount: changes.count, target: 'recap' },
    ];
    // This summary consists of counts only, never filenames, task text or terminal output.
    const evidenceText = [
      turn
        ? [
            '최근 요청',
            turn.edit ? '변경 ' + turn.edit + '건' : '',
            turn.checks ? '검증 ' + turn.checks + '건' : '',
            turn.failed ? '실패 단서 ' + turn.failed + '건' : '',
          ]
            .filter(Boolean)
            .join(' · ')
        : '',
      last ? O.excerpt(s) : '',
      gap.total
        ? '완료 기준 ' +
          gap.verified +
          '/' +
          gap.total +
          ' 확인 · 막힘 ' +
          gap.blocked +
          '건 · 재확인 ' +
          gap.stale +
          '건'
        : '',
      reports.length ? '독립 검토 ' + reports.length + '건 도착' : '',
      needsReview
        ? '위임 변경안 · ' +
          (gate ? '비교 검증 필요' : reviewed ? '사용자 검토 필요' : '해결할 이견 또는 오류 있음')
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      index,
      links,
      target,
      cta,
      reason,
      overview,
      evidenceText,
      waiting,
      failed,
      changes,
      needsReview: !!needsReview,
      notice,
      origin,
      locked,
      blockDelivery,
    };
  }
  // Keep the decision rail aligned with the owner when no permission, verified
  // failure, assignment or terminal warning takes priority. No model text here.
  function projectNotice(s) {
    const d = s.director;
    if (!d) return null;
    const origin = '프로젝트 오토파일럿';
    if (d.interruption)
      return {
        origin,
        title: '이전 위임이 중단됐습니다',
        level: 'check',
        detail: '실행 권한을 해제했습니다. 마지막으로 차감된 요청의 결과를 대조하세요.',
        action: '목표 아래에서 중단 기록을 열어 재실행이 필요한지 확인하세요.',
      };
    if (d.armed && d.waiting)
      return {
        origin,
        title: '추가 호출 없이 대기 중입니다',
        level: 'quiet',
        detail: !O.budget(s).left
          ? '프로젝트 자동 호출 한도가 소진됐습니다.'
          : s.flight?.view?.level !== 'normal'
            ? s.flight?.view?.why || '최신 구독 사용량이 필요합니다.'
            : '진행 중인 작업이나 검증 결과를 기다립니다.',
        action: '새 근거가 확인되면 승인 범위에서 다시 판단합니다.',
      };
    if (d.armed && d.attached && s.phase === 'ready')
      return {
        origin,
        title: '직접 요청을 기다립니다',
        level: 'quiet',
        detail:
          '연결된 세션의 다음 요청을 입력하세요. 현재 대화에 새 지시를 자동으로 입력하지 않습니다.',
        action: '턴 종료 시 진행 근거와 한도를 다시 평가합니다.',
      };
    if (d.needsReview && !d.armed && !d.busy && !d.decision?.consensus)
      return {
        origin,
        title: '결과를 확인할 차례입니다',
        level: 'check',
        detail: '이번 위임이 끝났습니다. 자동 진행 종료만으로 완료 기준이 충족되지는 않습니다.',
        action: '터미널 출력과 개입 기록을 대조한 뒤 다음 판단을 남기세요.',
      };
    return null;
  }

  function priorityNotice(s, reason, gate, waiting) {
    if (waiting) return null;
    if (s.problem)
      return {
        origin: '실행 환경',
        title: '세션 연결을 확인하세요',
        detail: '현재 오류를 확인한 뒤 작업을 재개하세요.',
        level: 'risk',
      };
    if (reason === '배정 확인')
      return {
        origin: '멀티 세션 협업',
        title: 'Claude가 작업을 배정했습니다',
        detail: 'Codex에 선택한 파일을 보내기 전입니다. 담당 파일과 두 검토 질문을 확인하세요.',
        action: '배정안을 검토한 뒤 진행하거나 협업을 중단하세요.',
        level: 'check',
      };
    const record = s.checks?.[0];
    if (O.hold(s)) {
      const [title, action] = {
        running: ['복사본에서 검증 중입니다', '검증이 끝나면 실행 범위와 누락된 항목을 확인하세요.'],
        failed: [
          '실행한 테스트가 실패했습니다',
          '실패한 테스트의 입력과 기대값을 대조한 뒤 수정 범위를 정하세요.',
        ],
        stale: ['검증 이후 코드가 바뀌었습니다', '대상 파일을 확인하고 같은 조건으로 다시 실행하세요.'],
        incomplete: ['검증 범위를 확인하세요', '누락, 건너뜀, 추가된 테스트를 대조하세요.'],
        interrupted: [
          '검증이 완료되지 않았습니다',
          '중단 시점과 현재 대상 파일을 확인하고 다시 실행하세요.',
        ],
        error: ['테스트를 실행할 수 없습니다', '오류 세부 내용과 실행 환경을 확인하세요.'],
      }[record.status];
      return {
        origin: record.runId ? '변경안 비교' : '작업 파일 검증',
        title,
        action,
        detail: [O.summary(record), O.scope(s, record)].filter(Boolean).join(' · '),
        level: record.status === 'running' ? 'quiet' : 'risk',
      };
    }
    if (gate)
      return {
        origin: '위임 검토',
        title: '변경안 적용 전 검증이 필요합니다',
        detail: gate,
        level: 'check',
      };
    if (['검토 이견', '원본 변경', '위임 오류'].includes(reason))
      return {
        origin: '위임 검토',
        title: {
          '검토 이견': '변경안에 해결할 이견이 있습니다',
          '원본 변경': '검토 이후 원본이 바뀌었습니다',
          '위임 오류': '위임 작업이 중단됐습니다',
        }[reason],
        detail: '결정 사항에서 검토 의견과 적용 조건을 확인하세요.',
        level: 'check',
      };
    return null;
  }
  function activity(events, now = Date.now()) {
    const bars = Array.from({ length: 30 }, () => ({ total: 0, edit: 0, risk: 0 }));
    for (const e of events) {
      const age = Math.floor((now - e.time) / 60000);
      if (e.nested || !Number.isInteger(age) || age < 0 || age >= 30) continue;
      const slot = bars[29 - age];
      slot.total++;
      if (['PostToolUseFailure', 'StopFailure', 'ReviewFailed', 'PermissionRequest', 'PermissionDenied'].includes(e.kind))
        slot.risk++;
      else if (
        e.kind === 'PostToolUse' &&
        ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'].includes(e.tool)
      )
        slot.edit++;
    }
    return bars;
  }
  function keyEvents(groups, model) {
    // Use the same conservative classification as the timeline's disclosure groups.
    return groups.filter((g) => !model.byId.get(g.id)?.quiet);
  }
  // Describe each policy independently. This never authorizes, schedules or predicts a call.
  function automation(s, analysis, mode, caps, now = Date.now()) {
    const q = O.budget(s, now),
      c = s.coach || {};
    const safety = !s.active
      ? '세션 시작 전'
      : s.phase === 'approval'
        ? '권한 확인 대기'
        : s.problem || s.phase === 'failed'
          ? '세션 점검 필요'
          : !s.seen
            ? 'Hooks 연결 대기'
            : '';
    const adviceHold = safety || O.hold(s) || C.summary(s).hold;
    const allowance = q.left ? '' : '자동 호출 잔여 0회';
    const reserved = !!c.remaining && c.until > now;
    const reviewOn = !!s.armed && s.expires > now;
    const preparation =
      adviceHold ||
      (analysis.hold
        ? '개입 보류'
        : mode !== 'prepare'
          ? '자동 준비 꺼짐'
          : analysis.auto
            ? '초안 검토 가능'
            : analysis.ready
              ? '조건에 맞지 않는 턴'
              : '턴 종료 대기');
    const coach =
      c.status === 'working'
        ? '브리핑 중'
        : adviceHold ||
          allowance ||
          (!caps.batch ? '제한 모드 확인 필요' : !reserved ? '예약 안 함' : c.remaining + '회 남음');
    const review =
      safety ||
      allowance ||
      (!caps.review ? '제한 모드 확인 필요' : reviewOn ? s.remaining + '회 남음' : '예약 안 함');
    return { preparation, coach, review, reserved, reviewOn, remaining: q.left, limit: q.limit };
  }
  return { project, activity, keyEvents, automation };
});
