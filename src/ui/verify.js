'use strict';
// The same result appears at the point of decision and in the continuous work page.
const verification = (() => {
  const O = WeaveChecks;
  const latest = () => state?.checks?.[0];
  const close = () => $('dialog').close();
  const toChecks = () => {
    if ($('dialog').open) close();
    boardMode(false);
    switchTab('validation');
  };
  const iconBtn = (title, mark, fn, css = 'tiny') => {
    const b = button(title, fn, css);
    b.prepend(icon(mark));
    return b;
  };
  const statusClass = (x) =>
    x?.status === 'passed' ? 'ok' : x?.status === 'failed' ? 'bad' : 'pending';
  const label = (x) => (x.runId ? '변경안 비교' : '현재 코드');
  const date = (x) =>
    new Date(x).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' });
  function signal() {
    const x = latest();
    return iconBtn(
      (example ? '예시 ' : '') + label(x) + ' · ' + O.summary(x),
      'test',
      toChecks,
      'testSignal ' + statusClass(x)
    );
  }
  function measured(r) {
    return state?.checks?.find((x) => x.id === r?.checkId && x.runId === r?.id);
  }
  function score(m, heading) {
    const block = node('div', 'vScore');
    const top = node('div', 'vHeading');
    top.append(node('span', '', heading), node('b', 'mono', m.passed + ' / ' + m.total));
    block.append(top);
    const bar = node('div', 'vBar');
    for (const [key, className] of [
      ['passed', 'good'],
      ['failed', 'bad'],
      ['skipped', 'skip'],
    ]) {
      if (!m[key]) continue;
      const seg = node('span', className);
      seg.style.width = (m[key] / m.total) * 100 + '%';
      bar.append(seg);
    }
    block.append(
      bar,
      node(
        'small',
        '',
        '실패 ' + m.failed + ' · 제외 ' + m.skipped + ' · 종료 ' + m.code + ' · ' + m.elapsed + 'ms'
      )
    );
    return block;
  }
  function result(x, full = false) {
    const block = node('div', 'vReport');
    const head = node('div', 'vHeading');
    head.append(
      node('strong', 'vState ' + statusClass(x), O.summary(x)),
      node('span', '', label(x) + ' · ' + date(x.time))
    );
    block.append(head);
    const scope = O.scope(state, x);
    if (scope)
      block.append(
        node('small', state.testMatch === 'target' ? 'vMatch ok' : 'vMatch pending', scope)
      );
    if (x.reviewed) block.append(node('small', 'vMatch', '결과 검토함 · 통과 여부는 유지됩니다.'));
    if (x.result) {
      const scores = node('div', 'vScores');
      if (x.before) scores.append(score(x.before, '원본'));
      scores.append(score(x.result, x.before ? '변경안' : '현재 코드'));
      block.append(scores);
    }
    if (x.delta)
      block.append(
        node(
          'p',
          'vDelta',
          '해소 ' +
            x.delta.fixed +
            ' · 회귀 ' +
            x.delta.regressed +
            ' · 누락 ' +
            x.delta.missing +
            ' · 추가 ' +
            x.delta.added
        )
      );
    if (x.status === 'interrupted')
      block.append(
        node(
          'p',
          'amber',
          '이전 실행이 끝나기 전에 앱이 종료됐습니다. 파일을 다시 확인하고 직접 실행하세요.'
        )
      );
    if (x.status === 'stale')
      block.append(
        node('p', 'amber', '검증 당시와 코드 또는 Git 상태가 다릅니다. 다시 실행하세요.')
      );
    if (x.status === 'incomplete')
      block.append(
        node('p', 'amber', '건너뛴 테스트나 실행 항목의 차이가 있습니다. 검증 범위를 확인하세요.')
      );
    if (x.status === 'running')
      block.append(node('p', 'vRunning', state.testPanel?.phase || '실행 준비'));
    const title = node(
      'small',
      'vEntry',
      x.entry + ' · 파일 ' + x.names.length + '개 · ' + x.target.slice(0, 10)
    );
    title.title = x.names.join('\n');
    block.append(title);
    if (full) {
      block.append(
        node(
          'pre',
          'vScope',
          x.names.join('\n') +
            '\n\n' +
            (x.result ? 'Node.js ' + x.result.node + '\n' : '') +
            '원본 ' +
            x.revision +
            (x.runId ? '\n변경안 ' + x.target : '')
        )
      );
    }
    const detail = state.testPanel;
    if (x.id === detail?.id) {
      if (detail.detail) block.append(node('pre', 'vScope vError', detail.detail));
      const names = { pass: '통과', fail: '실패', skip: '제외', todo: '예정', none: '없음' };
      const cases = node('div', 'vCases');
      const ranked = [...detail.rows].sort(
        (a, b) =>
          Number(b.state === 'fail' || b.kind === 'missing') -
          Number(a.state === 'fail' || a.kind === 'missing')
      );
      for (const row of ranked.slice(0, full ? 500 : 4)) {
        const item = node('details', 'vCase');
        const first = node('summary');
        const status = (row.prior ? names[row.prior] + ' → ' : '') + names[row.state];
        first.append(
          node('b', row.state === 'pass' ? 'ok' : row.state === 'fail' ? 'bad' : 'pending', status),
          node('span', '', row.name)
        );
        item.append(first, node('small', '', '등록 위치 ' + row.line + '행 · ' + row.ms + 'ms'));
        if (row.oldReason) item.append(node('pre', 'vError', '이전 · ' + row.oldReason));
        if (row.reason && row.state !== 'none') item.append(node('pre', 'vError', row.reason));
        cases.append(item);
      }
      block.append(cases);
    } else if (full)
      block.append(
        node('small', '', '이전 실행은 집계만 보존합니다. 상세 출력은 저장하지 않습니다.')
      );
    return block;
  }
  function report(x = latest()) {
    if (!x) return;
    if (x.status === 'running') return toChecks();
    const parts = [
      result(x, true),
      node(
        'small',
        '',
        '선택한 파일의 사본 기준입니다. 확인 기록을 남기려면 현재 코드가 통과본과 일치해야 합니다.'
      ),
    ];
    const actions = [button('닫기', close), evidenceUI.entry('checkEvidence', x)];
    if (x.id === latest()?.id && O.attention(state)) {
      parts.push(
        node(
          'small',
          '',
          '검토 표시를 하면 알림과 테스트로 인한 브리핑 보류가 해제됩니다. 예약은 직접 다시 설정하세요. 변경안 적용 조건과 완료 기준은 그대로입니다.'
        )
      );
      actions.push(
        button(
          '검토 표시',
          async () => {
            if (!current()) return;
            if (JSON.stringify(latest()) !== JSON.stringify(x) || !O.attention(state))
              return tell('검증 상태가 달라졌습니다. 최근 결과를 다시 확인하세요.');
            if ((await api.ackValidation({ id: x.id, status: x.status })) && current()) close();
          },
          'ackValidation'
        )
      );
    }
    actions.push(button('완료 기준 대조', criteriaUI.list, 'primary'));
    modal(example ? '예시 검증 결과' : '검증 결과', parts, actions);
    const current = detailGuard.track(parts[0]);
  }
  function history() {
    const body = node('div', 'vHistory');
    for (const row of state.checks) {
      const b = button(
        '',
        () => {
          if (!current()) return;
          const retained = state.checks.find((x) => x.id === row.id);
          if (JSON.stringify(retained) !== JSON.stringify(row)) return history();
          report(retained);
        },
        'vPrevious'
      );
      b.append(
        node('strong', statusClass(row), O.summary(row)),
        node('span', '', date(row.time) + ' · ' + label(row)),
        node('small', '', row.entry)
      );
      body.append(b);
    }
    modal(
      '최근 검증',
      [body, node('small', '', '최근 8회 · 상세 출력과 테스트 이름은 보관하지 않습니다.')],
      [button('닫기', close)]
    );
    const current = detailGuard.track(body);
  }
  async function reference() {
    if (await api.reference()) {
      if ($('dialog').open) close();
      boardMode(true);
    }
  }
  function limits() {
    const budget = O.budget(state);
    const box = node('div', 'vForm');
    const field = node('select');
    field.id = 'autoCap';
    for (const n of O.limits)
      field.add(new Option(n ? '최근 24시간 최대 ' + n + '회' : '자동 호출 중지', String(n)));
    field.value = String(budget.limit);
    const strict = node('input');
    strict.type = 'checkbox';
    strict.id = 'enforcePass';
    strict.checked = budget.strict;
    const row = node('label', 'testAttach');
    row.append(strict, document.createTextNode('변경안 적용 전에 비교 테스트 통과 필수'));
    const used = (k, team) => budget.charges.filter((c) => c.kind === k && c.team === team).length;
    const hint = node('small', '');
    const quota = () => {
      hint.textContent =
        '현재 ' +
        budget.charges.length +
        '회 사용 · 남은 자동 호출 ' +
        Math.max(0, Number(field.value) - budget.charges.length) +
        '회';
    };
    field.onchange = quota;
    quota();
    box.append(
      node('b', '', state.name),
      node(
        'p',
        '',
        '예약 브리핑 ' +
          used('coach') +
          '회 · 후속 조사 ' +
          used('follow') +
          '회 · 편집 후 검토 ' +
          used('review') +
          '회 · 자동 진행 및 복귀 ' +
          used('turn') +
          '회 · 협업 Claude ' +
          used('turn', 'claude') +
          '회 · 협업 Codex ' +
          used('turn', 'codex') +
          '회'
      ),
      field,
      hint,
      node(
        'p',
        '',
        '협업에서는 Claude와 Codex의 각 요청을 한 번씩 셉니다. 실행 직전 차감하며 요청 실패도 포함합니다. Claude 단독 위임과 직접 입력한 요청은 별도로 처리합니다. 실제 요금은 각 계정에서 확인하세요.'
      ),
      row,
      node(
        'small',
        '',
        '비교를 시작한 변경안은 이 설정과 관계없이 통과 후 적용할 수 있습니다. 지원되는 테스트가 없는 저장소에서는 필수 설정 시 적용이 제한됩니다. 저장하면 기존 자동 예약이 해제됩니다.'
      )
    );
    modal(
      '프로젝트 자동화 설정',
      [box],
      [
        button('취소', close),
        button(
          '저장',
          async () => {
            if (await api.limits({ strict: strict.checked, limit: Number(field.value) })) close();
          },
          'primary'
        ),
      ]
    );
  }
  async function setup(run = null) {
    const owner = api;
    const all = await api.listScope();
    if (owner !== api) return;
    const compare = !!run;
    const previous = latest();
    const targets = all.filter((f) =>
      example
        ? f.includes('.spec.')
        : /(?:^|[./_-])(?:test|spec)\.(?:[cm]?js)$/i.test(f) && !/[!\[\]{}]/.test(f)
    );
    if (!targets.length) {
      modal(
        '복사본 검증',
        [
          node(
            'p',
            '',
            'Git에서 추적 중인 .test.cjs, .test.js, .spec.mjs 등의 Node 테스트 파일이 필요합니다.'
          ),
          node(
            'small',
            '',
            'Node.js 24 내장 테스트를 지원합니다. 외부 패키지, 설치 스크립트와 셸은 실행하지 않습니다.'
          ),
        ],
        [button('닫기', close)]
      );
      return;
    }
    const box = node('div', 'vForm');
    const entry = node('select');
    entry.id = 'testEntry';
    entry.setAttribute('aria-label', '테스트 진입 파일');
    for (const name of targets) entry.add(new Option(name, name));
    if (targets.includes(previous?.entry)) entry.value = previous.entry;
    const mandatory = run?.names || [];
    const fromHistory = previous?.names?.filter((n) => all.includes(n));
    const picked = new Set([
      ...(state.pilot ? ['once.cjs'] : example ? all : fromHistory || []),
      ...mandatory,
      entry.value,
    ]);
    const filter = node('input');
    filter.type = 'search';
    filter.placeholder = '함께 복사할 파일 검색';
    const list = node('div', 'vPick');
    const hint = node('small', '');
    const error = node('p', 'vError');
    error.setAttribute('role', 'alert');
    const submit = button(
      example ? '예시 실행' : '실행 범위 확인',
      async () => {
        submit.disabled = true;
        try {
          if (owner !== api || !submit.isConnected || !$('dialog').open) return;
          const result = await api.validate({
            entry: entry.value,
            names: [...picked],
            runId: run?.id || '',
          });
          if (result && owner === api && submit.isConnected && $('dialog').open) toChecks();
        } catch (e) {
          error.textContent = e.message;
        } finally {
          submit.disabled = false;
        }
      },
      'primary'
    );
    let previousEntry = entry.value;
    function render() {
      if (previousEntry !== entry.value && !mandatory.includes(previousEntry))
        picked.delete(previousEntry);
      picked.add(entry.value);
      previousEntry = entry.value;
      list.replaceChildren();
      for (const name of all
        .filter((f) => f.toLowerCase().includes(filter.value.toLowerCase()))
        .sort((a, b) => Number(picked.has(b)) - Number(picked.has(a)))
        .slice(0, 100)) {
        const line = node('label', 'testAttach');
        const check = node('input');
        check.type = 'checkbox';
        check.checked = picked.has(name);
        check.disabled = mandatory.includes(name) || name === entry.value;
        check.onchange = () => {
          if (check.checked) picked.add(name);
          else picked.delete(name);
          render();
        };
        line.append(check, document.createTextNode(name));
        list.append(line);
      }
      hint.textContent = picked.size + ' / 8개 · 합계 96 KiB 이내';
      submit.disabled = picked.size > 8;
    }
    filter.oninput = render;
    entry.onchange = render;
    const suggestion = WeaveAdapt.recommendTest(state, targets);
    const recommend = suggestion
      ? button(
          '학습 제안 · 실패 또는 누락 ' + suggestion.count + '건 · ' + suggestion.entry,
          () => {
            if (WeaveAdapt.recommendTest(state, targets)?.entry !== suggestion.entry)
              throw Error('제안이 바뀌었습니다. 검증 범위를 다시 확인하세요.');
            entry.value = suggestion.entry;
            render();
          },
          'tiny learnTest'
        )
      : null;
    render();
    box.append(
      node(
        'b',
        '',
        compare
          ? '동일한 테스트로 원본과 변경안을 비교합니다.'
          : '지금 선택한 작업 트리의 파일을 검증합니다.'
      ),
      node(
        'small',
        '',
        example
          ? '로컬 예시입니다. 실제 파일과 모델은 사용하지 않습니다.'
          : 'Node.js 24 · 외부 패키지 없는 테스트 · 실행당 20초 · 별도 임시 폴더'
      ),
      entry,
      ...(recommend ? [recommend] : []),
      filter,
      list,
      hint,
      node(
        'small',
        '',
        example
          ? '원본과 수정판의 모의 결과를 확인할 수 있습니다.'
          : '선택한 코드가 실행됩니다. 네트워크와 운영체제는 격리되지 않습니다. 직접 검토한 코드만 실행하세요. 결과 집계와 경로, 해시를 저장합니다.'
      ),
      error
    );
    modal(compare ? '변경안 비교 검증' : '현재 코드 검증', [box], [button('취소', close), submit]);
  }
  function recovery() {
    const r = state.recovery;
    if (!r) return;
    const buttons = [
      button(
        '복구본 삭제',
        async () => {
          if (await api.dropRecovery()) close();
        },
        'tiny'
      ),
    ];
    if (!r.error)
      buttons.push(
        button(
          '원본 복원 확인',
          async () => {
            if (await api.recover()) {
              close();
              await refreshGit();
              tell('적용 전 파일로 복원했습니다.');
            }
          },
          'primary'
        )
      );
    modal(
      '적용 전 원본 복구',
      [
        node(
          'p',
          '',
          r.error
            ? '복구본을 열 수 없습니다. Windows 사용자와 로컬 암호화 상태를 확인하세요.'
            : date(r.time) + ' · 암호화한 적용 전 원본'
        ),
        node('pre', 'vScope', (r.names || []).join('\n')),
        node(
          'small',
          '',
          '적용 후 파일과 Git 기준이 그대로인 경우에만 복원합니다. 복구본을 삭제해도 작업 파일은 그대로 남습니다.'
        ),
      ],
      buttons
    );
  }
  function update(last = null) {
    evidenceUI.sync();
    if (!state) return;
    const key = (s) =>
      JSON.stringify([s?.checks, s?.testPanel?.phase, s?.testMatch, s?.policy, s?.recovery]);
    if (last && key(last) === key(state)) return;
    const box = $('validation'),
      x = latest(),
      running = x?.status === 'running';
    if (running && $('dialog').open && $('testEntry')) toChecks();
    const budget = O.budget(state);
    const top = node('div', 'tools');
    const title = node('strong', '', example ? '테스트 검증 · 예시' : '테스트 검증');
    top.append(icon('test'), title, node('div', 'space'));
    if (state.checks?.length)
      top.append(iconBtn('최근 ' + state.checks.length + '회', 'clock', history));
    if (running) top.append(button('중단', () => api.stopValidation(), 'tiny danger'));
    else if (!api.secondary)
      top.append(iconBtn('현재 코드 검증', 'play', () => setup(), 'tiny runCurrent'));
    box.replaceChildren(top);
    const content = node('div', 'vBody');
    if (!x)
      content.append(
        node(
          'p',
          '',
          api.secondary
            ? '기본 결제 예시에서 테스트 비교를 체험할 수 있습니다.'
            : '선택한 파일을 별도 사본으로 실행합니다. 위임 변경안은 같은 테스트로 전후를 비교할 수 있습니다.'
        )
      );
    if (x) content.append(result(x));
    if (O.attention(state))
      content.append(
        node('p', '', '자동 브리핑 보류 중 · 결과 상세에서 검토 표시하거나 다시 검증하세요.')
      );
    const controls = node('div', 'vTools');
    if (x && !running)
      controls.append(iconBtn('결과 상세', 'list', () => report(x), 'tiny fullResult'));
    if (state.pilot && !running && !latestRun)
      controls.append(iconBtn('무료 참조 실습', 'test', reference, 'tiny pilotReference'));
    if (
      latestRun?.status === 'ready' &&
      !latestRun.applied &&
      !latestRun.stale &&
      !running &&
      latestRun.patchOK
    )
      controls.append(iconBtn('변경안 비교', 'cycle', () => setup(latestRun), 'tiny compareRun'));
    if (x?.runId && latestRun?.id === x.runId)
      controls.append(iconBtn('위임 검토', 'route', () => boardMode(true)));
    if (state.recovery)
      controls.append(iconBtn('복구본 관리', 'back', recovery, 'tiny manageRecovery'));
    controls.append(
      iconBtn(
        '자동 호출 ' +
          budget.left +
          ' / ' +
          budget.limit +
          '회 남음' +
          (budget.strict ? ' · 통과 필수' : ''),
        'settings',
        limits,
        'tiny projectLimit'
      )
    );
    content.append(controls);
    box.append(content);
    $('testScore').textContent = x
      ? x.status === 'running'
        ? '…'
        : x.status === 'passed'
          ? '✓'
          : '!'
      : '';
    $('jumpTests').title = x ? O.summary(x) : '검증과 복구';
    if (last && !$('board').hidden && boardRun) drawBoard();
  }
  return { update, reference, signal, report, measured, setup, toChecks, limits, recovery };
})();
