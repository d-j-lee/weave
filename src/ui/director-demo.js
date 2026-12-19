// Each example project owns a simulator. No timers, terminal input, storage or CLI.
window.WeaveDirectorDemo = {
  create() {
    const D = WeaveDirector;
    let policy = D.options(),
      revision = 0,
      history = [],
      left = 0,
      until = 0,
      note = '',
      advice = null,
      needsReview = false,
      dismissed = false,
      binding;
    function reset() {
      policy = D.options();
      history = [];
      left = until = 0;
      advice = null;
      needsReview = false;
      dismissed = false;
      note = '';
      revision++;
    }
    function snapshot(s, run) {
      const key = [s.provider, s.routing.epoch].join('/');
      if (binding && key !== binding) reset();
      binding = key;
      if (Date.now() >= until) left = until = 0;
      const armed = !!until;
      const enabled = s.provider === 'claude' && s.routing.privateClaude && s.routing.scope !== 'unset';
      const decision = D.evaluate(
        { ...s, flight: { enabled: true, view: { level: 'normal' } } },
        policy,
        { run, armed, advice }
      );
      if (dismissed || decision.proposedGoal === s.goal) decision.proposedGoal = '';
      if (
        advice &&
        s.goal &&
        decision.proposedGoal &&
        ['start', 'resume', 'continue', 'investigate'].includes(decision.action)
      )
        Object.assign(decision, {
          action: 'ask',
          label: '목표 변경 검토',
          reason: '현재 목표와 다른 초안이 있습니다.',
          next: '목표 적용 여부를 결정하세요.',
          auto: false,
          consensus: true,
        });
      return {
        ...policy,
        revision,
        armed,
        needsReview,
        until,
        left,
        history,
        decision,
        note,
        busy: false,
        persistent: false,
        enabled,
        advice: !!advice,
      };
    }
    function command(req, s, run) {
      const before = snapshot(s, run);
      const log = (actor, choice, reason, outcome, d = snapshot(s, run).decision) => {
        needsReview = actor === 'pilot' && !!(d.proposedGoal || d.consensus || d.action === 'complete');
        note = outcome;
        history = [
          {
            at: Date.now(),
            actor,
            choice,
            context: d.current + ' · ' + d.remaining,
            reason,
            impact: d.impact,
            evidence: d.evidence,
            outcome,
            goal: s.goal,
          },
          ...history,
        ].slice(0, 80);
        revision++;
      };
      if (req.revision !== revision && req.op !== 'stop') throw Error('최신 방향을 다시 확인하세요.');
      const stop = () => {
        left = until = 0;
      };
      const goal = (value) => {
        if (value !== s.goal) s.criteria = WeaveCriteria.invalidate(s.criteria, 'goal');
        s.goal = value;
        advice = null;
        dismissed = false;
        stop();
      };
      const start = (d) => {
        if (!d.auto || !['start', 'resume'].includes(d.action)) throw Error(d.reason);
        s.session ||= 'demo-director';
        Object.assign(s, { active: true, seen: true, phase: 'ready' });
        s.events.push({ kind: 'SessionStart', provider: s.provider, time: Date.now(), seq: ++s.seq });
        log('pilot', d.label, d.reason, '예시 세션을 열었습니다. 실제 요청은 보내지 않았습니다.', d);
      };
      switch (req.op) {
        case 'save':
          policy = D.options(req);
          goal(req.goal.trim());
          log(
            'user',
            '작업 방향 저장',
            D.levels[policy.level] + ' · ' + (policy.direction || '방향 지움'),
            '목표와 방향을 갱신하고 기존 위임을 해제했습니다.'
          );
          break;
        case 'stop':
        case 'defer':
          stop();
          log(
            'user',
            req.op === 'stop' ? '위임 해제' : '판단 보류',
            before.decision.reason,
            '직접 판단할 때까지 자동 진행을 멈춥니다.',
            before.decision
          );
          break;
        case 'accept':
          if (!before.decision.proposedGoal) throw Error('현재 목표 초안을 다시 확인하세요.');
          goal(before.decision.proposedGoal);
          log(
            'user',
            '목표 확정',
            before.decision.reason,
            '새 목표를 적용하고 이전 위임을 해제했습니다.',
            before.decision
          );
          break;
        case 'dismiss':
          stop();
          dismissed = true;
          log('user', '초안 제외', before.decision.reason, '기존 목표를 유지합니다.', before.decision);
          break;
        case 'brief':
        case 'arm':
        case 'start': {
          if (!before.enabled || !policy.direction || !policy.level)
            throw Error('계정과 방향을 확인하세요.');
          if (req.op === 'start') {
            if (before.decision.proposedGoal) throw Error('목표 변경을 검토하세요.');
            start(
              D.evaluate({ ...s, flight: { enabled: true, view: { level: 'normal' } } }, policy, {
                run,
                armed: true,
                advice,
              })
            );
            break;
          }
          const arm = req.op === 'arm';
          if (arm) {
            left = req.limit;
            until = Date.now() + 3600000;
          }
          log(
            'user',
            arm ? '위임 시작' : '브리핑 요청',
            D.levels[policy.level],
            arm ? '예시 위임 시작' : '예시 상황 평가'
          );
          dismissed = false;
          advice = {
            action: 'continue',
            impact: 'low',
            consensus: false,
            goal: policy.direction.split('\n')[0].slice(0, 300),
            done: '확인한 근거를 기준으로 판단합니다.',
            current: s.active ? '최근 턴 검토' : '세션 시작 전 방향 확인',
            remaining: '완료 기준과 비교할 근거 수집',
            next: '검증할 항목 한 가지를 선택하세요.',
            reason: '예시 방향과 작업 상태를 검토했습니다.',
          };
          if (s.name === 'ledger-api' && s.criteria?.some((c) => c.status === 'blocked'))
            Object.assign(advice, {
              done: '같은 키로 순차 재시도한 결과를 확인했습니다.',
              current: '동시 요청이 겹치는 구간을 검토 중입니다.',
              remaining: '키를 먼저 선점한 뒤 4건의 동시 요청으로 재검증하세요.',
            });
          if (arm) left--;
          const d = snapshot(s, run).decision;
          log('pilot', d.label, d.reason, d.next, d);
          if (arm && left && d.auto && !s.active) {
            start(d);
            left--;
          }
          if (arm && (!left || d.consensus || d.action === 'complete')) stop();
          break;
        }
        case 'refresh':
          advice = null;
          dismissed = false;
          break;
        default:
          throw Error('지원하지 않는 예시입니다.');
      }
      return snapshot(s, run);
    }
    return { snapshot, command, reset };
  },
};
