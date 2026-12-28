'use strict';
const flowLib = window.WeaveFlow;
let boardRun = null,
  boardPage = 'diff',
  chosenRole = 'decide',
  chosenFile = 0,
  priorIndex = -1,
  latestRun = null,
  archiveRequest = 0,
  boardTicket = 0;
const roleIcon = { plan: 'stack', build: 'code', audit: 'review', verify: 'test', decide: 'route' };
const verdictLabels = {
  block: '적용 차단',
  check: '확인 필요',
  clear: '검토 완료',
  unknown: '검토 전',
};
const stateLabels = {
  waiting: '대기',
  running: '진행 중',
  done: '완료',
  failed: '오류',
  cancelled: '중단',
};
const precheckReason = {
  syntax: '변경안 구문 오류',
  rehearsal: '패치 적용·복원 결과 불일치',
  stale: '검증 중 원본 변경',
  patch: '현재 작업 폴더에 적용 불가',
};
const stepStatus = (run, step) =>
  run.precheck && step.state === 'cancelled' && !step.begin ? '미실행' : stateLabels[step.state];
const stoppedReviews = '로컬 검사에서 차단해 독립 검토 2건과 종합 판단은 실행하지 않았습니다.';
const elem = (type, cls, ...children) => {
  const el = node(type, cls);
  el.append(...children);
  return el;
};
const muted = (t) => node('small', 'muted', t);
const flex = () => node('div', 'space');
const glyphBtn = (mark, label, fn, c = '') => {
  const b = button(label, fn, c);
  b.prepend(icon(mark));
  return b;
};
const fmtDuration = (ms) =>
  ms < 1000
    ? Math.max(1, Math.round(ms)) + 'ms'
    : ms < 60000
      ? (ms / 1000).toFixed(1) + 's'
      : Math.floor(ms / 60000) + 'm ' + Math.round((ms % 60000) / 1000) + 's';
