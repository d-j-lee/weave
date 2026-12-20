'use strict';
const criteriaUI = (() => {
  const C = WeaveCriteria;
  const badge = (c) => node('span', 'criterionState ' + c.status, C.labels[c.status]);
  const close = () => $('dialog').close();
  const goBack = () => list();
  function header() {
    const a = C.summary(state),
      b = $('goalChecks');
    show(b);
    if (b.dataset.progress !== a.text) {
      b.dataset.progress = a.text;
      b.replaceChildren(
        icon('target'),
        document.createTextNode('완료 기준 ' + (a.total ? a.verified + '/' + a.total : '추가'))
      );
      if (a.blocked || a.stale)
        b.append(node('span', '', a.blocked ? '막힘 ' + a.blocked : '재확인 ' + a.stale));
      b.title = a.total ? a.text : '목표 달성을 판단할 조건을 추가하세요.';
    }
    if ($('dialog').open) {
      const listBox = document.querySelector('.criteriaList');
      if (listBox && listBox.dataset.version !== JSON.stringify([state.goal, state.criteria]))
        list();
      const form = document.querySelector('.criteriaForm');
      if (form) form.checkState?.();
    }
  }
  function brief() {
    const a = C.summary(state);
    const box = node('section', 'criteriaBrief');
    const heading = button('완료 기준', goBack, 'plain criteriaHeading');
    heading.append(node('small', '', a.verified + ' / ' + a.total + ' 확인'), icon('chevron'));
    box.append(heading);
    const rows = state.criteria.slice().sort((l, r) => {
      const order = ['blocked', 'stale', 'pending', 'verified'];
      return order.indexOf(l.status) - order.indexOf(r.status);
    });
    for (const c of rows.slice(0, 3)) {
      const b = button('', () => decide(c), 'plain criterionLink');
      b.append(badge(c), node('span', '', c.title));
      b.title = [c.title, c.note, C.reasons[c.reason]].filter(Boolean).join(' · ');
      box.append(b);
    }
    if (a.total > 3) box.append(button('나머지 ' + (a.total - 3) + '개 보기', goBack, 'tiny'));
    if (a.hold)
      box.append(
        node(
          'small',
          'criterionHold',
          a.complete
            ? '등록 기준 확인 완료 · 예약 브리핑 보류'
            : '예약 브리핑 보류 · ' + (a.blocked ? '막힌 이유 확인' : '변경 뒤 근거 재확인')
        )
      );
    return box;
  }
  function list(focusId) {
    const a = C.summary(state);
    const group = node('div', 'criteriaList');
    group.dataset.version = JSON.stringify([state.goal, state.criteria]);
    const caption = node(
      'div',
      'criterionCaption',
      a.total ? a.text : '확인할 결과를 하나씩 등록하세요.'
    );
    group.append(caption);
    if (state.goal) group.append(node('p', 'criterionGoal', state.goal));
    if (!a.total)
      group.append(
        node(
          'p',
          '',
          '예를 들어 “같은 키로 요청 8건이 동시에 와도 승인은 한 번만 실행된다”처럼 결과를 구체적으로 적어 주세요.'
        )
      );
    let selected;
    for (const c of state.criteria || []) {
      const row = node('div', 'criterionRow');
      const name = button('', () => decide(c), 'plain criterionName');
      name.append(badge(c), node('b', '', c.title));
      if (c.id === focusId) selected = name;
      const edit = button('', () => titleForm(c), 'icon');
      edit.append(icon('pen'));
      edit.title = '기준 수정 또는 삭제';
      edit.setAttribute('aria-label', edit.title + ' · ' + c.title);
      row.append(name, edit);
      if (c.note) row.append(node('p', '', c.note));
      const info = node(
        'small',
        '',
        [
          C.reasons[c.reason],
          new Date(c.at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' }),
          c.source?.name,
          c.proof ? '테스트 ' + c.proof.total + '건 · ' + c.proof.revision.slice(0, 10) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      );
      if (c.source) info.title = c.source.revision;
      row.append(info);
      const link = button('근거 기록', () => decide(c), 'tiny');
      row.append(link);
      group.append(row);
    }
    group.append(
      node(
        'small',
        'criteriaHelp',
        '사람이 확인한 결과만 집계합니다. 기준이나 판단을 바꾸면 기존 AI 브리핑 예약과 결과가 해제됩니다.'
      )
    );
    const actions = [evidenceUI.entry('criteriaEvidence')];
    if (state.criteria?.some((c) => c.source && c.status === 'verified')) {
      const scan = button(
        '파일 다시 대조',
        async () => {
          scan.disabled = true;
          await refreshGit();
          if (scan.isConnected) list();
        },
        'tiny'
      );
      actions.push(scan);
    }
    if (a.total < C.limit) actions.push(button('기준 추가', () => titleForm(), 'primary'));
    else actions.push(button('닫기', close));
    modal('완료 기준', [group], actions);
    detailGuard.track(group);
    selected?.focus();
  }
  function bindSave(cmd, get, buttons, feedback) {
    let busy = false;
    return async () => {
      if (busy) return;
      busy = true;
      for (const b of buttons) b.disabled = true;
      try {
        const changes = get();
        await api.criterion({ ...cmd, ...changes });
        if (feedback.isConnected && $('dialog').open) list();
      } catch (err) {
        feedback.textContent = err.message;
      } finally {
        for (const b of buttons) b.disabled = false;
        busy = false;
      }
    };
  }
  // A late Stop or external edit must neither overwrite the form nor reuse the old decision.
  function watch(group, cmd, restore) {
    const review = button(
      '작업 상태가 바뀌었습니다 · 입력을 유지하고 최신 상태 보기',
      restore,
      'tiny criterionRebase'
    );
    group.checkState = () => {
      review.hidden = cmd.seq === state.seq && cmd.goal === state.goal;
    };
    group.append(review);
    group.checkState();
  }
  function formInput(hint, length, aria) {
    const x = node('textarea');
    x.rows = 3;
    x.maxLength = length;
    x.setAttribute('aria-label', aria);
    x.placeholder = hint;
    return x;
  }
  function titleForm(c) {
    const cmd = { id: c?.id, seq: state.seq, goal: state.goal };
    const title = formInput(
      '예시 · 같은 키의 동시 요청 4건에서 승인 함수 호출은 1회',
      '140',
      '완료 기준 내용'
    );
    title.value = c?.title || '';
    const group = node('div', 'criteriaForm');
    const feedback = node('small', 'criterionError');
    feedback.setAttribute('role', 'alert');
    group.append(title);
    const suggestions = latestRun?.nodes?.plan?.data?.criteria;
    const candidates =
      suggestions ||
      (state.pilot
        ? [
            '동일 키 동시 요청 8개의 호출 1회',
            '실패한 요청의 재시도 허용',
            '다른 키 요청은 독립 실행',
          ]
        : []);
    if (!c && Array.isArray(candidates)) {
      const choices = candidates.filter(
        (t) => t.length <= 140 && !state.criteria?.some((i) => i.title === t)
      );
      if (choices.length) {
        group.append(
          node(
            'small',
            '',
            suggestions
              ? '현재 위임 설계의 제안 · 선택 후 수정 가능'
              : '실습 예시 · 선택 후 수정 가능'
          )
        );
        for (const v of choices.slice(0, 5))
          group.append(
            button(
              v,
              () => {
                title.value = v;
                title.focus();
              },
              'tiny criterionSeed'
            )
          );
      }
    }
    const actions = [button('목록', goBack, 'tiny')];
    if (c) {
      let armed = false;
      const remove = button(
        '삭제',
        () => {
          if (!armed) {
            armed = true;
            remove.textContent = '근거까지 삭제';
            return;
          }
          return erase();
        },
        'tiny criterionRemove'
      );
      const erase = bindSave(cmd, () => ({ op: 'remove' }), actions, feedback);
      actions.push(remove);
    }
    const save = button(
      c ? '수정 후 미확인으로 변경' : '추가',
      bindSave(
        cmd,
        () => {
          if (c && title.value.trim() === c.title) throw Error('수정한 내용이 없습니다.');
          return { op: c ? 'edit' : 'add', title: title.value };
        },
        actions,
        feedback
      ),
      'primary'
    );
    actions.push(save);
    group.append(
      node(
        'small',
        'criteriaHelp',
        (c ? '내용을 수정하면 기존 근거와 파일 연결을 지웁니다. ' : '') +
          '기준과 근거는 프로젝트별 로컬 평문으로 저장합니다. 기밀을 적지 마세요.'
      ),
      feedback
    );
    watch(group, cmd, () => {
      const latest = c && state.criteria.find((x) => x.id === c.id);
      if (c && !latest) return list();
      titleForm(latest);
      document.querySelector('.criteriaForm textarea').value = title.value;
    });
    modal(c ? '완료 기준 수정' : '완료 기준 추가', [group], actions);
    title.focus();
  }
  function decide(c) {
    const latest = state.criteria?.find((x) => x.id === c.id);
    if (!latest) return list();
    c = latest;
    const cmd = { id: c.id, seq: state.seq, goal: state.goal };
    const group = node('div', 'criteriaForm');
    const row = node('div', 'criterionCurrent');
    row.append(badge(c), node('b', '', c.title));
    group.append(row);
    if (c.note)
      group.append(
        node(
          'p',
          'previousEvidence',
          [C.reasons[c.reason], c.note, c.source?.name].filter(Boolean).join(' · ')
        )
      );
    const note = formInput(
      '직접 확인한 범위와 결과, 또는 남은 제약을 적어 주세요.',
      '320',
      '판단 근거'
    );
    const sourceBox = node('div', 'criterionSource');
    const feedback = node('small', 'criterionError');
    feedback.setAttribute('role', 'alert');
    const proof = state.checks?.[0];
    const attach = node('input');
    attach.type = 'checkbox';
    const link = node('label', 'testAttach');
    link.append(
      attach,
      document.createTextNode(
        '최근 테스트 ' + (proof?.result?.passed || 0) + '건과 해당 파일 전체 연결'
      )
    );
    attach.onchange = () => {
      sourceBox.hidden = attach.checked;
    };
    let source = null,
      reading = false;
    const actions = [button('목록', goBack, 'tiny')];
    for (const [op, label] of [
      ['pending', '미확인'],
      ['blocked', '막힘'],
      ['verified', '확인 기록'],
    ]) {
      const b = button(
        label,
        bindSave(
          cmd,
          () => {
            if (op !== 'pending' && !note.value.trim())
              throw Error('확인한 근거나 막힌 이유를 적어 주세요.');
            if (op === 'verified' && reading && !attach.checked)
              throw Error('선택한 파일을 먼저 대조하거나 연결을 해제하세요.');
            if (op === 'verified' && attach.checked)
              return { op, note: note.value, proof: proof.id };
            return { op, note: note.value, source: op === 'verified' ? source : null };
          },
          actions,
          feedback
        ),
        op === 'verified' ? 'primary' : ''
      );
      b.dataset.judgment = op;
      actions.push(b);
    }
    function unlink() {
      source = null;
      reading = false;
      sourceBox.replaceChildren(button('확인 기록에 파일 연결', pick, 'tiny chooseSource'));
    }
    async function pick() {
      reading = true;
      const owner = api;
      const select = node('select');
      select.setAttribute('aria-label', '근거와 연결할 추적 파일');
      const digest = node('small', 'sourceDigest', '파일 목록을 확인하는 중입니다.');
      sourceBox.replaceChildren(select, digest, button('연결 해제', unlink, 'tiny'));
      let ticket = 0;
      async function read() {
        const n = ++ticket;
        source = null;
        reading = true;
        digest.textContent = '파일을 선택하세요.';
        if (!select.value) return;
        digest.textContent = 'Git 기준과 파일을 읽는 중입니다.';
        try {
          const result = await owner.criterionSource(select.value);
          if (!select.isConnected || n !== ticket) return;
          source = result;
          reading = false;
          digest.textContent =
            (example ? '예시 · ' : '') +
            'Git과 파일 기준 ' +
            source.revision.slice(0, 12) +
            ' · 저장 전 재대조';
        } catch {
          if (n === ticket)
            digest.textContent =
              '파일을 읽지 못했습니다. 다른 추적 파일을 선택하거나 연결을 해제하세요.';
        }
      }
      select.onchange = read;
      try {
        const names = await owner.listScope();
        if (!select.isConnected) return;
        if (!names.length) throw Error();
        select.append(new Option('Git 추적 파일 선택', ''));
        for (const name of names) select.append(new Option(name, name));
        if (c.source && names.includes(c.source.name)) select.value = c.source.name;
        await read();
      } catch {
        digest.textContent =
          '지원하는 Git 추적 파일이 없습니다. 연결을 해제하면 근거만 기록할 수 있습니다.';
      }
    }
    unlink();
    group.append(
      note,
      ...(proof?.status === 'passed'
        ? state.testMatch === 'target'
          ? [link]
          : [
              node(
                'small',
                '',
                '최근 통과본과 현재 작업 파일이 일치하는지 확인한 뒤 연결할 수 있습니다.'
              ),
            ]
        : []),
      sourceBox,
      node(
        'small',
        'criteriaHelp',
        '새 판단으로 이전 기록을 교체합니다. 파일 연결은 확인 기록에만 유지됩니다. 편집·명령 실행 뒤에는 재확인이 필요합니다. 근거는 로컬 평문으로 저장됩니다.'
      ),
      feedback
    );
    if (c.status !== 'verified')
      group.append(
        button('검증할 일로 남기기', () => workUI.taskForm(null, c.title), 'tiny criterionSeed')
      );
    watch(group, cmd, () => {
      const value = note.value;
      decide(c);
      const input = document.querySelector('.criteriaForm textarea');
      if (input) input.value = value;
    });
    modal('판단 근거 기록', [group], actions);
    if (c.source) pick();
    note.focus();
  }
  on('goalChecks', goBack);
  return { header, brief, list };
})();
