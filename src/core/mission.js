// Read-only projections for the project owner. No model, queue, storage or
// renderer bridge. A projected turn is never a dispatch or a permission.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('./director.js'),
      require('./criteria.js'),
      require('./oversight.js'),
      require('./runway.js'),
      require('./lens.js'),
      require('./intervention.js')
    );
  else
    root.WeaveMission = build(
      root.WeaveDirector,
      root.WeaveCriteria,
      root.WeaveChecks,
      root.WeaveRunway,
      root.WeaveLens,
      root.WeaveIntervention
    );
})(globalThis, (D, C, O, R, L, I) => {
  'use strict';
  const stages = Object.freeze({
    waiting: '상황 관찰',
    advising: '브리핑 요청',
    starting: '세션 연결',
    attached: '세션 관찰',
    turn: '자동 턴 요청',
  });
  // Keep the project grant and the independent session scheduler distinct.
  // A reset timestamp is a time to check again, never fresh credit.
  function capacity(s, d = s.director, now = Date.now()) {
    const budget = O.budget(s, now);
    const view = s.flight?.view;
    const deadline = d?.armed ? d.until : now + 3600000;
    const projectAt =
      !budget.left && budget.limit
        ? budget.charges.map((c) => c.time).sort((a, b) => a - b)[
            budget.charges.length - budget.limit
          ] + 86400000
        : 0;
    // Avoid presenting expired observations or a different login's figures.
    const rows = (view?.rows || []).map((r) => {
      const valid =
        r.status === 'fresh' &&
        !view.unverified &&
        Number.isSafeInteger(r.at) &&
        r.at >= 0 &&
        r.at <= now &&
        now - r.at < 600000 &&
        Number.isSafeInteger(r.reset) &&
        r.reset <= 8640000000000000 &&
        r.reset > now &&
        Number.isFinite(r.left) &&
        r.left >= 0 &&
        r.left <= 100;
      if (!valid) return { label: r.label, verified: false };
      const { label, left, at, reset, pending, held } = r;
      return { label, verified: true, left, at, reset, pending, held };
    });
    const missing = !rows.length || rows.some((r) => !r.verified);
    const subscriptionAt =
      !missing &&
      view.level !== 'normal' &&
      Number.isSafeInteger(view.normalAt) &&
      view.normalAt > now &&
      view.normalAt <= 8640000000000000
        ? view.normalAt
        : 0;
    const checkAt = budget.limit ? Math.max(projectAt, subscriptionAt) : 0;
    const constrained =
      !budget.left ||
      missing ||
      view?.level !== 'normal' ||
      !view.actions?.find((x) => x.kind === 'coach')?.ok;
    const beyond = Number.isSafeInteger(deadline) && deadline > now && checkAt >= deadline;
    const why = !budget.limit
      ? '이 프로젝트의 자동 호출이 꺼져 있습니다.'
      : !budget.left
        ? '최근 24시간의 프로젝트 호출 상한에 도달했습니다.'
        : missing
          ? '새 사용량을 확인해야 합니다.'
          : view.level === 'short'
            ? '일반 요청 여유가 생겨야 새 위임이 시작됩니다.'
            : view.level === 'normal' && constrained
              ? '브리핑 여유를 확인할 수 없습니다.'
              : view.why;
    return {
      rows,
      reserve: view?.reserve,
      limit: budget.limit,
      left: budget.left,
      deadline,
      projectAt,
      subscriptionAt,
      checkAt,
      constrained,
      missing,
      beyond,
      why,
    };
  }

  function access(s, d) {
    if (d.enabled) return '';
    if (s.provider === 'codex')
      return 'Codex는 세션 한도와 복귀를 지원합니다. 프로젝트 자동 개입은 Claude에서 설정하세요.';
    if (!s.routing?.scope || s.routing.scope === 'unset')
      return '계정과 범위에서 개인 또는 회사 업무를 지정하고 Claude 로그인을 확인하세요.';
    if (s.routing.scope === 'work' && s.routing.kind === 'personal')
      return '회사 업무의 자동 개입에는 회사 Claude가 필요합니다. 개인 계정으로 업무를 보내지 않습니다.';
    if (s.routing.scope === 'personal' && s.routing.kind === 'company')
      return '개인 프로젝트에 쓸 개인 Claude 설정 폴더를 확인하세요.';
    if (s.routing.kind === 'unknown' || !s.routing.privateClaude)
      return '이 프로젝트에 지정한 Claude 계정으로 로그인한 뒤 다시 확인하세요.';
    if (d.persistent === false) return d.note || '계정 범위와 로컬 암호화를 확인하세요.';
    return 'Claude Code 연결과 이벤트 보호 지원을 확인하세요.';
  }

  // Called before showing an approval. Match the host's mutually exclusive
  // reservations without treating the director's own attachment as a conflict.
  function conflict(s, d, run) {
    if (d.armed || d.busy) return null;
    if (s.flight?.armed)
      return {
        target: 'limits',
        why: '세션 오토파일럿이 켜져 있습니다. 세션 위임이 끝난 뒤 프로젝트를 맡길 수 있습니다.',
      };
    if (s.armed) return { why: '편집 후 검토가 예약돼 있습니다. 작업실의 검토 예약을 확인하세요.' };
    if (s.coach?.until || s.coach?.status === 'working')
      return {
        target: 'coach',
        why: '턴 브리핑이 진행 중이거나 예약돼 있습니다. 개입 정책을 확인하세요.',
      };
    if (s.checks?.[0]?.status === 'running')
      return { target: 'checks', why: '테스트 검증이 끝난 뒤 결과를 확인하세요.' };
    if (run?.status === 'running')
      return { target: 'board', why: '현재 위임 검토에서 배정과 실행 상태를 확인하세요.' };
    return null;
  }

  // The receipt describes the delegation that ended. A new policy decision
  // (for example a level 3 review or quota hold) may already be different.
  function handback(d) {
    if (d.armed || d.busy || !d.needsReview || d.interruption) return;
    const row = d.history?.find((item) => item.actor === 'pilot');
    if (row?.choice === '자동 개입 종료' && row.outcome === d.note) return row.trace?.grant;
  }

  const summary = (s, d = s.director, now = Date.now()) => {
    if (!d?.decision) return null;
    const a = d.decision;
    const row = (kind, title, message, target) => ({ kind, title, message, target });
    if (s.inputBlocked)
      return row('alert', '계정 재확인', '입력을 보류했습니다. 세션에서 계정 안내를 확인하세요.', 'terminal');
    if (s.pendingPermission || s.phase === 'approval')
      return row('alert', '권한 확인', '요청한 작업과 대상 범위를 직접 확인하세요.', 'terminal');
    if (s.problem || s.phase === 'failed') return row('alert', '연결 점검', a.reason, 'terminal');
    if (s.flight?.status === 'error')
      return row('alert', '저장 오류', s.flight.note || a.reason, 'limits');
    if (d.interruption)
      return row(
        'alert',
        '중단 지점 확인',
        (stages[d.interruption.stage] || '위임') +
          ' 중 기록이 끊겼습니다. 이전 실행 권한은 해제됐습니다.',
        'recovery'
      );
    if (d.busy)
      return row('live', '판단 중', d.note || '현재 목표와 사용량을 확인하고 있습니다.', 'history');
    if (d.armed && d.handbackCue)
      return row('wait', '턴 뒤 인계', d.handbackCue + ' · 자동 후속 없음', 'terminal');
    if (d.armed && d.waiting) {
      const cap = capacity(s, d, now);
      if (cap.constrained)
        return row(
          'wait',
          '한도 대기',
          cap.beyond ? '현재 추정으로는 여유가 생기기 전에 위임이 끝납니다.' : cap.why,
          'forecast'
        );
      return row('wait', '변경 대기', a.reason, 'history');
    }
    if (a.proposedGoal && a.proposedGoal !== s.goal && !a.target)
      return row('review', '목표 검토', a.proposedGoal, 'proposal');
    if (a.consensus && a.target === 'criteria') {
      const gap = C.summary(s);
      if (gap.blocked || gap.stale)
        return row('alert', gap.blocked ? '기준 막힘' : '근거 재확인', gap.first.title, 'criteria');
    }
    if (handback(d) && !a.target && a.impact !== 'high' && a.action !== 'complete')
      return row('review', '결과 확인', d.note, 'decision');
    if (a.consensus)
      return row(
        a.impact === 'high' ? 'alert' : 'review',
        '판단 요청',
        a.reason,
        a.target || 'decision'
      );
    if (a.action === 'complete') return row('done', '기준 확인', a.reason, 'handoff');
    if (s.flight?.armed && s.flight.confirming)
      return row(
        'wait',
        '요청 출력 확인 중',
        '로컬 훅의 출력을 확인하고 있습니다. 모델의 수신과 실행은 세션에서 확인하세요.',
        'limits'
      );
    if (d.armed) {
      if (s.phase === 'busy') return row('live', '진행 중', a.current, 'terminal');
      if (d.attached && s.active && s.phase === 'ready')
        return row('wait', '입력 대기', '직접 요청한 턴이 끝나면 다음 단계를 판단합니다.', 'terminal');
      return row('live', d.level < 3 ? '관찰 중' : '자동 개입', d.note || a.next, 'history');
    }
    if (d.needsReview) return row('review', '결과 확인', d.note || a.reason, 'history');
    if (s.flight?.wakeReview)
      return row('review', '자동 복귀 해제', R.cooldownHints.wakeReview, 'limits');
    if (s.flight?.armed) {
      const hold = R.cooldownHold(s.flight);
      if (hold) return row('wait', '복귀 보류', R.cooldownHints[hold], 'limits');
      return row(
        'live',
        '세션 위임',
        s.flight.note || '세션의 후속 턴과 복귀 설정이 적용 중입니다.',
        'limits'
      );
    }
    if (d.persistent === false && s.routing?.scope && s.routing.scope !== 'unset')
      return row('alert', '기록 보호', access(s, d), 'provider');
    if (!d.direction && !d.history?.length) return null;
    if (s.phase === 'busy') return row('live', '작업 중', a.current, 'terminal');
    if (a.action === 'hold' || a.action === 'wait')
      return row(
        'wait',
        a.label,
        a.reason,
        a.target === 'limits' ? (s.armed ? 'decision' : 'forecast') : a.target || 'decision'
      );
    return row('ready', s.active ? '다음 행동' : '시작 전', a.next, 'decision');
  };

  // Price the first assessment against both observed windows before projecting
  // execution. Pending and held amounts are already charged in the snapshot.
  function estimate(s, input, run, now = Date.now()) {
    const policy = D.options(input);
    const limit = input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw Error('요청 상한을 확인하세요.');
    const fresh = input.goal.trim().replace(/[\r\n]+/g, ' ');
    const facts = D.withGoal(s, fresh);
    const a = D.evaluate(facts, policy, { run, now, armed: true });
    const cap = capacity(s, s.director, now);
    const budget = cap.left;
    const view = s.flight?.view;
    const busy = s.active && s.phase === 'busy';
    const coach = s.coach?.override || s.coach?.global;
    const base = { limit, budget, coach: 0, normal: 0, short: 0, impact: a.impact };
    const stop = (why) => ({ ...base, why });
    if (!s.director?.enabled) return stop(access(s, s.director || {}));
    if (!policy.level || L.abstain(policy) || coach?.mode === 'watch' || (coach && L.abstain(coach)))
      return stop('관찰 전용입니다. 로컬 근거만 갱신합니다.');
    if (!policy.direction) return stop('작업 방향과 멈출 조건을 적어 주세요.');
    if (
      s.pendingPermission ||
      s.phase === 'approval' ||
      s.problem ||
      ['failed', 'ending'].includes(s.phase)
    )
      return stop('세션에 남은 권한 요청이나 오류를 직접 확인하세요.');
    const occupied = conflict(s, s.director, run);
    if (occupied) return stop(occupied.why);
    if (s.helpers?.some((h) => h.status === 'running'))
      return stop('진행 중인 예약이나 작업을 먼저 확인하세요.');
    if (cap.constrained) return stop(cap.why);
    if (busy) return stop('진행 중인 턴의 새 근거와 종료 신호를 기다립니다.');
    if (s.active && s.phase !== 'ready') return stop('세션이 입력을 받을 때 다시 확인합니다.');
    // Saving any of these edits starts a new observation window. An active
    // session has no automatic launch, so only its follow-up policy applies.
    const saved = s.director;
    const profile =
      saved.adaptation?.enabled &&
      fresh === s.goal &&
      policy.direction === saved.direction &&
      policy.level === saved.level &&
      saved.adaptation;
    const first = profile && !s.active && I.apply(a, profile, 'first', policy.level);
    const follow = profile && I.apply(a, profile, 'follow', policy.level);
    const held = I.holdReason(profile, s.active ? 'follow' : 'first', policy.level);
    if (held) return stop(held);
    const advice = view.actions?.find((x) => x.kind === 'coach');
    if (
      !advice?.ok ||
      !view.rows.every((_, i) => Number.isFinite(advice.estimate?.[i]) && advice.estimate[i] > 0)
    )
      return stop('브리핑 여유를 확인할 수 없습니다.');
    base.coach = 1;
    if (a.action === 'complete' || a.consensus || a.action === 'hold' || a.action === 'wait')
      return stop(a.reason);
    if (policy.level < 3) return stop('자동 실행 없이 새 근거가 생길 때만 다시 판단합니다.');
    if (limit === 1 || budget === 1)
      return stop(
        limit === 1 ? '상한 1회는 브리핑에 사용됩니다.' : '프로젝트 잔여 1회는 브리핑에 사용됩니다.'
      );
    // A pre-existing investigation attaches to the user's own prompt. Only
    // a later, adaptive investigation can consume an automatic short turn.
    if (s.active && a.action === 'investigate')
      return stop('직접 입력할 다음 요청에 확인 지시를 붙이고 자동 후속 없이 인계합니다.');
    const rows = view.rows.map((r, i) => {
      const pending = r.pending + advice.estimate[i];
      return { ...r, pending, left: Math.max(0, 100 - r.used - pending - (r.held || 0)) };
    });
    const horizon = R.horizon(
      { ...view, rows },
      {
        remaining: limit - 1,
        budget: budget - 1,
      }
    );
    if (!s.active && !horizon.normal)
      return stop('브리핑 뒤에 첫 요청과 안전 여유를 함께 확보하기 어렵습니다.');
    if (horizon.total === 0) return stop('브리핑 후 사용량을 다시 확인해야 합니다.');
    const prefix = s.active
      ? '직접 입력한 다음 턴 이후'
      : s.session
        ? '대화 재개 포함'
        : '첫 요청 포함';
    // Even a verification-only launch costs one normal turn. A follow-up
    // may use a short turn instead. The horizon checks both margins before
    // admitting each normal turn, and we never add a slot beyond that cap.
    if (first?.adjustment) return { ...base, normal: 1, why: prefix + ' · ' + first.next };
    const launch = s.active ? 0 : 1;
    if (follow?.adjustment && horizon.total > launch) {
      const why = prefix + ' · 후속 ' + follow.next;
      if (follow.adjustment === 'hold') return { ...base, normal: launch, why };
      if (follow.adjustment === 'inspect' || horizon.normal === launch)
        return { ...base, normal: launch, short: 1, why };
      return { ...base, normal: launch + 1, why };
    }
    const why =
      horizon.stop === 'budget'
        ? '프로젝트 한도 적용'
        : horizon.stop === 'approval'
          ? '승인 상한 적용'
          : horizon.short
            ? '마지막은 짧은 검증'
            : '구독 여유 적용';
    return { ...base, normal: horizon.normal, short: horizon.short, why: prefix + ' · ' + why };
  }
  return { estimate, summary, stages, capacity, access, conflict, handback };
});
