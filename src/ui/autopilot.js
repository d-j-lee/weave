'use strict';
const flightUI = (() => {
  const R = WeaveRunway;
  const names = {
    normal: '일반 진행',
    short: '짧은 검증',
    wait: '한도 대기',
    limited: '한도 초과',
    unknown: '미확인',
  };
  const labels = {
    off: '꺼짐',
    armed: '다음 요청 대기',
    active: '진행 중',
    hold: '보류',
    saved: '저장 지점',
    cooldown: '대기 전환 중',
    parking: '연결 정리',
    parked: '복귀 예약',
    waking: '재개 확인',
    error: '저장 오류',
  };
  const costs = {
    normal: '일반 진행',
    short: '짧은 검증',
    coach: 'AI 브리핑',
    review: '독립 검토',
    delegate: '위임 한 단계',
  };
  const statusLabel = (f, blockedWake) =>
    blockedWake
      ? '복귀 보류'
      : f.confirming
        ? '요청 출력 확인 중'
        : f.intent?.returning
          ? '턴 뒤 인계'
          : labels[f.status];
  const when = (ms) =>
    new Date(ms).toLocaleString('ko-KR', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  const flex = () => node('div', 'space');
  const row = (cls, ...children) => {
    const x = node('div', cls);
    x.append(...children);
    return x;
  };
  const round = (n) => Math.floor(n * 10) / 10 + '%';
  const left = (r) =>
    r.status === 'fresh'
      ? round(r.left)
      : { unknown: '미수신', stale: '재확인', elapsed: '갱신 전' }[r.status];
  const close = () => $('dialog').close();
  let refresh,
    stamp = '',
    demoNow;
  function projectUsage(view, reserve) {
    return R.project(
      {
        windows: Object.fromEntries(
          view.rows.map(({ at, used, reset, minutes }, i) => [
            R.keys[i],
            at ? { at, used, reset, minutes } : undefined,
          ])
        ),
        limited: view.level === 'limited',
        provider: state.provider,
        single: view.rows.length === 1,
        unverified: view.unverified,
        pending: view.rows.map((x) => x.pending || 0),
        held: view.rows.map((x) => x.held || 0),
        holdReserve: view.holdReserve,
        peak: view.actions
          .find((a) => a.kind === 'short')
          .estimate.map((x, i) => (x > R.costs.short[i] ? x : 0)),
      },
      reserve,
      Date.now(),
      learningUI.profile().normal
    );
  }
  const sample = (step, cfg) => {
    if (step === 0)
      return {
        enabled: true,
        config: cfg,
        view: projectUsage(state.flight.view, cfg.reserve),
        armed: false,
        status: 'off',
        note: '',
      };
    const now = demoNow;
    const [a, b, end] = [
      [79, 50, 36],
      [91, 60, 14],
      [91, 60, -1],
      [2, 61, 300],
      [39, 94, 80],
      [40, 51, 95],
      [74, 51, 95],
      [5, 48, 299],
      [65, 50, 75],
    ][step - 1];
    const view = R.project(
      {
        provider: state.provider,
        ...(step === 9 ? { held: [8, 2], holdReserve: 20 } : {}),
        windows: {
          five_hour: {
            used: a,
            minutes: 300,
            reset: now + end * 60000,
            at: now,
          },
          seven_day: {
            used: b,
            minutes: 10080,
            reset: now + 26 * 3600000,
            at: now,
          },
        },
      },
      cfg.reserve,
      now,
      learningUI.profile().normal
    );
    return { enabled: true, config: cfg, view, armed: false, status: 'off', note: '' };
  };
  function live() {
    if (example && !demoNow) demoNow = Date.now();
    return state.flight;
  }
  const linked = (f) => !!(f.armed && state.director?.armed && state.director.attached);
  function sync() {
    const f = live(),
      el = $('autopilot');
    show(el, !!f);
    if (!f) return;
    const v = f.view;
    const summary = f.enabled || f.point ? continuityUI.mini(f) : '';
    const key = JSON.stringify([
      f.status,
      f.armed,
      linked(f),
      f.confirming,
      f.remaining,
      f.wakeAt,
      f.note,
      f.enabled,
      v,
      summary,
    ]);
    if (key !== stamp) {
      stamp = key;
      const blockedWake = continuityUI.cooldownHold(f);
      let stateText = f.wakeReview ? '자동 복귀 해제' : statusLabel(f, blockedWake);
      if (f.armed && !blockedWake && !f.confirming && !f.intent?.returning) {
        if (linked(f)) stateText = '프로젝트 위임';
        stateText += f.wakeAt ? ' · ' + time(f.wakeAt) : ' · ' + f.remaining + '회';
      }
      const head = row(
        'flightHead',
        icon('bolt'),
        node('strong', '', '세션 오토파일럿'),
        flex(),
        node('span', '', stateText),
        icon('right')
      );
      el.replaceChildren(head);
      el.dataset.level = f.armed && f.wakeAt ? 'wait' : v.level;
      el.dataset.armed = String(!!f.armed);
      el.title = f.wakeReview || f.intent?.returning ? summary : blockedWake || f.note || v.why;
      if (f.enabled || f.point) {
        const info = row('flightMini');
        for (const r of v.rows) {
          const reading = row(
            'quotaReading',
            node('span', '', r.label + ' 잔여'),
            node('b', '', left(r))
          );
          const bar = node('span', 'quotaTrack');
          const fill = node('span');
          if (r.status === 'fresh') {
            fill.style.width = Math.max(0, Math.min(100, r.left)) + '%';
            reading.title =
              '초기화 예정 ' +
              when(r.reset) +
              ' · 안전 여유 ' +
              v.reserve +
              '%' +
              (r.pending ? ' · 미반영 ' + Number(r.pending.toFixed(2)) + '%p 차감' : '') +
              (r.held ? ' · 협업 보호분 ' + Number(r.held.toFixed(2)) + '%p 차감' : '');
            const reset = node('small', 'quotaReset', when(r.reset) + ' 초기화 예정');
            reading.append(reset);
            bar.dataset.tone =
              r.left <= v.reserve ? 'empty' : r.left <= v.reserve + 10 ? 'low' : 'normal';
          }
          bar.append(fill);
          reading.append(bar);
          info.append(reading);
        }
        el.append(info);
      }
      if (summary || f.armed || f.status === 'error' || ['wait', 'limited'].includes(v.level))
        el.append(node('small', 'flightNext', summary || f.note || v.why));
    }
    if ($('dialog').open && $('flightPanel')) refresh?.();
  }
  function field(label, child) {
    const line = node('label', 'flightField');
    line.append(node('strong', '', label), child);
    return line;
  }
  function select(values) {
    const box = node('select');
    values.forEach(([k, v]) => box.add(new Option(v, k)));
    return box;
  }
  function open() {
    const f = live(),
      directed = linked(f),
      cfg = f.point && !f.point.same ? R.defaults() : f.config,
      owner = api;
    const panel = node('section');
    panel.id = 'flightPanel';
    const leftSide = node('div', 'flightLeft'),
      right = node('div', 'flightRight');
    const direction = node('textarea'),
      fallback = node('textarea');
    const c = state.coach?.override || state.coach?.global;
    direction.id = 'flightDirection';
    direction.rows = 3;
    direction.maxLength = 600;
    direction.value =
      cfg.direction ||
      c?.direction ||
      (example ? '중복 승인 방지를 우선하고, 검증을 한 단위씩 진행해 줘.' : '');
    direction.placeholder = '작업 목표, 순서, 멈춰야 하는 조건을 입력하세요.';
    fallback.id = 'flightFallback';
    fallback.rows = 2;
    fallback.maxLength = 600;
    fallback.value =
      cfg.fallback ||
      (example ? '수정은 멈추고 실패를 재현하는 최소 입력과 누락된 테스트를 정리해 줘.' : '');
    fallback.placeholder = '비워 두면 도구 실패 시 보류합니다.';
    const reserve = node('input');
    reserve.type = 'number';
    reserve.min = '5';
    reserve.max = '50';
    reserve.value = cfg.reserve;
    reserve.id = 'flightReserve';
    const max = select(Array.from({ length: 12 }, (_, i) => [i + 1, i + 1 + '회']));
    max.id = 'flightMax';
    max.value = cfg.max;
    const wake = node('input');
    wake.type = 'checkbox';
    wake.id = 'flightWake';
    wake.checked = cfg.wake;
    const cycles = select([1, 2, 3].map((n) => [n, n + '회'])),
      days = select([1, 3, 7].map((n) => [n, n + '일']));
    cycles.id = 'flightCycles';
    days.id = 'flightDays';
    cycles.value = cfg.cycles;
    days.value = cfg.days;
    const schedule = row('flightNumbers', field('최대 복귀 횟수', cycles), field('승인 기간', days));
    schedule.hidden = !wake.checked;
    wake.onchange = () => {
      schedule.hidden = !wake.checked;
      refresh();
    };
    const wakeRow = node('label', 'flightWake');
    wakeRow.append(wake, node('strong', '', '초기화 시 같은 세션 자동 복귀'));
    const cue = node('div', 'flightAdvice'),
      meters = node('div', 'flightMeters'),
      choices = node('div', 'flightChoices'),
      status = node('small', 'flightStatus');
    const heading = node('h3');
    const scope = node('small');
    scope.id = 'flightScope';
    scope.setAttribute('role', 'status');
    const point = node('div', 'flightPoint');
    const horizon = node('section'),
      history = node('section');
    horizon.id = 'flightHorizon';
    horizon.setAttribute('aria-live', 'polite');
    history.id = 'flightHistory';
    history.hidden = true;
    panel.append(horizon);
    const scenario = select(
      [
        '현재 예시 사용량',
        '안전 여유에 근접',
        '5시간 한도 임박',
        '초기화 시각 경과',
        '새 한도 확인',
        '7일 한도 임박',
        '도구 실패',
        '학습 전후 비교 · 잔여 26%',
        '한도 대기부터 복귀까지 · 판단 기록',
      ].map((v, i) => [i, v])
    );
    scenario.id = 'flightScenario';
    scenario.add(new Option('다른 협업의 검토 여유 확보', '9'), scenario.options[8]);
    leftSide.append(
      heading,
      field('작업 방향', direction),
      ...(!f.armed && learningUI.profile().guide ? [learningUI.insert(direction)] : []),
      field('도구 실패 시 대처 · 1회', fallback),
      ...(!f.armed && learningUI.profile().fallback ? [learningUI.insert(fallback, 'fallback')] : []),
      row('flightNumbers', field('안전 여유 (%)', reserve), field('자동 진행 상한', max)),
      wakeRow,
      schedule,
      node(
        'p',
        'flightFoot',
        '선택 시 턴 종료 8초 뒤에도 한도와 대기 조건이 유지될 때만 터미널을 닫습니다. 앱을 열어 두면 복귀할 때마다 확인 요청 1건을 추가로 보냅니다. 새 사용률이 없으면 보류합니다.'
      )
    );
    if (example)
      leftSide.insertBefore(field('오프라인 상황 실험 · 현재 위임에 영향 없음', scenario), leftSide.children[1]);
    const estimates = node('details', 'flightEstimates');
    estimates.open = matchMedia('(min-width:711px)').matches;
    estimates.append(node('summary', '', '호출별 예상 소모량'), choices);
    const notice = node('small', 'learningNote');
    right.append(
      row(
        'flightTitle',
        node('h3', '', '구독 한도'),
        flex(),
        node('small', '', example ? '시뮬레이션' : isCodex() ? 'Codex 구독 조회' : '상태 표시줄 기준')
      ),
      meters,
      cue,
      estimates,
      notice,
      node(
        'p',
        'flightFoot',
        '미반영 요청과 진행 중인 협업의 남은 단계는 미리 차감합니다. 다른 앱과 기기에서의 추가 사용량은 예측할 수 없습니다.'
      ),
      status
    );
    panel.append(history, leftSide, right);
    const read = () =>
      R.options({
        direction: direction.value,
        fallback: fallback.value,
        reserve: Number(reserve.value),
        max: Number(max.value),
        wake: wake.checked,
        cycles: Number(cycles.value),
        days: Number(days.value),
      });
    const submit = button(
      example ? '다음 지시 미리보기' : '자동 진행 승인',
      async () => {
        if (owner !== api) return close();
        const plan = read();
        if (example) {
          const current = sample(+scenario.value, plan);
          const d = R.decision(current.view, plan, {
            remaining: plan.max,
            failed: +scenario.value === 6,
          });
          const hint =
            d.kind === 'wait' ? continuityUI.wakeHint(current.view, current, plan, demoNow) : '';
          modal(
            '오프라인 판단 결과',
            [
              node('h3', '', d.kind === 'hold' ? '보류' : names[d.kind]),
              node('p', 'flightOutput', d.text),
              node('small', '', hint || '예시에서는 호출, 종료, 예약을 실행하지 않습니다.'),
            ],
            [button('닫기', close)]
          );
          return;
        }
        if (await api.autopilot(plan)) close();
      },
      'primary'
    );
    submit.id = 'flightSubmit';
    submit.setAttribute('aria-describedby', scope.id);
    const actions = [scope, button('닫기', close)];
    if (!example && f.armed) {
      for (const i of [direction, fallback, reserve, max, wake, cycles, days]) i.disabled = true;
      actions.push(
        button(
          directed ? '프로젝트 위임 해제' : '자동 진행 해제',
          async () => {
            await api.autopilot(false);
            close();
          },
          'primary'
        )
      );
    } else actions.push(submit);
    refresh = () => {
      const liveState = live();
      if (owner !== api || !liveState) return close();
      // The offline planner edits a separate simulation, even while a project turn finishes.
      const connected = linked(liveState);
      if (!example && (liveState.armed !== f.armed || connected !== directed)) return open();
      putText(
        heading,
        liveState.armed
          ? connected
            ? '프로젝트 위임에 연결'
            : '세션 위임 중'
          : '세션 위임 꺼짐'
      );
      const plan = {
        reserve: Math.max(5, Math.min(50, Number(reserve.value) || 15)),
        max: Number(max.value),
        fallback: fallback.value,
        wake: wake.checked,
        days: wake.checked ? Number(days.value) : 1,
      };
      const current = example ? sample(+scenario.value, plan) : liveState;
      const view = example ? current.view : projectUsage(current.view, plan.reserve);
      const failed = example && +scenario.value === 6;
      if (example) current.intent = { failed };
      const projection = continuityUI.forecast(
        horizon,
        view,
        current,
        plan,
        example ? demoNow : Date.now()
      );
      const demoTrace = example && +scenario.value === 8;
      continuityUI.history(
        history,
        demoTrace ? continuityUI.exampleHistory(demoNow) : current.history,
        demoTrace
      );
      const adjusted = learningUI.profile();
      notice.hidden = !adjusted.applied.cost;
      notice.textContent = notice.hidden
        ? ''
        : '프로젝트 학습 반영 · 일반 진행 예상량의 하한 ' +
          adjusted.normal.slice(0, view.rows.length).join(' / ') +
          '%p';
      meters.replaceChildren();
      for (const [i, r] of view.rows.entries()) {
        const line = node('div', 'flightLine');
        const bar = node('div', 'flightBar'),
          value = node('b');
        value.style.width = (r.status === 'fresh' ? r.left : 0) + '%';
        bar.style.setProperty('--safety', view.reserve + '%');
        bar.append(value, node('i'));
        if (r.left <= view.reserve + view.actions[1].estimate[i]) line.classList.add('warning');
        line.append(
          row('flightTitle', node('strong', '', r.label + ' 잔여'), flex(), node('b', '', left(r))),
          bar,
          node(
            'small',
            '',
            r.at
              ? '사용 ' +
                  round(r.used) +
                  (r.pending ? ' · 미반영 ' + Number(r.pending.toFixed(2)) + '%p' : '') +
                  (r.held ? ' · 협업 보호분 ' + Number(r.held.toFixed(2)) + '%p' : '') +
                  ' · ' +
                  time(r.at) +
                  ' 관측 · ' +
                  when(r.reset) +
                  ' 초기화 예정'
              : '사용률과 초기화 시각을 기다립니다.'
          )
        );
        meters.append(line);
      }
      if (view.holdReserve) {
        meters.append(
          node(
            'p',
            'flightFoot',
            '현재 안전 여유 ' +
              view.reserve +
              '% · 협업 중에는 최소 ' +
              view.holdReserve +
              '%를 남깁니다. 사용하지 않은 보호분은 협업이 끝나면 풀립니다.'
          )
        );
      }
      const next = R.decision(
        view,
        { direction: direction.value, fallback: fallback.value.trim() },
        { remaining: current.armed ? current.remaining : plan.max, ...current.intent }
      );
      const blockedWake = continuityUI.cooldownHold(current);
      const returning = current.intent?.returning && continuityUI.mini(current);
      const stop = current.armed && !projection.total;
      const action = stop && next.kind !== 'wait' ? 'hold' : next.kind;
      cue.dataset.level = action;
      cue.replaceChildren(
        node('b', '', stop ? statusLabel(current, blockedWake) : names[action] || '보류'),
        node(
          'p',
          '',
          blockedWake ||
            returning ||
            (stop
              ? current.note
              : next.kind === 'hold'
                ? next.text
                : current.intent?.failed && action === 'short'
                  ? fallback.value
                  : view.why)
        )
      );
      choices.replaceChildren();
      for (const a of view.actions) {
        if (isCodex() && !['normal', 'short'].includes(a.kind)) continue;
        choices.append(
          row(
            'flightChoice',
            node('span', '', costs[a.kind]),
            node('span', 'mono', a.estimate.join(' / ') + '%p'),
            node('strong', a.ok ? 'open' : '', a.ok ? '여유 있음' : '보류')
          )
        );
      }
      const gap = WeaveCriteria.summary(state);
      const hold = WeaveChecks.hold(state) || gap.hold;
      let why =
        !isCodex() && !routingUI.privateClaude()
          ? routingUI.privateHint()
          : !isCodex() && !routingUI.automaticClaude()
            ? '자동 진행 전에 계정과 업무 범위에서 프로젝트를 분류하세요.'
            : !state.active
              ? '세션을 먼저 시작하세요.'
              : !current.enabled
                ? '다음 연결 시 Hooks와 구독 한도 보호를 켜세요.'
                : !state.seen
                  ? '세션 연결 대기'
                  : isCodex() && state.phase !== 'ready'
                    ? 'Codex 응답 대기'
                    : !state.goal
                      ? '목표를 먼저 설정하세요.'
                      : state.phase === 'approval'
                        ? '권한 확인 대기'
                        : state.armed || state.coach?.remaining
                          ? '브리핑 또는 편집 후 검토 예약을 먼저 해제하세요.'
                          : (state.coach?.override || state.coach?.global)?.mode === 'watch'
                            ? '개입 설정이 관찰 전용입니다.'
                            : hold ||
                              (!WeaveChecks.budget(state).left
                                ? '프로젝트 자동 호출 한도 소진'
                                : !['normal', 'short'].includes(view.level)
                                  ? view.why
                                  : '');
      if (!liveState.armed && (state.director?.armed || state.director?.busy))
        why = '프로젝트 위임을 먼저 중지하세요.';
      const invalid = !reserve.value || !reserve.validity.valid;
      submit.disabled = invalid || !direction.value.trim() || (!example && (!!why || liveState.armed));
      if (invalid) {
        horizon.hidden = true;
        putText(scope, '안전 여유는 5~50 사이의 정수로 입력하세요.');
        status.textContent = '';
        return;
      }
      horizon.hidden = false;
      putText(
        scope,
        [
          returning ||
            (current.armed
              ? '후속 ' + current.remaining + '회 남음 · ' + when(current.until) + '까지'
              : (example ? '예측 전용' : '승인 시') +
                ' · 후속 최대 ' +
                plan.max +
                '회 · ' +
                plan.days +
                '일'),
          '안전 여유 ' + view.reserve + '%',
          plan.wake
            ? current.armed
              ? '복귀 ' + current.wakesLeft + '회 남음'
              : '자동 복귀 최대 ' + cycles.value + '회'
            : '자동 복귀 꺼짐',
        ].join(' · ')
      );
      status.textContent = example
        ? '실제 권한과 완료 기준은 계산에서 제외합니다.'
        : liveState.armed
          ? blockedWake || returning || liveState.note
          : why || '다음 요청부터 적용합니다. 프로젝트의 자동 호출 한도도 확인합니다.';
      if (liveState.wakeReview)
        status.textContent = R.cooldownHints.wakeReview + (why ? ' · ' + why : '');
      point.replaceChildren();
      point.hidden = !current.point;
      if (current.point) {
        const x = current.point;
        point.append(
          row(
            'flightTitle',
            node('strong', '', '저장한 진행 지점'),
            flex(),
            node('small', '', when(x.time))
          ),
          node('p', '', x.goal + ' · ' + (x.status === 'cooldown' ? '대기 전환 시작' : x.note)),
          node(
            'small',
            '',
            (x.lastTool ? '최근 ' + x.lastTool + ' · ' : '') +
              '도구 ' +
              x.steps +
              '회 · 편집 도구 호출 ' +
              x.edits +
              '회 · 실패 ' +
              x.failures +
              '회 · 복귀 ' +
              (x.wakes || 0) +
              '회 · ' +
              x.check +
              ' · ' +
              x.criteria
          )
        );
        if (x.same && !current.armed) {
          const act = button(
            state.active ? '이어갈 초안 검토' : '같은 세션 열기',
            () => {
              if (owner !== api || state.session !== x.session || state.goal !== x.goal)
                throw Error('진행 지점이 바뀌었습니다.');
              close();
              if (!state.active) return begin(true);
              monitor.draft(
                (
                  '미완료 지점을 확인하고 검증 중이던 한 단위부터 이어가세요. ' +
                  x.config.direction +
                  ' ' +
                  (x.failures ? x.config.fallback : '')
                ).slice(0, 790)
              );
            },
            'tiny'
          );
          act.disabled =
            (isCodex() ? !routingUI.direct() : !routingUI.privateClaude()) ||
            (state.active && (state.phase !== 'ready' || !['normal', 'short'].includes(view.level)));
          point.append(act);
        } else if (!x.same)
          point.append(node('small', '', '현재 목표 또는 세션이 달라 직접 확인이 필요합니다.'));
      }
    };
    panel.oninput = refresh;
    scenario.onchange = refresh;
    modal('세션 오토파일럿', [panel, point], actions);
    refresh();
  }
  on('autopilot', open);
  return { sync, open };
})();
