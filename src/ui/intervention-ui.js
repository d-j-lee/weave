'use strict';
// The host selects observations and decides when a recommendation may apply.
// Keep the observation id in the callback, never in markup or a filtered index.
const interventionUI = (() => {
  const { ratings, outcomes } = WeaveIntervention;
  const styles = { advance: '일반 진행', inspect: '확인 요청', single: '한 단계만' };
  const modes = { auto: '자동 적용', observe: '관찰만', off: '학습 중지' };
  const policies = {
    baseline: '기본 규칙',
    hold: '직접 결정',
    single: '한 단계 후 중지',
    inspect: '확인 요청 후 중지',
  };
  const put = (id, text) => putText($(id), text);
  const outcome = (s) =>
    [styles[s.style], '도구 사용 ' + s.tools + '회', '실패 ' + s.errors + '회'].join(' · ');

  function plan(id, p, d) {
    const box = $(id);
    const handback = d.level === 3 && p.policy === 'inspect' && d.adaptation.enabled;
    const label = handback ? '직접 결정' : policies[p.policy];
    box.dataset.policy = p.policy;
    putText(box.querySelector('span'), handback ? '개입 3단계에서는 직접 확인' : p.summary);
    const counts = [
      p.count && '위임 ' + p.count + '건',
      p.rework && '다시 손봄 ' + p.rework,
      p.accepted && '그대로 사용 ' + p.accepted,
      p.count > p.rework + p.accepted && '미기록 ' + (p.count - p.rework - p.accepted),
      p.adverse && '도구 실패 ' + p.adverse,
    ].filter(Boolean);
    putText(box.querySelector('small'), [counts.join(' · '), p.reason].filter(Boolean).join('\n'));
    return label;
  }

  // Letters join rows only within the visible list. Never display the host's grant identifier.
  function grantLabel(samples, s) {
    const groups = [...new Set(samples.map((x) => x.grant))];
    return '위임 ' + String.fromCharCode(65 + groups.indexOf(s.grant));
  }

  function observation(s, index, d, when, act) {
    const item = node('li');
    item.dataset.index = index;
    const included = d.adaptation[s.slot].ids.includes(s.id);
    const slot = s.slot === 'first' ? '첫 요청' : '후속 요청';
    const title = grantLabel(d.adaptation.samples, s) + ' · ' + slot + ' · ' + when.format(s.at);
    const head = node('div', 'directorRow');
    head.append(node('b', '', title), node('small', '', included ? '판단 근거' : '참고용'));
    if (d.history[s.position]?.effect?.id === s.id) {
      const source = button('결과 기록 열기', () => act('source', s.id), 'plain');
      source.dataset.source = '';
      head.append(source);
    }
    const actions = node('div', 'adaptRating');
    actions.setAttribute('role', 'group');
    actions.setAttribute('aria-label', title + ' 평가');
    for (const [rating, label] of Object.entries(ratings)) {
      const rate = button(label, () => act('rate', s.id, rating));
      rate.dataset.rating = rating;
      if (rating !== 'none') rate.setAttribute('aria-pressed', String(s.rating === rating));
      actions.append(rate);
    }
    const feedback = node('details', 'adaptPreference');
    feedback.append(
      node('summary', '', s.rating === 'none' ? '개입 평가' : ratings[s.rating]),
      actions
    );
    const use = node('div', 'adaptUse');
    use.setAttribute('role', 'group');
    use.setAttribute('aria-label', title + ' 작업 결과');
    for (const [value, label] of Object.entries(outcomes)) {
      const choice = button(label, () => act('outcome', s.id, value));
      choice.dataset.outcome = value;
      if (value !== 'none') choice.setAttribute('aria-pressed', String(s.outcome === value));
      else choice.hidden = s.outcome === 'none';
      use.append(choice);
    }
    const debit = s.used ? ' · 위임 누적 차감 ' + s.used + '회' : '';
    item.append(head, node('span', '', outcome(s) + debit), use, feedback);
    if (s.readOnly) item.append(node('small', '', '보관 한도에 도달해 읽기만 할 수 있습니다.'));
    return item;
  }

  function notice(d, applying) {
    const a = d.adaptation;
    if (a.mode === 'off') return '';
    if (!a.enabled) return '결과를 관찰하되 추천은 적용하지 않습니다.';
    if (!applying) return '현재 설정에서는 자동 요청에 반영하지 않습니다.';
    if (!a.samples.length) return '위임과 권한, 호출 상한은 바뀌지 않습니다.';
    return '두 위임에서 수정이 필요했다면 다음 요청을 줄입니다. 결과와 개입 평가는 선택 즉시 따로 저장됩니다.';
  }

  function scope(a, adjusted) {
    if (a.mode === 'off') return '프로젝트 학습에서 자동 적용 또는 관찰만을 선택할 수 있습니다.';
    if (!a.samples.length)
      return adjusted
        ? '현재 목록에 남은 관측은 없습니다. 이번 위임에는 승인 당시의 제한이 유지됩니다.'
        : '같은 목표와 방향으로 자동 요청한 턴이 끝나면 도구 사용과 실패를 대조합니다.';
    return (
      '같은 목표와 방향 · 최근 30일의 ' +
      a.samples.length +
      '턴 · 최신순. 첫 요청과 후속은 각각 최근 위임 4건까지 한 표씩 셉니다.'
    );
  }

  const quota = { normal: '일반', short: '짧게', wait: '대기', limited: '제한', unknown: '미확인' };
  const kinds = { ...styles, wait: '지시 없이 대기', advice: '자문 뒤 종료' };
  function compare(rows, when, samples) {
    const groups = new Map();
    for (const r of rows) {
      const title = [
        r.slot === 'first' ? '첫 요청' : '후속 요청',
        '개입 ' + r.level + '단계',
        '한도 ' + quota[r.quota],
      ].join(' · ');
      // Two unknown budgets do not constitute a match.
      const key = r.quota === 'unknown' ? r.position : title;
      if (!groups.has(key)) {
        const block = node('section');
        block.append(node('b', '', title));
        groups.set(key, block);
      }
      const block = groups.get(key);
      const checks = [];
      for (const status of ['verified', 'blocked']) {
        const count = r.changes.filter((x) => x === status).length;
        if (count) checks.push('기준 ' + WeaveCriteria.labels[status] + ' ' + count + '건');
      }
      if (r.check) checks.push('새 검증 ' + WeaveChecks.labels[r.check]);
      const line = node('div', 'adaptWindow');
      const sample = samples.find((x) => x.id === r.sampleId);
      const group = sample ? grantLabel(samples, sample) : '';
      const result = r.outcome === 'none' ? '결과 미기록' : outcomes[r.outcome];
      line.append(
        node('span', '', [group, kinds[r.kind], result].filter(Boolean).join(' · ')),
        node(
          'span',
          '',
          r.linked ? checks.join(' · ') || '새 검증·기준 판정 미확인' : '관찰 중단 · 대조 제외'
        ),
        node('small', '', when.format(r.at) + ' · 누적 차감 ' + r.used + '회')
      );
      block.append(line);
    }
    $('adaptWindows').replaceChildren(...groups.values());
  }

  function init(when, select) {
    const box = $('directorAdaptation');
    const list = $('adaptSamples');
    const comparison = $('adaptCompare');
    let current, previous;
    function refreshWindows() {
      if (!current || !box.open || box.hidden) return;
      const rows = WeaveDecisionPath.outcomes(state, current);
      const stamp = JSON.stringify(rows);
      if (stamp === previous) return;
      previous = stamp;
      show(comparison, !!rows.length);
      put('adaptCount', rows.length + '건');
      compare(rows, when, current.adaptation.samples);
    }
    box.ontoggle = refreshWindows;
    let ids = [],
      stamp;
    function refresh(d, applying) {
      const a = d.adaptation;
      const version = JSON.stringify([d.revision, a, applying]);
      if (stamp === version) return;
      stamp = version;
      const selected = document.activeElement;
      const oldRow = selected.closest('#adaptSamples > li');
      const focusedId = oldRow && ids[oldRow.dataset.index];
      const { revision } = d;
      const act = (op, id, value) => {
        if (box.isConnected && !box.hidden && box.open && stamp === version)
          select({
            op,
            revision,
            id,
            ...(op === 'outcome' ? { outcome: value } : { rating: value }),
            paused: !a.paused,
          });
      };
      const off = a.mode === 'off';
      // An active grant can retain a stricter limit after its last supporting
      // observation has moved out of the live history window.
      const adjusted = a.first.policy !== 'baseline' || a.follow.policy !== 'baseline';
      const plans = adjusted || (!off && !!a.samples.length);
      put('adaptMode', a.mode === 'auto' && a.paused ? '적용 보류 중' : modes[a.mode]);
      show($('adaptPlans'), plans);
      const first = plan('adaptFirst', a.first, d);
      const follow = plan('adaptFollow', a.follow, d);
      if (plans) {
        const prefix = applying ? '' : '미적용 · ';
        put('adaptSummary', prefix + '첫 요청 ' + first + ' · 후속 ' + follow);
      } else put('adaptSummary', off ? '기본 규칙 유지' : '관측 대기 · 기본 규칙 유지');
      put('adaptScope', scope(a, adjusted));
      const pause = $('adaptPause').cloneNode(false);
      pause.textContent = a.paused ? '적용 재개' : '적용 보류';
      pause.title = a.paused
        ? '다음 위임부터 개입 결과를 다시 반영합니다.'
        : '기본 규칙을 유지하고 개입 결과는 계속 관찰합니다.';
      pause.onclick = safe(() => act('pauseLearning'));
      show(pause, a.mode === 'auto');
      $('adaptPause').replaceWith(pause);
      on('adaptSettings', () => act('settings'));
      const expanded = new Set(
        [...list.querySelectorAll('details[open]')].map((el) => ids[el.closest('li').dataset.index])
      );
      list.replaceChildren(
        ...a.samples.map((s, i) => {
          const row = observation(s, i, d, when, act);
          if (expanded.has(s.id)) row.querySelector('details').open = true;
          return row;
        })
      );
      show(list, a.samples.length > 0);
      ids = a.samples.map((s) => s.id);
      // A fresh revision invalidates old handlers. Restore keyboard focus only
      // on the same observation, never whichever row took its place.
      if (selected.id === 'adaptPause' && !pause.hidden) pause.focus({ preventScroll: true });
      if (oldRow) {
        const row = list.children[a.samples.findIndex((s) => s.id === focusedId)];
        const key = selected.dataset;
        const target = row?.querySelector(
          key.rating
            ? '[data-rating="' + key.rating + '"]'
            : key.outcome
              ? '[data-outcome="' + (key.outcome === 'none' ? 'accepted' : key.outcome) + '"]'
              : selected.matches('summary')
                ? 'summary'
                : '[data-source]'
        );
        (target || box.querySelector('summary')).focus({ preventScroll: true });
      }
    }

    return (d, reason, pending, watch) => {
      const a = d.adaptation;
      show(box, !!a && state.provider === 'claude' && (d.enabled || d.armed || a.samples.length > 0));
      if (box.hidden) return;
      const applying = a.enabled && d.enabled && d.level >= 3 && !watch;
      current = d;
      refreshWindows();
      refresh(d, applying);
      put('adaptNotice', reason || notice(d, applying));
      for (const el of box.querySelectorAll('button:not([data-source])')) {
        const row = el.closest('li');
        const clear = row && el.dataset.rating === 'none';
        const sample = row && a.samples[row.dataset.index];
        const unrated = sample?.readOnly || (clear && sample.rating === 'none');
        // Native disabling moves focus away even for a local round trip.
        if ((pending || unrated) && el === document.activeElement)
          el.setAttribute('aria-disabled', 'true');
        else {
          el.removeAttribute('aria-disabled');
          const disabled = !!(reason || pending || unrated);
          if (el.disabled !== disabled) el.disabled = disabled;
        }
      }
    };
  }

  return { init, outcome };
})();
