'use strict';
// The host owns policy, grants and execution. The renderer can edit a draft or
// request a decision against the revision the user actually saw.
const directorUI = (() => {
  const levelHints = [
    '로컬 진행 상황과 근거만 갱신합니다.',
    '다음 행동을 제안합니다. 실행은 직접 결정합니다.',
    '매 단계에서 사용자 판단을 기다립니다.',
    '영향이 낮은 단계만 이어 갑니다. 새 작업과 예외는 직접 확인합니다.',
    '목표 안에서 시작과 후속 단계를 맡깁니다. 권한 요청과 큰 영향은 직접 확인합니다.',
  ];
  const impacts = { low: '낮음', medium: '보통', high: '높음' };
  // Only local, fixed navigation targets. Advice text cannot select a command.
  const destinations = {
    terminal: ['터미널 확인', '#jumpTerminal'],
    board: ['위임 검토', '#openBoard'],
    checks: ['검증 확인', '#jumpTests'],
    criteria: ['완료 기준 확인', '#goalChecks'],
    provider: ['계정과 구독', '#subscriptions'],
    limits: ['세션 한도 확인', '#autopilot'],
    coach: ['턴 개입 설정', '#lensPolicy'],
    tasks: ['할 일 확인', '#workTasks .workTask'],
  };
  // A new step may be possible even though the last delegation handed back
  // control. Show the handback first, leaving the host's policy unchanged.
  const handedBack = (d) =>
    !d.armed && !d.busy && d.needsReview && ['continue', 'investigate'].includes(d.decision.action);
  const destination = () =>
    destinations[snapshot.decision.target] ||
    ((handedBack(snapshot) || (example && api.trial)) && state.active && destinations.terminal);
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
    if (d.armed) return (d.level <= 2 ? 'AI 관찰' : '자동 개입') + ' · ' + d.left + '회 남음';
    if (d.needsReview || (d.decision.consensus && d.direction)) return '확인 필요';
    return d.enabled ? '로컬 관찰' : '로컬 전용';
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
      ['결과', row.outcome],
    ]) {
      if (value) info.append(node('dt', '', label), node('dd', '', value));
    }
    detail.append(summary, info);
    return detail;
  }

  function renderHistory(rows) {
    const box = $('directorEntries');
    const kind = $('historyKind').value;
    const query = $('historySearch').value.trim().normalize('NFC').toLowerCase();
    const count = rows.length;
    const stamp = JSON.stringify([snapshot.revision, count, rows[0]?.at, kind, query]);
    if (stamp === historyStamp) return;
    historyStamp = stamp;
    rows = rows.filter(
      (row) =>
        (kind === 'all' || row.actor === kind || (kind === 'high' && row.impact === 'high')) &&
        (!query ||
          [row.goal, row.choice, row.reason, row.context, row.outcome, ...row.evidence].some((value) =>
            value?.normalize('NFC').toLowerCase().includes(query)
          ))
    );
    put('directorTotal', (rows.length === count ? '' : rows.length + ' / ') + count + '건 · 최신순');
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
    const old = new Map([...box.children].map((e) => [e.record, e]));
    rows.forEach((row, i) => {
      const key = JSON.stringify(row);
      const detail = old.get(key) || historyRow(row);
      old.delete(key);
      detail.record = key;
      if (box.children[i] !== detail) box.insertBefore(detail, box.children[i] || null);
    });
    while (box.children.length > rows.length) box.lastChild.remove();
  }

  function renderDecision() {
    const d = snapshot;
    const decision = handedBack(d)
      ? {
          ...d.decision,
          label: '결과 확인',
          reason: d.note || '자동 개입이 종료됐습니다.',
          next: '터미널 출력과 개입 기록을 확인한 뒤 다음 작업을 결정하세요.',
          auto: false,
        }
      : d.decision;
    put('directorStatus', status(d) + (d.armed && d.until ? ' · ' + time(d.until) + '까지' : ''));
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
    put('directorImpact', '영향 ' + impacts[decision.impact] + (decision.auto ? ' · 자동' : ''));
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

  function previewControls(locked) {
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
    const budget = WeaveChecks.budget(state);
    const usage = (state.flight?.view?.rows || []).map(
      (r) => r.label + ' ' + (r.status === 'fresh' ? Math.floor(r.left * 10) / 10 + '%' : '미확인')
    );
    put(
      'directorUsage',
      ['호출 잔여 ' + budget.left + '/' + budget.limit + '회', ...usage].join(' · ')
    );
    put('directorLast', preview.last ? '최근 출력 · ' + preview.last : '');
    show($('directorLast'), !!preview.last);
    const hint = previewHint(preview);
    put('directorPreviewHint', hint);
    show($('directorPreviewHint'), !!hint);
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
    const blocked = locked || dirty || !editable || !d.enabled || waiting || watch || !d.direction;
    const meter = state.flight?.view?.level;
    const connect = !state.active && d.enabled && level > 0 && meter !== 'normal';
    const noBudget =
      meter !== 'normal' || state.flight?.view?.unverified || !WeaveChecks.budget(state).left;
    previewControls(locked);
    missionUI.forecast(d, dirty);
    missionUI.review(d, dirty, pending);
    put('directorLevelName', WeaveDirector.levels[level]);
    $('directorLevel').setAttribute('aria-valuetext', WeaveDirector.levels[level]);
    put('directorLevelHint', levelHints[level]);
    put('directorCount', $('directorDirection').value.length + ' / 2,400');
    for (const field of fields) $(`director${field}`).disabled = pending?.op === 'save' || !editable;
    $('directorBrief').disabled = blocked || d.armed || noBudget;
    $('directorAccept').disabled = $('directorDismiss').disabled = locked || dirty || !editable;
    $('directorDefer').disabled = locked || dirty || !editable;
    $('directorSave').disabled = locked || !dirty || conflict || !editable;
    $('directorSave').classList.toggle('primary', dirty);
    show($('directorReset'), dirty);
    $('directorReset').disabled = !!pending;
    show($('directorCold'), connect);
    $('directorConnect').disabled = locked || dirty || d.armed || waiting;
    put(
      'directorMeter',
      (meter && meter !== 'unknown' ? '일반 진행 여유 부족' : '사용률 미확인') +
        ' · 보호 연결 후 측정값을 기다립니다. 요청은 직접 입력하세요.'
    );
    show($('directorStart'), !state.active && !connect && d.level === 4 && d.enabled);
    $('directorStart').disabled =
      blocked ||
      d.armed ||
      noBudget ||
      !$('directorProposal').hidden ||
      !['resume', 'start'].includes(d.decision.action);
    $('directorFollow').disabled =
      $('directorFlight').disabled =
      $('directorCoach').disabled =
        dirty || locked;
    show($('directorBudget'), stopped && !dirty && level > 0 && d.enabled);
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
    let terms;
    if (d.busy) terms = '판단 중에도 다음 요청을 중지할 수 있습니다.';
    else if (pending) terms = '요청을 확인하고 있습니다.';
    else if (dirty)
      terms = d.armed
        ? '저장하면 기존 위임을 해제합니다.'
        : '저장하지 않고 닫으면 편집 내용이 사라집니다.';
    else if (!stopped)
      terms = '중지하면 다음 자동 판단과 개입을 멈춥니다. 진행 중인 세션은 유지합니다.';
    else if (!editable) terms = '로컬 기록 저장을 확인할 수 없어 관찰만 가능합니다.';
    else if (!d.enabled)
      terms = '자동 개입은 업무 범위와 Claude 계정을 확인한 프로젝트에서만 가능합니다.';
    else if (waiting) terms = '터미널에서 권한 요청을 직접 확인하세요.';
    else if (watch) terms = '관찰 전용입니다. 작업 방향과 턴 개입 정책을 확인하세요.';
    else if (!d.direction) terms = '먼저 작업 방향을 작성하고 저장하세요.';
    else if (noBudget) terms = '위임해도 사용 한도와 안전 여유가 확인될 때까지 요청을 보내지 않습니다.';
    else if (level >= 3 && state.active && state.phase === 'ready')
      terms =
        '최대 60분 · 브리핑과 실행을 합산합니다. 대기 중인 세션에 직접 요청하면 턴이 끝날 때 다음 행동을 판단합니다.';
    else
      terms =
        '최대 60분 · ' +
        (level <= 2
          ? '브리핑만 요청합니다.'
          : level === 3
            ? '영향이 낮은 단계만 자동으로 진행합니다.'
            : '브리핑과 실행을 합산합니다. 세션을 시작하거나 다음 단계를 자동으로 진행할 수 있습니다.');
    put('directorTerms', terms);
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
    const current = JSON.stringify([
      state.cwd,
      state.provider,
      state.routing?.scope,
      state.routing?.kind,
      state.routing?.epoch,
    ]);
    if (owner !== api || current !== scope || !state.director?.decision) {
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
  async function command(op) {
    if (owner !== api || !snapshot || (pending && op !== 'stop')) return;
    const req = { op, revision: snapshot.revision };
    if (op === 'reflect') Object.assign(req, missionUI.reflection(snapshot));
    if (op === 'save') {
      req.direction = $('directorDirection').value;
      req.level = Number($('directorLevel').value);
      req.goal = $('directorGoal')
        .value.replace(/[\r\n]+/g, ' ')
        .trim();
    } else if (op === 'arm') req.limit = Number($('directorLimit').value);
    pending = req;
    error = '';
    renderLauncher();
    if (editing()) controls();
    try {
      const result = await owner.director(req);
      if (pending !== req || owner !== api) return;
      if (result && result.revision >= snapshot.revision) snapshot = result;
      if (editing() && op === 'save') reset();
      if (editing() && op === 'reflect') {
        renderHistory(snapshot.history);
        missionUI.recorded();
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

  function open(focus) {
    if (!snapshot || owner !== api) return;
    const template = $('directorTemplate').content.cloneNode(true);
    template.querySelectorAll('[data-i]').forEach((i) => paint(i, i.dataset.i));
    const limit = template.querySelector('#directorLimit');
    for (let i = 1; i <= 10; i++) limit.add(new Option(i + '회', String(i)));
    limit.value = '5';
    modal(
      '프로젝트 오토파일럿',
      [template.querySelector('#directorPanel')],
      [template.querySelector('#directorControls')]
    );
    historyStamp = '';
    reset();
    missionUI.init(() => snapshot, controls, command);
    const filter = () => renderHistory(snapshot.history);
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
    on('directorFlight', flightUI.open);
    on('directorCoach', () => $('lensPolicy').click());
    on('directorFollow', () => {
      const link = destination();
      const target = link && document.querySelector(link[1]);
      if (!target) return;
      $('dialog').close();
      target.click();
    });
    renderDecision();
    $('body').scrollTop = 0;
    if (typeof focus === 'string') missionUI.reveal(focus);
  }

  on('director', open);
  $('dialog').addEventListener('close', () => {
    if (consent && !consent.current()) consent.cancel();
    if ($('dialog').open || !$('directorPanel')) return;
    $('body').replaceChildren();
    $('actions').replaceChildren();
    original = null;
  });
  on('directorQuickStop', () => command('stop'));
  return { sync, open, confirm, navigate };
})();
