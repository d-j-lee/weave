'use strict';
// This view has no IPC surface. Follow only links in the owning project's
// current snapshot, leaving the terminal and all approvals untouched.
const evidenceUI = (() => {
  const E = WeaveEvidence;
  const kinds = {
    goal: '목표',
    criterion: '완료 기준',
    check: '검증 기록',
    proof: '연결한 검증',
    file: '파일 근거',
    decision: '판단',
    task: '할 일',
    proposal: '변경안',
    permission: '권한',
    quota: '한도',
    recovery: '중단 지점',
  };
  let active;
  const boundary = detailGuard.scope;
  // Local node ids are not durable. Two different checks, files or permissions
  // can have identical display labels. Never put their identities into the DOM.
  const fingerprint = (graph) =>
    JSON.stringify([
      graph,
      state.pendingPermissionId,
      state.pendingPermissionUntil,
      state.director?.revision,
      WeaveDecisionTrace.capture(state, state.director?.decision, state.director),
      state.director?.history?.length,
      state.director?.history?.[0]?.at,
      state.director?.decision?.action,
      state.director?.decision?.target,
      state.director?.decision?.impact,
      state.director?.decision?.auto,
      state.director?.decision?.consensus,
      state.tasks?.map((t) => [t.id, t.seq, t.waiting]),
      state.criteria?.map((c) => [c.id, c.seq, c.proof, c.source]),
      state.checks?.map((x) => [x.id, x.target, x.revision, x.time, x.runId, x.names]),
      latestRun?.id,
      latestRun?.round,
      latestRun?.checkId,
    ]);
  function dispose() {
    if (!active) return;
    clearInterval(active.timer);
    if (active.box.isConnected) {
      $('body').replaceChildren();
      $('actions').replaceChildren();
    }
    active = null;
  }
  $('dialog').addEventListener('close', () => {
    if (!$('dialog').open) dispose();
  });
  function inScope(view) {
    if (view !== active) return false;
    if (!view.box.isConnected || !$('dialog').open) {
      dispose();
      return false;
    }
    if (view.owner !== api || !state || view.scope !== boundary()) {
      dispose();
      $('dialog').close();
      return false;
    }
    return true;
  }
  function current(view) {
    if (!inScope(view) || view.stale) return false;
    if (view.stamp === fingerprint(E.build(state, latestRun))) return true;
    view.stale = true;
    show($('evidenceChange'));
    for (const el of view.box.querySelectorAll('button, select'))
      if (el.id !== 'evidenceRefresh') el.disabled = true;
    $('evidenceSource').disabled = true;
    show($('evidenceTimeline'), false);
    return false;
  }
  function sync() {
    if (active) current(active);
  }
  // Keep the previous check separate from the newest result. Missing or
  // ambiguous records must not trigger report()'s default argument.
  function record(ref) {
    const rows = ref && state.checks?.filter((x) => x.id === ref);
    return rows?.length === 1 ? rows[0] : null;
  }
  function source(item) {
    if (item.kind === 'check' && record(item.ref)?.status === 'running')
      return ['진행 중인 검증 보기', () => studio.go('validation')];
    if (item.kind === 'check' && record(item.ref))
      return [
        '검증 기록 보기',
        () => {
          const x = record(item.ref);
          if (x) verification.report(x);
        },
      ];
    if (item.kind === 'criterion' && item.ref)
      return ['해당 기준 보기', () => criteriaUI.list(item.ref)];
    if (item.kind === 'goal') return ['완료 기준 보기', () => criteriaUI.list()];
    if (item.kind === 'permission') return ['터미널 보기', () => studio.go('term')];
    if (item.kind === 'task') return ['남은 할 일 보기', () => workUI.tasks()];
    if (item.kind === 'quota' && !item.project) return ['세션 한도 보기', () => flightUI.open()];
    if (item.kind === 'proposal' && !api.secondary)
      return [
        '위임 검토 보기',
        () => {
          selectLatestRun();
          studio.go('board');
        },
      ];
    const target = { quota: 'forecast', recovery: 'recovery', decision: 'decision' }[item.kind];
    if (target && state.director?.decision) return ['판단 근거 보기', () => directorUI.open(target)];
    return null;
  }
  function paintGraph(view, id, focus = true) {
    const { graph, byId } = view;
    const selected = byId.get(id);
    if (!selected) return;
    const pick = $('evidencePicker');
    pick.value = id;
    $('evidenceReset').disabled = id === graph.focus;
    function link(item, relation, compact = false) {
      const b = button(
        '',
        () => {
          if (current(view)) paintGraph(view, item.id);
        },
        compact ? 'plain evidenceStep' : 'plain evidenceLink'
      );
      b.dataset.node = item.id;
      b.dataset.kind = item.kind;
      b.dataset.tone = item.tone;
      if (compact) b.title = item.label;
      else b.append(node('small', '', relation));
      b.append(node('span', '', item.label));
      if (!compact) b.append(node('b', '', item.status));
      return b;
    }
    const path = E.path(graph, 'goal', id);
    const trail = $('evidencePath');
    trail.replaceChildren();
    if (id !== 'goal' && !path.length)
      trail.append(
        link(byId.get('goal'), '', true),
        node('span', '', '이 목표에서 연결된 경로를 찾지 못했습니다.')
      );
    else {
      if (path.length) trail.append(node('small', '', '대표 경로'));
      for (const edge of path) trail.append(link(byId.get(edge.from), '', true), icon('right'));
      trail.append(node('strong', '', kinds[selected.kind]));
    }
    const card = $('evidenceFocus');
    card.dataset.kind = selected.kind;
    card.dataset.tone = selected.tone;
    card.replaceChildren(
      node('small', '', kinds[selected.kind]),
      node('h3', '', selected.label),
      node('b', '', selected.status),
      node('p', '', selected.detail)
    );
    const neighbors = (box, inbound) => {
      const edges = graph.edges.filter((e) => (inbound ? e.to : e.from) === id);
      box.replaceChildren(
        node('h3', '', (inbound ? '이 항목을 참조' : '연결된 항목') + ' · ' + edges.length)
      );
      show(box, !!edges.length);
      for (const edge of edges) box.append(link(byId.get(inbound ? edge.from : edge.to), edge.label));
    };
    neighbors($('evidenceIn'), true);
    neighbors($('evidenceOut'), false);
    const impact = $('evidenceImpact');
    const related = E.impact(graph, id);
    const inspect = ['file', 'proof', 'check'].includes(selected.kind);
    show(impact, inspect);
    impact.replaceChildren();
    if (inspect) {
      const stale = related.filter((x) => x.stale).length;
      const caption = related.length
        ? '연결된 완료 기준 ' + related.length + '개' + (stale ? ' · 재확인 ' + stale + '개' : '')
        : '이 근거를 연결한 완료 기준이 없습니다.';
      impact.append(node('strong', '', caption));
      // For a file or proof the direct links already list those criteria.
      if (selected.kind === 'check') {
        for (const criterion of related) impact.append(link(criterion, '검증 근거를 통해 연결'));
      }
    }
    const action = source(selected);
    const open = $('evidenceSource');
    show(open, !!action);
    open.textContent = action?.[0] || '';
    open.onclick = action
      ? safe(() => {
          if (!current(view)) return;
          dispose();
          action[1]();
        })
      : null;
    if (focus) card.focus();
    $('body').scrollTop = 0;
  }
  function open(ref) {
    if (!state) return;
    const graph = E.build(state, latestRun);
    const target = ref ? graph.nodes.find((n) => n.kind === 'check' && n.ref === ref)?.id : graph.focus;
    if (!target) return;
    dispose();
    const box = $('evidenceTemplate').content.firstElementChild.cloneNode(true);
    const action = node('button', 'primary');
    action.id = 'evidenceSource';
    modal('근거 지도', [box], [action]);
    const view = {
      box,
      graph,
      owner: api,
      scope: boundary(),
      stamp: fingerprint(graph),
      byId: new Map(graph.nodes.map((n) => [n.id, n])),
    };
    active = view;
    const picker = $('evidencePicker');
    for (const item of graph.nodes) {
      const kind = kinds[item.kind];
      const title = item.label.includes(kind) ? item.label : kind + ' · ' + item.label;
      const option = new Option(title + ' · ' + item.status, item.id);
      option.dataset.kind = item.kind;
      picker.add(option);
    }
    picker.onchange = () => {
      if (current(view)) paintGraph(view, picker.value, false);
    };
    on('evidenceReset', () => {
      if (current(view)) paintGraph(view, graph.focus);
    });
    on('evidenceRefresh', () => {
      if (inScope(view)) open();
    });
    const director = state.director;
    const series = WeaveDecisionPath.build(state);
    traceUI.mount(
      series,
      director,
      graph,
      () => current(view),
      (id) => paintGraph(view, id),
      (index) => {
        const row = director.history[index];
        if (row) directorUI.open('history', { index, row, revision: director.revision });
      }
    );
    paintGraph(view, target, false);
    picker.focus();
    view.timer = setInterval(sync, 1000);
  }
  function entry(id, check) {
    const owner = api,
      scope = boundary();
    const b = button(
      '근거 지도',
      () => {
        if (!b.isConnected || !$('dialog').open || owner !== api || !state || scope !== boundary())
          return;
        if (check && (!check.id || JSON.stringify(record(check.id)) !== JSON.stringify(check))) {
          b.textContent = '검증 기록을 다시 열어 주세요';
          b.disabled = true;
          return;
        }
        open(check?.id);
      },
      'tiny'
    );
    b.id = id;
    b.prepend(icon('branch'));
    return b;
  }
  on('missionEvidence', () => open());
  return { entry, sync, open };
})();
