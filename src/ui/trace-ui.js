'use strict';
// Shared by the evidence map and the existing history editor. No raw record
// text, file names, prompts, run identifiers or command handlers in the map.
const traceUI = (() => {
  const P = WeaveDecisionPath;
  const actions = {
    start: '시작',
    resume: '복귀',
    continue: '계속',
    investigate: '조사',
    ask: '직접 확인',
    hold: '보류',
    wait: '대기',
    complete: '완료 검토',
  };
  const targets = {
    terminal: '터미널',
    board: '위임',
    checks: '검증',
    criteria: '기준',
    tasks: '할 일',
    coach: '턴 개입',
    provider: '계정',
    limits: '한도',
  };
  const phases = {
    idle: '대기',
    started: '시작',
    checking: '확인 중',
    ready: '입력 대기',
    busy: '작업 중',
    approval: '승인 대기',
    failed: '실패',
    ending: '종료 중',
  };
  const quotas = { normal: '일반', short: '짧게', wait: '대기', limited: '제한', unknown: '미확인' };
  const labels = {
    criteria: '완료 기준 상태',
    criteriaSet: '완료 기준 구성',
    criteriaEdit: '완료 기준 기록',
    anotherRun: '다른 검증 실행',
    check: '검증 상태',
    tasks: '할 일',
    permission: '권한 대기',
    phase: '세션',
    quota: '구독 한도',
    level: '개입 수준',
    decision: '엔진 제안',
    grant: '위임 현황',
  };
  const tips = {
    permission: ['권한 대기', '터미널에서 요청 범위를 확인하세요.'],
    stale: ['기준 재확인', '바뀐 근거를 대조하세요.'],
    blocked: ['기준 막힘', '막힌 기준의 사유를 확인하세요.'],
    check: ['검증 문제', '같은 실행의 실패 기록을 확인하세요.'],
    quota: ['구독 제한', '한도와 초기화 시각을 확인하세요.'],
  };
  const when = new Intl.DateTimeFormat('ko-KR', {
    year: '2-digit',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  function criteria({ criteria }) {
    if (!criteria.length) return '미등록';
    const count = (status) => criteria.filter((c) => c.status === status).length;
    let text = count('verified') + '/' + criteria.length;
    for (const status of ['blocked', 'stale'])
      if (count(status)) text += ' · ' + WeaveCriteria.labels[status] + ' ' + count(status);
    return text;
  }
  function comparison(box, result) {
    box.replaceChildren();
    const { then, next, current, toNext, toCurrent, nextState, liveState } = result;
    if (!then) {
      box.append(node('p', 'traceSummary', '당시 상태를 기록하지 않아 비교할 수 없습니다.'));
      return;
    }
    const fields = [...new Set([...toNext, ...toCurrent])];
    fields.sort((a, b) => Number(b === 'criteria') - Number(a === 'criteria'));
    let summary = next || current ? '비교 가능한 항목에 변화가 없습니다.' : '당시 상태';
    if (fields.length) {
      const changed = fields.slice(0, 3).map((key) => labels[key]);
      if (fields.includes('criteria')) {
        const counts = [then, next, current].filter(Boolean).map((x) => criteria(x).split(' · ')[0]);
        if (new Set(counts).size > 1) changed[0] = '완료 기준 확인 ' + counts.join(' → ');
      }
      summary = changed.join(' · ') + (fields.length > 3 ? ' 외 ' + (fields.length - 3) + '개' : '');
    }
    box.append(node('p', 'traceSummary', summary));
    const grid = node('table', 'traceGrid');
    grid.setAttribute('aria-label', '판단 시점별 관측값');
    const head = grid.createTHead().insertRow();
    for (const title of ['관측 항목', '당시', '다음 기록', '지금']) {
      const th = node('th', '', title);
      th.scope = 'col';
      head.append(th);
    }
    const body = grid.createTBody();
    const columns = [then, next, current];
    function row(key, name, format, fields = [key]) {
      const tr = body.insertRow();
      tr.dataset.field = key;
      const th = node('th', '', name);
      th.scope = 'row';
      tr.append(th);
      columns.forEach((x, i) => {
        const cell = tr.insertCell();
        cell.textContent = x ? format(x) : '—';
        const differences = [[], toNext, toCurrent][i];
        if (fields.some((f) => differences.includes(f))) cell.className = 'traceDelta';
      });
    }
    row('criteria', '완료 기준', criteria, ['criteria', 'criteriaSet', 'criteriaEdit']);
    row('check', '최근 검증', (x) => (x.check ? WeaveChecks.labels[x.check.status] : '없음'), [
      'check',
      'anotherRun',
    ]);
    row('tasks', '할 일', (x) => x.tasks + '건' + (x.waiting ? ' · 대기 ' + x.waiting : ''));
    row('phase', '세션', (x) => phases[x.phase]);
    row('permission', '권한 대기', (x) => (x.permission ? '있음' : '없음'));
    row('decision', '엔진 제안', (x) => {
      // A reading can expire before the next host update. Never present a
      // previously eligible dispatch as a current recommendation then.
      if (
        x === current &&
        x.quota === 'unknown' &&
        ['start', 'resume', 'continue', 'investigate'].includes(x.action)
      )
        return '재판단 필요';
      return [actions[x.action], targets[x.target]].filter(Boolean).join(' · ');
    });
    row('level', '개입 수준', (x) => WeaveDirector.levels[x.level]);
    row('quota', '구독 한도', (x) => quotas[x.quota]);
    if (columns.some((x) => x?.grant))
      row('grant', '위임 사용', (x) => (x.grant ? x.grant.used + '/' + x.grant.limit : '위임 없음'));
    box.append(grid);
    const note = [];
    if (nextState === 'latest') note.push('가장 최근 판단입니다.');
    if (nextState === 'goal' || liveState === 'goal')
      note.push('목표가 바뀌거나 비어 있는 구간은 연결하지 않습니다.');
    if (nextState === 'missing' || liveState === 'missing')
      note.push('관측이 누락된 구간은 비교에서 제외합니다.');
    if (then.check && current && !result.links.some((l) => l.kind === 'check'))
      note.push('당시 검증과 일치하는 단일 기록을 찾지 못했습니다.');
    if (columns.some((x) => x?.grant)) note.push('사용량은 각 시점의 위임 기준입니다.');
    note.push('각 시점의 관측값만으로 개입 효과를 단정할 수 없습니다.');
    box.append(node('small', 'traceScope', note.join(' ')));
  }
  // The actor's recorded choice can differ from the engine's recommendation.
  const choices = new Set([
    ...Object.values(WeaveDirector.dispositions),
    ...Object.values(WeaveDirector.labels),
    'Claude 자문',
    '상황 관찰',
    '프로젝트 한도 변경',
    '개입 정책 변경',
    '등록한 업무 변경',
    '전역 방향 변경',
    '중단 지점 확인',
    '위임 해제',
    '목표 변경',
    '완료 기준 변경',
    '작업 방향 저장',
    '목표 초안 적용',
    '초안 제외',
    '판단 보류',
    '실행 승인 취소',
    '보호 세션 열기',
    'AI 브리핑 요청',
    '한 번 시작',
    '위임 시작',
    '세션 연결',
    '진행 확인',
    '자동 개입 종료',
  ]);
  function mount(series, director, graph, valid, select, openRecord) {
    if (!series.rows.length) return;
    const root = $('evidenceTimeline');
    show(root);
    const pattern = P.recurring(series);
    const tip = pattern && tips[pattern.kind];
    $('traceHint').textContent = tip
      ? tip[0] + ' · 최근 ' + pattern.count + '건과 현재에 관측. ' + tip[1]
      : series.rows.length + '건 · 당시와 지금 비교';
    const picker = $('tracePicker');
    const box = $('traceComparison');
    series.rows.forEach((r, i) => {
      const actor = r.actor === 'user' ? '사용자' : '오토파일럿';
      const choice = director.history[i].choice;
      const label = [
        actor,
        choices.has(choice) ? choice : '판단 기록',
        when.format(r.at),
        '#' + (series.rows.length - i),
      ];
      picker.add(new Option(label.join(' · '), String(i)));
    });
    function paint() {
      const result = P.review(series, picker.selectedIndex);
      if (!result) return;
      comparison(box, result);
      const links = node('div', 'traceJumps');
      for (const link of result.links) {
        const target = graph.nodes.find((x) => x.kind === link.kind && x.ref === link.ref);
        if (!target) continue;
        const label =
          link.kind === 'check'
            ? '당시 실행의 현재 상태 · ' + WeaveChecks.labels[link.status]
            : '현재 기준 ' + link.number + ' · ' + WeaveCriteria.labels[link.status];
        links.append(
          button(
            label,
            () => {
              if (links.isConnected && valid()) select(target.id);
            },
            'tiny'
          )
        );
      }
      if (links.childElementCount) box.append(links);
    }
    picker.onchange = () => {
      if (valid()) paint();
    };
    on('traceRecord', () => {
      if (valid() && picker.selectedIndex >= 0) openRecord(picker.selectedIndex);
    });
    paint();
  }
  return { mount, comparison };
})();
