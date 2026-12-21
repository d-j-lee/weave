// Project-level projection shared by the host and renderer. Neither a projection nor
// model text is a grant. Only the host can validate a live session and dispatch.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(require('./lens.js'), require('./criteria.js'), require('./oversight.js'));
  else root.WeaveDirector = build(root.WeaveLens, root.WeaveCriteria, root.WeaveChecks);
})(globalThis, function (lens, C, O) {
  'use strict';
  const levels = Object.freeze(['관찰', '가이드', '매번 확인', '저위험 자율', '완전 자율']);
  const handbacks = Object.freeze({
    standard: '기본 조건만',
    failure: '도구 오류',
    edit: '편집 도구 또는 오류',
  });
  const labels = {
    start: '새 세션 시작',
    resume: '세션 재개',
    continue: '한 단계 진행',
    investigate: '한 가지 확인',
    ask: '사용자 판단',
    hold: '진행 보류',
    wait: '관찰 중',
    complete: '완료 기준 충족',
  };
  const controls = /[\p{Bidi_Control}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u;
  function options(input = {}) {
    const { direction = '', level = 4 } = input || {};
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      !Number.isInteger(level) ||
      level < 0 ||
      level > 4
    )
      throw Error('개입 정도를 0~4 사이에서 선택하세요.');
    if (
      typeof direction !== 'string' ||
      direction.length > 2400 ||
      !direction.isWellFormed() ||
      controls.test(direction)
    )
      throw Error('작업 방향을 제어 문자 없이 2,400자 이내로 입력하세요.');
    return { direction: direction.trim().replace(/\r\n?/g, '\n'), level };
  }

  // Only bounded, read-only advice is eligible for display. Never treat a suggested
  // goal as the user's goal, or a claim of completion as a verified criterion.
  const impacts = ['low', 'medium', 'high'];
  function valid(a) {
    if (
      !a ||
      typeof a !== 'object' ||
      !['continue', 'investigate', 'ask', 'hold', 'complete'].includes(a.action) ||
      !impacts.includes(a.impact) ||
      typeof a.consensus !== 'boolean'
    )
      return false;
    for (const key of ['goal', 'done', 'current', 'remaining', 'reason', 'next']) {
      const v = a[key];
      if (
        typeof v !== 'string' ||
        v.length > (key === 'goal' ? 300 : key === 'next' ? 600 : 500) ||
        !v.isWellFormed() ||
        controls.test(v) ||
        // An empty goal keeps the current one. next may be empty only when stopping.
        (!v.trim() && key !== 'goal' && !(key === 'next' && ['hold', 'complete'].includes(a.action)))
      )
        return false;
    }
    return true;
  }
  const join = (...items) => items.filter(Boolean).join(' · ');
  function brief(s, gap, signal, a, run) {
    const titles = (s.criteria || []).filter((c) => c.status === 'verified').map((c) => c.title);
    const tasks = s.tasks || [];
    const open = tasks.filter((t) => !t.waiting);
    const waiting = tasks.length - open.length;
    const check = s.checks?.[0];
    const proof = join(O.summary(check), O.scope(s));
    const turn = join(
      signal.steps && '도구 ' + signal.steps + '회',
      signal.edits && '편집 ' + signal.edits + '회',
      signal.failures && '실패 ' + signal.failures + '회'
    );
    const phase = {
      approval: '권한 확인 대기',
      failed: '세션 오류',
      busy: '작업 중',
      checking: '연결 확인 중',
      ready: '입력 대기',
      started: '세션 연결 중',
      ending: '세션 종료 중',
    };
    const local = join(
      s.active ? phase[s.phase] || '세션 연결' : s.session ? '세션 중지' : '세션 시작 전',
      run?.awaiting ? '배정 검토' : run?.status === 'running' && '위임 작업 중',
      check?.status === 'running' && '테스트 중',
      turn && '최근 턴 ' + turn
    );
    const done = join(
      titles.length &&
        '확인한 기준 ' +
          titles.slice(0, 2).join(', ') +
          (titles.length > 2 ? ' 외 ' + (titles.length - 2) + '건' : ''),
      check?.status === 'passed' && '테스트 ' + proof
    );
    const remaining = join(
      gap.first && C.labels[gap.first.status] + ' 기준 ' + gap.first.title,
      open.length && '업무 ' + open.length + '건 중 다음은 ' + open[0].title,
      waiting && '응답 대기 ' + waiting + '건',
      O.attention(s)
    );
    const add = (local, field) => join(local, a && 'Claude 의견 · ' + a[field]);
    return {
      done: add(done || '확인한 완료 근거 없음', 'done'),
      current: add(local, 'current'),
      remaining: add(
        remaining || (gap.complete ? '등록한 기준 모두 확인' : '목표에 맞는 완료 기준 구체화'),
        'remaining'
      ),
      evidence: [
        gap.total ? '완료 기준 ' + gap.text : '완료 기준 미등록',
        proof,
        turn && '최근 턴 ' + turn,
        tasks.length && '업무 ' + tasks.length + '건 · 대기 ' + waiting + '건',
      ].filter(Boolean),
    };
  }

  // These conservative cues only raise the need for review. Tool permissions,
  // routing and quota enforcement remain independent of free-form instructions.
  const consequential =
    /배포|삭제|실제\s*결제|결제(?:를)?\s*(?:진행|실행|처리|해)|송금|외부\s*(?:공유|전송|공개)|게시|발송|운영\s*(?:서버|환경|반영|DB)|권한\s*(?:부여|변경|승인)|마이그레이션|\b(?:deploy|publish|delete|production|migration|push|drop|truncate|pay|send payment)\b/i;
  const consult =
    /(?:먼저|매번|반드시)\s*(?:물어|묻|승인|동의|합의)|(?:승인|동의|확인|합의)\s*(?:받고|후에?만|필수)|ask (?:me )?(?:before|first)|manual approval/i;
  // A narrow exception for complete prohibition sentences in the standing
  // direction only. Always inspect the actual goal, work item and next step.
  // This does not edit the instruction delivered to the session.
  const prohibition =
    /^(?:(?:운영\s*배포|배포|게시|삭제|발송|외부\s*(?:전송|공유|공개))(?:은|는|을|를)?\s*(?:금지|하지\s*마(?:세요|십시오)?)|(?:never|do not)\s+(?:deploy|publish|push|delete))$/i;

  function evaluate(s, policy, ctx = {}) {
    const { direction, level } = options(policy);
    const a = ctx.advice && valid(ctx.advice) ? ctx.advice : null;
    const run = ctx.run?.archived ? null : ctx.run;
    const gap = C.summary(s);
    const signal = lens.signal(
      (s.events || []).filter(
        (e) => !e.nested && (e.provider ?? 'claude') === s.provider && e.seq >= (s.coach?.since ?? 1)
      )
    );
    const flight = s.flight || {};
    const view = flight.view;
    const quota = view?.level;
    const cap = O.budget(s, ctx.now);
    const coach = s.coach?.override || s.coach?.global;
    const failed = !!(signal.failures || ctx.trigger === 'failure' || flight.intent?.failed);
    const narrow = failed || quota === 'short' || a?.action === 'investigate';
    const clauses = direction.split(/[.!?\n]/).map((s) => s.trim());
    const intent = clauses.filter((s) => !prohibition.test(s));
    const restricted = clauses.length !== intent.length;
    const risk =
      (restricted && /예외|해제|무시|취소|\b(?:except|ignore|unless|override)\b/i.test(direction)) ||
      consequential.test(
        join(...intent, s.goal, gap.first?.title, s.tasks?.find((t) => !t.waiting)?.title, a?.next)
      );
    const impact =
      risk || a?.impact === 'high'
        ? 'high'
        : !s.session || narrow || a?.impact === 'medium'
          ? 'medium'
          : 'low';
    const data = brief(s, gap, signal, a, run);
    data.proposedGoal = a ? a.goal.trim() : '';
    // Without a saved goal, an empty advised goal still leaves the direction draft.
    if (!data.proposedGoal && !s.goal) {
      const draft = direction
        .split('\n')
        .find((line) => line.trim() && !prohibition.test(line.trim().replace(/[.!?]+$/, '')));
      data.proposedGoal = lens.safe(draft, 300).toWellFormed();
    }
    data.evidence.push(
      '자동 호출 ' + cap.left + '/' + cap.limit + '회 남음',
      view?.why ||
        {
          normal: '구독 여유 있음',
          short: '짧은 확인만 가능',
          wait: '한도 대기',
          limited: '한도 소진',
        }[quota] ||
        '구독 여유 미확인'
    );
    if (restricted) data.evidence.push('방향에 금지 조건이 있습니다. 관련 작업은 직접 확인하세요.');
    if (a) data.evidence.push(lens.safe('Claude 의견 · ' + a.reason, 400).toWellFormed());
    const result = (action, reason, next, { severity = impact, auto = false, target } = {}) => ({
      ...data,
      action,
      label: labels[action],
      reason,
      next,
      impact: severity,
      consensus: action === 'ask',
      auto,
      ...(target && { target }),
    });
    const ask = (reason, next, target, severity = 'high') =>
      result('ask', reason, next, { target, severity });
    const hold = (reason, next, target) => result('hold', reason, next, { target });
    const wait = (reason, next, target) => result('wait', reason, next, { target });

    if (s.pendingPermission || s.phase === 'approval')
      return ask(
        '세션에서 권한 결정을 기다립니다.',
        '터미널에서 요청한 작업과 대상 범위를 확인하세요.',
        'terminal'
      );
    if (s.problem || s.phase === 'failed' || flight.status === 'error')
      return ask(
        '세션 또는 진행 기록에 오류가 있습니다.',
        '연결 상태와 마지막 오류를 확인한 뒤 재개하세요.',
        'terminal'
      );
    if (run?.awaiting || run?.status === 'failed' || (run?.status === 'ready' && !run.applied))
      return ask(
        '위임 작업에 결정이 남아 있습니다.',
        run.awaiting
          ? '담당 파일과 배정 범위를 검토하세요.'
          : '위임 결과와 원본을 대조한 뒤 후속 작업을 결정하세요.',
        'board'
      );
    if (O.attention(s))
      return ask(O.attention(s), '검증 대상과 실패 근거를 대조하고 결과를 검토하세요.', 'checks');
    if (gap.blocked || gap.stale)
      return ask(
        gap.hold,
        gap.first.title +
          ' · ' +
          (gap.blocked ? '막힌 조건을 해소하세요.' : '최신 근거를 다시 확인하세요.'),
        'criteria'
      );
    if (s.coach?.result?.decision === 'human')
      return ask('세션 브리핑에서 판단을 요청했습니다.', '브리핑의 위험과 대안을 검토하세요.', 'coach');
    if (
      s.checking ||
      O.hold(s) ||
      run?.status === 'running' ||
      s.coach?.status === 'working' ||
      s.helpers?.some((h) => h.status === 'running')
    )
      return wait('다른 작업이 진행 중입니다.', '결과가 도착하면 다음 단계를 판단합니다.');
    if (gap.complete)
      return s.tasks?.length
        ? ask(gap.hold, '남은 업무가 이 목표에 속하는지 확인하세요.', 'tasks', 'medium')
        : result('complete', gap.hold, '작업을 마무리하거나 새 목표를 설정하세요.', {
            severity: 'low',
          });
    if (s.tasks?.length && s.tasks.every((t) => t.waiting))
      return wait(
        '등록한 업무가 모두 응답 대기 중입니다.',
        '대기 조건이 풀리면 이어 할 업무를 선택하세요.',
        'tasks'
      );
    if (!direction)
      return hold('작업 방향이 없습니다.', '원하는 결과와 개입할 조건을 자유롭게 적어 주세요.');
    if (!s.goal?.trim())
      return result('ask', '확정한 목표가 없습니다.', '목표 초안을 검토하고 최종 목표를 저장하세요.', {
        severity: 'medium',
      });
    if (level === 0 || lens.abstain({ direction }))
      return wait('관찰 전용 지시를 따릅니다.', '진행 상황과 근거만 갱신합니다.');
    if (coach?.mode === 'watch' || (coach && lens.abstain(coach)))
      return wait(
        '세션의 관찰 전용 지시를 따릅니다.',
        '개입 설정에서 현재 정책을 확인하세요.',
        'coach'
      );
    if (s.provider !== 'claude')
      return hold(
        'Claude가 지휘하는 프로젝트에서만 자동 진행합니다.',
        '현재 세션을 유지하거나 직접 Claude를 선택하세요.',
        'provider'
      );
    const r = s.routing;
    if (
      r?.privateClaude !== true ||
      !(
        (r.scope === 'personal' && r.kind === 'personal') ||
        (r.scope === 'work' && r.kind === 'company')
      )
    )
      return ask(
        '업무 범위와 연결된 Claude 계정을 확인할 수 없습니다.',
        '구독 설정에서 이 프로젝트의 범위와 해당 계정을 확인하세요.',
        'provider'
      );
    if (s.armed || s.coach?.until || (flight.armed && !ctx.directed && ctx.trigger !== 'stop'))
      return hold(
        '다른 자동 진행 예약이 있습니다.',
        '기존 예약을 검토하세요. 중복 요청은 보내지 않습니다.',
        s.coach?.until ? 'coach' : 'limits'
      );
    if (flight.armed && ['cooldown', 'parking', 'parked', 'waking'].includes(flight.status))
      return wait(
        '한도 초기화와 세션 복귀를 기다립니다.',
        '새 사용률과 계정을 대조한 뒤 다시 판단합니다.',
        'limits'
      );
    // A synchronous Stop may arrive before the session's UI phase becomes ready.
    // Other events must never interleave a new turn with a live one.
    const stopping =
      s.phase === 'busy' && ctx.trigger === 'stop' && ctx.directed === true && flight.armed === true;
    if (s.active && s.phase === 'busy' && !stopping)
      return wait(
        '핵심 세션이 작업 중입니다.',
        failed
          ? '턴이 끝나면 실패 원인과 재시도 가능 여부를 확인합니다.'
          : '턴이 끝나면 진행 근거를 다시 확인합니다.'
      );
    if (
      s.active &&
      ((!stopping && s.phase !== 'ready') ||
        s.seen !== true ||
        !s.session ||
        s.observerMuted ||
        flight.enabled !== true)
    )
      return hold(
        '세션의 입력 대기와 보호 상태를 확인할 수 없습니다.',
        '이벤트와 한도 보호를 연결하고 입력 대기까지 기다리세요.',
        'terminal'
      );
    if (s.active !== true && (s.active !== false || s.phase !== 'idle'))
      return hold('세션 상태가 불명확합니다.', '프로젝트 상태를 다시 확인하세요.', 'terminal');
    if (!cap.left)
      return hold(
        '프로젝트 자동 호출 한도를 소진했습니다.',
        '자동 호출 여유가 생긴 뒤 다시 판단합니다.',
        'limits'
      );
    if (!['normal', 'short'].includes(quota) || view.unverified || (!s.active && quota === 'short'))
      return hold(
        view?.unverified
          ? '현재 계정의 구독 여유를 다시 확인해야 합니다.'
          : view?.why || '구독 여유를 확인할 수 없습니다.',
        '다음 요청 전 최신 사용률과 안전 여유를 확인하세요.',
        'limits'
      );
    if (ctx.advice != null && !a)
      return hold('자문 결과를 검증할 수 없습니다.', '새 브리핑을 요청하세요.');
    if (a?.action === 'complete')
      return ask('Claude가 완료를 제안했습니다.', '남은 기준을 직접 확인하세요.', 'criteria', impact);
    if (a?.consensus || a?.action === 'ask' || a?.impact === 'high')
      return result('ask', a.reason, a.next || '보류 사유와 작업 범위를 확인하세요.');
    if (a?.action === 'hold') return hold(a.reason, a.next || '추가 근거를 확인하세요.');
    if (risk || consult.test(direction))
      return ask(
        risk ? '영향이 큰 작업이 포함되어 있습니다.' : '방향에서 사전 확인을 요청했습니다.',
        '작업 범위와 영향을 직접 확인하세요.'
      );
    if (
      flight.intent?.finish ||
      flight.intent?.progress === false ||
      (failed && flight.intent?.handled)
    )
      return hold(
        '반복을 막기 위해 자동 진행을 보류합니다.',
        '최근 턴의 변경과 실패 원인을 확인하세요.',
        'terminal'
      );
    const action = !s.active ? (s.session ? 'resume' : 'start') : narrow ? 'investigate' : 'continue';
    const target = gap.first?.title || s.tasks?.find((t) => !t.waiting)?.title || s.goal;
    const next = failed
      ? '변경 없이 직전 실패 원인 한 가지만 확인하고 인계하세요.'
      : quota === 'short'
        ? '변경 없이 가장 중요한 사실 하나만 확인하고 인계하세요.'
        : a?.next ||
          join(
            target,
            signal.edits
              ? '최근 변경을 검증하고 남은 위험을 기록하세요.'
              : '가장 작은 한 단위를 진행하고 근거를 남기세요.'
          );
    const reason = failed
      ? '최근 턴에 실패 기록이 있습니다.'
      : quota === 'short'
        ? '한도 여유가 작습니다.'
        : a?.reason ||
          (s.active
            ? '입력 대기 중이며 진행을 막는 조건이 없습니다.'
            : s.session
              ? '이전 세션에서 목표를 이어갈 수 있습니다.'
              : '확정한 목표로 첫 세션을 열 수 있습니다.');
    if (level === 2 || (level === 3 && impact !== 'low'))
      return result(
        'ask',
        join(level === 2 ? '매 단계 확인이 필요합니다.' : '낮은 영향의 작업만 위임했습니다.', reason),
        next
      );
    return result(action, reason, next, { auto: level >= 3 && ctx.armed === true });
  }
  // A human decision is a private retrospective. It can never start a session,
  // mark an acceptance criterion verified, or edit a prompt or proposal.
  const dispositions = Object.freeze({
    reviewed: '결과 검토',
    verify: '추가 검증 필요',
    defer: '결정 연기',
    handoff: '인계 준비',
  });
  function reflection(input) {
    const { disposition, impact, reason } = input || {};
    if (
      typeof disposition !== 'string' ||
      !Object.hasOwn(dispositions, disposition) ||
      !impacts.includes(impact) ||
      typeof reason !== 'string' ||
      !reason.trim() ||
      reason.length > 500 ||
      !reason.isWellFormed() ||
      controls.test(reason)
    )
      throw Error('선택과 영향, 판단 이유를 1~500자로 확인하세요.');
    return {
      choice: dispositions[disposition],
      impact,
      reason: reason.trim().replace(/\r\n?/g, '\n'),
      outcome: {
        reviewed: '검토 기록을 남겼습니다. 완료 기준의 확인 상태는 유지됩니다.',
        verify: '추가 검증이 필요한 이유를 기록했습니다. 검증을 실행하지 않았습니다.',
        defer: '판단을 미룬 이유를 기록했습니다. 자동 진행은 해제 상태입니다.',
        handoff: '인계 준비를 기록했습니다. 외부로 전송한 내용은 없습니다.',
      }[disposition],
    };
  }
  // Forecast and durable history must agree with Workspace.setGoal even
  // before its journal write. Invalidate a copy and preserve the old evidence.
  function withGoal(s, goal) {
    return goal === s.goal ? s : { ...s, goal, criteria: C.invalidate(s.criteria || [], 'goal') };
  }
  return {
    levels,
    handbacks,
    labels: Object.freeze(labels),
    options,
    valid,
    evaluate,
    dispositions,
    reflection,
    withGoal,
  };
});
