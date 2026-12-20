// Read-only projections for the project owner. No model, queue, storage or
// renderer bridge. A projected turn is never a dispatch or a permission.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('./director.js'),
      require('./criteria.js'),
      require('./oversight.js'),
      require('./runway.js'),
      require('./lens.js')
    );
  else
    root.WeaveMission = build(
      root.WeaveDirector,
      root.WeaveCriteria,
      root.WeaveChecks,
      root.WeaveRunway,
      root.WeaveLens
    );
})(globalThis, (D, C, O, R, L) => {
  'use strict';
  const stages = Object.freeze({
    waiting: '상황 관찰',
    advising: '브리핑 요청',
    starting: '세션 연결',
    attached: '세션 관찰',
    turn: '자동 턴 요청',
  });
  const summary = (s, d = s.director) => {
    if (!d?.decision) return null;
    const a = d.decision;
    const row = (kind, title, message, target) => ({ kind, title, message, target });
    if (s.pendingPermission || s.phase === 'approval')
      return row('alert', '권한 확인', '요청한 작업과 대상 범위를 직접 확인하세요.', 'terminal');
    if (s.problem || s.phase === 'failed' || s.flight?.status === 'error')
      return row('alert', '연결 점검', a.reason, 'terminal');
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
    if (d.armed && d.waiting) {
      const limit = s.flight?.view;
      const calls = O.budget(s).left;
      return row(
        'wait',
        '변경 대기',
        !calls
          ? '프로젝트 자동 호출 여유를 기다립니다.'
          : limit?.level !== 'normal'
            ? limit?.why || '새 사용량을 기다립니다.'
            : a.reason,
        !calls || limit?.level !== 'normal' ? 'limits' : 'history'
      );
    }
    if (a.proposedGoal && a.proposedGoal !== s.goal && !a.target)
      return row('review', '목표 검토', a.proposedGoal, 'proposal');
    if (a.consensus && a.target === 'criteria') {
      const gap = C.summary(s);
      if (gap.blocked || gap.stale)
        return row('alert', gap.blocked ? '기준 막힘' : '근거 재확인', gap.first.title, 'criteria');
    }
    if (a.consensus)
      return row(
        a.impact === 'high' ? 'alert' : 'review',
        '판단 요청',
        a.reason,
        a.target || 'decision'
      );
    if (a.action === 'complete') return row('done', '기준 확인', a.reason, 'handoff');
    if (d.armed) {
      if (s.phase === 'busy') return row('live', '진행 중', a.current, 'terminal');
      if (d.attached && s.active && s.phase === 'ready')
        return row('wait', '입력 대기', '직접 요청한 턴이 끝나면 다음 단계를 판단합니다.', 'terminal');
      return row('live', d.level < 3 ? '관찰 중' : '자동 개입', d.note || a.next, 'history');
    }
    if (d.needsReview) return row('review', '결과 확인', d.note || a.reason, 'history');
    if (!d.direction && !d.history?.length) return null;
    if (s.phase === 'busy') return row('live', '작업 중', a.current, 'terminal');
    if (a.action === 'hold' || a.action === 'wait')
      return row('wait', a.label, a.reason, a.target || 'decision');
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
    const budget = O.budget(s, now).left;
    const view = s.flight?.view;
    const busy = s.active && s.phase === 'busy';
    const coach = s.coach?.override || s.coach?.global;
    const base = { limit, budget, coach: 0, normal: 0, short: 0, impact: a.impact };
    const stop = (why) => ({ ...base, why });
    if (!s.director?.enabled) return stop('업무 범위와 Claude 연결을 먼저 확인하세요.');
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
    if (
      s.armed ||
      s.coach?.until ||
      s.flight?.armed ||
      s.coach?.status === 'working' ||
      run?.status === 'running' ||
      s.checks?.[0]?.status === 'running' ||
      s.helpers?.some((h) => h.status === 'running')
    )
      return stop('진행 중인 예약이나 작업을 먼저 확인하세요.');
    if (!budget) return stop('최근 24시간의 프로젝트 호출 상한에 도달했습니다.');
    if (
      view?.unverified ||
      view?.level !== 'normal' ||
      !view?.rows?.length ||
      view.rows.some(
        (r) =>
          r.status !== 'fresh' ||
          !Number.isFinite(r.at) ||
          r.at > now ||
          now - r.at >= 600000 ||
          !(r.reset > now)
      )
    )
      return stop(
        view?.level === 'normal'
          ? '최신 사용량을 다시 확인하세요.'
          : view?.level === 'short'
            ? '일반 요청 여유가 생겨야 새 위임이 시작됩니다.'
            : view?.why || '최신 사용량을 기다립니다.'
      );
    if (busy) return stop('진행 중인 턴의 새 근거와 종료 신호를 기다립니다.');
    if (s.active && s.phase !== 'ready') return stop('세션이 입력을 받을 때 다시 확인합니다.');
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
    const rows = view.rows.map((r, i) => {
      const pending = r.pending + advice.estimate[i];
      return { ...r, pending, left: Math.max(0, 100 - r.used - pending - (r.held || 0)) };
    });
    const horizon = R.horizon(
      { ...view, rows },
      {
        remaining: limit - 1,
        budget: budget - 1,
        failed: a.action === 'investigate' && s.active,
        fallback: '진단',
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
  return { estimate, summary, stages };
});
