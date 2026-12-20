// A read-only explanation of the scheduler. No bridge methods or terminal input.
'use strict';
const continuityUI = (() => {
  const R = WeaveRunway;
  const stamp = new Intl.DateTimeFormat('ko-KR', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const when = (ms) => stamp.format(ms);
  const pct = (n) => (Number.isFinite(n) ? Number(n.toFixed(2)) + '%' : '미확인');
  const row = (name, ...children) => {
    const el = node('div', name);
    el.append(...children);
    return el;
  };
  const stopText = {
    approval: '설정한 진행 횟수까지 계산했습니다.',
    budget: '프로젝트의 24시간 자동 호출 한도에 닿습니다.',
    short: '짧은 검증을 끝으로 추가 작업을 보류합니다.',
    wait: '안전 여유를 유지하려면 다음 호출을 기다려야 합니다.',
    unknown: '새 사용률을 확인해야 계산할 수 있습니다.',
    limited: '서비스가 한도 도달을 알렸습니다. 직접 확인하세요.',
    failed: '실패 대처 지시가 없거나 이미 한 번 사용했습니다.',
    blocked: '결정이 필요한 항목을 먼저 확인하세요.',
    progress: '현재 턴의 새 작업 근거를 기다립니다.',
  };
  const paused = (f) => ['cooldown', 'parking', 'parked', 'waking'].includes(f.status);
  const peerHold = (view) => view.rows.some((r) => r.held);
  const cooldownHold = (f) => R.cooldownHints[R.cooldownHold(f)] || '';
  const count = (h) =>
    h.total
      ? [h.normal && '일반 ' + h.normal + '회', h.short && '짧은 검증 1회'].filter(Boolean).join(' + ')
      : '진행 보류';

  function options(f, plan) {
    return {
      remaining: f.armed ? f.remaining : plan.max,
      budget: example ? 12 : WeaveChecks.budget(state).left,
      fallback: plan.fallback.trim(),
      ...f.intent,
      blocked:
        paused(f) ||
        !!f.confirming ||
        (!example &&
          !!(
            WeaveChecks.hold(state) ||
            WeaveCriteria.summary(state).hold ||
            state.phase === 'approval' ||
            state.problem
          )),
    };
  }
  function mini(f) {
    if (f.wakeReview) return R.cooldownHints.wakeReview;
    if (f.confirming) return f.note;
    if (f.intent?.returning) return '이번 턴 뒤 인계 · 자동 후속 없음';
    const hold = R.cooldownHold(f);
    if (hold) return hold === 'wakeHeld' ? '협업 보호분 확인 중' : '복귀 조건 재확인 필요';
    if (f.status === 'cooldown') return '복귀 후보 · ' + when(f.wakeAt);
    if (paused(f)) return f.status === 'waking' ? '새 사용률 확인 중' : '복귀 예정 · ' + when(f.wakeAt);
    if (!f.armed && ['hold', 'saved', 'error'].includes(f.status)) return f.note;
    const opts = options(f, f.config);
    if (!f.armed && (!f.enabled || opts.blocked || !opts.budget)) return '';
    const result = R.horizon(f.view, opts);
    if (result.total) return '현재 한도 추정 · ' + count(result);
    if (f.intent?.finish) return '마지막 승인 단계 · 종료 후 직접 확인하세요.';
    if (result.stop === 'progress') return stopText.progress;
    return f.armed ? stopText[result.stop] || f.note : '';
  }

  // A peer can release a hold before reset. Flight keeps the terminal open
  // if any window still has a hold at Stop or at the end of the grace period.
  function wakeHint(view, f, plan, now) {
    const reduced = f.intent?.reduced;
    const candidate = reduced ? view.normalAt : view.wake;
    if (
      !plan.wake ||
      !(candidate > now) ||
      (view.level !== 'wait' && !(reduced && view.level === 'short')) ||
      view.unverified ||
      view.rows.some((r) => r.status !== 'fresh')
    )
      return '';
    if (f.armed && !f.wakesLeft) return '복귀 횟수를 모두 사용했습니다.';
    if (peerHold(view)) return R.cooldownHints.wakeHeld;
    // A live session cannot acquire a new grant while already waiting.
    if (!example && !f.armed) return '';
    const until = f.armed ? f.until : now + plan.days * 86400000;
    return candidate >= until
      ? '초기화 전에 승인이 만료됩니다.'
      : '자동 복귀 후보 · ' + when(candidate) + ' · 재확인 1회 필요';
  }

  // The two projections differ only in the learned per-project cost floor.
  function forecast(box, view, f, plan, now) {
    const opts = options(f, plan);
    const blockedWake = cooldownHold(f);
    // Inputs, terminal events and subscription refreshes share this path.
    // Compare only the fields relevant to the forecast, never store draft text.
    const inputKey = JSON.stringify([
      view,
      { ...opts, fallback: !!opts.fallback },
      f.status,
      f.confirming,
      blockedWake,
      f.armed,
      f.wakeAt,
      f.wakesLeft,
      plan.days,
      plan.wake,
      f.until,
      view.wake >= now + plan.days * 86400000,
      view.normalAt >= now + plan.days * 86400000,
    ]);
    if (box.inputKey === inputKey) return box.projection;
    box.inputKey = inputKey;
    const h = R.horizon(view, opts);
    box.projection = h;
    const segments = row('horizonTrack');
    segments.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < opts.remaining; i++) {
      const cell = node('i', i < h.normal ? 'regular' : i < h.total ? 'brief' : '');
      segments.append(cell);
    }
    const stage = paused(f) || f.confirming;
    const heading = f.confirming
      ? '요청 출력 확인 중'
      : opts.returning
        ? '턴 뒤 인계 · 0회'
        : stage
          ? mini(f)
          : count(h);
    const meta = row(
      'horizonMeta',
      node('span', '', (f.armed ? '남은 승인 ' : '진행 상한 ') + opts.remaining + '회'),
      node('span', '', (example ? '실험 예산 ' : '프로젝트 잔여 ') + opts.budget + '회')
    );
    const head = row(
      'horizonSummary',
      row(
        'horizonLine',
        node('span', '', example ? '후속 턴 실험' : '후속 턴 예상'),
        node('strong', '', heading)
      ),
      segments,
      meta
    );
    const facts = row('horizonDetails');
    let why = stopText[h.stop];
    if (blockedWake) why = blockedWake;
    else if (f.confirming) why = '훅의 출력만으로 모델의 수신이나 실행을 확인할 수 없습니다.';
    else if (opts.returning) why = '인계 조건이 충족돼 남은 승인 횟수를 사용하지 않습니다.';
    else if (f.status === 'cooldown')
      why = '한도와 대기 조건을 다시 확인한 뒤에만 터미널을 닫고 복귀를 예약합니다.';
    else if (stage)
      why =
        f.status === 'waking'
          ? '복귀 확인 응답과 새 한도를 대조한 뒤 후속 턴을 판단합니다.'
          : '앱과 프로젝트를 열어 두세요. 예약 시각에 같은 대화와 사용량을 다시 확인합니다.';
    else if (opts.finish) why = '마지막 승인 단계입니다. 종료 후 직접 확인하세요.';
    else if (opts.reduced) why = '짧은 검증을 마치면 일반 진행 여유를 다시 확인합니다.';
    else if (opts.failed && h.short) why = '실패 대처 한 번만 진행하고 멈춥니다.';
    else if (h.stop === 'wait' || h.stop === 'short') {
      const periods = h.limiting.map((i) => h.rows[i].label);
      if (periods.length) {
        const i = h.limiting[0];
        const required = view.reserve + view.actions[0].estimate[i];
        why = periods.join(' · ') + ' 구간에서 일반 진행 여유가 부족합니다.';
        if (periods.length === 1)
          why =
            (h.normal ? '일반 ' + h.normal + '회 후 ' : '') +
            periods[0] +
            ' 잔여 ' +
            pct(required + h.rows[i].normalBeforeShortMargin) +
            ' · 일반 진행은 ' +
            pct(required) +
            ' 초과 필요';
      }
    }
    facts.append(node('strong', '', why));
    const after =
      h.total && h.rows.every((r) => r.after !== null)
        ? '진행 후 예상 잔여 · ' + h.rows.map((r) => r.label + ' ' + pct(r.after)).join('  /  ')
        : '직접 요청과 다른 세션의 추가 소모는 예측에 포함되지 않습니다.';
    facts.append(node('span', '', after));
    if (view.actions[0]?.baseline && !stage && h.total) {
      const ref = R.horizon(view, { ...opts, baseline: true });
      const different = ref.normal !== h.normal || ref.short !== h.short;
      facts.append(
        node(
          'span',
          'horizonCompare',
          different
            ? '학습 전 ' + count(ref) + ' → 반영 후 ' + count(h)
            : '학습 전후에 예상 진행 횟수는 같습니다.'
        )
      );
    }
    if (!stage && !opts.finish && !opts.blocked && (h.stop === 'wait' || opts.reduced)) {
      const text = wakeHint(view, f, plan, now);
      if (text) facts.append(node('span', 'horizonCompare', text));
    }

    box.dataset.normal = String(h.normal);
    box.dataset.short = String(h.short);
    box.dataset.stop = h.stop;
    box.replaceChildren(head, facts);
    return h;
  }
  const kinds = {
    arm: '승인',
    start: '요청 연결',
    warning: '여유 감소',
    normal: '일반 진행',
    short: '짧은 검증',
    fallback: '실패 대처',
    cooldown: '대기 전환',
    parking: '연결 정리',
    parked: '복귀 예약',
    probe: '복귀 확인',
    resume: '진행 재개',
    resumeShort: '검증 재개',
    resumeFallback: '대처 재개',
    hold: '진행 보류',
  };
  const reasons = {
    external: '외부 중단 또는 설정 변경',
    permission: '권한 확인 필요',
    limit: '한도 초과',
    session: '세션 변경 또는 종료',
    activity: '새 입력 또는 작업 감지',
    eligibility: '진행 조건 미충족',
    noProgress: '새 작업 근거 없음',
    exhausted: '승인 단계 종료',
    failure: '실패 대처 보류',
    signal: '완료 또는 중단 신호',
    quota: '한도 조건 미충족',
    freshness: '사용량 재확인 필요',
    timing: '예약 또는 확인 시간 경과',
  };
  const meaning = {
    arm: '다음 직접 요청에 적용할 방향을 승인했습니다.',
    start: '직접 요청에 진행 기준을 연결했습니다.',
    warning: '작업 확대를 멈추고 근거와 남은 일을 정리하도록 요청했습니다.',
    normal: '안전 여유를 남길 수 있어 한 단위의 후속 진행을 결정했습니다.',
    short: '변경을 멈추고 한 가지 사실만 확인하도록 범위를 줄였습니다.',
    fallback: '도구 실패에 대해 승인한 대처 한 번을 선택했습니다.',
    cooldown: '한도와 입력 상태를 다시 확인하기 위해 대기 전환을 시작했습니다.',
    parking: '대기 조건을 다시 확인한 뒤 연결 정리를 시작했습니다.',
    parked: '같은 대화의 진행 지점을 저장하고 자동 복귀를 예약했습니다.',
    probe: '복귀 확인을 시작했습니다. 초기화 시각만으로 한도를 복원하지 않습니다.',
    resume: '같은 대화와 새 사용량을 확인하고 일반 진행을 결정했습니다.',
    resumeShort: '새 사용량을 확인한 뒤 짧은 검증을 선택했습니다.',
    resumeFallback: '복귀 후 승인한 실패 대처를 한 번 선택했습니다.',
  };

  // A fixed teaching trace, separate from editable assumptions and the host.
  function exampleHistory(now) {
    const rows = (a, b) =>
      [a, b].map((left, i) => ({
        left,
        status: left === null ? 'elapsed' : 'fresh',
        need: [23, 17][i],
        short: [18, 16][i],
      }));
    return [
      ['normal', -27, 28, 55, 2, 3],
      ['cooldown', -23, 17, 53, 2, 6],
      ['parked', -22, 17, 53, 2, 6],
      ['probe', -2, null, null, 2, 6],
      ['resume', -1, 95, 52, 1, 6],
    ].map(([kind, offset, a, b, left, steps]) => ({
      at: now + offset * 60000,
      kind,
      rows: rows(a, b),
      left,
      steps,
      failures: 0,
      reserve: 15,
      wakeAt: ['cooldown', 'parked'].includes(kind) ? now - 120000 : 0,
    }));
  }
  function history(box, records, demo) {
    box.hidden = !records?.length;
    if (box.hidden) {
      box.lastKey = '';
      box.replaceChildren();
      return;
    }
    const key = JSON.stringify(records);
    if (key === box.lastKey) return;
    box.lastKey = key;
    const track = row('flightDecisionTrack');
    const detail = row('flightDecisionDetail');
    detail.id = 'flightEvidence';
    detail.setAttribute('aria-live', 'polite');
    const buttons = [];
    const describe = (index) => {
      const d = records[index];
      box.pick = JSON.stringify(d);
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
      const reading = row('flightDecisionReadings');
      d.rows.forEach((r, i) => {
        const label = isCodex() ? ['기본', '추가'][i] : ['5시간', '7일'][i];
        reading.append(
          row(
            'flightDecisionRow',
            node('b', '', label + ' 잔여 ' + pct(r.left)),
            node('span', '', '일반 > ' + pct(r.need) + ' · 검증 > ' + pct(r.short))
          )
        );
      });
      const note = d.kind === 'hold' ? reasons[d.reason] : meaning[d.kind];
      detail.replaceChildren(
        row(
          'flightDecisionFacts',
          node('strong', '', when(d.at) + ' · ' + note),
          node(
            'span',
            '',
            '승인 잔여 ' +
              d.left +
              '회 · 도구 ' +
              d.steps +
              '회 · 실패 ' +
              d.failures +
              '회' +
              (d.wakeAt ? ' · 당시 복귀 후보 ' + when(d.wakeAt) : '')
          )
        ),
        reading
      );
    };
    records.forEach((d, i) => {
      const b = button(
        '',
        () => {
          box.follow = i === records.length - 1;
          describe(i);
        },
        'flightDecisionStep'
      );
      b.dataset.kind = d.kind;
      b.setAttribute('aria-controls', 'flightEvidence');
      b.append(node('span', '', time(d.at)), node('strong', '', kinds[d.kind]));
      buttons.push(b);
      track.append(b);
    });
    const picked = records.findIndex((r) => JSON.stringify(r) === box.pick);
    const selected = box.follow || picked === -1 ? records.length - 1 : picked;
    const focused = box.contains(document.activeElement);
    box.follow = selected === records.length - 1;
    describe(selected);
    box.replaceChildren(
      row(
        'flightDecisionTitle',
        node('h3', '', demo ? '판단 기록 · 고정 예시' : '이번 승인에서 내린 판단'),
        node(
          'span',
          '',
          demo ? '안전 여유 15% · 설정과 별도' : '최근 ' + records.length + '건 · 결정 당시 기준'
        )
      ),
      track,
      detail
    );
    if (focused) buttons[selected].focus({ preventScroll: true });
  }
  return { mini, forecast, history, exampleHistory, wakeHint, cooldownHold };
})();