const money = (cost) => (Number.isFinite(cost) ? '$' + cost.toFixed(2) : '—');
function selectLatestRun() {
  archiveRequest++;
  boardRun = latestRun;
  priorIndex = -1;
  chosenFile = 0;
  chosenRole = latestRun?.awaiting ? 'plan' : 'decide';
  boardPage = latestRun?.awaiting ? 'plan' : 'diff';
}
// A live issue identifies the current review. Ordinary tab switches keep the
// reader's archive or comparison open. Never focus an approval or apply button.
function openLatestReview() {
  selectLatestRun();
  boardMode(true);
  const section = $('judgment');
  section.tabIndex = -1;
  section.setAttribute('aria-label', '위임 검토 결정 사항');
  section.focus({ preventScroll: true });
  section.scrollIntoView({ block: 'start' });
}
function boardMode(yes) {
  workUI.cancelJump();
  handbook.leave(false);
  if (yes && api.secondary) return tell('위임 실습은 ledger-api에서 진행하세요.');
  if (!state) return;
  if (!yes) {
    if ($('monitor').hidden) monitor.open();
    return;
  }
  if (tab === 'web') api.hide();
  monitor.hide();
  if (latestRun?.status === 'ready' && !example) safe(() => api.recheck(latestRun.id))();
  show($('board'));
  $('openBoard').classList.add('picked');
  drawBoard();
}
async function boardOpenProject() {
  const ticket = ++boardTicket;
  latestRun = boardRun = null;
  priorIndex = -1;
  chosenFile = 0;
  chosenRole = 'decide';
  boardPage = 'diff';
  show($('modes'));
  show($('openBoard'), !api.secondary);
  api.onflow((run) => {
    if (ticket !== boardTicket) return;
    const change =
      run?.id !== latestRun?.id ||
      run?.round !== latestRun?.round ||
      run?.applied !== latestRun?.applied;
    // Rechecking the live revision must not replace the archive under the
    // reader's cursor. New work, apply and undo still select the live result.
    const keepArchive =
      boardRun?.archived && !change && latestRun?.status === 'ready' && run?.status === 'ready';
    latestRun = run;
    if (change) selectLatestRun();
    else if (!keepArchive) boardRun = run;
    workUI.syncRecap();
    if (!$('monitor').hidden) monitor.refresh();
    verification.update();
    if (keepArchive) return renderVerification();
    if (run?.awaiting) {
      chosenRole = 'plan';
      boardPage = 'plan';
    } else if (run?.status === 'running')
      chosenRole = flowLib.order.find((k) => run.nodes[k].state === 'running') || 'decide';
    else if (run?.status === 'ready') {
      chosenRole = 'decide';
      if (run.team && boardPage === 'plan') boardPage = 'diff';
    }
    drawBoard();
  });
  if (example) {
    const prepared = await api.prepare();
    if (ticket !== boardTicket) return;
    latestRun = boardRun = prepared;
  } else {
    try {
      const saved = await api.recall();
      if (ticket !== boardTicket || latestRun) return;
      boardRun = saved;
    } catch (err) {
      tell(err.message);
    }
  }
  if (ticket !== boardTicket) return;
  verification.update();
  if (!$('monitor').hidden) monitor.refresh();
  renderVerification();
  // Loading a saved review must not take the user away from their current page.
  if (!$('board').hidden) drawBoard();
}
function tabDetails(key) {
  chosenRole = key;
  const d = currentRound().nodes[key].data;
  if (key === 'plan') boardPage = 'plan';
  else if (key === 'build') boardPage = 'diff';
  else {
    boardPage = 'reviews';
    if (d?.file)
      chosenFile = Math.max(
        0,
        currentRound().diffs.findIndex((f) => f.name === d.file)
      );
  }
  drawBoard();
  const chosen = $('inspectBody').querySelector('.selected-review');
  if (chosen) $('inspectBody').scrollTop = Math.max(0, chosen.offsetTop - 8);
  if (innerWidth <= 820) $('inspect').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function currentRound() {
  return priorIndex < 0 ? boardRun : boardRun.history[priorIndex];
}
function chart(r) {
  const canvas = $('flowmap');
  canvas.replaceChildren();
  canvas.classList.toggle('teamMap', !!boardRun.team);
  if (boardRun.team) return teamUI.chart(r);
  const points = {
    plan: [12, 50],
    build: [37, 50],
    audit: [63, 25],
    verify: [63, 75],
    decide: [88, 50],
  };
  const ns = 'http://www.w3.org/2000/svg';
  const layer = document.createElementNS(ns, 'svg');
  layer.setAttribute('viewBox', '0 0 1000 240');
  layer.setAttribute('preserveAspectRatio', 'none');
  layer.setAttribute('aria-hidden', 'true');
  for (const [a, b] of [
    ['plan', 'build'],
    ['build', 'audit'],
    ['build', 'verify'],
    ['audit', 'decide'],
    ['verify', 'decide'],
  ]) {
    const [x, y] = points[a],
      [u, v] = points[b];
    // Horizontal ports, cubic fan-out. Lines are underneath the cards.
    const mid = (x + u) * 5;
    const p = document.createElementNS(ns, 'path');
    p.setAttribute(
      'd',
      'M ' +
        x * 10 +
        ' ' +
        y * 2.4 +
        ' H ' +
        (x * 10 + 80) +
        ' C ' +
        (mid + 20) +
        ' ' +
        y * 2.4 +
        ' ' +
        (mid - 20) +
        ' ' +
        v * 2.4 +
        ' ' +
        (u * 10 - 80) +
        ' ' +
        v * 2.4 +
        ' H ' +
        u * 10
    );
    const incoming = r.nodes[b].state;
    p.setAttribute(
      'class',
      incoming === 'running'
        ? 'flowing'
        : incoming === 'waiting'
          ? 'sleep'
          : r.nodes[a]?.data?.verdict === 'block'
            ? 'danger-line'
            : 'done-line'
    );
    layer.append(p);
  }
  canvas.append(layer);
  for (const key of flowLib.order) {
    const n = r.nodes[key],
      [x, y] = points[key],
      flag = n.data?.verdict;
    const b = button(
      '',
      () => tabDetails(key),
      'flow-node ' + key + ' ' + n.state + ' ' + (flag || '') + (chosenRole === key ? ' picked' : '')
    );
    b.dataset.step = key;
    b.title = n.data?.summary || flowLib.roles[key].task;
    b.style.left = x + '%';
    b.style.top = y + '%';
    const unit = elem('div', 'node-name', icon(roleIcon[key]), node('b', '', flowLib.roles[key].name));
    const status = flag ? verdictLabels[flag] : stepStatus(r, n);
    const line = elem(
      'div',
      'node-status',
      node('span', '', status),
      flex(),
      node('time', '', n.end ? fmtDuration(n.end - n.begin) : n.state === 'running' ? '•••' : '')
    );
    b.append(unit, line);
    b.setAttribute('aria-label', flowLib.roles[key].name + ' ' + status);
    canvas.append(b);
  }
  const p = boardRun;
  $('mapLegend').textContent =
    p.status === 'running'
      ? '실시간 실행'
      : p.archived
        ? '저장된 기록'
        : example
          ? '시뮬레이션'
          : 'Claude Code';
  const metrics = [
    ['clock', '소요 시간', fmtDuration((p.end || Date.now()) - p.started)],
    ['pulse', 'CLI 호출', p.calls + '회'],
    ['bolt', example ? '예시 비용' : '보고 비용', money(p.spent) + (p.unpriced ? ' + 미보고' : '')],
    ['file', '대상', p.names.length + '개 파일'],
  ];
  $('mapFoot').replaceChildren(
    ...metrics.map(([i, label, value]) =>
      elem('div', 'metric', icon(i), node('span', '', label), node('b', 'mono', value))
    )
  );
}
function totals(diffs) {
  return diffs
    .flatMap((f) => f.changes)
    .reduce((s, e) => [s[0] + e.replacement.length, s[1] + e.old.length], [0, 0]);
}
function drawInspect(r) {
  const bar = $('inspectNav'),
    body = $('inspectBody');
  bar.replaceChildren();
  body.replaceChildren();
  const pages = { diff: '변경안', reviews: '검토 근거', plan: '설계와 기준', events: '실행 내역' };
  for (const [id, label] of Object.entries(pages)) {
    const b = button(
      label,
      () => {
        boardPage = id;
        drawInspect(r);
      },
      id === boardPage ? 'active' : ''
    );
    b.dataset.page = id;
    bar.append(b);
  }
  bar.append(flex());
  if (boardRun.history.length) {
    const v = node('select');
    v.setAttribute('aria-label', '검토 버전');
    if (boardRun.status === 'ready') {
      const compare = glyphBtn(
        'compare',
        '버전 비교',
        () => deskUI.compare(boardRun, priorIndex),
        'tiny'
      );
      compare.id = 'compareRounds';
      compare.setAttribute('aria-label', '버전 비교');
      compare.title = '두 판의 변경 줄과 검토 의견 비교';
      bar.append(compare);
    }
    v.add(new Option('v' + boardRun.round + ' · 최신', '-1'));
    boardRun.history.forEach((h, i) => v.add(new Option('v' + h.round + ' · 이전', String(i))));
    v.value = String(priorIndex);
    v.onchange = () => {
      priorIndex = Number(v.value);
      chosenFile = 0;
      drawBoard();
    };
    bar.append(v);
  }
  if (boardPage === 'diff') {
    if (!r.diffs.length) {
      body.append(
        node('p', 'muted padded', boardRun.error || '구현 단계가 끝나면 변경할 줄이 여기에 표시됩니다.')
      );
      return;
    }
    const files = elem('div', 'filebar');
    r.diffs.forEach((d, i) => {
      const b = button(
        d.name.split('/').at(-1),
        () => {
          chosenFile = i;
          drawInspect(r);
        },
        chosenFile === i ? 'selected-file' : ''
      );
      b.title = d.name;
      b.prepend(icon('file'));
      files.append(b);
    });
    const [plus, minus] = totals(r.diffs);
    files.append(flex(), node('span', 'mono mint', '+' + plus), node('span', 'mono red', '−' + minus));
    body.append(files);
    const f = r.diffs[chosenFile] || r.diffs[0];
    const code = node('div', 'delta');
    for (const h of f.changes) {
      const head = node('div', 'hunk mono', f.name + '    ·    L' + (h.start + 1));
      code.append(head);
      const line = (l, n, sign, type) => {
        const row = elem(
          'div',
          'code-row ' + type,
          node('span', 'line-no', String(n)),
          node('em', '', sign),
          node('code', '', l || ' ')
        );
        if (type !== 'removed') row.dataset.line = String(n);
        code.append(row);
      };
      h.lead.forEach((l, i) => line(l, h.at + 1 - h.lead.length + i, '', ''));
      h.old.forEach((l, i) => line(l, h.start + 1 + i, '−', 'removed'));
      h.replacement.forEach((l, i) => line(l, h.at + 1 + i, '+', 'added'));
      h.trail.forEach((l, i) => line(l, h.at + 1 + h.replacement.length + i, '', ''));
    }
    body.append(code);
    return;
  }
  if (boardPage === 'reviews') {
    for (const k of ['audit', 'verify', 'decide']) {
      const d = r.nodes[k].data;
      if (!d) continue;
      const panel = elem(
        'section',
        'review-detail ' + (chosenRole === k ? 'selected-review' : ''),
        elem(
          'div',
          'row',
          icon(roleIcon[k]),
          node('b', '', flowLib.roles[k].name),
          pill(d.verdict),
          flex(),
          evidence(d, r)
        ),
        node('h3', '', d.summary),
        node('p', '', d.evidence),
        node('p', 'tip', d.action)
      );
      body.append(panel);
    }
    if (!body.childElementCount)
      body.append(
        node(
          'p',
          'padded',
          r.precheck ? stoppedReviews : '독립 검토가 끝나면 근거를 비교할 수 있습니다.'
        )
      );
    return;
  }
  if (boardPage === 'plan') {
    const d = r.nodes.plan.data;
    const box = node('div', 'padded');
    body.append(box);
    box.append(
      node('h3', '', d?.summary || '설계 중'),
      node('p', '', boardRun.rules || '추가 제약 없음')
    );
    if (boardRun.team && d) teamUI.assignments(box, r);
    for (const [label, k] of [
      ['작업 단계', 'steps'],
      ['완료 기준', 'criteria'],
    ]) {
      if (!d?.[k]) continue;
      box.append(node('b', 'mint', label));
      const ul = node('ol');
      for (const s of d[k]) ul.append(node('li', '', s));
      box.append(ul);
    }
    box.append(node('small', '', boardRun.names.join('  ·  ')));
    if (boardRun.feedback && priorIndex < 0) box.append(node('p', 'tip', boardRun.feedback));
    return;
  }
  const box = node('div', 'padded');
  body.append(box);
  if (r.syntax) {
    box.append(node('h3', '', '로컬 구문 검사'));
    for (const error of r.syntax.errors)
      box.append(evidence(error, r), node('p', 'amber', error.message));
    box.append(
      node('p', '', '검사한 파일 ' + (r.syntax.checked.join(', ') || '없음')),
      node('p', '', '제외한 파일 ' + (r.syntax.skipped.join(', ') || '없음')),
      muted('코드를 실행하지 않는 문법 검사입니다. 타입 검사와 테스트는 따로 필요합니다.')
    );
  }
  const sequence = Object.entries(r.nodes).sort(
    (a, b) => (a[1].begin || Infinity) - (b[1].begin || Infinity)
  );
  for (const [key, n] of sequence) {
    if (boardRun.team && key === 'build' && n.sessions) teamUI.sessions(box, n);
    const row = elem(
      'div',
      'runlog',
      icon(roleIcon[key]),
      node(
        'b',
        '',
        (boardRun.team ? (['plan', 'decide'].includes(key) ? 'Claude · ' : 'Codex · ') : '') +
          flowLib.roles[key].name
      ),
      node('span', '', stepStatus(r, n)),
      flex(),
      node('time', '', n.begin ? time(n.begin) : '—'),
      node('time', '', n.end ? fmtDuration(n.end - n.begin) : '—'),
      node('time', '', money(n.cost))
    );
    box.append(row);
  }
  box.append(
    node('p', '', '선택 파일 기준  ' + r.revision.slice(0, 12) + '  ·  ' + boardRun.names.join('  ·  '))
  );
}
function evidence(d, r) {
  const b = button(
    d.file.split('/').at(-1) + '  L' + d.line,
    () => {
      const idx = r.diffs.findIndex((f) => f.name === d.file);
      if (idx < 0) return tell('선택한 파일의 변경 구간 밖에 있는 근거입니다.');
      chosenFile = idx;
      boardPage = 'diff';
      drawInspect(r);
      const row = $('inspectBody').querySelector('[data-line="' + d.line + '"]');
      if (row) {
        row.classList.add('line-focus');
        row.scrollIntoView({ block: 'nearest' });
      } else tell('해당 줄은 변경 구간에 포함되지 않습니다.');
    },
    'source-link'
  );
  b.title = d.file;
  return b;
}
function pill(code) {
  return node('span', 'verdict ' + code, verdictLabels[code]);
}
function draftText() {
  const r = currentRound();
  return [
    boardRun.goal,
    ...['decide', 'audit', 'verify']
      .map((k) => {
        const d = r.nodes[k].data;
        return d ? flowLib.roles[k].name + ' · ' + d.action + ' (' + d.file + ' L' + d.line + ')' : '';
      })
      .filter(Boolean),
  ]
    .join(' / ')
    .slice(0, 690);
}
function handoffBoard() {
  const a = node('textarea');
  a.maxLength = 710;
  a.rows = 7;
  a.value = draftText();
  const root = boardRun;
  const version = currentRound().round;
  const prefix = '[위임 v' + version + ' · ' + root.revision.slice(0, 8) + '] ';
  const memo = () => (prefix + a.value.trim()).slice(0, 800);
  const buttons = [noteButton(a, '기록 남기기', { prefix })];
  const sendDraft = subscriptions.prepareDraft();
  const draft = button(
    '터미널에 초안 입력',
    async () => {
      if (!a.isConnected || !$('dialog').open || !canDraft()) return;
      if (!boardRun || boardRun.revision !== root.revision || boardRun.stale ||
          boardRun.archived || currentRound()?.round !== version)
        throw Error('위임 검토가 바뀌었습니다. 내용을 다시 확인하세요.');
      if (await sendDraft(memo().replace(/[\r\n]/g, ' '))) {
        $('dialog').close();
        boardMode(false);
        switchTab('term');
      }
    },
    'primary'
  );
  const canDraft = () =>
    isCodex() ? root.unit === 'personal' && teamUI.route().personal : routingUI.privateClaude();
  draft.disabled =
    !canDraft() || !state.active || state.phase !== 'ready' || !!root.archived || root.stale;
  buttons.push(draft);
  modal(
    '핵심 세션에 전달할 내용',
    [
      a,
      muted(
        canDraft()
          ? '기록은 로컬에 평문 저장됩니다. 초안은 입력 대기 중인 핵심 세션에 한 줄로 넣습니다. Enter는 사용자가 누릅니다.'
          : '기록은 로컬에 평문 저장됩니다. 현재 계정으로는 이 작업을 전달할 수 없습니다.'
      ),
    ],
    buttons
  );
  detailGuard.track(a);
}
function judge(r) {
  const box = $('judgment');
  box.replaceChildren();
  const b = boardRun,
    past = priorIndex >= 0,
    isDone = b.status === 'ready' || past;
  const verdict = r.verdict;
  const decision = r.nodes.decide.data;
  const title = elem(
    'div',
    'judge-head',
    icon('target'),
    node('strong', '', '결정 사항'),
    flex(),
    node('span', 'mono', 'v' + r.round)
  );
  box.append(title);
  const content = node('div', 'judge-content');
  box.append(content);
  if (b.awaiting) return teamUI.review(box, content, b);
  if (!isDone) {
    const active = flowLib.order
      .filter((k) => r.nodes[k].state === 'running')
      .map((k) => flowLib.roles[k].name);
    content.append(
      node(
        'h2',
        '',
        b.status === 'running'
          ? (active.join(' · ') || '결과 확인') + ' 진행 중'
          : b.status === 'cancelled'
            ? '위임 중단'
            : '위임 실패'
      ),
      node('p', '', b.error || '선택한 코드로 변경안을 검토하고 있습니다. 작업 트리는 유지됩니다.')
    );
    if (b.team && r.nodes.build.sessions) teamUI.sessions(content, r.nodes.build);
    for (const k of flowLib.order) {
      const n = r.nodes[k];
      if (n.data)
        content.append(node('b', 'mint', flowLib.roles[k].name), node('p', '', n.data.summary));
    }
    const foot = node('div', 'judge-actions');
    box.append(foot);
    if (b.status === 'running')
      foot.append(glyphBtn('stop', '위임 중단', () => api.halt(b.id), 'wide danger'));
    else foot.append(button('다시 설정', () => startForm(b), 'primary wide'));
    return;
  }
  const warn = b.archived
    ? '보관본 · 읽기 전용'
    : past
      ? '이전 검토 · 읽기 전용'
      : b.stale
        ? '원본 변경 · 새 검토 필요'
        : b.applied
          ? '작업 트리에 반영됨'
          : !b.patchOK
            ? '패치 확인 실패'
            : '';
  const held = r.unchanged && verdict === 'block';
  const finding =
    (held && r.blockedFinding) ||
    ['audit', 'verify', 'decide'].map((k) => r.nodes[k].data).find((d) => d?.verdict === verdict);
  const problem = r.syntax?.errors?.[0];
  const critical = problem
    ? {
        summary: '로컬 구문 검사 실패',
        evidence: problem.message,
        file: problem.file,
        line: problem.line,
        action: '구문 오류를 수정한 후 재검토하세요.',
      }
    : verdict === 'clear'
      ? decision
      : finding || (!held && decision);
  content.append(
    elem(
      'div',
      'row',
      pill(verdict),
      muted(warn || (b.reference ? '실습용 고정 응답 · 모델 사용 없음' : '사용자 판단 대기'))
    )
  );
  content.append(
    node(
      'h2',
      '',
      held
        ? r.blockedRound
          ? 'v' + r.blockedRound + ' 변경안과 동일 · 적용 차단 유지'
          : '이전 차단 사유가 남아 있습니다.'
        : critical?.summary || precheckReason[r.precheck] || '결과를 확인하세요.'
    )
  );
  if (held && !problem && r.blockedFinding) content.append(node('p', 'warn', r.blockedFinding.summary));
  if (critical) {
    const refs = elem('div', 'row evidence-row', evidence(critical, r));
    if (example) {
      const experiment = glyphBtn('test', '동시 요청 실험', lab, 'try-lab');
      experiment.id = 'lab';
      refs.append(experiment);
    }
    content.append(node('p', '', critical.evidence), refs);
  }
  const action = elem(
    'div',
    'suggest',
    elem('div', 'row', icon('fork'), node('strong', '', '권고 조치')),
    node(
      'p',
      '',
      critical?.action ||
        (held
          ? '이전 검토 근거에 따라 변경 내용을 수정하고 다시 검토하세요.'
          : r.precheck
            ? '원본과 변경 내용을 확인한 뒤 다시 위임하세요.'
            : '재검토하세요.')
    )
  );
  content.append(action);
  if (b.repairHeld) content.append(node('p', 'warn', '자동 재작업 보류 · ' + b.repairHeld));
  if (b.team && decision) {
    content.append(
      node(
        'strong',
        'review-title',
        'Claude 지휘 · ' +
          ({ accept: '채택 제안', revise: '재작업 요청', hold: '직접 판단 요청' }[decision.next] ||
            '판단 대기')
      )
    );
    if (held && decision.next === 'accept')
      content.append(muted('이번 채택 제안으로 이전 검토의 차단 사유를 해제할 수 없습니다.'));
    else if (decision !== critical) content.append(node('p', '', decision.action));
  }
  content.append(node('strong', 'review-title', '검증 근거'));
  const proof = button('', () => proofSheet(r), 'review-row');
  proof.id = 'openProof';
  const ok = r.rehearsal?.forward && r.rehearsal?.reverse;
  proof.append(
    icon('cycle'),
    node('span', '', '패치 적용 · 복원'),
    flex(),
    node(
      'span',
      'verdict ' + (ok ? 'clear' : 'check'),
      example ? '예시' : ok ? '해시 일치' : r.rehearsal ? '검사 실패' : '기록 없음'
    ),
    icon('chevron')
  );
  content.append(proof);
  const measured = verification.measured(r);
  const gate = WeaveChecks.gate(state, b);
  if (!past && !b.archived && b.patchOK) {
    const testRow = button(
      '',
      () =>
        measured
          ? verification.report(measured)
          : b.applied
            ? verification.toChecks()
            : verification.setup(b),
      'review-row runComparison'
    );
    testRow.append(
      icon('test'),
      node('span', '', b.applied ? '테스트 결과' : '변경안 비교'),
      flex(),
      node(
        'span',
        'verdict ' + (measured?.status === 'passed' ? 'clear' : 'check'),
        measured ? WeaveChecks.summary(measured) : b.applied ? '작업으로 이동' : '검증 실행'
      ),
      icon('chevron')
    );
    content.append(testRow);
    if (measured && !b.applied && measured.status !== 'running') {
      content.append(button('다시 비교', () => verification.setup(b), 'tiny'));
      if (!b.reference && verdict === 'clear' && measured.status !== 'passed' && !freshUnit(b))
        content.append(button('검증 결과로 수정 요청', revisionForm, 'tiny'));
    }
    if (measured?.status === 'running')
      content.append(button('진행 상황과 중단', verification.toChecks, 'tiny'));
  }
  if (r.syntax) {
    const n = r.syntax.checked.length,
      m = r.syntax.skipped.length;
    const result = problem
      ? '오류 ' + r.syntax.errors.length + '건'
      : (n ? n + '개 통과' : '') + (m ? ' · ' + m + '개 제외' : '');
    const details = button(
      '',
      () => {
        boardPage = 'events';
        drawInspect(r);
      },
      'review-row'
    );
    details.append(
      icon('code'),
      node('span', '', '로컬 구문 검사'),
      flex(),
      node('span', 'verdict ' + (problem ? 'block' : m ? 'check' : 'clear'), result),
      icon('chevron')
    );
    content.append(details);
  }
  if (r.precheck) content.append(node('p', 'warn', stoppedReviews));
  else content.append(node('strong', 'review-title', '독립 검토'));
  for (const key of ['audit', 'verify']) {
    const d = r.nodes[key].data;
    if (!d) continue;
    const link = button('', () => tabDetails(key), 'review-row');
    link.append(
      icon(roleIcon[key]),
      node('span', '', flowLib.roles[key].name),
      flex(),
      pill(d.verdict),
      icon('chevron')
    );
    content.append(link);
  }
  const footerBox = node('div', 'judge-actions');
  box.append(footerBox);
  const message =
    warn ||
    (r === b && b.patchOK
      ? gate ||
        (b.reference ? '고정 참조 구현' : example ? '예시 패치' : 'Git 적용 검사 통과') +
          ' · ' +
          WeaveChecks.summary(measured)
      : '테스트 미실행');
  footerBox.append(muted(message));
  if (b.archived || past)
    footerBox.append(
      button(
        '최신 작업으로 돌아가기',
        () => {
          selectLatestRun();
          drawBoard();
        },
        'wide'
      )
    );
  else if (b.stale) footerBox.append(button('현재 코드로 새 작업', () => startForm(b), 'primary wide'));
  else if (b.applied) footerBox.append(button('적용 되돌리기', () => mergeDialog(true), 'wide'));
  else if (verdict === 'clear' && b.patchOK && gate)
    footerBox.append(
      glyphBtn(
        'test',
        measured?.status === 'running' ? '검증 상황 보기' : '비교 검증 실행',
        measured?.status === 'running' ? verification.toChecks : () => verification.setup(b),
        'wide primary enforceRun'
      )
    );
  else if (verdict === 'clear' && b.patchOK)
    footerBox.append(
      glyphBtn(
        'check',
        example ? '예시 변경안 적용' : '변경안 적용',
        () => mergeDialog(false),
        'wide primary'
      )
    );
  else if (freshUnit(b))
    footerBox.append(glyphBtn('cycle', '새 범위로 위임', () => startForm(), 'wide primary'));
  else footerBox.append(glyphBtn('cycle', '수정 후 재검토', revisionForm, 'wide primary'));
  footerBox.append(glyphBtn('terminal', '핵심 세션에 전달', handoffBoard, 'wide'));
}
function mergeDialog(reverse) {
  const r = boardRun;
  const protect = node('input');
  protect.type = 'checkbox';
  protect.id = 'protectApply';
  const recovery = node('label', 'testAttach');
  recovery.append(
    protect,
    document.createTextNode(
      '적용 전 원본을 이 PC에 암호화해 보관 · 재시작 후 복원 가능' +
        (state.recovery ? ' · 이전 복구본 교체' : '')
    )
  );
  recovery.hidden = !!reverse || !state.canProtect;
  const ok = button(
    reverse ? '되돌리기' : '적용',
    async () => {
      ok.disabled = true;
      try {
        if (await api.merge({ id: r.id, reverse, protect: !reverse && protect.checked })) {
          tell(reverse ? '적용을 되돌렸습니다.' : '변경안을 반영했습니다. 테스트 결과를 확인하세요.');
          refreshGit();
        }
      } finally {
        ok.disabled = false;
        $('dialog').close();
      }
    },
    'primary'
  );
  modal(
    reverse ? '변경을 되돌릴까요?' : '검토한 변경안을 반영할까요?',
    [
      node(
        'p',
        '',
        example
          ? '예시 모드에서는 실제 파일을 수정하지 않습니다.'
          : '적용 전에 핵심 세션과 보조 작업을 종료하세요. 원본이 바뀌면 적용을 중단합니다. 변경한 내용은 스테이징하지 않습니다.'
      ),
      node('pre', '', r.diffs.map((f) => f.name).join('\n')),
      node('p', 'amber', WeaveChecks.summary(verification.measured(r))),
      recovery,
    ],
    [button('취소', () => $('dialog').close()), ok]
  );
}
function freshUnit(b) {
  const policy = teamUI.route();
  return (
    b.unit === 'shared' ||
    (!b.team && !policy.solo) ||
    (b.team && (b.unit !== 'personal' || !policy.personal || !policy.ready))
  );
}
function revisionForm() {
  const b = boardRun;
  if (freshUnit(b)) return startForm();
  const a = node('textarea');
  a.rows = 6;
  a.maxLength = 1200;
  a.value = [
    flowLib.question(b.nodes, b.blockedFinding),
    ...(verification.measured(b)
      ? [
          '복사본 검증 결과 · ' +
            WeaveChecks.summary(verification.measured(b)) +
            ' · 검증 범위를 유지하고 원인을 수정하세요.',
        ]
      : []),
    ...(b.syntax?.errors || []).map((e) => e.file + ' L' + e.line + ' ' + e.message),
  ]
    .join('\n')
    .trim()
    .slice(0, 1050);
  const submit = button(
    '수정 후 재검토',
    async () => {
      if (!a.value.trim()) return;
      if (b !== boardRun || freshUnit(b)) return startForm();
      submit.disabled = true;
      try {
        if (
          await api.delegate({
            previous: b.id,
            unit: b.team ? 'personal' : 'private',
            maxBuilders: b.maxBuilders,
            team: !!b.team,
            checkpoint: !!b.team,
            names: b.names,
            goal: b.goal,
            rules: b.rules,
            cap: b.cap,
            feedback: a.value,
          })
        )
          $('dialog').close();
      } catch (e) {
        $('dialog').close();
        throw e;
      } finally {
        submit.disabled = false;
      }
    },
    'primary'
  );
  modal(
    '수정 방향 확인',
    [
      node(
        'p',
        '',
        example
          ? '예시에서는 키를 먼저 선점하는 방식과 동시 요청 테스트를 검토합니다.'
          : '같은 파일 기준으로 새 변경안을 작성하고 독립 검토를 다시 진행합니다. 이전 결과도 비교할 수 있습니다.'
      ),
      a,
      muted(
        b.team
          ? '기존 원본 유지 · Claude 2회와 Codex 최대 ' +
              (b.maxBuilders === 1 ? 3 : 4) +
              '회 · 새 배정안 확인'
          : '기존 원본 유지 · 5회 호출 · 자동 적용 없음'
      ),
    ],
    [submit]
  );
}
async function startForm(seed, preferTeam = false) {
  if (isCodex()) return subscriptions.open();
  const owner = api,
    project = boardTicket;
  if (!seed && state.pilot) seed = state.pilot;
  const names = await owner.listScope();
  if (owner !== api || project !== boardTicket || isCodex()) return;
  const policy = teamUI.route();
  const keep = policy.personal && seed?.unit !== 'shared';
  if (!keep && seed !== state.pilot) seed = null;
  const goal = node('textarea');
  goal.id = 'unitGoal';
  goal.rows = 2;
  goal.placeholder = '무엇을 달성할까요?';
  goal.maxLength = 300;
  goal.value = seed?.goal || (keep ? state.goal : '');
  const rules = node('textarea');
  rules.id = 'unitRules';
  rules.rows = 2;
  rules.maxLength = 800;
  rules.placeholder = '유지할 동작, 금지한 변경, 완료 기준';
  rules.value = seed?.rules || '';
  const input = node('input');
  input.type = 'search';
  input.placeholder = 'Git 추적 파일 검색';
  const original = new Set(example ? names : (seed?.names || []).filter((n) => names.includes(n)));
  // A file selected while working privately is never added to a business
  // disclosure by toggling collaboration. The simulation has a fixed fixture.
  const cleared = new Set(example ? names : []);
  let select = original;
  const list = node('div', 'scope-picker'),
    count = node('small');
  const cap = node('select');
  for (const n of [0.5, 1, 2]) cap.add(new Option('호출당 $' + n, String(n)));
  cap.value = String(seed?.cap || 1);
  const repair = node('input');
  repair.type = 'checkbox';
  repair.checked = true;
  input.setAttribute('aria-label', 'Git 추적 파일 검색');
  cap.setAttribute('aria-label', 'Claude CLI 호출당 예산 옵션');
  cap.title = 'Claude CLI 호출당 예산 옵션 · 실제 청구 한도와 다를 수 있습니다.';
  cap.disabled = example;
  const concurrency = node('select');
  concurrency.id = 'builders';
  concurrency.setAttribute('aria-label', '구현 세션 상한');
  concurrency.add(new Option('구현 최대 2세션', '2'));
  concurrency.add(new Option('구현 1세션', '1'));
  concurrency.value = String(seed?.maxBuilders === 1 ? 1 : 2);
  const summary = node('div', 'costPlan');
  summary.setAttribute('role', 'status');
  const notice = muted('');
  notice.setAttribute('role', 'alert');
  let pending = false;
  const matching = () =>
    api === owner && project === boardTicket && !isCodex() && teamUI.route().stamp === policy.stamp;
  const active = () => matching() && $('dialog').open && mode.el.isConnected;
  function configure() {
    if (pending) return;
    review.clear();
    routingUI.open(() => {
      if (owner !== api || project !== boardTicket) return;
      if (!matching()) return startForm();
      present();
    });
  }
  const mode = teamUI.mode(
    policy.publicOnly || (policy.personal && (preferTeam || !!seed?.team)),
    update,
    policy,
    configure
  );
  const review = teamUI.clearance(
    owner,
    () => select,
    () => active() && mode.shared,
    update,
    policy.publicOnly
  );
  mode.el.previewExpired = review.expired;
  $('dialog').addEventListener('close', review.clear, { once: true });
  let lastTeam = false,
    repairChoice = repair.checked;
  const submit = button(
    example ? '시뮬레이션 시작' : '위임 내용 확인',
    async () => {
      if (
        !active() ||
        pending ||
        submit.disabled ||
        (mode.team ? !policy.ready : !policy.solo) ||
        (mode.shared && !review.approved())
      )
        return;
      pending = true;
      submit.disabled = true;
      const args = {
        goal: policy.publicOnly ? review.request().brief : goal.value.trim(),
        maxBuilders: Number(concurrency.value),
        rules: policy.publicOnly ? '' : rules.value.trim(),
        names: [...select],
        team: mode.team,
        unit: mode.unit,
        checkpoint: mode.checkpoint,
        repair: !mode.shared && repair.checked,
        cap: Number(cap.value),
        ...(mode.shared ? review.request() : {}),
      };
      for (const control of $('body').querySelectorAll('input,textarea,select,button'))
        if (!control.disabled) {
          control.dataset.unitLocked = 'true';
          control.disabled = true;
        }
      let issue = '';
      try {
        if ((await owner.delegate(args)) && mode.el.isConnected && $('dialog').open)
          $('dialog').close();
      } catch (err) {
        issue = err.message;
      } finally {
        pending = false;
        review.reset();
        if (mode.el.isConnected && $('dialog').open) {
          for (const control of $('body').querySelectorAll('[data-unit-locked]')) {
            delete control.dataset.unitLocked;
            control.disabled = false;
          }
          update();
          if (issue) {
            notice.textContent = issue;
            notice.className = 'amber setupWarning';
            notice.scrollIntoView({ block: 'nearest' });
          }
        }
      }
    },
    'primary'
  );
  submit.id = 'unitSubmit';
  const progress = node('small');
  progress.id = 'unitProgress';
  progress.setAttribute('role', 'status');
  function update() {
    const team = mode.team;
    if (lastTeam !== team) {
      lastTeam = team;
      review.clear();
      if (policy.work) {
        if (team) repairChoice = repair.checked;
        repair.checked = team ? false : repairChoice;
        repair.disabled = team;
        select = team ? cleared : original;
        input.value = '';
        render();
      }
    }
    review.update(mode.shared && policy.ready, pending);
    show(progress, mode.shared && policy.ready);
    if (!progress.hidden) putText(progress, !matching() ? '계정 변경 · 새 위임 필요' : review.next());
    show(concurrency, team);
    const missing = !example && (!info.batch || (team && !info.codex));
    const room = example ? Infinity : WeaveChecks.budget(state).left;
    const plan = flowLib.estimate({
      team,
      repair: repair.checked,
      fileCount: select.size,
      maxBuilders: Number(concurrency.value),
      left: room,
    });
    mode.report(plan);
    count.textContent = select.size + ' / 8개 선택';
    notice.textContent = '';
    submit.disabled =
      pending ||
      !plan?.canStart ||
      (!policy.publicOnly && !goal.value.trim()) ||
      missing ||
      !matching() ||
      (team ? !policy.ready : !policy.solo) ||
      (mode.shared && !review.approved());
    if (!matching()) {
      review.clear();
      notice.textContent = '계정 또는 업무 범위가 바뀌었습니다. 설정을 확인하고 새 작업을 시작하세요.';
      notice.className = 'amber setupWarning';
    }
    summary.replaceChildren();
    if (!plan) {
      summary.append(muted('변경할 파일을 선택하면 필요한 호출 수를 계산합니다.'));
      return;
    }
    const heading = elem(
      'div',
      'planTotal',
      node('strong', '', team ? '구현 ' + plan.builders + '세션 기준' : 'Claude Code 단독'),
      flex(),
      node('b', '', '최대 ' + plan.total + '회')
    );
    const segment = (name, num) =>
      elem('div', 'callComponent', node('span', '', name), node('b', '', num + '회'));
    const parts = elem('div', 'callParts', segment('첫 검토까지', plan.initial));
    if (plan.extra) parts.append(node('span', '', '+'), segment('수정 및 재검토', plan.extra));
    const cost = example
      ? '예시 · 실제 호출 없음'
      : (team ? '프로젝트 잔여 ' + room + '회 · ' : '') +
        'Claude CLI 예산 합계 $' +
        Number(cap.value) * plan.claude;
    const byProvider = 'Claude ' + plan.claude + '회' + (team ? ' · Codex ' + plan.codex + '회' : '');
    parts.append(flex(), node('span', '', byProvider));
    const line = muted(cost);
    summary.append(heading, parts, line);
    if (!matching()) return;
    if (missing)
      notice.textContent = team
        ? 'Claude Code 제한 모드와 Codex CLI가 필요합니다.'
        : 'Claude Code 제한 모드가 필요합니다.';
    else if (mode.shared && policy.ready && !policy.publicOnly && !goal.value.trim())
      notice.textContent = '공개 지시와 별도로 Claude 작업 목표를 입력하세요.';
    else if (!plan.canStart)
      notice.textContent = '첫 검토에 프로젝트 자동 호출 잔여량이 최소 5회 필요합니다.';
    else if (!plan.canFinish)
      notice.textContent =
        room >= 9 && plan.builders === 2
          ? '재검토까지 ' +
            (plan.total - room) +
            '회 부족합니다. 구현 1세션으로 묶으면 총 9회 이내입니다.'
          : '현재 프로젝트 한도에서는 자동 수정이 보류될 수 있습니다.';
    else if (team && !example && select.size > 1 && Number(concurrency.value) > plan.builders)
      notice.textContent = '프로젝트 잔여량에 맞춰 구현 1세션으로 제한합니다.';
    notice.className = 'amber setupWarning';
    for (const c of list.querySelectorAll('input'))
      c.disabled = example || (!c.checked && select.size >= 8);
  }
  function render() {
    const visible = names.filter((s) => s.toLowerCase().includes(input.value.toLowerCase()));
    visible.sort((a, b) => Number(select.has(b)) - Number(select.has(a)));
    list.replaceChildren();
    for (const name of visible.slice(0, 100)) {
      const c = node('input');
      c.type = 'checkbox';
      c.checked = select.has(name);
      c.disabled = example || (!c.checked && select.size >= 8);
      c.onchange = () => {
        if (c.checked && select.size >= 8) {
          c.checked = false;
          return;
        }
        if (c.checked) select.add(name);
        else select.delete(name);
        review.reset();
        update();
      };
      list.append(elem('label', 'row', c, node('span', 'mono', name)));
    }
    if (!visible.length) list.append(muted('선택할 수 있는 추적 파일이 없습니다.'));
    if (visible.length > 100) list.append(muted('100개까지 표시합니다. 검색으로 범위를 좁히세요.'));
  }
  goal.oninput =
    rules.oninput =
    repair.onchange =
    cap.onchange =
    concurrency.onchange =
      () => {
        review.reset();
        update();
      };
  input.oninput = render;
  if (example && policy.personal) {
    goal.readOnly = rules.readOnly = true;
    goal.value = '결제 재시도 시 중복 승인 방지';
    rules.value = '외부 API 유지 · 동일 키 24시간 보관 · 동시 요청에서도 승인 1회';
  }
  render();
  const hint = example
    ? '결제 재시도 사례입니다. 자동 수정 허용 여부에 따라 결과를 비교해 보세요.'
    : '선택한 파일 전체를 Claude Code에 전달합니다. 기존 변경안과 되돌리기 연결이 교체됩니다.';
  const task = elem(
    'div',
    'setupFields',
    elem('label', 'setupLabel', node('b', '', policy.work ? 'Claude 작업 목표' : '작업 목표'), goal),
    elem(
      'label',
      'setupLabel',
      node('b', '', policy.work ? 'Claude 제약과 완료 기준' : '제약과 완료 기준'),
      rules
    )
  );
  const files = elem(
    'div',
    'setupFiles',
    elem('div', 'row', node('b', '', '대상 파일'), flex(), count),
    input,
    list
  );
  const controls = elem(
    'div',
    'runlimit',
    elem('label', 'row', repair, '차단 시 자동 수정 1회'),
    flex(),
    concurrency,
    cap
  );
  function present() {
    modal(
      '새 작업 위임',
      [
        mode.el,
        mode.hint(hint),
        policy.publicOnly ? files : elem('div', 'setupGrid', task, files),
        review.el,
        controls,
        summary,
        notice,
        muted(
          example
            ? '선택한 파일과 응답은 오프라인 예시입니다. 원본은 바뀌지 않습니다.'
            : '파일별 64 KiB · 합계 96 KiB 이내. CLI 예산과 실제 청구액은 다를 수 있습니다. 협업 한도는 실행 직전에 다시 확인합니다. 적용은 별도 승인이 필요합니다.'
        ),
      ],
      [progress, submit]
    );
    update();
  }
  present();
}
function renderVerification() {
  const b = $('openBoard'),
    r = latestRun || boardRun;
  const stage = $('decisionLabel');
  stage.textContent = '';
  if (!r || api.secondary) {
    b.title = '위임 검토';
    return;
  }
  const text =
    r.status === 'running'
      ? r.awaiting
        ? '배정 확인'
        : '진행 중'
      : r.status === 'ready'
        ? r.stale
          ? '기준 변경'
          : r.applied
            ? '적용됨'
            : r.verdict === 'clear' && r.patchOK && WeaveChecks.gate(state, r)
              ? '검증 필요'
              : r.verdict === 'block' || !r.patchOK
                ? '적용 차단'
                : '판단 대기'
        : '중단됨';
  stage.textContent = r.archived ? '보관' : text;
  stage.className = text === '적용 차단' ? 'negative' : 'mint';
  b.title = r.goal + ' · ' + stage.textContent;
}
function proofSheet(r) {
  const trial = r.rehearsal;
  const box = node('div', 'proof');
  const line = (title, out, cls = '') => {
    box.append(elem('div', 'row', node('span', '', title), flex(), node('strong', cls, out)));
  };
  if (example) box.append(node('p', 'amber', '오프라인 예시입니다. 파일 검사는 실행하지 않습니다.'));
  line('검토 기준', r.revision?.slice(0, 12) || '예시', 'mono');
  line('변경 파일', String(r.diffs.length) + '개');
  if (trial) {
    line('선택한 원문', trial.files + '개');
    line('변경안 해시 대조', trial.forward ? '일치' : '검사 실패', trial.forward ? 'mint' : 'negative');
    line(
      '복원 후 원본 해시 대조',
      !trial.forward ? '미실행' : trial.reverse ? '일치' : '검사 실패',
      trial.reverse ? 'mint' : 'negative'
    );
    box.append(
      node(
        'p',
        'muted',
        '검토 당시 선택한 파일의 사본에서 Git 패치를 적용하고 되돌렸습니다. 각 단계에서 선택한 모든 파일의 SHA-256을 대조합니다.'
      )
    );
  } else line('복사본 적용과 복원', '실행 기록 없음');
  if (r.syntax)
    line(
      '구문 검사',
      r.syntax.checked.length +
        '개 검사 · 오류 ' +
        r.syntax.errors.length +
        '건 · 제외 ' +
        r.syntax.skipped.length +
        '개'
    );
  const record = verification.measured(r);
  line(
    '애플리케이션 테스트',
    record ? WeaveChecks.summary(record) : '미실행',
    record?.status === 'passed' ? 'mint' : 'amber'
  );
  box.append(
    node(
      'p',
      '',
      '동작 검증에는 프로젝트의 테스트 실행 결과가 필요합니다. 에이전트의 검토 의견과 터미널의 통과 표시는 별도로 확인하세요.'
    )
  );
  modal('변경안 검증 근거', [box], [button('확인', () => $('dialog').close(), 'primary')]);
}

function drawBoard() {
  renderVerification();
  const b = boardRun;
  if (!$('handbook').hidden) handbook.sync();
  $('alertDot').className = b?.status === 'running' ? 'live' : b?.verdict === 'block' ? 'warn' : '';
  if ($('board').hidden) return;
  $('saveRun').disabled = !b || b.status !== 'ready' || b.archived;
  $('newRun').disabled = $('archive').disabled = b?.status === 'running';
  $('board').classList.toggle('empty-run', !b);
  $('archive').lastChild.textContent = b?.archived ? '돌아가기' : '보관본';
  if (!b) {
    $('taskHeading').replaceChildren(
      node('h1', '', '새 작업을 위임하세요'),
      muted('목표를 쓰고 Claude Code가 검토할 파일을 선택하세요.')
    );
    $('flowmap').classList.remove('teamMap');
    $('flowmap').replaceChildren();
    $('mapFoot').replaceChildren();
    $('mapLegend').textContent = '실행 대기';
    show($('redo'), false);

    for (const key of flowLib.order)
      $('flowmap').append(
        elem('div', 'empty-stage ' + key, icon(roleIcon[key]), node('b', '', flowLib.roles[key].name))
      );
    $('inspectNav').replaceChildren(node('strong', '', '위임 범위'));
    $('inspectBody').replaceChildren(
      elem(
        'div',
        'padded',
        node('h2', '', '선택한 코드만 검토 컨텍스트로 사용합니다.'),
        node(
          'p',
          '',
          '설계와 구현을 거쳐 두 역할이 독립적으로 검토합니다. 적용 전에는 파일 상태를 다시 확인합니다. 테스트는 실행 범위를 확인하고 승인하면 별도 사본에서 실행합니다.'
        ),
        button('Claude 지휘 · 멀티 세션 협업', () => startForm(undefined, true), 'primary')
      )
    );
    $('judgment').replaceChildren(
      elem(
        'div',
        'padded',
        node('h2', '', '작업 환경'),
        ...checks(),
        node('p', '', '보관한 검토가 있으면 위의 보관본 버튼으로 확인하세요.'),
        button('핵심 터미널 열기', () => switchTab('term'), 'wide')
      )
    );
    return;
  }
  show($('redo'));
  $('redo').replaceChildren(
    icon(b.status === 'running' ? 'stop' : 'refresh'),
    document.createTextNode(
      b.status === 'running'
        ? '중단'
        : example && !freshUnit(b) && teamUI.route().personal
          ? '다시 실행'
          : '재설정'
    )
  );
  on('redo', () =>
    b.status === 'running'
      ? api.halt(b.id)
      : example && !freshUnit(b) && teamUI.route().personal
        ? api.delegate({
            unit: b.team ? 'personal' : 'private',
            goal: b.goal,
            rules: b.rules,
            names: b.names,
            cap: 1,
            maxBuilders: b.maxBuilders,
            repair: false,
            team: !!b.team,
            checkpoint: !!b.team,
          })
        : startForm(b)
  );
  const kicker = elem(
    'div',
    'task-meta',
    node(
      'span',
      '',
      b.archived
        ? '보관한 작업'
        : b.unit === 'shared'
          ? '공개 범위 협업'
          : b.team
            ? '멀티 세션 협업'
            : b.reference
              ? '참조 실습'
              : 'Claude Code 위임'
    ),
    node('time', '', b.revision.slice(0, 9)),
    node('span', '', b.repair ? '자동 수정 1회 허용' : '직접 판단')
  );
  const heading = node('h1', '', b.goal);
  heading.title = b.goal;
  const limit = node('p', '', b.rules || '추가 제약 없음');
  limit.title = b.rules;
  $('taskHeading').replaceChildren(kicker, heading, limit);
  const r = currentRound();
  chart(r);
  drawInspect(r);
  judge(r);
}
on('openBoard', () => boardMode(true));

on('newRun', () => startForm());
on('archive', async () => {
  if (boardRun?.archived) {
    selectLatestRun();
    drawBoard();
    return;
  }
  const request = ++archiveRequest;
  const ticket = boardTicket;
  const r = await api.recall();
  if (request !== archiveRequest || ticket !== boardTicket || $('board').hidden) return;
  if (!r) return tell('아직 보관한 결과가 없습니다.');
  boardRun = r;
  priorIndex = -1;
  chosenFile = 0;
  boardPage = 'diff';
  drawBoard();
});
on('saveRun', async () => {
  if (await api.saveRun(boardRun.id))
    tell(example ? '예시 기록을 메모리에 보관했습니다.' : '이 PC에 검토 기록을 암호화해 보관했습니다.');
});
window.addEventListener(
  'focus',
  safe(async () => {
    if (latestRun?.status === 'ready' && !example) await api.recheck(latestRun.id);
  })
);
document.addEventListener('keydown', (e) => {
  if (e.altKey && e.code === 'Digit0' && state && !$('dialog').open) {
    e.preventDefault();
    boardMode(true);
  }
});
safe(boot)(example);
async function lab() {
  const limit = node('select');
  limit.setAttribute('aria-label', '동시 요청 수');
  for (const amount of [2, 4, 8, 16])
    limit.add(new Option('동시 요청 ' + amount + '개', String(amount)));
  limit.value = '4';
  const result = node('div', 'raceOutput');
  const trigger = glyphBtn('play', '실험 실행', experiment, 'primary');
  async function experiment() {
    trigger.disabled = true;
    limit.disabled = true;
    try {
      const n = Number(limit.value);
      const pairs = await window.raceLab(n);
      result.replaceChildren();
      for (const [i, stats] of pairs.entries()) {
        const col = node('section', 'trial ' + (i ? 'after' : 'before'));
        col.append(
          node('b', '', i ? '키를 먼저 선점' : '조회 후 승인'),
          elem(
            'div',
            'trial-count',
            node('strong', 'mono', String(stats.calls)),
            node('small', '', '승인 함수 호출')
          ),
          node('p', '', stats.unique + '개의 서로 다른 결과')
        );
        for (let row = 0; row < n; row++) {
          const events = stats.trace.filter((x) => x.i === row);
          const track = elem(
            'div',
            'trial-row',
            node('time', '', 'R' + (row + 1)),
            node('span', 'read', '조회')
          );
          if (events.some((x) => x.key === 'shared')) track.append(node('span', 'shared', '결과 공유'));
          else track.append(node('span', 'charge', '승인 호출'));
          track.style.animationDelay = row * 46 + 'ms';
          col.append(track);
        }
        result.append(col);
      }
      result.append(
        node(
          'small',
          'lab-conclusion',
          '같은 키로 ' +
            n +
            '개 요청을 동시에 보냈습니다. 진행 중인 결과를 공유하자 승인 함수 호출이 ' +
            pairs[0].calls +
            '회에서 ' +
            pairs[1].calls +
            '회로 줄었습니다.'
        )
      );
    } finally {
      trigger.disabled = false;
      limit.disabled = false;
    }
  }
  modal(
    '동시 승인 재현 실험',
    [
      node(
        'p',
        '',
        '브라우저 안에서 두 가지 요청 처리 방식을 실행합니다. 동일 프로세스의 메모리 예시이며 실제 결제, 분산 저장소 또는 생성된 패치를 실행하지 않습니다.'
      ),
      elem('div', 'row lab-controls', limit, trigger),
      result,
    ],
    [button('검토로 돌아가기', () => $('dialog').close())]
  );
  await experiment();
}
