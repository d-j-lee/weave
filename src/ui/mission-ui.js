'use strict';
// The only actions exposed on the work page are navigation and local disclosure.
const missionUI = (() => {
  const M = WeaveMission;
  const names = {
    terminal: '터미널',
    board: '위임 검토',
    checks: '검증 확인',
    criteria: '완료 기준',
    provider: '계정 확인',
    limits: '세션 한도',
    forecast: '한도 근거',
    coach: '개입 설정',
    tasks: '할 일',
    handoff: '인계문',
    recovery: '중단 기록',
    history: '개입 기록',
    proposal: '목표 비교',
    decision: '판단 근거',
  };
  let owner, previous, stamp;
  const put = (id, value) => putText($(id), value ?? '');
  const toggle = (expanded) => {
    $('missionExpand').setAttribute('aria-expanded', String(expanded));
    show($('missionDetail'), expanded);
  };
  function render(s, d) {
    const key = JSON.stringify([s.cwd, s.provider, s.routing?.epoch, s.routing?.scope]);
    if (owner !== api || previous !== key) {
      owner = api;
      previous = key;
      toggle(false);
    }
    const hint = M.summary(s, d);
    show($('mission'), !!hint);
    if (!hint) {
      for (const id of [
        'missionLabel',
        'missionCue',
        'missionDone',
        'missionNow',
        'missionLeft',
        'missionLatest',
      ])
        put(id, '');
      $('missionExpand').removeAttribute('title');
      toggle(false);
      return;
    }
    const el = $('mission');
    if (el.dataset.kind !== hint.kind) el.dataset.kind = hint.kind;
    const message = hint.message;
    put('missionLabel', hint.title);
    put('missionCue', message);
    const title = '완료·현재·남은 일 보기 · ' + message;
    if ($('missionExpand').title !== title) $('missionExpand').title = title;
    putText($('missionAction').firstElementChild, names[hint.target] || '상세 보기');
    const a = d.decision;
    put('missionDone', a.done);
    put('missionNow', a.current);
    put('missionLeft', a.remaining);
    const latest = d.history[0];
    put(
      'missionLatest',
      latest
        ? [time(latest.at), latest.actor === 'user' ? '사용자' : '오토파일럿', latest.choice].join(
            ' · '
          )
        : ''
    );
    show($('missionHistory'), !!latest && hint.target !== 'history');
    show($('missionDecide'), !d.armed && !d.busy && (example || d.persistent));
  }
  on('missionExpand', () => {
    toggle($('missionDetail').hidden);
    requestFit();
  });
  on('missionHistory', () => directorUI.open('history'));
  on('missionDecide', () => directorUI.open('reflection'));
  on('missionAction', () => {
    const hint = M.summary(state);
    if (!hint || owner !== api) return;
    if (hint.target === 'handoff') return studio.go('handoff');
    if (!directorUI.navigate(hint.target)) directorUI.open(hint.target);
  });

  const date = new Intl.DateTimeFormat('ko-KR', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const format = (at) => (Number.isFinite(new Date(at).getTime()) ? date.format(at) : '시각 미확인');
  const percent = (value) => Math.floor(value * 100) / 100 + '%';
  function ledger(cap, d) {
    const allowed = !!d.enabled;
    show($('directorQuota'), allowed);
    const box = $('directorWindows');
    if (!allowed) {
      box.replaceChildren();
      delete box.dataset.key;
      put('directorResetHint', '');
      return;
    }
    const stamp = JSON.stringify([cap.rows, cap.limit, cap.left, cap.projectAt, cap.reserve]);
    if (box.dataset.key !== stamp) {
      box.dataset.key = stamp;
      const entries = cap.rows.map((r) => [
        r.label,
        r.verified
          ? [
              '잔여 ' + percent(r.left),
              r.pending && '차감 대기 ' + r.pending + '%p',
              r.held && '협업 예약 ' + r.held + '%p',
              '측정 ' + time(r.at),
              '초기화 예정 ' + format(r.reset),
            ]
              .filter(Boolean)
              .join(' · ')
          : '새 측정 필요',
      ]);
      entries.push([
        '24시간',
        [
          cap.limit ? '프로젝트 잔여 ' + cap.left + '/' + cap.limit + '회' : '프로젝트 자동 호출 중지',
          cap.projectAt && '다음 1회 ' + format(cap.projectAt) + ' 이후',
        ]
          .filter(Boolean)
          .join(' · '),
      ]);
      box.replaceChildren(...entries.flatMap(([k, v]) => [node('dt', '', k), node('dd', '', v)]));
    }
    const hint = [
      Number.isFinite(cap.reserve) && '안전 여유 ' + cap.reserve + '%p를 남깁니다.',
      '잔여량은 미반영 차감과 협업 예약을 뺀 추정치입니다. 초기화 뒤 새 측정이 필요합니다.',
    ];
    put('directorResetHint', hint.filter(Boolean).join(' '));
  }

  function forecast(d, dirty, cap) {
    const limit = Number($('directorLimit').value);
    const spent = d.armed && !dirty;
    ledger(cap, d);
    const n = spent ? d.limit : !dirty && d.interruption ? d.interruption.limit : limit;
    let colors = [],
      caption,
      detail,
      why;
    if (!dirty && d.interruption && !d.armed) {
      const point = d.interruption;
      caption = '중단된 위임';
      colors = Array(point.used).fill('spent');
      detail = '마지막 차감 기록 ' + point.used + '/' + point.limit + '회';
      why = '실행 결과를 확인하고 새로 위임하세요. 이전 승인은 만료됐습니다.';
    } else if (spent) {
      const used = Math.max(0, n - d.left);
      colors = Array(used).fill('spent');
      caption = '현재 위임';
      detail = used + '회 사용 · ' + d.left + '회 남음';
      why =
        (d.until ? time(d.until) + '까지 · ' : '') +
        (d.waiting
          ? cap.constrained
            ? cap.why
            : '새 작업 근거 대기'
          : '프로젝트 잔여 ' + cap.left + '회');
    } else {
      caption = dirty ? '편집 중 · 위임 예상' : '위임 예상';
      try {
        const result = M.estimate(
          state,
          {
            direction: $('directorDirection').value,
            goal: $('directorGoal').value,
            level: Number($('directorLevel').value),
            limit,
          },
          latestRun
        );
        colors = [
          ...Array(result.coach).fill('coach'),
          ...Array(result.normal).fill('normal'),
          ...Array(result.short).fill('short'),
        ];
        detail =
          [
            result.coach && '브리핑 1회',
            result.normal && '일반 최대 ' + result.normal + '턴',
            result.short && '짧은 확인 1턴',
          ]
            .filter(Boolean)
            .join(' · ') || '지금은 자동 요청 없음';
        why = result.why;
      } catch {
        detail = '입력을 확인하세요.';
        why = '목표와 작업 방향을 확인한 뒤 다시 계산합니다.';
      }
    }
    if (
      d.enabled &&
      cap.constrained &&
      cap.checkAt &&
      (d.waiting || !d.armed) &&
      (!d.interruption || dirty) &&
      Number($('directorLevel').value) > 0
    ) {
      why += ' · ' + format(cap.checkAt) + ' 이후 재확인';
      if (cap.beyond) why += spent ? ' · 승인 만료 이후' : ' · 60분 승인 범위 밖';
    }
    $('directorForecast').classList.toggle(
      'quotaLate',
      !!(d.enabled && cap.beyond && cap.constrained && !d.interruption && (d.waiting || !d.armed))
    );
    put('forecastLabel', caption);
    put('forecastTotal', spent ? '상한 ' + n + '회' : '프로젝트 잔여 ' + cap.left + '회');
    put('forecastSteps', detail);
    put('forecastReason', why);
    const meter = $('forecastMeter');
    const sig = [n, ...colors].join('/');
    if (meter.dataset.sig !== sig) {
      meter.dataset.sig = sig;
      meter.replaceChildren(...Array.from({ length: n }, (_, i) => node('b', colors[i] || 'unused')));
    }
  }

  // This is an owner-local form. Never silently rebind a draft to fresh evidence.
  function version(d) {
    return JSON.stringify([
      state.seq,
      d.revision,
      state.goal,
      state.goalEpoch,
      state.tasks,
      state.session,
      state.phase,
      state.provider,
      state.routing?.epoch,
      d.interruption?.at,
      state.checks?.[0]?.status,
      latestRun?.id,
      latestRun?.status,
      latestRun?.applied,
    ]);
  }
  function review(d, dirty, pending) {
    const point = d.interruption;
    show($('directorRecovery'), !!point);
    if (point) {
      put(
        'directorCheckpoint',
        [
          new Date(point.at).toLocaleString('ko-KR'),
          M.stages[point.stage] || '기록 확인',
          '승인 ' + point.limit + '회 중 ' + point.used + '회 차감 기록',
        ].join(' · ')
      );
    }
    put('directorDefer', point ? '중단 확인' : '판단 보류');
    const locked = d.armed || d.busy || !!pending || dirty;
    const stale = !!stamp && stamp !== version(d);
    const text = $('reflectReason').value.trim();
    const available = example || d.persistent;
    show($('directorReflection'), available);
    if (!available) return;
    const disabled = !!pending || d.armed || d.busy;
    for (const id of ['reflectReason', 'reflectChoice', 'reflectImpact']) $(id).disabled = disabled;
    $('reflectSave').disabled = locked || stale || !text;
    show($('reflectRefresh'), stale);
    $('reflectRefresh').disabled = locked;
    put(
      'reflectPrivacy',
      stale
        ? '작업 상태가 바뀌었습니다. 최신 브리핑과 대조한 뒤 기록하세요.'
        : d.armed || d.busy
          ? '자동 개입이 끝난 뒤 판단을 기록할 수 있습니다.'
          : dirty
            ? '목표와 작업 방향의 편집부터 마치세요.'
            : point
              ? '판단을 기록해도 중단 지점은 남습니다. 변경과 검증을 대조한 뒤 ‘중단 확인’을 누르세요.'
              : example
                ? '예시 이력에만 남으며 작업을 실행하지 않습니다.'
                : '로컬에 암호화합니다. 실행 권한과 완료 기준은 바뀌지 않습니다.'
    );
  }
  function reflection(d) {
    if (!stamp || version(d) !== stamp || $('reflectSave').disabled)
      throw Error('현재 작업 상태와 판단 이유를 다시 확인하세요.');
    return {
      seq: state.seq,
      disposition: $('reflectChoice').value,
      impact: $('reflectImpact').value,
      reason: $('reflectReason').value,
    };
  }
  function reveal(target) {
    const id = {
      history: 'directorHistory',
      proposal: 'directorProposal',
      recovery: 'directorRecovery',
      reflection: 'directorReflection',
      decision: 'directorPlan',
      forecast: 'directorQuota',
    }[target];
    const el = id && $(id);
    if (!el || el.hidden) return;
    if (el.tagName === 'DETAILS') el.open = true;
    (target === 'forecast' ? $('directorForecast') : el).scrollIntoView({ block: 'nearest' });
    if (target === 'reflection') $('reflectReason').focus({ preventScroll: true });
    else {
      const focus = el.querySelector('summary,button:not(:disabled)') || el;
      if (focus === el) el.tabIndex = -1;
      focus.focus({ preventScroll: true });
    }
  }
  function recorded() {
    stamp = null;
    $('reflectReason').value = '';
    $('directorReflection').open = false;
    $('historyClear').click();
    reveal('history');
    const latest = $('directorEntries').querySelector('details');
    if (latest) {
      latest.open = true;
      latest.scrollIntoView({ block: 'nearest' });
    }
  }
  function init(current, refresh, submit) {
    stamp = null;
    const choice = $('reflectChoice');
    for (const [value, label] of Object.entries(WeaveDirector.dispositions))
      choice.add(new Option(label, value));
    $('reflectImpact').value = current().decision.impact;
    for (const id of ['reflectReason', 'reflectChoice', 'reflectImpact']) {
      $(id).oninput = () => {
        stamp ||= version(current());
        refresh();
      };
    }
    on('reflectRefresh', () => {
      stamp = version(current());
      refresh();
      reveal('decision');
    });
    on('reflectSave', () => submit('reflect'));
    on('directorInspect', () => {
      $('historyClear').click();
      reveal('history');
      const receipt = $('directorEntries').querySelector('details');
      if (receipt) {
        receipt.open = true;
        receipt.scrollIntoView({ block: 'nearest' });
      }
    });
    on('directorReflect', () => reveal('reflection'));
    $('directorLimit').onchange = refresh;
  }
  return { render, forecast, review, reflection, recorded, reveal, init };
})();
