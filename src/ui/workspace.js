'use strict';
// View-only controls. Nothing in the work page grants permission to call a model or press Enter.
const studio = (() => {
  const root = document.documentElement;
  const get = (k) => {
    try {
      return localStorage.getItem('weave-ui-' + k);
    } catch {
      return null;
    }
  };
  const save = (k, v) => {
    try {
      localStorage.setItem('weave-ui-' + k, v);
    } catch {}
  };
  let initialized = false,
    stamp = '',
    plot = '',
    latest,
    locateSource;
  const close = () => $('dialog').close();
  const theme = (dark) => {
    root.dataset.theme = dark ? 'dark' : 'light';
    paint($('theme').firstElementChild, dark ? 'sun' : 'moon');
    $('theme').title = dark ? '밝은 테마' : '어두운 테마';
    $('theme').setAttribute('aria-label', $('theme').title);
  };
  const rail = (fold) => {
    root.classList.toggle('fold-rail', fold);
    $('toggleRail').setAttribute('aria-pressed', String(fold));
    $('toggleRail').title = fold ? '프로젝트 목록 펼치기' : '프로젝트 목록 접기';
    $('toggleRail').setAttribute('aria-label', $('toggleRail').title);
  };
  function init() {
    if (initialized) return;
    initialized = true;
    theme(get('theme') === 'dark');
    rail(get('rail') === 'fold');
    on('theme', () => {
      theme(root.dataset.theme !== 'dark');
      save('theme', root.dataset.theme);
    });
    on('toggleRail', () => {
      rail(!root.classList.contains('fold-rail'));
      save('rail', root.classList.contains('fold-rail') ? 'fold' : 'open');
    });
    on('quotaLink', () => verification.limits());
    on('newTeam', () => {
      boardMode(true);
      return startForm(undefined, true);
    });
    on('dispatchLink', () => {
      boardMode(true);
      if (!latestRun) return startForm(undefined, true);
    });
    setInterval(() => {
      if (state && !workspace.hidden) activity();
    }, 30000);
  }
  function go(id, source) {
    if ($('dialog').open) close();
    if (id === 'term' || id === 'git' || id === 'log' || id === 'validation' || id === 'worker') {
      if (id === 'worker') {
        const h = state.helpers.findLast((h) => h.status === 'done') || state.helpers.at(-1);
        if (!h) return newHelper();
        selected = h.id;
      }
      return switchTab(id);
    }
    if (id === 'goal') return state.goal ? criteriaUI.list() : edit('goal');
    if (id === 'board') return boardMode(true);
    if (id === 'handoff') return handoff();
    if (id === 'recap') return workUI.recap();
    if (id === 'criteria') return criteriaUI.list();
    if (id === 'read' || id === 'evidence') return locateSource(source);
    if (id === 'search') {
      if (workspace.classList.contains('before-session')) return switchTab('term');
      monitor.open();
      $('findText').focus();
    }
  }
  function activity() {
    const q = WeaveChecks.budget(state);
    const left = '자동 호출 잔여 ' + q.left + ' / ' + q.limit;
    if ($('quotaLink').title !== left) {
      const quota = node('span', 'quotaMeter');
      const fill = node('b');
      fill.style.width = (q.limit ? (100 * q.left) / q.limit : 0) + '%';
      quota.append(fill);
      $('quotaLink').replaceChildren(
        node('span', '', '자동 호출 잔여'),
        node('b', 'mono', q.left + ' / ' + q.limit),
        quota
      );
      $('quotaLink').title = left;
    }
    const bars = WeaveFocus.activity(state.events);
    const sig = JSON.stringify(bars);
    if (sig === plot) return;
    plot = sig;
    const box = $('activityBox');
    const summary = button('', () => workUI.recap(), 'activity');
    const title = node('span', 'activityTitle');
    title.append(node('strong', '', '프로젝트 활동'), node('small', '', '최근 30분'));
    const graph = node('span', 'minuteBars');
    const max = Math.max(3, ...bars.map((b) => b.total));
    let count = 0;
    bars.forEach(({ total, risk, edit }, i) => {
      const mark = node('b', risk ? 'risk' : edit ? 'edit' : total ? 'seen' : '');
      mark.style.height = Math.max(2, Math.round(32 * Math.sqrt(total / max))) + 'px';
      count += total;
      mark.title =
        (i === 29 ? '이번 분' : 29 - i + '분 전') +
        ' · 기록 ' +
        total +
        '건 · 편집 ' +
        edit +
        '건 · 주의 ' +
        risk +
        '건';
      graph.append(mark);
    });
    summary.title = '최근 30분 보존 기록 ' + count + '건 · 하위 에이전트 제외 · 복귀 요약 열기';
    summary.append(title, graph);
    box.replaceChildren(summary);
    show(box);
  }
  function sync(a, turn, locate, mode) {
    locateSource = locate;
    const projection = WeaveFocus.project(state, turn, latestRun, repo, a);
    latest = { ...projection, analysis: a };
    const { links, index, waiting, failed } = projection;
    putText($('policyBadge'), mode);
    const phase = waiting ? 'approval' : state.phase;
    if (workspace.dataset.phase !== phase) workspace.dataset.phase = phase;
    activity();
    const sig = JSON.stringify([links, index, waiting, failed, projection.reason, state.name]);
    if (sig !== stamp) {
      stamp = sig;
      const buttons = links.map((step, i) => {
        const b = button('', () => go(step.target, step.source), 'step');
        b.dataset.stage = step.target;
        b.dataset.state = step.now ? 'now' : step.observed ? 'seen' : 'future';
        b.title = [
          '목표와 완료 기준',
          step.source != null
            ? '최근 탐색 근거'
            : workspace.classList.contains('before-session')
              ? '세션 시작 위치'
              : '출력에서 검색',
          '현재 Git 변경',
          '테스트 검증과 복원',
          '인계문 작성',
        ][i];
        const mark = node('span', 'stageMark');
        mark.append(icon(['target', 'search', 'code', 'test', 'book'][i]));
        b.append(mark, node('span', '', step.label));
        if (step.now) {
          b.setAttribute('aria-current', 'step');
          b.title += ' · 현재 우선순위 · ' + projection.reason;
        }
        return b;
      });
      $('journey').replaceChildren(...buttons);
    }
    const run = latestRun;
    const status = run?.applied
      ? '적용됨'
      : run?.stale
        ? '재확인'
        : run?.status === 'running'
          ? '진행 중'
          : run?.status !== 'ready'
            ? '중단'
            : run.verdict === 'clear' && run.patchOK
              ? '검토 완료'
              : '이견';
    const link = $('dispatchLink');
    const label = run?.awaiting ? '배정 확인' : run ? status : '팀 구성';
    const head = run && !run.team ? '위임 검토' : '세션 협업';
    show(link, !!run && !api.secondary);
    show($('newTeam'), !isCodex() && !api.secondary && (!run || run.status !== 'running'));
    if (link.dataset.label !== head + label) {
      link.dataset.label = head + label;
      link.replaceChildren(
        icon('route'),
        node('span', '', head),
        node('b', '', label),
        icon('chevron')
      );
    }
    return projection;
  }
  function intervention(projection) {
    const facts = node('section', 'decisionFacts');
    for (const metric of projection.overview) {
      const b = button('', () => go(metric.target), 'fact');
      b.append(node('b', '', String(metric.amount)), node('span', '', metric.label));
      facts.append(b);
    }
    return facts;
  }
  function options(useAI = false) {
    const { analysis: a, evidenceText, target, cta, blockDelivery, changes } = latest;
    const result = useAI ? state.coach?.result : null;
    const capture = JSON.stringify(latest);
    const selectedAction = result?.action || latest.notice?.action || a.action;
    const block = node('div', 'decisionSheet');
    const link = (mark, label, caption, fn) => {
      const row = button('', fn, 'decisionRowLink');
      const text = node('span');
      text.append(node('strong', '', label), node('small', '', caption));
      row.append(icon(mark), text, icon('right'));
      block.append(row);
    };
    block.append(
      node('h3', '', state.goal || state.name),
      node(
        'p',
        '',
        '마지막 확인 이후 편집 ' +
          changes.edits +
          '건 · 실패 ' +
          changes.failures +
          '건 · 검토 도착 ' +
          changes.reviews +
          '건' +
          (changes.partial ? ' · 일부 기록만 집계' : '')
      )
    );
    if (evidenceText) block.append(node('pre', 'decisionContext', evidenceText));
    const subscription = state.flight?.enabled ? state.flight.view : null;
    if (subscription) {
      const hint = button(subscription.why, flightUI.open, 'flightHint');
      hint.prepend(icon('bolt'));
      block.append(hint);
    }
    const current = state.seq,
      owner = api,
      original = a.target;
    const guard = (fn) => () => {
      if (owner !== api || !state || !latest) return close();
      if (
        state.seq !== current ||
        capture !== JSON.stringify(latest) ||
        (subscription && subscription.level !== state.flight?.view?.level) ||
        (result && state.coach?.result?.time !== result.time)
      ) {
        options(false);
        tell('진행 상황이 바뀌어 최신 근거로 갱신했습니다.');
        return;
      }
      return fn();
    };
    link(
      'compass',
      cta,
      '판단이 필요한 위치로 이동',
      guard(() => go(target, original))
    );
    if (!blockDelivery) {
      const draft = result ? result.draft : a.draft;
      const proposed = [
        subscription?.level === 'short' ? '변경 없이 핵심 한 가지만 검증하고 인계하세요.' : '',
        draft,
        evidenceText,
      ]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .slice(0, 790);
      if (draft && (!subscription || ['normal', 'short'].includes(subscription.level)))
        link(
          'terminal',
          '핵심 세션에 이어서 요청',
          '필요한 집계만 더한 한 줄 초안을 확인하고 수정합니다.',
          guard(() => monitor.draft(proposed))
        );
      if (
        !api.secondary &&
        !isCodex() &&
        info.review &&
        (!subscription || subscription.actions.find((a) => a.kind === 'review').ok)
      )
        link(
          'review',
          '별도 에이전트로 교차 검토',
          '핵심 대화를 넘기지 않고 테스트 설계를 요청합니다.',
          guard(() =>
            newHelper({
              role: 'test',
              request: (
                '수정 없이 검증 범위와 놓친 회귀 사례를 독립 검토해 주세요.\n' + evidenceText
              ).slice(0, 1000),
            })
          )
        );
      link(
        'bookmark',
        '나중에 처리',
        '제안한 조치를 이 프로젝트의 할 일에 남깁니다.',
        guard(() => workUI.taskForm(null, selectedAction))
      );
    }
    link(
      'book',
      '인계문으로 정리',
      '목표, 판단, 다음 행동을 검토한 뒤 직접 복사합니다.',
      guard(() => go('handoff'))
    );
    modal('다음 행동 선택', [block], [button('닫기', close)]);
  }
  return {
    init,
    sync,
    go,
    intervention,
    options,
    reset() {
      latest = null;
      stamp = plot = '';
      $('journey').replaceChildren();
    },
  };
})();
