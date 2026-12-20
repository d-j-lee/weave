'use strict';
// The host selects observations and decides when a recommendation may apply.
// Keep the observation id in the callback, never in markup or a filtered index.
const interventionUI = (() => {
  const { ratings } = WeaveIntervention;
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
    const summary = p.count ? '위임 ' + p.count + '건 중 도구 실패 ' + p.adverse + '건 · ' : '';
    putText(box.querySelector('small'), summary + p.reason);
    return label;
  }

  function observation(s, index, d, when, act) {
    const item = node('li');
    item.dataset.index = index;
    const included = d.adaptation[s.slot].ids.includes(s.id);
    const slot = s.slot === 'first' ? '첫 요청' : '후속 요청';
    const title = index + 1 + '. ' + slot + ' · ' + when.format(s.at);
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
    item.append(head, node('span', '', outcome(s)), actions);
    return item;
  }

  function notice(d, applying) {
    const a = d.adaptation;
    if (a.mode === 'off') return '';
    if (!a.enabled) return '결과를 관찰하되 추천은 적용하지 않습니다.';
    if (!applying) return '현재 설정에서는 자동 요청에 반영하지 않습니다.';
    if (!a.samples.length) return '위임과 권한, 호출 상한은 바뀌지 않습니다.';
    return '도구가 성공해도 완료 여부와 개입 효과는 따로 확인하세요. 평가는 선택 즉시 저장됩니다.';
  }

  function scope(a, adjusted) {
    if (a.mode === 'off') return '프로젝트 학습에서 자동 적용 또는 관찰만을 선택할 수 있습니다.';
    if (!a.samples.length)
      return adjusted
        ? '현재 목록에 남은 관측은 없습니다. 이번 위임에는 승인 당시의 제한이 유지됩니다.'
        : '같은 목표와 방향으로 자동 요청한 턴이 끝나면 도구 사용과 실패를 대조합니다.';
    return (
      '저장한 목표와 방향 · 최근 30일 중 ' +
      a.samples.length +
      '턴을 최신순으로 표시합니다. 첫 요청과 후속 요청은 각각 최근 위임 4건까지, 위임당 한 건으로 집계합니다.'
    );
  }

  function init(when, select) {
    const box = $('directorAdaptation');
    const list = $('adaptSamples');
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
      const act = (op, id, rating) => {
        if (box.isConnected && !box.hidden && box.open && stamp === version)
          select({ op, revision, id, rating, paused: !a.paused });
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
      list.replaceChildren(...a.samples.map((s, i) => observation(s, i, d, when, act)));
      show(list, a.samples.length > 0);
      ids = a.samples.map((s) => s.id);
      // A fresh revision invalidates old handlers. Restore keyboard focus only
      // on the same observation, never whichever row took its place.
      if (selected.id === 'adaptPause' && !pause.hidden) pause.focus({ preventScroll: true });
      if (oldRow) {
        const row = list.children[a.samples.findIndex((s) => s.id === focusedId)];
        const target = row?.querySelector(
          selected.dataset.rating ? '[data-rating="' + selected.dataset.rating + '"]' : '[data-source]'
        );
        (target || box.querySelector('summary')).focus({ preventScroll: true });
      }
    }

    return (d, reason, pending, watch) => {
      const a = d.adaptation;
      show(box, !!a && state.provider === 'claude' && (d.enabled || d.armed || a.samples.length > 0));
      if (box.hidden) return;
      const applying = a.enabled && d.enabled && d.level >= 3 && !watch;
      refresh(d, applying);
      put('adaptNotice', reason || notice(d, applying));
      for (const el of box.querySelectorAll('button:not([data-source])')) {
        const row = el.closest('li');
        const clear = row && el.dataset.rating === 'none';
        const unrated = clear && a.samples[row.dataset.index].rating === 'none';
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
