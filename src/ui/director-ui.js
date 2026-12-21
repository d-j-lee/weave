'use strict';
// The host owns policy, grants and execution. The renderer can edit a draft or
// request a decision against the revision the user actually saw.
const directorUI = (() => {
  const levelHints = [
    '로컬 진행 상황과 근거만 갱신합니다.',
    '다음 행동을 제안합니다. 실행은 직접 결정합니다.',
    '매 단계에서 사용자 판단을 기다립니다.',
    '영향이 낮은 단계만 이어 갑니다. 새 작업과 예외는 직접 확인합니다.',
    '세션 시작과 후속을 맡깁니다. 권한 요청과 큰 결정은 직접 확인하세요.',
  ];
  const impacts = { low: '낮음', medium: '보통', high: '높음' };
  // Only local, fixed navigation targets. Advice text cannot select a command.
  const destinations = {
    terminal: ['터미널 확인', '#jumpTerminal'],
    board: ['위임 검토', '#openBoard'],
    checks: ['검증 확인', '#jumpTests'],
    changes: ['변경 파일', 'button[data-tab="git"]'],
    criteria: ['완료 기준 확인', '#goalChecks'],
    provider: ['계정과 구독', '#subscriptions'],
    limits: ['세션 한도 확인', '#autopilot'],
    coach: ['턴 개입 설정', '#lensPolicy'],
    tasks: ['할 일 확인', '#workTasks .workTask'],
  };
  // A new step may be possible even though the last delegation handed back
  // control. Show the handback first, leaving the host's policy unchanged.
  const handedBack = (d) =>
    !d.armed &&
    !d.busy &&
    d.needsReview &&
    (['continue', 'investigate'].includes(d.decision.action) ||
      (!!WeaveMission.handback(d) &&
        !d.decision.target &&
        !d.decision.proposedGoal &&
        d.decision.impact !== 'high' &&
        d.decision.action !== 'complete'));
  function destination() {
    const { target } = snapshot.decision;
    if (target === 'limits' && !state.flight?.armed) return null;
    return (
      destinations[target] ||
      ((handedBack(snapshot) || (example && api.trial)) && state.active && destinations.terminal)
    );
  }
  const put = (id, value) => putText($(id), value ?? '');
  const editing = () => $('dialog').open && !!$('directorPanel');
  const fields = ['Goal', 'Direction', 'Level'];
  const when = new Intl.DateTimeFormat('ko-KR', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  let owner, scope, snapshot, original, dirty, pending, error, historyStamp, consent;
  let reflectionDefaults, sourceId;
  const reflectionValues = () => [$('reflectChoice').value, $('reflectImpact').value];
  const saved = () => [state.goal || '', snapshot.direction, String(snapshot.level)];
  const changed = (values) => fields.some((field, i) => $(`director${field}`).value !== values[i]);
  function reset() {
    original = saved();
    fields.forEach((field, i) => ($(`director${field}`).value = original[i]));
    dirty = false;
    error = '';
  }

  function status(d) {
    if (d.busy) return '판단 중';
    if (d.attached && state.flight?.confirming) return '요청 출력 확인 중';
    if (d.armed) {
      if (d.handbackCue) return '이번 턴 뒤 인계';
      const mode = d.waiting
        ? WeaveMission.capacity(state, d).constrained
          ? '한도 대기'
          : '변경 대기'
        : d.level <= 2
          ? 'AI 관찰'
          : '자동 개입';
      return mode + ' · ' + d.left + '회 남음';
    }
    if (d.needsReview || (d.decision.consensus && d.direction)) return '확인 필요';
    return !d.enabled ? '로컬 전용' : state.flight?.armed ? '세션 위임 중' : '로컬 관찰';
  }
  // A saved level is a preference. Only the host snapshot can describe a live grant.
  function authority(d) {
    if (!d.armed) return '프로젝트 위임 꺼짐 · ' + (state.flight?.armed ? '세션 위임 중' : status(d));
    return [
      d.limit === 1 ? '1회 승인' : '현재 위임 · ' + WeaveDirector.levels[d.level],
      d.handback && d.handback !== 'standard' && '인계 조건 · ' + WeaveDirector.handbacks[d.handback],
      status(d),
      d.until && time(d.until) + '까지',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  function renderLauncher() {
    const d = snapshot;
    missionUI.render(state, d);
    show($('director'), !!d);
    show($('tryDirector'), !!(example && !api.secondary && d && !d.direction && !d.armed && !d.busy));
    show($('directorQuickStop'), !!(d?.armed || d?.busy));
    if (!d) return;
    const badge = status(d);
    const summary =
      handedBack(d) && d.note ? d.note : d.direction ? d.decision.reason : '목표와 작업 방향 설정';
    put('directorState', badge);
    put('directorSummary', summary);
    const mode = d.busy || d.armed ? 'active' : badge === '확인 필요' ? 'ask' : 'local';
    if ($('director').dataset.mode !== mode) $('director').dataset.mode = mode;
    const title = ['프로젝트 오토파일럿', badge, summary].join(' · ');
    if ($('director').title !== title) $('director').title = title;
    $('directorQuickStop').disabled = pending?.op === 'stop';
  }

  function historyRow(row) {
    const detail = node('details');
    const summary = node('summary');
    const heading = node('span', 'directorRecord');
    const actor = row.actor === 'user' ? '사용자' : '오토파일럿';
    const date = new Date(row.at);
    const timestamp = node('time', '', when.format(date));
    timestamp.dateTime = date.toISOString();
    timestamp.title = date.toLocaleString('ko-KR');
    heading.append(
      timestamp,
      node('b', '', actor),
      node('span', '', row.choice),
      node('small', '', '영향 ' + impacts[row.impact])
    );
    summary.append(heading);
    const info = node('dl');
    for (const [label, value] of [
      ['당시 목표', row.goal],
      ['상황', row.context],
      ['판단 이유', row.reason],
      ['근거', row.evidence.join('\n')],
      ['당시 안내', row.outcome],
      ['직전 자동 요청 결과', row.effect && interventionUI.outcome(row.effect)],
    ]) {
      if (value) info.append(node('dt', '', label), node('dd', '', value));
    }
    if (row.effect) info.append(node('dt', '', '현재 평가'), node('dd', 'adaptVerdict'));
    detail.append(summary, info, node('div', 'traceReview'));
    detail.ontoggle = () => {
      if (detail.open && detail.isConnected && editing() && owner === api) refreshComparisons();
    };
    return detail;
  }

  function refreshComparisons() {
    const open = $('directorEntries').querySelectorAll('details[open]');
    if (!open.length) return;
    const series = WeaveDecisionPath.build(state, snapshot);
    for (const detail of open) {
      const result = WeaveDecisionPath.review(series, detail.position);
      const stamp = JSON.stringify(result);
      if (result && detail.comparison !== stamp) {
        traceUI.comparison(detail.querySelector('.traceReview'), result);
        detail.comparison = stamp;
      }
    }
  }

  function renderHistory(rows) {
    const box = $('directorEntries');
    const kind = $('historyKind').value;
    const query = $('historySearch').value.trim().normalize('NFC').toLowerCase();
    const count = rows.length;
    const samples = snapshot.adaptation?.samples || [];
    const source = samples.find((s) => s.id === sourceId);
    // The observation window can expire without a new decision or revision.
    const stamp = JSON.stringify([
      snapshot.revision,
      count,
      rows[0]?.at,
      kind,
      query,
      source?.id,
      samples.map(({ id, position, rating, outcome }) => [id, position, rating, outcome]),
    ]);
    if (stamp === historyStamp) return refreshComparisons();
    historyStamp = stamp;
    // Filtering must never change which observation immediately followed a decision.
    let outside;
    rows = rows
      .map((row, position) => ({ row, position }))
      .filter(({ row, position }) => {
        const match =
          (kind === 'all' || row.actor === kind || (kind === 'high' && row.impact === 'high')) &&
          (!query ||
            [row.goal, row.choice, row.reason, row.context, row.outcome, ...row.evidence].some(
              (value) => value?.normalize('NFC').toLowerCase().includes(query)
            ));
        if (!match && source?.position === position && row.effect?.id === source.id) outside = position;
        return match || position === outside;
      });
    const found = rows.length - Number(outside !== undefined);
    put(
      'directorTotal',
      (found === count ? '' : found + ' / ') +
        count +
        '건 · 최신순' +
        (outside !== undefined ? ' · 필터 밖 결과 기록 1건 포함' : '')
    );
    if (!rows.length) {
      box.replaceChildren(
        node(
          'small',
          '',
          count
            ? '일치하는 판단 기록이 없습니다.'
            : '작업 방향을 저장하면 사용자 선택과 자동 판단이 여기에 남습니다.'
        )
      );
      return;
    }
    // Keep an open record and its keyboard focus intact on incoming decisions.
    const old = new Map();
    for (const detail of box.children) {
      if (!old.has(detail.record)) old.set(detail.record, []);
      old.get(detail.record).push(detail);
    }
    rows.forEach(({ row, position }, i) => {
      const key = JSON.stringify(row);
      const detail = old.get(key)?.shift() || historyRow(row);
      detail.record = key;
      detail.position = position;
      detail.classList.toggle('adaptOriginal', outside === position);
      if (row.effect) {
        const sample = samples.find((s) => s.position === position && s.id === row.effect.id);
        const value = sample?.rating;
        const label = value === 'none' ? '평가 전' : WeaveIntervention.ratings[value];
        const result = sample?.outcome !== 'none' && WeaveIntervention.outcomes[sample?.outcome];
        putText(
          detail.querySelector('.adaptVerdict'),
          [label, result].filter(Boolean).join(' · ') || '현재 집계 대상 아님'
        );
      }
      if (box.children[i] !== detail) box.insertBefore(detail, box.children[i] || null);
    });
    while (box.children.length > rows.length) box.lastChild.remove();
    refreshComparisons();
  }

  function interventionLock(d) {
    if (state.learningReason) return state.learningReason;
    if (state.phase === 'approval' || state.pendingPermission) return '권한 요청을 먼저 확인하세요.';
    if (d.busy || d.armed || state.flight?.armed) return '위임과 판단이 끝나면 변경할 수 있습니다.';
    if (dirty || changed(original)) return '목표와 작업 방향을 저장하거나 편집을 취소하세요.';
    if (reflectionValues().some((v, i) => v !== reflectionDefaults[i]))
      return '내 판단을 기록하거나 선택과 예상 영향을 처음 값으로 돌리세요.';
    if ($('reflectReason').value) return '작성 중인 내 판단을 먼저 기록하거나 초안을 비우세요.';
    if (!example && !d.persistent) return '기록을 저장할 수 없어 변경할 수 없습니다.';
    return '';
  }

  function selectIntervention({ op, revision, id, rating, outcome, paused }) {
    if (
      !editing() ||
      owner !== api ||
      scope !== detailGuard.scope() ||
      revision !== snapshot?.revision ||
      pending
    )
      return;
    const a = snapshot.adaptation;
    if (!a) return;
    const sample = a.samples.find((s) => s.id === id);
    if (op === 'source') {
      if (!sample || snapshot.history[sample.position]?.effect?.id !== id) return;
      sourceId = id;
      renderHistory(snapshot.history);
      const row = [...$('directorEntries').children].find((el) => el.position === sample.position);
      if (!row) return;
      $('directorHistory').open = row.open = true;
      refreshComparisons();
      row.querySelector('summary').focus({ preventScroll: true });
      row.scrollIntoView({ block: 'start' });
      return;
    }
    if (interventionLock(snapshot)) return;
    if (op === 'settings') return learningUI.open();
    if (op === 'pauseLearning' && a.mode === 'auto' && paused === !a.paused)
      return command(op, { paused });
    if (op === 'outcome' && sample && a.mode !== 'off' && outcome !== sample.outcome)
      return command(op, { id, outcome });
    if (op === 'rate' && sample && a.mode !== 'off' && rating !== sample.rating)
      return command(op, { id, rating });
  }

  function renderDecision() {
    const d = snapshot;
    const returned = handedBack(d);
    const debit = WeaveMission.handback(d);
    const decision = returned
      ? {
          ...d.decision,
          label: '결과 확인',
          reason: d.note || '자동 개입이 종료됐습니다.',
          next: '터미널 출력과 변경 파일을 대조한 뒤 다음 작업을 결정하세요.',
          auto: false,
        }
      : d.decision;
    put('directorStatus', authority(d));
    $('directorStatus').dataset.active = String(d.armed);
    put('directorProject', state.name);
    put(
      'directorScope',
      [
        routingUI.label(state.routing?.scope, state.routing?.kind, state.provider),
        example ? '오프라인 예시' : d.persistent ? '방향·이력 암호화' : '기록 저장 불가',
      ].join(' · ')
    );
    put(
      'directorPrivacy',
      example
        ? '예시 데이터로만 동작합니다. 앱을 닫으면 편집 내용이 사라집니다.'
        : '최종 목표는 로컬 프로젝트 기록에 평문으로 저장됩니다. AI 브리핑은 목표·방향·업무·완료 기준과 진행 요약을 Claude에 보냅니다.'
    );
    put('directorSource', d.advice ? '진행 브리핑 · Claude' : '진행 브리핑 · 로컬');
    for (const field of ['done', 'current', 'remaining', 'reason', 'next', 'label'])
      put('director' + field[0].toUpperCase() + field.slice(1), decision[field]);
    put(
      'directorImpact',
      debit
        ? '위임 ' + debit.used + '/' + debit.limit + '회 차감'
        : '영향 ' + impacts[decision.impact] + (decision.auto ? ' · 자동' : '')
    );
    $('directorPlan').dataset.impact = decision.impact;
    const list = $('directorEvidence').querySelector('ul');
    if (list.textContent !== decision.evidence.join(''))
      list.replaceChildren(...decision.evidence.map((e) => node('li', '', e)));
    show($('directorEvidence'), decision.evidence.length > 0);
    const proposed = decision.proposedGoal;
    show($('directorProposal'), !!proposed && proposed !== state.goal);
    put('directorProposedGoal', proposed);
    put('directorGoalNote', example ? '' : '반영하면 목표를 평문으로 저장하고 이전 위임을 해제합니다.');
    put('directorNote', [decision.next, decision.reason].includes(d.note) ? '' : d.note);
    const link = destination();
    show($('directorFollow'), !!link);
    show($('directorReviewChanges'), !!debit || returned);
    if (link) put('directorFollow', link[0]);
    renderHistory(d.history);
    controls();
  }

  function previewHint(preview) {
    if (preview.scenario === 'interrupted' && !snapshot.armed && !preview.running)
      return '자동 개입을 켜면 첫 도구 사용 직후 프로젝트 중단과 복귀를 재현합니다.';
    if (state.phase === 'approval' && state.provider === 'claude')
      return preview.last ? '' : '터미널에 /deny 를 입력하면 예시 권한 요청을 거절합니다.';
    if (preview.running)
      return preview.last ? '' : '예시 턴 진행 중 · 다음 이벤트가 자동으로 표시됩니다.';
    if (preview.waiting && ['cold', 'limited'].includes(preview.scenario))
      return '예시 상황을 ‘정상 진행’으로 바꾸면 한도를 다시 확인합니다.';
    if (!api.trial || !snapshot.enabled || snapshot.busy) return '';
    if ((snapshot.armed || !preview.last) && state.phase === 'ready')
      return '터미널에 요청을 입력하면 예시 턴이 시작됩니다.';
    if (state.active && state.phase === 'ready')
      return '다른 상황을 선택하고 터미널에 요청을 입력하세요. 세션을 종료하면 시작 단계부터 다시 체험할 수 있습니다.';
    return '';
  }

  function previewControls(locked, cap) {
    const preview = state.preview;
    show($('directorPreview'), example && !!preview);
    if (!example || !preview) return;
    const scenario = $('directorScenario');
    if (scenario.value !== preview.scenario) scenario.value = preview.scenario;
    scenario.disabled =
      locked || preview.running || (snapshot.armed && !preview.waiting) || !snapshot.enabled;
    show($('directorTry'), !api.trial);
    $('directorTry').disabled = locked || dirty;
    show($('directorStep'), !!preview.running);
    $('directorStep').disabled = locked;
    const usage = cap.rows.map(
      (r) => r.label + ' ' + (r.verified ? Math.floor(r.left * 10) / 10 + '%' : '미확인')
    );
    put('directorUsage', ['호출 잔여 ' + cap.left + '/' + cap.limit + '회', ...usage].join(' · '));
    put('directorLast', preview.last ? '최근 출력 · ' + preview.last : '');
    show($('directorLast'), !!preview.last);
    const hint = previewHint(preview);
    put('directorPreviewHint', hint);
    show($('directorPreviewHint'), !!hint);
  }

  let refreshAt;
  function refreshBudget(cap) {
    clearTimeout(refreshAt);
    const now = Date.now();
    const boundaries = [
      cap.projectAt,
      ...cap.rows.filter((r) => r.verified).flatMap((r) => [r.at + 600000, r.reset]),
      ...WeaveChecks.budget(state, now).charges.map((c) => c.time + 86400000),
    ];
    const next = Math.min(...boundaries.filter((t) => t > now));
    if (next - now > 86400000) return;
    refreshAt = setTimeout(
      () => {
        if (editing() && owner === api) {
          controls();
          refreshComparisons();
        }
      },
      next - now + 10
    );
  }

  function controls() {
    const d = snapshot;
    const level = Number($('directorLevel').value);
    const locked = !!pending || d.busy;
    const conflict =
      dirty && pending?.op !== 'save' && saved().some((value, i) => value !== original[i]);
    const stopped = !d.armed && !d.busy;
    const waiting = state.phase === 'approval' || !!state.pendingPermission;
    const editable = example || d.persistent;
    const coach = state.coach?.override || state.coach?.global;
    const watch =
      !d.level ||
      WeaveLens.abstain(d) ||
      coach?.mode === 'watch' ||
      (coach && WeaveLens.abstain(coach));
    const conflictRun = WeaveMission.conflict(state, d, latestRun);
    const blocked =
      locked ||
      dirty ||
      !editable ||
      !d.enabled ||
      waiting ||
      watch ||
      !d.direction ||
      !!conflictRun ||
      !!state.problem ||
      ['failed', 'ending'].includes(state.phase);
    const cap = WeaveMission.capacity(state, d);
    const meter = state.flight?.view?.level;
    const connect =
      stopped &&
      !state.active &&
      d.enabled &&
      level > 0 &&
      !conflictRun &&
      (cap.missing || meter !== 'normal');
    const noBudget = cap.constrained;
    previewControls(locked, cap);
    refreshBudget(cap);
    missionUI.forecast(d, dirty, cap);
    missionUI.review(d, dirty, pending);
    $('directorAdaptation').refresh(d, interventionLock(d), pending, watch);
    put(
      'directorLevelLabel',
      dirty ? '개입 범위 초안' : d.armed && d.limit > 1 ? '승인한 개입 범위' : '다음 위임 범위'
    );
    put('directorLevelName', WeaveDirector.levels[level]);
    $('directorLevel').setAttribute('aria-valuetext', WeaveDirector.levels[level]);
    put('directorLevelHint', levelHints[level]);
    put('directorCount', $('directorDirection').value.length + ' / 2,400');
    for (const field of fields) $(`director${field}`).disabled = pending?.op === 'save' || !editable;
    $('directorBrief').disabled =
      blocked ||
      d.armed ||
      noBudget ||
      state.phase === 'busy' ||
      !!state.helpers?.some((h) => h.status === 'running');
    $('directorAccept').disabled = $('directorDismiss').disabled = locked || dirty || !editable;
    show($('directorDefer'), stopped && editable);
    $('directorDefer').disabled = locked || dirty || !editable;
    show($('directorSave'), editable && dirty);
    $('directorSave').disabled = locked || !dirty || conflict || !editable;
    $('directorSave').classList.toggle('primary', dirty);
    show($('directorReset'), dirty);
    $('directorReset').disabled = !!pending;
    show($('directorCold'), connect);
    $('directorConnect').disabled = locked || dirty || d.armed || waiting;
    put(
      'directorMeter',
      cap.missing
        ? '보호된 세션을 열어 최신 측정값을 받습니다. 필요하면 직접 한 턴을 요청하세요.'
        : '한도 여유를 확인하는 연결입니다. 작업 요청을 자동으로 보내지 않습니다.'
    );
    show(
      $('directorStart'),
      stopped && !state.active && !connect && !d.interruption && d.level === 4 && d.enabled
    );
    $('directorStart').disabled =
      blocked ||
      d.armed ||
      noBudget ||
      !$('directorProposal').hidden ||
      !['resume', 'start'].includes(d.decision.action);
    const writing = !!$('reflectReason').value.trim();
    const leaving = dirty || locked || writing;
    for (const id of [
      'directorFollow',
      'directorReviewChanges',
      'directorFlight',
      'directorCoach',
      'directorChanges',
      'directorChecks',
    ])
      $(id).disabled = leaving;
    $('directorCap').disabled = leaving || d.armed;
    $('directorReflect').disabled = locked || dirty || !editable;
    $('directorResolve').disabled = locked || dirty;
    show($('directorBudget'), stopped && !dirty && level > 0 && d.enabled);
    show(
      $('directorBoundary'),
      stopped && !dirty && level >= 3 && d.enabled && (state.active || $('directorLimit').value !== '1')
    );
    $('directorHandback').disabled = locked;
    show($('directorArm'), stopped && !dirty && level > 0 && d.enabled);
    put('directorArm', level < 3 ? 'AI 관찰 켜기' : '자동 개입 켜기');
    $('directorArm').disabled = blocked;
    show($('directorStop'), !stopped);
    $('directorStop').disabled = pending?.op === 'stop';
    put(
      'directorMessage',
      error ||
        (conflict
          ? '저장된 목표나 방향이 바뀌었습니다. 초안을 복사한 뒤 편집을 취소하고 변경 내용을 확인하세요.'
          : '')
    );
    guidance({ d, waiting, cap, writing, editable, conflictRun, watch, level });
  }

  function guidance({ d, waiting, cap, writing, editable, conflictRun, watch, level }) {
    let terms, target;
    const single = $('directorLimit').value === '1';
    if (d.busy) terms = '판단 중에도 다음 요청을 중지할 수 있습니다.';
    else if (pending) terms = '요청을 확인하고 있습니다.';
    else if (dirty)
      terms = d.armed
        ? '저장하면 기존 위임을 해제합니다.'
        : '저장하지 않고 닫으면 편집 내용이 사라집니다.';
    else if (waiting) {
      terms = '권한 요청은 터미널에서 직접 확인하세요.';
      target = 'terminal';
    } else if (d.armed) {
      if (d.handbackCue) {
        terms = d.handbackCue + ' · 이번 턴이 끝나면 자동 요청을 멈춥니다.';
        target = 'terminal';
      } else if (d.waiting && cap.constrained) {
        terms = cap.beyond
          ? '현재 추정으로는 여유가 생기기 전에 위임이 끝납니다. 만료 후에는 다시 승인하세요.'
          : cap.missing && !state.active
            ? '현재 호출 없이 대기합니다. 직접 한도를 확인하려면 중지 후 보호 세션을 여세요.'
            : '사용량이 확인되면 승인 시간 안에 자동으로 판단을 재개합니다.';
        target = 'forecast';
      } else if (d.attached && state.phase === 'ready') {
        terms = '터미널에 직접 요청하세요. 그 턴이 끝나면 진행 근거를 확인합니다.';
        target = 'terminal';
      } else terms = '중지하면 다음 자동 판단과 개입을 멈춥니다. 진행 중인 세션은 유지합니다.';
    } else if (writing) {
      terms = '작성 중인 판단은 기록하기 전까지 저장되지 않습니다.';
      target = 'reflection';
    } else if (!editable || !d.enabled) {
      terms = WeaveMission.access(state, d);
      target = 'provider';
    } else if (conflictRun) {
      terms = conflictRun.why;
      target = conflictRun.target;
    } else if (state.problem || ['failed', 'ending'].includes(state.phase)) {
      terms = '현재 세션의 종료 상태와 오류를 확인하세요.';
      target = 'terminal';
    } else if (d.interruption) {
      terms = '새 위임을 승인하기 전에 변경 파일과 검증 기록을 대조하세요.';
      target = 'recovery';
    } else if (watch) {
      terms = '관찰 전용입니다. 작업 방향과 턴 개입 정책을 확인하세요.';
      if (d.level && !WeaveLens.abstain(d)) target = 'coach';
    } else if (!d.direction) {
      terms = '먼저 작업 방향을 작성하고 저장하세요.';
      target = 'direction';
    } else if (cap.constrained) {
      terms = !cap.limit
        ? '프로젝트 자동 호출이 꺼져 있습니다. 호출 설정을 확인하세요.'
        : cap.beyond
          ? '여유가 생기기 전에 승인이 만료될 수 있습니다. 한도를 확인하세요.'
          : '호출 없이 대기하다가 승인 시간 안에 여유가 확인되면 자동으로 판단합니다.';
      target = 'forecast';
    } else if (d.needsReview) {
      terms = '마지막 실행 근거를 대조하세요. 판단 기록에는 호출이나 새 실행 권한이 따르지 않습니다.';
      target = 'reflection';
    } else if (level >= 3 && !single && state.active && state.phase === 'ready')
      terms = '세션에 직접 요청하면 그 턴이 끝난 뒤 다음 행동을 판단합니다.';
    else if (level >= 3 && state.active && state.phase === 'busy')
      terms = '진행 중인 턴의 새 도구 사용과 종료 신호를 확인한 뒤 다음 단계를 판단합니다.';
    if (!$('directorArm').hidden && !$('directorArm').disabled) {
      let scope = '브리핑만';
      if (level >= 3 && (!single || state.active)) {
        const steps = level === 3 ? '저위험 단계' : state.active ? '후속' : '시작·후속';
        scope = single ? '브리핑 또는 ' + steps : '브리핑·' + steps + ' 합산';
      }
      const briefFirst =
        single && level >= 3 && state.active && state.phase === 'ready' && !cap.constrained;
      terms = [
        '승인 시 ' + scope,
        '최대 60분',
        Number.isFinite(cap.reserve) && '안전 여유 ' + cap.reserve + '%',
        !$('directorBoundary').hidden &&
          $('directorHandback').value !== 'standard' &&
          '이번 위임에서 조건이 맞는 턴 뒤에 인계합니다. 현재 턴이나 셸 변경은 막지 않습니다.',
        briefFirst && '현재는 브리핑 1회로 종료 예상',
        terms,
      ]
        .filter(Boolean)
        .join(' · ');
    }
    put('directorTerms', terms);
    const jump = $('directorResolve');
    const label =
      {
        forecast: '한도 근거',
        recovery: '중단 기록',
        direction: '방향 작성',
        reflection: '내 판단 남기기',
      }[target] || destinations[target]?.[0];
    show(jump, !!label && (!writing || target === 'reflection'));
    jump.dataset.target = target || '';
    if (label) put('directorResolve', label);
  }

  // Only the in-memory example asks here. A desktop request always goes through the native dialog.
  function confirm(title, detail, label) {
    if (!example || !editing() || owner !== api || consent) return Promise.resolve(false);
    const panel = $('directorPanel');
    const source = owner;
    const key = () =>
      [state.session, state.phase, state.seq, state.preview?.scenario, snapshot?.revision].join('/');
    const before = key();
    const current = () =>
      example && source === api && editing() && panel.isConnected && key() === before;
    const box = $('directorConsentTemplate').content.firstElementChild.cloneNode(true);
    document.body.append(box);
    put('directorConsentTitle', title);
    put('directorConsentDetail', detail);
    put('directorConfirm', label);
    on('directorDecline', () => box.close());
    on('directorConfirm', () => box.close('accept'));
    consent = { current, cancel: () => box.close() };
    box.showModal();
    return new Promise((resolve) => {
      box.onclose = () => {
        consent = null;
        box.remove();
        resolve(box.returnValue === 'accept' && current());
      };
    });
  }

  function sync() {
    const current = detailGuard.scope();
    if (owner !== api || current !== scope || !state.director?.decision) {
      clearTimeout(refreshAt);
      if (editing()) $('dialog').close();
      owner = api;
      scope = current;
      pending = null;
    }
    snapshot = state.director?.decision ? state.director : null;
    if (consent && !consent.current()) consent.cancel();
    renderLauncher();
    if (!editing()) return;
    if (!dirty && changed(saved())) reset();
    renderDecision();
  }
  async function command(op, selection) {
    if (owner !== api || !snapshot || (pending && op !== 'stop')) return;
    const req = { ...selection, op, revision: snapshot.revision };
    if (op === 'reflect') Object.assign(req, missionUI.reflection(snapshot));
    if (op === 'save') {
      req.direction = $('directorDirection').value;
      req.level = Number($('directorLevel').value);
      req.goal = $('directorGoal')
        .value.replace(/[\r\n]+/g, ' ')
        .trim();
    } else if (op === 'arm') {
      req.limit = Number($('directorLimit').value);
      if (!$('directorBoundary').hidden) req.handback = $('directorHandback').value;
    }
    pending = req;
    error = '';
    renderLauncher();
    if (editing()) controls();
    try {
      const result = await owner.director(req);
      if (pending !== req || owner !== api) return;
      if (result && result.revision >= snapshot.revision) snapshot = result;
      if (editing() && op === 'save') reset();
      // A briefing can consume the final slot before command() resolves.
      if (
        editing() &&
        op === 'arm' &&
        (result?.armed || result?.history.find((row) => row.actor === 'user')?.trace?.grant)
      )
        $('directorHandback').value = 'standard';
      if (editing() && op === 'reflect') {
        renderHistory(snapshot.history);
        missionUI.recorded();
        reflectionDefaults = reflectionValues();
      }
    } catch (e) {
      if (pending !== req || owner !== api) return;
      error = e.message || String(e);
      if (!editing()) tell(error);
    } finally {
      if (pending === req) {
        pending = null;
        renderLauncher();
        if (editing()) renderDecision();
      }
    }
  }

  function navigate(target) {
    const link = destinations[target];
    const el = link && document.querySelector(link[1]);
    if (!el || el.disabled || el.hidden) return false;
    $('dialog').close();
    el.click();
    return true;
  }

  function open(focus, entry) {
    if (!snapshot || owner !== api || scope !== detailGuard.scope()) return;
    if (
      entry &&
      (entry.revision !== snapshot.revision ||
        JSON.stringify(snapshot.history[entry.index]) !== JSON.stringify(entry.row))
    )
      return;
    const template = $('directorTemplate').content.cloneNode(true);
    template.querySelectorAll('[data-i]').forEach((i) => paint(i, i.dataset.i));
    const limit = template.querySelector('#directorLimit');
    for (let i = 1; i <= 10; i++) limit.add(new Option(i + '회', String(i)));
    limit.value = '5';
    const boundary = template.querySelector('#directorHandback');
    for (const [value, label] of Object.entries(WeaveDirector.handbacks))
      boundary.add(new Option(label, value));
    boundary.onchange = controls;
    modal(
      '프로젝트 오토파일럿',
      [template.querySelector('#directorPanel')],
      [template.querySelector('#directorControls')]
    );
    historyStamp = '';
    sourceId = null;
    reset();
    missionUI.init(() => snapshot, controls, command);
    reflectionDefaults = reflectionValues();
    $('directorAdaptation').refresh = interventionUI.init(when, selectIntervention);
    const filter = () => {
      sourceId = null;
      renderHistory(snapshot.history);
    };
    $('historySearch').oninput = filter;
    $('historyKind').onchange = filter;
    on('historyClear', () => {
      $('historySearch').value = '';
      $('historyKind').value = 'all';
      filter();
    });
    for (const field of fields)
      $(`director${field}`).oninput = () => {
        dirty = changed(original);
        error = '';
        controls();
      };
    for (const op of ['Save', 'Brief', 'Arm', 'Start', 'Connect', 'Stop', 'Accept', 'Dismiss', 'Defer'])
      on('director' + op, () => command(op.toLowerCase()));
    on('directorReset', () => {
      reset();
      controls();
    });
    if (example) {
      on('directorTry', async () => {
        const button = $('directorTry');
        button.disabled = true;
        try {
          if ((await api.tryDirector()) !== false) open();
        } catch (e) {
          if (!button.isConnected) throw e;
          error = e.message || String(e);
        } finally {
          if (button.isConnected) controls();
        }
      });
      $('directorScenario').onchange = safe((e) => {
        try {
          error = '';
          api.previewScenario(e.currentTarget.value);
        } catch (e) {
          error = e.message || String(e);
          controls();
        }
      });
      on('directorStep', () => api.previewStep());
    }
    on('directorChanges', () => navigate('changes'));
    on('directorReviewChanges', () => navigate('changes'));
    on('directorChecks', () => navigate('checks'));
    on('directorCap', () => verification.limits());
    on('directorResolve', () => {
      const target = $('directorResolve').dataset.target;
      if (target === 'direction') return $('directorDirection').focus();
      if (!navigate(target)) missionUI.reveal(target);
    });
    on('directorFlight', flightUI.open);
    on('directorCoach', () => $('lensPolicy').click());
    on('directorFollow', () => {
      const link = destination();
      const target = link && document.querySelector(link[1]);
      if (!target || target.hidden || target.disabled) return;
      $('dialog').close();
      target.click();
    });
    renderDecision();
    $('body').scrollTop = 0;
    if (typeof focus === 'string') missionUI.reveal(focus);
    if (entry) {
      const detail = $('directorEntries').children[entry.index];
      detail.open = true;
      refreshComparisons();
      detail.querySelector('summary').focus();
      detail.scrollIntoView({ block: 'nearest' });
    }
  }

  on('director', open);
  $('dialog').addEventListener('close', () => {
    if (consent && !consent.current()) consent.cancel();
    if ($('dialog').open || !$('directorPanel')) return;
    clearTimeout(refreshAt);
    $('body').replaceChildren();
    $('actions').replaceChildren();
    original = null;
  });
  on('directorQuickStop', () => command('stop'));
  return { sync, open, confirm, navigate };
})();
