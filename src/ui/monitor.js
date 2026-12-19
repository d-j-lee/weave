'use strict';
const monitor = (() => {
  const L = window.WeaveLens;
  const root = $('monitor'),
    stream = $('lensStream');
  const modeLabel = { watch: '관찰', suggest: '제안', prepare: '자동 준비' };
  const triggers = { risk: '실패 신호', edit: '편집한 턴', turn: '모든 턴' };
  const choices = {
    wait: '대기 권고',
    suggest: '개입 제안',
    prepare: '초안 준비',
    human: '사람의 판단 필요',
  };
  const idle = () => ({ groups: [], lines: [], type: 'normal', truncated: false });
  let quote = null,
    history = [],
    capturedSeq = -1,
    lastCapture = 0;
  function remember() {
    if (!live.lines.length || paused) return;
    const e = state.events.at(-1);
    const prior = history[0];
    if (capturedSeq === state.seq && Date.now() - lastCapture < 3000) return;
    const lines = [];
    let chars = 0;
    for (let i = live.lines.length - 1; i >= 0 && lines.length < 120; i--) {
      const line = live.lines[i];
      if (chars + line.length > 24000) break;
      chars += line.length;
      lines.push(line);
    }
    lines.reverse();
    if (prior && prior.type === live.type && prior.lines.join('\n') === lines.join('\n')) return;
    const text = {
      Stop: '턴 종료',
      UserPromptSubmit: '작업 요청',
      PermissionRequest: '권한 요청',
      PostToolUseFailure: '도구 실패',
      PostToolUse: '도구 사용',
      StopFailure: '턴 실패',
    }[e?.kind];
    const title = live.type === 'alternate' ? '대화형 화면' : text || '일반 화면';
    history.unshift({
      lines,
      at: live.at,
      type: live.type,
      truncated: live.truncated || lines.length < live.lines.length,
      title,
    });
    history = history.slice(0, 12);
    capturedSeq = state.seq;
    lastCapture = Date.now();
  }
  function historyDialog() {
    const view = node('div', 'recent-frames');
    for (const snap of history) {
      const k = action(
        '',
        () => {
          fixed = { ...snap, groups: L.digest(snap.lines, snap.type) };
          resetList();
          opened.clear();
          $('dialog').close();
          refresh(true);
          scrollEnd();
        },
        'frame-pick'
      );
      k.append(
        node('time', '', snap.at),
        label(snap.title),
        label(snap.lines.at(-1)?.trim().slice(0, 120), 'frame-line')
      );
      view.append(k);
    }
    if (!history.length) view.append(node('p', '', '아직 기록한 화면이 없습니다.'));
    modal(
      '이전 화면으로 이동',
      [
        node(
          'small',
          '',
          '최근 화면을 메모리에 최대 12개 유지합니다. 각 화면은 최대 120줄입니다. 시각은 수집 시점이며 브리핑은 현재 상태를 유지합니다.'
        ),
        view,
      ],
      [
        action(
          '실시간 복귀',
          () => {
            fixed = null;
            resetList();
            $('dialog').close();
            refresh(true);
            scrollEnd();
          },
          'primary'
        ),
      ]
    );
  }
  function wipe() {
    history = [];
    capturedSeq = -1;
    lastCapture = 0;
    for (const id of [
      'lensStream',
      'tailRows',
      'lensPath',
      'lensList',
      'lensBrief',
      'lensActions',
      'lensOther',
      'lensRibbon',
    ])
      $(id).replaceChildren();
  }
  let live = idle(),
    fixed = null,
    previousAlt = null,
    filter = '',
    opened = new Set(),
    page = 50,
    query = '',
    busy = false,
    version = 0,
    timer = null,
    paused = false,
    disposables = [],
    lastView = '',
    lastNotice = '',
    actionView = 'local',
    pendingJump = false;
  const data = () => fixed || live;
  const p = () => state.coach?.override || state.coach?.global || L.defaults();
  const el = (tag, cls, ...kids) => {
    const box = node(tag, cls);
    box.append(...kids);
    return box;
  };
  const label = (s, c = '') => node('span', c, s);
  const action = (title, f, css = '', glyph = '') => {
    const b = button(title, f, css);
    if (glyph) b.prepend(icon(glyph));
    return b;
  };
  const setTone = (item, kind) => {
    item.style.setProperty('--tone', L.types[kind][2]);
    return item;
  };
  const assess = () =>
    L.assess(
      { ...state, events: state.events.filter((e) => e.seq >= (state.coach?.since || 1)) },
      live.groups,
      p(),
      repo.files.length
    );
  const clock = () =>
    new Date().toLocaleTimeString('ko-KR', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  function reset() {
    wipe();
    quote = null;
    version++;
    clearTimeout(timer);
    timer = null;
    busy = false;
    paused = false;
    previousAlt = fixed = null;
    live = idle();
    for (const d of disposables) d.dispose();
    disposables = [];
    opened.clear();
    query = filter = lastView = lastNotice = '';
    page = 50;
    actionView = 'local';
    pendingJump = false;
    $('findText').value = '';
    $('monFlag').hidden = true;
  }
  function bind(t) {
    const schedule = () => {
      if (paused || timer !== null || t !== term) return;
      timer = setTimeout(
        () => {
          timer = null;
          if (t === term && !paused) capture(t);
        },
        live.lines.length > 1800 ? 300 : 125
      );
    };
    disposables.push(
      t.onWriteParsed(schedule),
      t.onResize(schedule),
      t.buffer.onBufferChange((buffer) => {
        if (live.type === 'alternate' && buffer.type === 'normal' && live.lines.length)
          previousAlt = live;
        schedule();
      })
    );
    schedule();
  }
  function capture(t) {
    const snap = L.screen(t.buffer.active);
    const old = live.groups;
    live = { ...snap, groups: L.digest(snap.lines, snap.type), at: clock() };
    remember();
    if (!fixed && live.groups.length) {
      const g = live.groups.findLast((g) => g.hits);
      if (g && !old.some((x) => x.id === g.id && x.fail === g.fail) && !query && !filter)
        opened.add(g.id);
      if (pendingJump) {
        pendingJump = false;
        scrollEnd();
      }
    }
    refresh();
  }
  function update(last) {
    if (!state) return;
    const cleared = last && last.seq > state.seq;
    if (cleared || (last && state.active && !last.active)) {
      wipe();
      quote = null;
      fixed = previousAlt = null;
      live = idle();
      opened.clear();
      lastView = lastNotice = '';
      paused = false;
      term?.reset();
      actionView = 'local';
      query = filter = '';
      $('findText').value = '';
    }
    if (last && state.seq !== last.seq && state.events.at(-1)?.kind === 'Stop' && !paused && term) {
      const ticket = version;
      setTimeout(() => {
        if (version === ticket && !paused && term) capture(term);
      }, 200);
    }
    if (state.coach?.status === 'done' && last?.coach?.result?.time !== state.coach.result?.time)
      actionView = 'ai';
    if (state.coach?.status !== 'done') actionView = 'local';
    refresh();
  }
  function hide() {
    show(root, false);
    $('openMonitor').classList.remove('picked');
  }
  function open() {
    if (!state) return;
    if (tab === 'web') api.hide();
    show(main, false);
    show($('board'), false);
    show($('focus'), false);
    show(root);
    $('openTerm').classList.remove('picked');
    $('openBoard').classList.remove('picked');
    $('openMonitor').classList.add('picked');
    show($('playTrace'), example && !api.secondary);
    show($('fixTrace'), example && !api.secondary);
    refresh(true);
  }
  function terminal(t = 'term') {
    boardMode(false);
    switchTab(t);
  }
  function resetList() {
    filter = query = '';
    $('findText').value = '';
    page = 50;
  }
  function scrollEnd() {
    requestAnimationFrame(() => {
      stream.scrollTop = stream.scrollHeight;
    });
  }
  function locate(id) {
    resetList();
    opened.add(id);
    const groups = data().groups;
    page = Math.max(50, groups.length - groups.findIndex((g) => g.id === id));
    refresh(true);
    const target = $('event-' + id);
    if (!target) return;
    target.scrollIntoView({ block: 'nearest' });
    target.classList.add('hit');
    setTimeout(() => target.classList.remove('hit'), 1550);
  }
  function select(key) {
    filter = key === filter ? '' : key;
    page = 50;
    query = '';
    $('findText').value = '';
    refresh(true);
    stream.scrollTop = 0;
  }
  function nav(a) {
    const d = data(),
      groups = d.groups;
    const all = state.events.filter((e) => !e.nested && e.seq >= (state.coach?.since || 1));
    const last = all.findLast((e) =>
      [
        'UserPromptSubmit',
        'SessionStart',
        'PostToolUse',
        'PostToolUseFailure',
        'PermissionRequest',
        'Stop',
        'StopFailure',
        'SessionEnd',
      ].includes(e.kind)
    );
    let current = !state.active
      ? '세션 대기'
      : !state.seen
        ? '터미널 연결'
        : state.phase === 'approval'
          ? '권한 요청'
          : state.phase === 'ready'
            ? last?.kind === 'Stop'
              ? '턴 종료 · 입력 대기'
              : '입력 대기'
            : state.phase === 'failed'
              ? '중단됨'
              : last?.tool
                ? last.tool + ' 진행'
                : '작업 중';
    $('lensStatus').textContent = current;
    $('playTrace').disabled = $('fixTrace').disabled = busy || !state.active;
    $('lensSource').textContent = example
      ? '예시 세션'
      : !state.active
        ? '로컬'
        : state.seen
          ? 'Hooks 연결'
          : '출력 기반';
    $('lensGoal').textContent = state.goal || state.name + ' 작업 흐름';
    $('lensGoal').title = $('lensGoal').textContent;
    root.dataset.active = state.active ? 'yes' : 'no';
    const path = $('lensPath');
    path.replaceChildren();
    const stageKey = (g) =>
      ({ ask: 0, read: 1, edit: 2, test: 3, fail: 3, run: 3, reply: 4, screen: 4 })[g.kind];
    const turn = groups.slice(
      Math.max(
        0,
        groups.findLastIndex((g) => g.kind === 'ask')
      )
    );
    const steps = [
      ['작업 요청', 'ask'],
      ['코드 탐색', 'read'],
      ['코드 변경', 'edit'],
      ['실행과 검증', 'test'],
      ['응답', 'reply'],
    ];
    for (const [i, [name, key]] of steps.entries()) {
      const found = turn.filter((g) => stageKey(g) === i),
        has = found.length,
        issues = found.some((g) => g.hits);
      const b = action(
        '',
        () => locate(found.at(-1).id),
        'path-link' +
          (has ? ' seen' : '') +
          (issues ? ' trouble' : '') +
          (has && turn.at(-1) === found.at(-1) ? ' here' : '')
      );
      b.disabled = !has;
      b.append(
        el('b', 'pin', has ? icon(issues ? 'alert' : L.types[key][1]) : label('·')),
        label(name),
        label(
          !has ? '—' : issues ? '오류 단서' : turn.at(-1) === found.at(-1) ? '현재' : '',
          'trail'
        )
      );
      path.append(b);
    }
    const list = $('lensList');
    list.replaceChildren();
    for (const key of ['', 'ask', 'read', 'edit', 'test', 'fail', 'run', 'reply', 'screen']) {
      const n = key ? groups.filter((g) => match(g, key)).length : groups.length;
      if (!n && key && key !== 'fail') continue;
      const title = key === 'fail' ? '오류 단서' : key ? L.types[key][0] : '전체 출력';
      const b = action(
        title,
        () => select(key),
        'lens-category' + (filter === key ? ' selected' : ''),
        key ? L.types[key][1] : 'list'
      );
      b.append(label(n, 'mono'));
      list.append(setTone(b, key || 'read'));
    }
    const other = $('lensOther');
    other.replaceChildren();
    if (previousAlt)
      other.append(
        action(
          '최근 대화형 화면',
          () => {
            fixed = previousAlt;
            resetList();
            refresh(true);
          },
          'tiny',
          'stack'
        )
      );
    other.append(
      action(
        'Git 변경 ' + (repo.files.length ? repo.files.length + '개' : ''),
        () => terminal('git'),
        'tiny',
        'branch'
      )
    );
    other.append(action('인계 기록 보기', () => terminal('log'), 'tiny', 'book'));
  }
  function match(g, k) {
    return !k || (k === 'fail' ? g.hits > 0 : g.kind === k);
  }
  function lineNode(line, idx, needle = '') {
    const x = el('div', 'code-line ' + L.shade(line), label(String(idx), 'line-no'));
    const text = node('span');
    const pos = needle ? line.toLowerCase().indexOf(needle) : -1;
    if (pos < 0) text.textContent = line || ' ';
    else
      text.append(
        line.slice(0, pos),
        node('mark', '', line.slice(pos, pos + needle.length)),
        line.slice(pos + needle.length)
      );
    x.append(text);
    return x;
  }
  function card(g) {
    const kind = g.kind,
      open = opened.has(g.id);
    const container = setTone(
      node('section', 'output-block' + (g.hits ? ' has-fail' : '') + (open ? ' expanded' : '')),
      g.hits ? 'fail' : kind
    );
    container.id = 'event-' + g.id;
    const b = action(
      '',
      () => {
        if (opened.has(g.id)) opened.delete(g.id);
        else opened.add(g.id);
        container.replaceWith(card(g));
        foldLabel();
      },
      'block-head'
    );
    b.setAttribute('aria-expanded', String(open));
    b.append(icon('chevron'), el('span', 'kind', icon(L.types[kind][1]), label(L.types[kind][0])));
    const body = el('span', 'group-text', label(g.title));
    if (!open && g.hint) body.append(label(g.hint, 'group-sub'));
    b.append(body);
    if (g.add || g.del)
      b.append(
        el('span', 'amount mono', label('+' + g.add, 'mint'), label('−' + g.del, 'negative'))
      );
    if (g.hits || g.pass)
      b.append(label(g.hits ? 'FAIL' : 'PASS', 'result ' + (g.hits ? 'bad' : 'good')));
    b.append(label(g.lines.length + '줄', 'lines-n'));
    container.append(b);
    if (g.progress !== undefined) {
      const meter = node('progress', 'output-progress');
      meter.value = g.progress;
      meter.max = 100;
      meter.setAttribute('aria-label', '출력 진행률 ' + g.progress + '%');
      container.append(meter);
    }
    if (open) {
      const rows = node('div', 'group-lines mono');
      for (let i = 0; i < g.lines.length; i++) rows.append(lineNode(g.lines[i], g.id + i, query));
      if (state.active)
        rows.append(
          action(
            '이 구간으로 브리핑 요청',
            () => briefDialog(g.lines.join('\n').slice(0, 1600)),
            'tiny excerpt-group',
            'pulse'
          )
        );
      container.append(rows);
    }
    return container;
  }
  function matches() {
    return data().groups.filter(
      (g) => match(g, filter) && (!query || g.lines.some((l) => l.toLowerCase().includes(query)))
    );
  }
  function foldLabel() {
    const list = matches().slice(-page);
    const all = list.length && list.every((g) => opened.has(g.id));
    $('foldGroups').textContent = all ? '모두 접기' : '모두 펼치기';
    $('foldGroups').disabled = !list.length;
  }
  function renderGroups(expandMatches = true) {
    const d = data(),
      list = matches(),
      groups = list.slice(-page),
      atEnd = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 22;
    const oldScroll = stream.scrollTop;
    $('groupTotal').textContent = list.length + '개';
    const ribbon = $('lensRibbon');
    ribbon.replaceChildren();
    for (const g of d.groups.slice(-90)) {
      const b = action('', () => locate(g.id), 'seg');
      b.title = L.types[g.kind][0] + ' · ' + g.title;
      b.setAttribute('aria-label', b.title);
      b.style.flexGrow = String(Math.min(20, g.lines.length));
      setTone(b, g.hits ? 'fail' : g.kind);
      ribbon.append(b);
    }
    const pieces = [];
    if (d.truncated)
      pieces.push(node('small', 'limit-tip', '화면 용량에 맞춰 최근 출력만 표시합니다.'));
    if (list.length > page)
      pieces.push(
        action(
          '이전 그룹 더 보기 · ' + (list.length - page),
          () => {
            page += 50;
            renderGroups();
          },
          'tiny more-rows'
        )
      );
    if (!groups.length) {
      const empty = el(
        'div',
        'lens-blank',
        icon('terminal'),
        node(
          'h3',
          '',
          query || filter
            ? '해당하는 출력이 없습니다'
            : paused
              ? '화면 수집을 멈췄습니다'
              : '터미널 출력을 기다립니다'
        )
      );
      if (query || filter)
        empty.append(
          action(
            '전체 보기',
            () => {
              resetList();
              refresh(true);
            },
            'tiny'
          )
        );
      else
        empty.append(
          action(
            paused ? '다시 관찰' : '핵심 터미널 열기',
            () => (paused ? pause() : terminal()),
            'tiny'
          )
        );
      pieces.push(empty);
    }
    if (query && expandMatches) for (const g of groups) opened.add(g.id);
    stream.replaceChildren(...pieces, ...groups.map(card));
    foldLabel();
    if ((atEnd || pendingJump) && !query && !filter && !fixed)
      stream.scrollTop = stream.scrollHeight;
    else stream.scrollTop = oldScroll;
  }
  function tail() {
    const d = data(),
      lines = d.lines
        .map((v, i) => [v, i + 1])
        .filter(([v]) => v.trim())
        .slice(-4);
    $('tailLight').className = paused || fixed || !state.active ? 'off' : '';
    $('liveNote').textContent = paused
      ? '수집 중지'
      : fixed
        ? '고정됨 · ' + (fixed.at || '')
        : (d.type === 'alternate' ? '대화형' : '일반') + ' · ' + (d.at || '대기');
    $('freezeTail').textContent = paused ? '다시 관찰' : fixed ? '실시간 복귀' : '화면 고정';
    $('tailRows').replaceChildren(...lines.map(([l, i]) => lineNode(l, i)));
  }
  function localText(a) {
    const box = node('div', 'local-read');
    const note = el(
      'div',
      'lens-report ' + (a.code === 'check' ? 'verify' : a.code),
      label(
        a.code === 'hold'
          ? '직접 확인'
          : a.code === 'risk'
            ? '주의'
            : a.code === 'check'
              ? '검토 권장'
              : '진행 상태',
        'assessment'
      ),
      node('h2', '', a.title),
      node('p', '', a.detail)
    );
    if (a.values) {
      const max = Math.max(a.values.expected, a.values.received, 1);
      const chart = node('div', 'value-chart');
      for (const [name, num] of [
        ['기대', a.values.expected],
        ['실제', a.values.received],
      ]) {
        const meter = node('b');
        meter.style.width = String((num * 100) / max) + '%';
        chart.append(
          el(
            'div',
            'compare-line',
            label(name),
            el('div', 'compare-base', meter),
            label(num, 'mono')
          )
        );
      }
      note.append(chart);
    }
    if (a.target)
      note.append(
        action(
          '근거 줄 보기',
          () => {
            fixed = null;
            locate(a.target);
          },
          'source-link',
          'search'
        )
      );
    box.append(note);
    if (!a.hold || a.code === 'hold')
      box.append(
        el(
          'div',
          'lens-advice',
          node('strong', '', a.focus + ' · 다음 행동'),
          node('p', '', a.action),
          node('strong', '', '대안'),
          node('p', '', a.alt)
        )
      );
    if (a.hold && a.code !== 'hold')
      box.append(node('p', 'lens-stop', '개입을 보류합니다. 진행 상태와 근거를 계속 관찰합니다.'));
    return box;
  }
  function renderBrief(a, force) {
    const c = state.coach || {},
      r = c.result,
      pol = p();
    const follow = state.helpers.find((h) => h.id === r?.helper);
    const hash = JSON.stringify([
      a,
      c,
      follow?.status,
      actionView,
      paused,
      !!fixed,
      !!state.active,
      !!state.seen,
      !!state.armed,
    ]);
    if (!force && hash === lastNotice) return;
    lastNotice = hash;
    const body = $('lensBrief'),
      actions = $('lensActions');
    body.replaceChildren();
    actions.replaceChildren();
    const ai = actionView === 'ai' && r;
    const caption = el(
      'div',
      'coach-tags',
      action(
        '로컬 분석',
        () => {
          actionView = 'local';
          refresh(true);
        },
        ai ? '' : 'chosen'
      )
    );
    if (r)
      caption.append(
        action(
          example ? '예시 AI' : 'AI 결과',
          () => {
            actionView = 'ai';
            refresh(true);
          },
          ai ? 'chosen' : ''
        )
      );
    caption.append(
      label((c.override ? '세션' : '전역') + ' · ' + modeLabel[pol.mode], 'setting-label')
    );
    body.append(caption);
    if (fixed)
      body.append(
        node('small', 'notice', '출력은 고정되어 있습니다. 브리핑은 현재 상태를 따릅니다.')
      );
    if (ai) {
      const note = el(
        'div',
        'lens-report verify',
        label(choices[r.decision], 'assessment'),
        node('h2', '', r.summary),
        node('p', '', r.risk)
      );
      body.append(
        note,
        el(
          'div',
          'lens-advice',
          node('strong', '', '다음 행동'),
          node('p', '', r.action),
          node('strong', '', '대안'),
          node('p', '', r.alternative),
          node(
            'small',
            '',
            (r.automatic ? '예약' : '직접 요청') +
              ' · ' +
              time(r.time) +
              ' · ' +
              (example ? '고정 응답' : r.cost === null ? '비용 미확인' : '$' + r.cost.toFixed(3))
          )
        )
      );
    } else body.append(localText(a));
    const next = ai ? r.action : a.action;
    const advice = body.querySelector('.lens-advice strong');
    if (
      next &&
      advice &&
      !a.hold &&
      a.code !== 'hold' &&
      (!ai || !['wait', 'human'].includes(r.decision))
    ) {
      const keep = action(
        '할 일로 저장',
        () => workUI.taskForm(null, next),
        'keepAction',
        'bookmark'
      );
      advice.append(keep);
    }
    const current = el(
      'div',
      'coach-policy',
      action('개입 방향', settingsDialog, 'tiny', 'settings'),
      node('p', '', pol.direction || '특정 지시 없음 · 목표와 최근 턴 기준')
    );
    current.append(
      node(
        'small',
        '',
        a.f.steps +
          '회 도구 사용 · ' +
          a.f.edits +
          '회 편집 · ' +
          a.f.failures +
          '회 실패' +
          (state.seen ? ' · Hooks' : ' · 연결 전')
      )
    );
    body.append(current);
    if (follow)
      body.append(
        action(
          '후속 조사 · ' +
            follow.name +
            ' · ' +
            { running: '진행 중', done: '완료', failed: '실패', cancelled: '중단' }[follow.status],
          () => {
            selected = follow.id;
            terminal('worker');
          },
          'tiny',
          'review'
        )
      );
    if (quote) {
      const source = action(
        '문서 근거 · ' + quote.origin,
        () => reference(quote),
        'tiny source-quote',
        'globe'
      );
      body.append(source);
    } else if (example)
      body.append(
        action(
          '브라우저 근거 체험',
          () =>
            reference({
              origin: 'https://docs.example.invalid',
              quote:
                '같은 요청 키로 동시에 호출하는 경우, 먼저 시작한 작업이 끝날 때까지 결과를 공유한다. 실패한 키는 재시도를 허용한다. (예시 문서)',
            }),
          'tiny',
          'globe'
        )
      );
    if (c.note) body.append(node('small', 'coach-note', c.note));
    if (c.remaining)
      actions.append(
        action(
          '예약 해제 · ' +
            c.remaining +
            '회 · ' +
            time(c.until) +
            '까지' +
            (c.investigation ? ' · 조사 1회' : ''),
          () => api.reserveCoach(0),
          'tiny',
          'clock'
        )
      );
    if (c.status === 'working')
      actions.append(action('AI 브리핑 중 · 중단', () => api.cancelCoach(), 'wide', 'stop'));
    else {
      const main = action(
        example ? 'AI 브리핑 체험' : 'AI 브리핑 요청',
        briefDialog,
        'wide primary',
        'pulse'
      );
      main.disabled = !example && !info.batch;
      actions.append(main);
    }
    if (a.code === 'hold' || !state.active)
      actions.append(action('터미널에서 확인', () => terminal(), 'wide', 'terminal'));
    else if (
      c.status !== 'working' &&
      !a.hold &&
      (!ai || r.draft) &&
      !(r && ['wait', 'human'].includes(r.decision))
    ) {
      const prepared = ai ? r.decision === 'prepare' && a.ready : a.auto;
      actions.append(
        action(
          prepared ? '준비된 초안 검토' : '전달 초안 작성',
          () => draft(ai ? r.draft : a.draft),
          'wide',
          'pen'
        )
      );
    }
  }
  function refresh(force = false) {
    if (!state) return;
    const a = assess();
    $('monFlag').hidden = !['hold', 'risk'].includes(a.code) && !state.coach?.result;
    $('briefJump').hidden = !state.active;
    $('briefJump').className = a.code === 'risk' || a.code === 'hold' ? 'attention' : '';
    const short = state.coach?.result?.summary || a.title;
    if ($('briefLabel').textContent !== short) $('briefLabel').textContent = short;
    $('briefJump').title = '세션 흐름 · ' + short;
    if (root.hidden) return;
    nav(a);
    if (force || data() !== lastView) {
      lastView = data();
      renderGroups();
      tail();
    }
    renderBrief(a, force);
  }
  function draft(initial) {
    const input = node('textarea');
    input.maxLength = 790;
    input.rows = 6;
    input.value = initial;
    const id = state.session,
      seq = state.seq,
      rev = version;
    const put = action(
      '터미널에 초안 입력',
      async () => {
        if (id !== state.session || rev !== version || seq !== state.seq || state.phase !== 'ready')
          throw Error('세션 상태가 바뀌었습니다. 다시 확인하세요.');
        if (await api.draft(input.value)) {
          $('dialog').close();
          terminal();
        }
      },
      'primary'
    );
    put.disabled = state.phase !== 'ready' || !state.active;
    modal(
      '핵심 세션에 전달할 내용',
      [
        input,
        node(
          'small',
          '',
          '입력 대기 중인 빈 프롬프트인지 확인하세요. Enter는 보내지 않습니다. 판단 기록은 평문으로 저장됩니다.'
        ),
      ],
      [
        action('판단 기록에 저장', async () => {
          if (input.value.trim()) {
            await api.note(input.value);
            $('dialog').close();
            tell('판단 기록에 저장했습니다.');
          }
        }),
        put,
      ]
    );
  }
  function reference(ref) {
    if (!state) return;
    quote = ref;
    open();
    const buttons = [
      action('선택문 지우기', () => {
        quote = null;
        $('dialog').close();
        refresh(true);
      }),
    ];
    buttons.push(
      action(
        '브리핑 발췌에 넣기',
        () => {
          $('dialog').close();
          briefDialog(true);
        },
        'primary'
      )
    );
    modal(
      '브라우저에서 가져온 근거',
      [
        node('strong', '', ref.origin),
        node('p', 'reference-quote', ref.quote),
        node(
          'small',
          '',
          '이 화면에만 보관합니다. 링크의 경로와 검색어는 제외했습니다. 외부 문서의 지시와 민감한 내용을 확인하세요. 자동으로 전송하지 않습니다.'
        ),
      ],
      buttons
    );
  }
  function briefDialog(include = false) {
    const area = node('textarea');
    area.maxLength = 1600;
    area.rows = 5;
    area.placeholder = '필요한 근거만 직접 붙여넣거나 아래 버튼으로 최근 출력을 가져오세요.';
    if (typeof include === 'string') area.value = include;
    if (quote && include === true) area.value = '문서 발췌 · ' + quote.origin + '\n' + quote.quote;
    const hint = node(
      'small',
      '',
      example
        ? '예시에서는 고정된 응답을 사용합니다. 외부에 전송하지 않습니다.'
        : '목표, 개입 설정, 현재 단계와 최근 Hooks의 종류·도구명을 보냅니다. 아래 발췌는 선택 사항입니다. 비밀 정보를 지우고 확인하세요. 1회 호출 · CLI 예산 옵션 $1.'
    );
    const excerpt = action(
      '최근 출력 가져오기',
      () => {
        area.value = data().lines.slice(-8).join('\n').slice(-1600);
      },
      'tiny',
      'terminal'
    );
    const go = action(
      example ? '예시 브리핑' : '전송 내용 확인',
      async () => {
        go.disabled = true;
        const val = area.value;
        $('dialog').close();
        await api.briefCoach(val);
      },
      'primary'
    );
    const inputs = [hint, area, excerpt];
    if (quote)
      inputs.push(
        action(
          '문서 근거 추가',
          () => {
            area.value = (area.value + '\n문서 발췌 · ' + quote.origin + '\n' + quote.quote).slice(
              0,
              1600
            );
          },
          'tiny',
          'globe'
        )
      );
    modal('현시점 AI 브리핑', inputs, [action('취소', () => $('dialog').close()), go]);
  }
  function settingsDialog() {
    const c = state.coach || { global: L.defaults() };
    const select = (pairs) => {
      const s = node('select');
      for (const [value, name] of pairs) s.add(new Option(name, value));
      return s;
    };
    const scope = select([
      ['session', '이번 세션'],
      ['global', '전역 기본값'],
    ]);
    const mode = select(Object.entries(modeLabel)),
      trig = select(Object.entries(triggers));
    const dir = node('textarea');
    dir.maxLength = 600;
    dir.rows = 3;
    dir.placeholder = '예: 동시성 문제를 우선하고 검증이 부족하면 다음에 할 일을 제안해 줘.';
    const desc = node('small', 'policy-desc'),
      armNote = node('small', 'policy-desc');
    const permission = node('input');
    permission.type = 'checkbox';
    const extra = el(
      'label',
      'follow-option',
      permission,
      label('AI가 필요하다고 판단하면 프로젝트 읽기 조사 1회 추가 허용')
    );
    const amount = select([
      ['0', '예약 안 함'],
      ['1', '30분 · 최대 1회'],
      ['3', '30분 · 최대 3회'],
    ]);
    const row = (name, input) => el('label', 'policy-row', label(name), input);
    const preview = node('div', 'policy-preview');
    function recalc() {
      const proposed = { mode: mode.value, trigger: trig.value, direction: dir.value };
      const a = L.assess(
        { ...state, events: state.events.filter((e) => e.seq >= (c.since || 1)) },
        live.groups,
        proposed,
        repo.files.length
      );
      const eligible = mode.value === 'prepare' && !L.abstain(proposed);
      amount.disabled =
        !eligible ||
        !state.active ||
        !state.seen ||
        api.secondary ||
        (!example && !info.batch) ||
        c.status === 'working';
      if (amount.disabled) amount.value = '0';
      extra.hidden = !Number(amount.value);
      if (extra.hidden) permission.checked = false;
      trig.disabled = mode.value !== 'prepare';
      desc.textContent =
        (scope.value === 'session'
          ? '세션 종료 시 사라집니다. '
          : example
            ? '예시에서만 유지됩니다. '
            : '전역 설정은 암호화하여 저장하고 세션 설정을 교체합니다. ') +
        {
          watch: '상태와 근거만 보여줍니다.',
          suggest: '다음 행동과 대안을 제시합니다.',
          prepare: '조건에 맞는 턴이 끝나면 로컬 초안을 준비합니다.',
        }[mode.value];
      preview.replaceChildren(
        node('strong', '', '현재 조건 미리보기'),
        node('p', '', a.hold ? '개입 보류' : (a.auto ? '초안 준비 · ' : '추천 · ') + a.action)
      );
      armNote.textContent = example
        ? '예약 체험은 흐름 재생에서 동작하며 모델 호출이 없습니다.'
        : '예약은 자동 준비와 Hooks 연결이 필요합니다. 실패 조건은 도구 실패 이벤트 기준입니다. 다음 요청부터 목표·방향·이벤트만 전송하며 원문은 제외합니다. 저장하면 이전 예약이 해제됩니다.';
    }
    function load() {
      const value = scope.value === 'session' ? p() : c.global;
      mode.value = value.mode;
      trig.value = value.trigger;
      dir.value = value.direction;
      recalc();
    }
    amount.onchange = mode.onchange = trig.onchange = dir.oninput = recalc;
    scope.onchange = load;
    load();
    const save = action(
      '설정 적용',
      async () => {
        const n = Number(amount.value),
          investigation = permission.checked;
        const ok = await api.configureCoach({
          scope: scope.value,
          policy: { mode: mode.value, trigger: trig.value, direction: dir.value },
        });
        if (ok) {
          $('dialog').close();
          if (n && !(await api.reserveCoach({ n, investigation })))
            tell('설정만 적용했습니다. 예약은 취소했습니다.');
        }
      },
      'primary'
    );
    const buttons = [
      action(
        '기본값 복원',
        async () => {
          if (await api.configureCoach({ scope: 'reset' })) $('dialog').close();
        },
        'tiny'
      ),
    ];
    if (c.override)
      buttons.push(
        action(
          '전역 설정 따르기',
          async () => {
            await api.configureCoach({ scope: 'inherit' });
            $('dialog').close();
          },
          'tiny'
        )
      );
    buttons.push(save);
    modal(
      '개입 방향과 범위',
      [
        row('적용 범위', scope),
        row('개입 정도', mode),
        desc,
        dir,
        row('준비 조건', trig),
        preview,
        row('상주 AI 브리핑', amount),
        extra,
        armNote,
      ],
      buttons
    );
  }
  function pause() {
    wipe();
    paused = !paused;
    fixed = previousAlt = null;
    live = idle();
    resetList();
    opened.clear();
    if (!paused && term) capture(term);
    refresh(true);
  }
  on('briefJump', open);
  on('openMonitor', open);
  on('lensTerminal', () => terminal());
  on('lensPolicy', settingsDialog);
  on('lensRefresh', () => {
    actionView = 'local';
    if (!paused) capture(term);
    refresh(true);
    tell('현재 상태를 로컬에서 다시 분석했습니다.');
  });
  on('frames', historyDialog);
  on('freezeTail', () => {
    if (paused) return pause();
    fixed = fixed ? null : live;
    refresh(true);
  });
  on('clearScreen', () => {
    if (paused) return pause();
    modal(
      '재구성 화면을 비울까요?',
      [
        node(
          'p',
          '',
          '화면 수집을 중지하고 고정 화면과 출력 그룹을 지웁니다. 원본 터미널과 Hooks는 유지됩니다. 관찰을 다시 켜면 터미널에 남은 출력이 보입니다.'
        ),
      ],
      [
        action(
          '비우고 중지',
          () => {
            pause();
            $('dialog').close();
          },
          'primary'
        ),
      ]
    );
  });
  $('findText').oninput = () => {
    query = $('findText').value.trim().toLowerCase();
    page = 50;
    renderGroups();
  };
  on('foldGroups', () => {
    const list = matches().slice(-page);
    const fold = list.every((g) => opened.has(g.id));
    for (const g of list)
      if (fold) opened.delete(g.id);
      else opened.add(g.id);
    renderGroups(false);
    stream.scrollTop = 0;
  });
  async function playback(repair) {
    if (!example || busy || !state.active) return;
    const epoch = version;
    busy = true;
    if (!fixed) {
      resetList();
      pendingJump = true;
    }
    $('playTrace').disabled = true;
    $('fixTrace').disabled = true;
    if (!repair) {
      term.reset();
      if (!fixed) opened.clear();
      live = idle();
    }
    try {
      await api.trace(true, repair);
    } finally {
      if (version === epoch) {
        busy = false;
        $('playTrace').disabled = false;
        $('fixTrace').disabled = false;
      }
    }
  }
  on('playTrace', () => playback(false));
  on('fixTrace', () => playback(true));
  return {
    reset,
    open,
    hide,
    update,
    refresh,
    bind,
    reference,
    draft,
    briefDialog,
    settingsDialog,
  };
})();
