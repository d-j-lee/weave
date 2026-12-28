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
  let decode = L.reader(),
    summarize = WeaveStory.reader(),
    scrollback,
    nextCapture = 0,
    cost = 24;
  let essential = false;
  let quote = null,
    history = [],
    frameNumber = 0,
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
      PermissionDenied: '동작 거부',
      PostToolUseFailure: '도구 실패',
      PostToolUse: '도구 사용',
      StopFailure: '턴 실패',
    }[e?.kind];
    const title = live.type === 'alternate' ? '대화형 화면' : text || '일반 화면';
    history.unshift({
      lines,
      at: live.at,
      serial: live.serial,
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
    view.id = 'frameHistory';
    for (const snap of history) {
      const k = action(
        '',
        () => {
          fixed = { ...snap, groups: L.digest(snap.lines, snap.type) };
          resetList();
          opened.clear();
          leaveDialog();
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
            leaveDialog();
            refresh(true);
            scrollEnd();
          },
          'primary'
        ),
      ]
    );
  }
  function wipe() {
    discardReading();
    $('turnIndex').disabled = true;
    deskUI.clear();
    scrollback?.clear();
    decode = L.reader();
    summarize = WeaveStory.reader();
    nextCapture = 0;
    cost = 24;
    lastView = '';
    searchOrigin = null;
    queryIndex = new WeakMap();
    filtered = null;
    lastNav = null;
    after = 0;
    history = [];
    expandedRanges.clear();
    turnChoices.clear();
    delete $('lensList').dataset.key;
    capturedSeq = -1;
    lastCapture = 0;
    for (const id of [
      'lensStream',
      'tailRows',
      'storyHead',
      'lensList',
      'lensBrief',
      'lensActions',
      'lensOther',
      'tailLine',
    ])
      $(id).replaceChildren();
  }
  let live = idle(),
    fixed = null,
    previousAlt = null,
    filter = '',
    opened = new Set(),
    page = 50,
    after = 0,
    query = '',
    busy = false,
    version = 0,
    timer = null,
    stopTimer = null,
    paused = false,
    disposables = [],
    lastView = '',
    lastActive = null,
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
    item.dataset.kind = kind;
    item.style.setProperty('--tone', 'var(--tone-' + kind + ', ' + L.types[kind][2] + ')');
    return item;
  };
  const assess = () =>
    L.assess(
      { ...state, events: state.events.filter((e) => e.seq >= (state.coach?.since || 1)) },
      live.groups,
      p(),
      repo.files.length
    );
  const clockFormat = new Intl.DateTimeFormat('ko-KR', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const clock = () => clockFormat.format(Date.now());
  function reset() {
    studio.reset();
    resetList();
    wipe();
    quote = null;
    version++;
    $('moreTail').setAttribute('aria-expanded', 'false');
    show($('tailRows'), false);
    clearTimeout(timer);
    clearTimeout(stopTimer);
    timer = null;
    stopTimer = null;
    busy = false;
    paused = false;
    previousAlt = fixed = null;
    live = idle();
    for (const d of disposables) d.dispose();
    disposables = [];
    scrollback = null;
    opened.clear();
    query = filter = lastView = lastNotice = '';
    page = 50;
    actionView = 'local';
    pendingJump = false;
    $('findText').value = '';
    $('monFlag').hidden = true;
  }
  function bind(t) {
    scrollback = L.scrollback(t);
    const schedule = () => {
      if (paused || timer !== null || t !== term) return;
      // Batch the first burst after an idle period for one frame. During
      // sustained output, charge the work to the sample that just ran.
      timer = setTimeout(
        () => {
          timer = null;
          if (t === term && !paused) capture(t);
        },
        root.hidden ? 300 : Math.max(16, Math.ceil(nextCapture - performance.now()))
      );
    };
    disposables.push(
      scrollback,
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
    const started = performance.now();
    const snap = L.screen(t.buffer.active, undefined, undefined, scrollback);
    applyScreen(snap);
    // Include unchanged frames in the work budget. The terminal itself
    // still receives all bytes as soon as they arrive.
    const end = performance.now();
    cost = 0.65 * cost + 0.35 * Math.min(100, end - started);
    nextCapture = end + Math.max(50, Math.min(350, 5 * cost));
  }
  function applyScreen(snap) {
    if (
      live.at &&
      snap.type === live.type &&
      snap.truncated === live.truncated &&
      snap.offset === live.offset &&
      snap.lines.length === live.lines.length &&
      snap.lines.every((line, i) => live.lines[i] === line)
    ) {
      remember();
      return;
    }

    // A redraw or a buffer rollover can reuse line numbers for unrelated commands.
    if (
      !fixed &&
      (snap.type !== live.type || (live.lines.length && snap.lines[0] !== live.lines[0]))
    ) {
      opened.clear();
      expandedRanges.clear();
    }
    searchOrigin = null;
    live = {
      ...snap,
      groups: decode(snap.lines, snap.type),
      at: clock(),
      serial: ++frameNumber,
    };
    remember();
    if (pendingJump && !fixed && live.groups.length) {
      pendingJump = false;
      scrollEnd();
    }
    refresh();
  }
  function update(last) {
    if (!state) return;
    // A newly attached transport can still report the previous journal ID.
    // Keep its early output when the first hook confirms the session.
    const replaced =
      last &&
      (last.provider !== state.provider ||
        last.seq > state.seq ||
        (state.active && !last.active) ||
        (last.session !== state.session &&
          (state.active ? last.seen : !last.active && last.session)));
    if (replaced) {
      reset();
      openTerm();
    }
    if ((!last || replaced) && state.active && learningUI.profile().applied.view) {
      essential = true;
      $('essential').setAttribute('aria-pressed', 'true');
    }
    if (last && state.seq !== last.seq && state.events.at(-1)?.kind === 'Stop' && !paused && term) {
      clearTimeout(stopTimer);
      stopTimer = setTimeout(() => {
        stopTimer = null;
        if (!paused && term) capture(term);
      }, 200);
    }
    if (state.coach?.status === 'done' && last?.coach?.result?.time !== state.coach.result?.time)
      actionView = 'ai';
    if (state.coach?.status !== 'done') actionView = 'local';
    refresh();
  }
  function hide() {
    show(root, false);
    show(main, false);
    $('openMonitor').classList.remove('picked');
  }
  function open() {
    workUI.cancelJump();
    handbook.leave(false);
    if (!state) return;
    show($('board'), false);
    show(root);
    collapseDock();
    $('openBoard').classList.remove('picked');
    $('openMonitor').classList.add('picked');
    show($('playTrace'), example && !api.secondary);
    show($('fixTrace'), example && !api.secondary);
    refresh();
  }
  function terminal(t = 'term') {
    switchTab(t);
  }
  function resetList() {
    searchOrigin = null;
    essential = false;
    $('essential').setAttribute('aria-pressed', 'false');
    filter = query = '';
    $('findText').value = '';
    after = 0;
    page = 50;
  }
  function scrollEnd() {
    const ticket = version;
    requestAnimationFrame(() => {
      if (ticket === version) stream.scrollTop = stream.scrollHeight;
    });
  }
  function locate(id) {
    resetList();
    const groups = data().groups;
    const index = groups.findIndex((g) => g.id === id);
    if (index < 0) {
      refresh(true);
      tell('해당 출력이 현재 버퍼에 없습니다.');
      return;
    }
    if (lastView !== data()) opened.clear();
    opened.add(id);
    if (groups.length - index > page) {
      // A distant link must not materialize every group from there to the tail.
      // Hold just the current reading while the terminal and live briefing continue.
      fixed = data();
      after = Math.max(0, groups.length - Math.max(page, index + 25));
    }
    refresh(true);
    const target = $('event-' + id);
    if (!target) return;
    target.querySelector('.block-head')?.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
    target.classList.add('hit');
    setTimeout(() => target.classList.remove('hit'), 1550);
  }
  function select(key) {
    searchOrigin = null;
    essential = false;
    $('essential').setAttribute('aria-pressed', 'false');
    filter = key;
    opened.clear();
    page = 50;
    after = 0;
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
    putText($('lensStatus'), state.inputBlocked ? '계정 재확인 · 입력 보류' : current);
    const locked = busy || !state.active;
    if ($('playTrace').disabled !== locked)
      $('playTrace').disabled = $('fixTrace').disabled = locked;
    const sourceLabel = example
      ? '예시 세션'
      : !state.active
        ? '로컬'
        : state.seen
          ? isCodex()
            ? 'Codex 연결'
            : 'Hooks 연결'
          : '출력 기반';
    putText($('lensSource'), sourceLabel);
    const goal = state.goal || state.pilot?.goal || '작업 목표와 제약을 입력하세요';
    if (putText($('lensGoal'), goal)) $('lensGoal').title = goal;
    const active = state.active ? 'yes' : 'no';
    if (root.dataset.active !== active) root.dataset.active = active;
    const list = $('lensList');
    if (lastNav?.source === d && lastNav.filter === filter && lastNav.alt === previousAlt) return;
    const altChanged = !lastNav || lastNav.alt !== previousAlt;
    lastNav = { source: d, filter, alt: previousAlt };
    const counts = new Map();
    for (const g of groups) {
      counts.set(g.kind, (counts.get(g.kind) || 0) + 1);
      if (g.hits && g.kind !== 'fail') counts.set('fail', (counts.get('fail') || 0) + 1);
    }
    const options = [];
    for (const key of ['', 'ask', 'read', 'edit', 'test', 'fail', 'run', 'reply', 'screen']) {
      const n = key ? counts.get(key) || 0 : groups.length;
      if (key && !n && key !== filter && key !== 'fail') continue;
      const title = key === 'fail' ? '오류 단서' : key ? L.types[key][0] : '전체';
      options.push([title + ' ' + n, key]);
    }
    const optionKey = JSON.stringify(options);
    if (list.dataset.key !== optionKey) {
      list.replaceChildren(...options.map(([t, k]) => new Option(t, k)));
      list.dataset.key = optionKey;
    }
    if (list.value !== filter) list.value = filter;
    if (!altChanged) return;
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
  }
  $('lensList').onchange = (e) => select(e.target.value);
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
  // Only render the requested window. A collapsed turn still carries failures and can be reopened.
  const turnChoices = new Map(),
    expandedRanges = new Set();
  const storyCache = new WeakMap();
  function story(d) {
    if (!storyCache.has(d)) storyCache.set(d, summarize(d.groups));
    return storyCache.get(d);
  }
  // The directory owns one local frame only while it is open. A newer draw can
  // reuse the same line numbers for an entirely different command.
  function discardReading() {
    if (!$('turnSheet') && !$('frameHistory')) return;
    if ($('dialog').open) $('dialog').close();
    $('body').replaceChildren();
    $('actions').replaceChildren();
  }
  $('dialog').addEventListener('close', () => {
    if (!$('dialog').open) discardReading();
  });
  const turnName = (t, d) =>
    t.no ? '턴 ' + String(t.no).padStart(2, '0') : d.type === 'alternate' ? '대화형 화면' : '이전 출력';
  function turnSheet() {
    const frame = data();
    if (paused || !frame.groups.length) return;
    const rows = story(frame).turns.map(WeaveStory.outline);
    const sheet = node('div');
    sheet.id = 'turnSheet';
    const tabs = node('div', 'turnFilters');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', '출력 단서별로 보기');
    const items = node('ol', 'turnList');
    items.tabIndex = 0;
    items.setAttribute('aria-label', '턴별 요약');
    const footer = label('', 'turnPage');
    footer.setAttribute('role', 'status');
    const size = 6;
    let list = rows,
      end = rows.length;
    const back = action('이전', () => {
      end -= size;
      render();
    });
    const forward = action('다음', () => {
      end += size;
      render();
    });
    const source = (id, text, kind) =>
      action(
        text,
        () => {
          if (!sheet.isConnected || !$('dialog').open || paused) return;
          if (frame !== data()) fixed = frame;
          discardReading();
          locate(id);
        },
        kind
      );
    function entry({ turn, failure, retry, reply, cue, edit, check }) {
      const row = node('li', 'turnItem');
      const title = source(turn.first, '', 'turnPrompt');
      title.append(label(turnName(turn, frame)), label(turn.subject), icon('right'));
      row.append(title);
      const details = node('div', 'turnDetails');
      if (turn.read) details.append(label('탐색 ' + turn.read));
      if (edit) details.append(source(edit.id, '변경 ' + turn.edit, 'turnEdit'));
      if (check) details.append(source(check.id, '검증 ' + turn.checks, 'turnCheck'));
      if (failure) details.append(source(failure.id, '실패 단서 ' + turn.failed, 'turnFault'));
      if (retry) {
        const delta = source(retry.id, retry.change, 'turnDelta');
        delta.dataset.mark = retry.mark;
        details.append(delta, source(retry.before, '이전 근거', 'turnBefore'));
      }
      if (details.childElementCount) row.append(details);
      const excerpt = (item, labelText, value, style) => {
        const line = source(item.id, '', 'turnExcerpt ' + style);
        line.append(label(labelText), label(value));
        row.append(line);
      };
      if (failure)
        excerpt(
          failure,
          '실패 단서',
          [failure.main, failure.measure].filter(Boolean).join(' · '),
          'turnIssue'
        );
      if (cue && cue !== reply) excerpt(cue, '확인 단서', cue.cue, 'turnCue');
      if (reply)
        excerpt(
          reply,
          reply.cue ? '확인 단서' : '응답',
          reply.cue || reply.main,
          reply.cue ? 'turnCue' : ''
        );
      return row;
    }
    function render() {
      const start = Math.max(0, end - size);
      items.replaceChildren(...list.slice(start, end).map(entry));
      items.scrollTop = items.scrollHeight;
      back.disabled = !start;
      forward.disabled = end === list.length;
      putText(footer, start + 1 + '–' + end + ' / ' + list.length);
    }
    for (const [key, name] of [
      ['', '전체'],
      ['failure', '실패 단서'],
      ['retry', '결과 변화'],
      ['cue', '질문·보류'],
    ]) {
      const view = key ? rows.filter((r) => r[key]) : rows;
      const tab = action(name, () => {
        for (const choice of tabs.children) choice.setAttribute('aria-pressed', String(choice === tab));
        list = view;
        end = list.length;
        render();
      });
      tab.append(label(String(view.length)));
      tab.dataset.filter = key;
      tab.disabled = !view.length;
      tab.setAttribute('aria-pressed', String(!key));
      tabs.append(tab);
    }
    sheet.append(
      label(
        (frame.at || '') +
          (frame.truncated ? ' · 최근 출력 일부' : ' · 수집 화면') +
          ' 기준입니다. 요청과 응답은 출력에서 추정하며 항목을 누르면 원문으로 이동합니다.',
        'turnHint'
      ),
      tabs,
      items
    );
    modal('턴별 작업 흐름', [sheet], [back, footer, forward]);
    render();
  }
  on('turnIndex', turnSheet);
  function reuseCard(rows, g, item) {
    const prior = rows.get(g.lines)?.pop();
    if (
      !prior ||
      prior.expanded !== opened.has(g.id) ||
      prior.needle !== query ||
      (prior.expanded &&
        (prior.g.id !== g.id || prior.files !== repo.files || prior.active !== state.active))
    ) {
      return card(g, item);
    }
    const row = prior.element;
    if (prior.g.id !== g.id) row.id = 'event-' + g.id;
    prior.g = g;
    prior.item = item;
    return row;
  }
  function episodes(d, groups) {
    const model = story(d),
      latest = model.turns.at(-1);
    const timeline = [],
      visible = new Map(groups.map((g) => [g.id, g]));
    const sections = new Map();
    for (const element of stream.children)
      if (element.turnKey !== undefined) sections.set(element.turnKey, element);
    const current = new Set(model.turns.map((t) => t.key));
    for (const k of turnChoices.keys()) if (!current.has(k)) turnChoices.delete(k);
    for (const t of model.turns) {
      const local = t.items.filter((i) => visible.has(i.id));
      if (!local.length) continue;
      const full =
        !!(query || filter || local.some((i) => opened.has(i.id))) ||
        (turnChoices.get(t.key) ?? t === latest);
      const section = sections.get(t.key) || node('section', 'turn');
      section.turnKey = t.key;
      section.classList.toggle('compressed', !full);
      const children = [],
        rowsByText = new Map();
      if (full) {
        for (let row = section.lastElementChild; row; row = row.previousElementSibling) {
          const detail = row.captureRow;
          if (!detail) continue;
          const lines = detail.g.lines;
          if (!rowsByText.has(lines)) rowsByText.set(lines, []);
          rowsByText.get(lines).push(detail);
        }
      }
      const summary = action(
        '',
        () => {
          const active = !full;
          if (!active) for (const i of t.items) opened.delete(i.id);
          turnChoices.set(t.key, active);
          const y = summary.getBoundingClientRect().top;
          renderGroups(false);
          const next = $('turn-' + t.first);
          if (next) {
            stream.scrollTop += next.getBoundingClientRect().top - y;
            next.focus({ preventScroll: true });
          }
        },
        'turnSummary'
      );
      summary.id = 'turn-' + t.first;
      summary.setAttribute('aria-expanded', String(full));
      summary.disabled = !!(query || filter);
      summary.append(icon('chevron'), label(turnName(t, d), 'turnNo'));
      if (!full) {
        const { failure, reply, cue } = WeaveStory.outline(t);
        const subject = el('span', 'turnTeaser', label(t.subject, 'turnSubject'));
        const detail = failure
          ? '실패 단서 · ' + failure.main
          : cue
            ? '확인 단서 · ' + cue.cue
            : reply?.main;
        if (detail && detail !== t.subject)
          subject.append(label(detail, 'turnOutcome' + (failure ? ' problem' : '')));
        summary.append(subject);
      } else if (t === latest) summary.append(label(fixed ? '고정' : '최근', 'now'));
      summary.append(
        label(t.summary || t.items.length + '개 구간', 'turnStats' + (t.failed ? ' warning' : ''))
      );
      if (!full) summary.title = t.subject;
      children.push(summary);
      if (full) {
        const entries = query || filter ? local : WeaveStory.collapse(local, opened);
        for (const entry of entries) {
          if (!entry.bundle) {
            children.push(reuseCard(rowsByText, visible.get(entry.id), entry));
            continue;
          }
          const rows = entry.bundle,
            key = t.first + '-' + rows[0].id,
            expanded = expandedRanges.has(key);
          const wrapper = node('div', 'range');
          const fold = action(
            '',
            () => {
              if (expanded) expandedRanges.delete(key);
              else expandedRanges.add(key);
              const y = fold.getBoundingClientRect().top;
              renderGroups(false);
              const b = $('range-' + key);
              if (b) {
                stream.scrollTop += b.getBoundingClientRect().top - y;
                b.focus({ preventScroll: true });
              }
            },
            'rangeToggle'
          );
          fold.id = 'range-' + key;
          fold.setAttribute('aria-expanded', String(expanded));
          fold.append(
            icon('chevron'),
            label('탐색·실행 ' + rows.length + '건'),
            label(rows[0].main + '  →  ' + rows.at(-1).main, 'rangeEnds')
          );
          wrapper.append(fold);
          if (expanded) for (const row of rows) wrapper.append(card(visible.get(row.id), row));
          children.push(wrapper);
        }
      }
      reconcileChildren(section, children);
      timeline.push(section);
    }
    turnHeader(d, model);
    return timeline;
  }
  function turnHeader(d, model) {
    const head = $('storyHead');
    const latest = model.turns.at(-1);
    const count = model.turns.length - Number(model.turns[0]?.no === 0);
    $('turnIndex').disabled = !model.turns.length || paused;
    putText(
      $('groupTotal'),
      (count ? count + '턴 · ' : '') +
        (essential && !query && !filter ? matches().length + ' / ' : '') +
        d.groups.length +
        '개 구간'
    );
    show(head, !!(query || filter || (latest?.delta && latest.items.some((x) => x.before !== null))));
    head.replaceChildren();
    head.classList.toggle('regression', !!(!query && !filter && latest?.delta === '통과 → 실패 표시'));
    if (query || filter)
      head.append(
        label('검색·분류 결과 ' + matches().length + '건'),
        action(
          '전체 보기',
          () => {
            resetList();
            refresh(true);
          },
          'tiny',
          'x'
        )
      );
    else if (!head.hidden) {
      const delta = latest.items.findLast((i) => i.before !== null);
      head.append(
        icon('cycle'),
        label(delta.change, 'deltaKind'),
        label(delta.cmd, 'commandName mono'),
        action('이전 근거', () => locate(delta.before), 'tiny'),
        action('최근 근거', () => locate(delta.id), 'tiny')
      );
    }
  }

  function card(g, item) {
    const kind = g.kind,
      open = opened.has(g.id);
    const container = setTone(
      node('section', 'output-block' + (g.hits ? ' has-fail' : '') + (open ? ' expanded' : '')),
      g.hits ? 'fail' : kind
    );
    container.id = 'event-' + g.id;
    container.captureRow = {
      g,
      item,
      element: container,
      expanded: open,
      needle: query,
      active: state.active,
      files: open ? repo.files : null,
    };
    const b = action(
      '',
      () => {
        const { g, item } = container.captureRow;
        if (opened.has(g.id)) opened.delete(g.id);
        else opened.add(g.id);
        const next = card(g, item);
        container.replaceWith(next);
        next.querySelector('button').focus({ preventScroll: true });
        // A disclosure at the lower edge should reveal its new evidence immediately.
        // Scroll only the summary, leaving both the work page and xterm untouched.
        const view = stream.getBoundingClientRect(),
          row = next.getBoundingClientRect();
        if (row.bottom > view.bottom)
          stream.scrollTop += Math.min(row.bottom - view.bottom, Math.max(0, row.top - view.top));
        if (row.top < view.top) stream.scrollTop += row.top - view.top;
        foldLabel();
      },
      'block-head'
    );
    b.setAttribute('aria-expanded', String(open));
    const badge = el('span', 'kind', icon(L.types[g.hits ? 'fail' : kind][1]), label(item.label));
    b.append(badge);
    const body = el('span', 'group-text', label(item.main, 'stepTitle'));
    if (item.sub) body.append(label(item.sub, 'group-sub'));
    b.append(body);
    const aside = el('span', 'stepMeta');
    if (item.mark)
      aside.append(label(item.mark === 'bad' ? '실패 단서' : '통과 표시', 'result ' + item.mark));
    if (item.measure) aside.append(label(item.measure, 'stepMeasure mono'));
    if (!item.mark && !item.measure) aside.append(label(g.lines.length + '줄', 'lines-n'));
    b.append(aside, icon('chevron'));
    b.title = [item.main, item.sub, ...item.paths, g.lines.length + '줄 펼치기']
      .filter(Boolean)
      .join('\n');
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
      const links = node('div', 'evidenceLinks');
      links.append(deskUI.pinButton(g, item, data().at));
      for (const name of WeaveStory.relatedFiles(g, item, repo.files).slice(0, 3)) {
        const link = action(
          'Git 변경 · ' + name.split('/').at(-1),
          () => switchTab('git', name),
          'tiny gitEvidence',
          'branch'
        );
        link.title = name + ' · 현재 변경과 대조';
        links.append(link);
      }
      if (state.active)
        links.append(
          action(
            '이 구간으로 브리핑 요청',
            () => briefDialog(g.lines.join('\n').slice(0, 1600)),
            'tiny excerpt-group',
            'pulse'
          )
        );
      if (kind === 'test' || item.mark)
        links.append(action('완료 기준 대조', criteriaUI.list, 'tiny compareCriteria', 'target'));
      if (links.childElementCount) rows.append(links);
      container.append(rows);
    }
    return container;
  }
  on('essential', () => {
    const next = !essential;
    resetList();
    essential = next;
    const prompt = state.events.findLast(
      (e) => !e.nested && ['Started', 'SessionStart', 'UserPromptSubmit'].includes(e.kind)
    );
    if (state.active && prompt && state.learning?.mode !== 'off' && !state.learningReason)
      safe(() =>
        api.learn({ op: 'view', seq: prompt.seq, compact: next, era: state.learning?.era })
      )();
    opened.clear();
    $('essential').setAttribute('aria-pressed', String(essential));
    refresh(true);
  });
  let searchOrigin = null,
    filtered = null,
    queryIndex = new WeakMap(),
    lastNav = null;
  function matches() {
    const d = data();
    if (!query && !filter && !essential) {
      filtered = null;
      return d.groups;
    }
    if (
      filtered?.source === d &&
      filtered.query === query &&
      filtered.filter === filter &&
      filtered.essential === essential
    )
      return filtered.list;
    const list =
      essential && !query && !filter
        ? WeaveFocus.keyEvents(d.groups, story(d))
        : d.groups.filter((g) => {
            if (!match(g, filter)) return false;
            if (!query) return true;
            let rows = queryIndex.get(g.lines);
            if (!rows) {
              rows = g.lines.map((line) => line.toLowerCase());
              queryIndex.set(g.lines, rows);
            }
            return rows.some((l) => l.includes(query));
          });
    filtered = { source: d, query, filter, essential, list };
    return list;
  }
  function visibleGroups(list = matches()) {
    const end = Math.max(0, list.length - after);
    let start = Math.max(0, end - page);
    // Matches expand to full text. Keep each step bounded even when a common
    // word appears in every 120-line group. Never split a group's evidence.
    if (query) {
      let budget = 300 * (page / 50),
        first = end;
      while (first > start && budget >= list[first - 1].lines.length) {
        budget -= list[--first].lines.length;
      }
      start = first;
    }
    return list.slice(start, end);
  }
  function foldLabel() {
    const list = visibleGroups();
    const all = list.length && list.every((g) => opened.has(g.id));
    putText($('foldGroups'), all ? '모두 접기' : '모두 펼치기');
    if ($('foldGroups').disabled !== !list.length) $('foldGroups').disabled = !list.length;
  }
  function streamPosition() {
    const restore = anchorPage();
    const oldScroll = stream.scrollTop;
    return {
      restore,
      oldScroll,
      atEnd: stream.scrollHeight - oldScroll - stream.clientHeight < 22,
    };
  }
  function renderGroups(expandMatches = true, position = streamPosition()) {
    const { restore, atEnd, oldScroll } = position;
    const d = data(),
      list = matches(),
      groups = visibleGroups(list);

    const pieces = [];
    if (d.truncated)
      pieces.push(node('small', 'limit-tip', '화면 용량에 맞춰 최근 출력만 표시합니다.'));
    if (after) {
      const recent = action(
        '실시간 복귀',
        () => {
          fixed = null;
          resetList();
          opened.clear();
          refresh(true);
          scrollEnd();
        },
        'tiny returnLive'
      );
      const next = action(
        '다음 구간 보기 · ' + after,
        () => {
          after = Math.max(0, after - page);
          renderGroups();
          stream.scrollTop = 0;
        },
        'tiny nextGroups'
      );
      pieces.push(el('div', 'row historyWindow', label('이전 근거 고정'), next, recent));
    }
    if (list.length > groups.length + after)
      pieces.push(
        action(
          '이전 그룹 더 보기 · ' + (list.length - groups.length - after),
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
            : essential && d.groups.length
              ? '현재 출력에는 단순 조회만 있습니다'
              : paused
                ? '화면 수집을 멈췄습니다'
                : '터미널 출력을 기다립니다'
        )
      );
      if (query || filter || (essential && d.groups.length))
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
            paused ? '다시 관찰' : '터미널로 이동',
            () => (paused ? pause() : terminal()),
            'tiny'
          )
        );
      pieces.push(empty);
    }
    if (query && expandMatches) for (const g of groups) opened.add(g.id);
    reconcileChildren(stream, [...pieces, ...episodes(d, groups)]);
    foldLabel();
    if ((atEnd || pendingJump) && !query && !filter && !fixed)
      stream.scrollTop = stream.scrollHeight;
    else stream.scrollTop = oldScroll;
    restore();
  }
  // Preserve the operator's frozen excerpt. Only signal the first later
  // capture, including when both frames share the same displayed second.
  function tailStatus() {
    const newer = !!fixed && live.serial > fixed.serial;
    const button = $('freezeTail');
    button.classList.toggle('hasFreshFrame', newer);
    if (newer) {
      putText($('liveNote'), '고정됨 · 새 화면');
      const hint = (fixed.at || '') + '에 고정한 뒤 화면이 갱신되었습니다. 실시간 복귀로 확인하세요.';
      if (button.title !== hint) button.title = hint;
    } else if (button.title) button.removeAttribute('title');
  }
  function tail() {
    const d = data(),
      lines = [];
    for (let i = d.lines.length - 1; i >= 0 && lines.length < 4; i--) {
      if (d.lines[i].trim()) lines.push([d.lines[i], i + 1]);
    }
    lines.reverse();
    $('monitor').classList.toggle('held', !!(paused || fixed));
    $('tailLight').classList.toggle('off', !!(paused || fixed || !state.active));
    $('liveNote').textContent = paused
      ? '수집 중지'
      : fixed
        ? '고정됨 · ' + (fixed.at || '')
        : (d.type === 'alternate' ? '대화형' : '일반') + ' · ' + (d.at || '대기');
    $('freezeTail').textContent = paused ? '다시 관찰' : fixed ? '실시간 복귀' : '화면 고정';
    tailStatus();
    $('tailLine').textContent = lines.at(-1)?.[0].trim() || '출력 대기';
    if (!$('tailRows').hidden)
      $('tailRows').replaceChildren(...lines.map(([l, i]) => lineNode(l, i)));
  }
  function revealSource(id) {
    fixed = null;
    after = 0;
    collapseDock();
    if (id != null) locate(id);
    else terminal();
  }
  function localText(a, focus) {
    const box = node('div', 'local-read');
    const intro =
      workspace.classList.contains('before-session') &&
      !focus.notice &&
      focus.reason === '세션 대기';
    const lab = intro && state.pilot && !latestRun;
    const n =
      focus.notice ||
      (intro
        ? {
            title: lab
              ? '동시 요청 8건을 한 번만 처리하기'
              : state.goal
                ? '완료 기준을 먼저 확인하세요'
                : '이번 작업의 목표를 정하세요',
            detail: lab
              ? '같은 키로 동시에 요청하면 승인 함수가 몇 번 호출될까요? 모델 호출 없이 실패한 테스트부터 변경안 비교와 복원까지 연습할 수 있습니다.'
              : state.goal
                ? '세션을 시작하기 전에 성공 조건과 지켜야 할 범위를 정리해 두세요.'
                : '상단에 목표와 제약을 입력하세요. 지켜야 할 조건은 따로 기록하고 검증 결과를 연결할 수 있습니다.',
            level: 'quiet',
          }
        : null);
    const code = n?.level || a.code;
    const values = !n && !focus.waiting && a.values;
    const heading = el(
      'div',
      'reportHeading',
      label(
        code === 'hold'
          ? '직접 확인'
          : code === 'risk'
            ? '주의'
            : code === 'check'
              ? '검토 권장'
              : '진행 상태',
        'assessment'
      )
    );
    const note = el('div', 'lens-report ' + (code === 'check' ? 'verify' : code), heading);
    if (values && a.mismatch) heading.append(node('h2', '', '기대값 불일치'));
    else note.append(node('h2', '', n?.title || a.title));
    note.append(node('p', '', n?.detail || a.detail.replace(/^출력 단서 · (?:FAIL\s*)?/, '')));
    if (n && ['check', 'risk'].includes(a.code))
      note.append(node('small', 'secondaryCue', '터미널 단서 · ' + a.title));
    if (values) {
      const max = Math.max(values.expected, values.received, 1);
      const chart = node('div', 'value-chart');
      chart.style.setProperty('--steps', max);
      for (const [name, num] of [
        ['기대', values.expected],
        ['실제', values.received],
      ]) {
        const meter = node('b');
        meter.style.width = String(Math.max(0, num * 100) / max) + '%';
        if (max <= 12 && Number.isInteger(max) && Number.isInteger(num)) {
          chart.dataset.units = max;
        }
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
    const next = el('div', 'traceLinks');
    if (a.target != null && !focus.waiting && !n && state.active)
      next.append(action('근거 줄 보기', () => revealSource(a.target), 'source-link', 'search'));
    if (lab) next.append(action('무료 참조 실습', verification.reference, 'source-link', 'test'));
    else if (intro)
      next.append(
        action(
          state.goal ? '완료 기준 열기' : '목표 입력',
          () => studio.go('goal'),
          'source-link',
          'target'
        )
      );
    else if (focus.target !== 'evidence')
      next.append(
        action(focus.cta, () => studio.go(focus.target, a.target), 'source-link', 'right')
      );
    if (next.childElementCount) heading.append(next);
    box.append(note);
    if ((!a.hold && !state.problem) || a.code === 'hold')
      box.append(
        el(
          'div',
          'lens-advice',
          node('strong', '', a.focus + ' · 다음 행동'),
          node('p', '', n?.action || a.action),
          node('strong', '', '대안'),
          node('p', '', a.alt)
        )
      );
    if (!intro && a.hold && a.code !== 'hold')
      box.append(node('p', 'lens-stop', '개입을 보류합니다. 진행 상태와 근거를 계속 관찰합니다.'));
    return box;
  }
  function explainAutomation() {
    const pol = p(),
      a = assess(),
      c = state.coach || {};
    const cap = example ? { batch: !api.secondary, review: !api.secondary } : info;
    const { preparation, coach, review, reserved, reviewOn, remaining, limit } =
      WeaveFocus.automation(state, a, pol.mode, cap);
    const sheet = node('div', 'automationSheet');
    const row = (title, status, detail) =>
      sheet.append(
        el(
          'section',
          'automationRow',
          node('strong', '', title),
          node('b', '', status),
          node('p', '', detail)
        )
      );
    const scope = c.override ? '이번 세션' : '전역';
    sheet.append(
      node(
        'small',
        '',
        state.name + ' · ' + scope + ' · ' + modeLabel[pol.mode] + (example ? ' · 예시' : '')
      )
    );
    if (pol.direction) sheet.append(node('p', 'decisionContext', pol.direction));
    row(
      '로컬 초안',
      preparation,
      '준비 조건은 ' +
        triggers[pol.trigger] +
        '입니다. 터미널과 Hooks를 대조합니다. 입력과 전송은 직접 결정합니다.'
    );
    row(
      'AI 브리핑',
      coach,
      (reserved
        ? '예약 ' +
          c.remaining +
          '회 · ' +
          time(c.until) +
          '까지' +
          (c.investigation ? ' · 후속 조사 1회 포함' : '') +
          '\n'
        : '') +
        '예약 후 새 요청의 턴이 끝나면 Hooks로 조건을 확인합니다. 화면의 실패 문구만으로는 호출하지 않습니다.'
    );
    row(
      '편집 후 검토',
      review,
      (reviewOn ? '예약 ' + state.remaining + '회 · ' + time(state.expires) + '까지\n' : '') +
        '브리핑과 별도로 예약합니다. 핵심 세션이 파일을 편집한 턴을 마치면 읽기 전용 검토를 요청합니다.'
    );
    row(
      '프로젝트 자동 호출',
      remaining + ' / ' + limit + '회 남음',
      '최근 24시간 기준입니다. 예약 브리핑, 후속 조사, 편집 후 검토가 한도를 공유합니다. 수동 요청은 별도입니다.'
    );
    if (c.note) sheet.append(node('small', '', c.note));
    const controls = [action('호출 한도', verification.limits)];
    if (reserved)
      controls.push(
        action('브리핑 해제', async () => {
          await api.reserveCoach(0);
          $('dialog').close();
        })
      );
    if (reviewOn)
      controls.push(
        action('검토 해제', async () => {
          await api.arm(false);
          $('dialog').close();
        })
      );
    controls.push(action('개입 설정', settingsDialog, 'primary'));
    modal('개입 상태 · ' + time(Date.now()) + ' 기준', [sheet], controls);
  }
  function renderBrief(a, force, focus) {
    const c = state.coach || {},
      r = c.result,
      pol = p();
    const follow = state.helpers.find((h) => h.id === r?.helper);
    const usage = state.flight?.enabled ? state.flight.view : null;
    const hash = JSON.stringify([
      state.learning?.revision,
      state.learning?.era,
      state.learningReason,
      state.learnedRisk,
      usage?.level,
      routingUI.privateClaude(),
      usage?.actions,
      state.flight?.armed,
      a,
      focus,
      c,
      follow?.status,
      state.criteria,
      state.checks?.[0],
      state.testMatch,
      state.policy,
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
    const prevAlternative = body.querySelector('.alternative[open] p')?.textContent;
    body.replaceChildren();
    actions.replaceChildren();
    const ai = actionView === 'ai' && r && !focus.locked;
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
    if (r && !focus.locked)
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
    const source =
      r && !focus.locked
        ? caption
        : node('div', 'briefOrigin', focus.origin + (example ? ' · 예시' : ''));
    source.append(action('개입 상태', explainAutomation, 'explainAutomation', 'sliders'));
    body.append(source);
    if (state.learnedRisk && !focus.locked && pol.mode !== 'watch' && !a.hold) {
      const hit = state.learnedRisk;
      const warning = action(
        hit.name + ' 이후 실패 반복 · 다음 호출 전 대상 확인',
        () => learningUI.open('flow'),
        'learnAlert',
        'pulse'
      );
      warning.title = '이전 기록에서 발견한 단서입니다. 현재 실패를 뜻하지 않습니다.';
      body.append(warning);
    }
    if (state.checks?.length && !focus.locked) body.append(verification.signal());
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
    } else body.append(localText(a, focus));
    const gap = WeaveCriteria.summary(state);
    if (gap.total) {
      const panel = criteriaUI.brief();
      body.append(panel);
    }
    const next = ai ? r.action : focus.notice?.action || a.action;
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
    const adviceBox = body.querySelector('.lens-advice');
    if (adviceBox) {
      const alternative = node('details', 'alternative');
      const summary = node('summary', '', '대안 보기');
      const last = adviceBox.querySelectorAll('p')[1];
      const title = adviceBox.querySelectorAll('strong')[1];
      if (last && title) {
        title.replaceWith(alternative);
        alternative.append(summary, last);
        alternative.open = prevAlternative === last.textContent;
      }
      if (!focus.waiting && focus.reason !== '배정 확인')
        adviceBox.append(
          action('다음 행동 선택', () => studio.options(!!ai), 'choiceAction', 'right')
        );
    }
    if (!focus.locked && pol.mode !== 'watch' && !a.hold && learningUI.profile().guide)
      body.append(learningUI.suggestion());
    if (state.active || focus.overview.some((v) => Number(v.amount) > 0))
      body.append(studio.intervention(focus));
    const current = el(
      'div',
      'coach-policy',
      action(
        (c.override ? '세션' : '전역') + ' · ' + modeLabel[pol.mode],
        settingsDialog,
        'tiny',
        'sliders'
      ),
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
          (state.seen ? (isCodex() ? ' · Codex' : ' · Hooks') : ' · 연결 전')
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
    if (isCodex()) {
      actions.append(
        action(
          state.active ? 'Codex 입력으로 이동' : '구독 및 연결 확인',
          state.active
            ? () => {
                terminal();
                $('demoInput').focus();
              }
            : subscriptions.open,
          'wide',
          'terminal'
        )
      );
      return;
    }
    if (c.note) body.append(node('small', 'coach-note', c.note));
    if (
      workspace.classList.contains('before-session') &&
      !state.active &&
      !c.remaining &&
      !info.batch &&
      !focus.locked
    ) {
      actions.append(action('실행 환경 점검', settings, 'wide', 'settings'));
      return;
    }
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
    else if (!routingUI.privateClaude()) {
      actions.append(action('Claude 계정·업무 설정', () => routingUI.open(), 'wide', 'lock'));
      return;
    } else {
      const main = action(
        example ? 'AI 브리핑 체험' : 'AI 브리핑 요청',
        briefDialog,
        'wide primary',
        'pulse'
      );
      main.disabled =
        !example && (!info.batch || (usage && !usage.actions.find((x) => x.kind === 'coach')?.ok));
      if (usage && main.disabled) main.title = usage.why;
      actions.append(main);
    }
    if (focus.locked || !state.active)
      actions.append(
        action(
          focus.locked ? focus.cta : '터미널에서 확인',
          () => (focus.locked ? studio.go(focus.target, a.target) : terminal()),
          'wide',
          'terminal'
        )
      );
    else if (
      c.status !== 'working' &&
      (!usage || ['normal', 'short'].includes(usage.level)) &&
      !a.hold &&
      (!ai || r.draft) &&
      !(r && ['wait', 'human'].includes(r.decision))
    ) {
      const prepared =
        !WeaveChecks.hold(state) &&
        !gap.hold &&
        (ai ? r.decision === 'prepare' && a.ready : a.auto);
      actions.append(
        action(
          prepared ? '준비된 초안 검토' : '전달 초안 작성',
          () =>
            draft(
              (
                (usage?.level === 'short' ? '변경 없이 한 가지만 검증하고 인계하세요. ' : '') +
                (ai ? r.draft : a.draft)
              ).slice(0, 790)
            ),
          'wide',
          'pen'
        )
      );
    }
  }
  function resumeView() {
    if (term && !paused && timer !== null) {
      clearTimeout(timer);
      timer = null;
      const prior = live;
      capture(term);
      if (live !== prior) return;
    }
    refresh();
  }
  function refresh(force = false) {
    if (!state || !presented) {
      if (force) lastView = '';
      return;
    }
    const a = assess();
    show($('monFlag'), ['hold', 'risk'].includes(a.code) || !!state.coach?.result);
    if (root.hidden) return;
    // Measure once before changing the header, briefing or timeline. Read the
    // new bounds only after all three sections have been committed.
    const position =
      force || data() !== lastView || lastActive !== state.active ? streamPosition() : null;
    nav(a);
    if (position) {
      lastView = data();
      lastActive = state.active;
      tail();
    } else if (fixed) tailStatus();
    const priority = studio.sync(a, story(live).turns.at(-1), revealSource, modeLabel[p().mode]);
    deskUI.sync(a, () => live.groups, revealSource);
    renderBrief(a, force, priority);
    if (position) renderGroups(true, position);
  }
  function draft(initial, { instruction = false } = {}) {
    const limit = 790;
    const input = node('textarea');
    input.rows = 6;
    input.value = initial;
    const tablet = tabletUI.prompts(input, { instruction, limit });
    // maxlength can silently discard the final constraints of a pasted
    // instruction. Keep the complete tablet draft and gate both actions.
    if (!tablet) input.maxLength = limit;
    const owner = api, id = state.session,
      seq = state.seq,
      rev = version;
    const live = () => owner === api && !!state && input.isConnected && $('dialog').open;
    let pending = false, composing = false;
    const blocked = () => pending || composing || (tablet && input.value.length > limit);
    const unavailable = state.inputBlocked || state.phase !== 'ready' || !state.active ||
      (isCodex() ? !routingUI.direct() : !routingUI.privateClaude());
    const refresh = () => {
      tablet?.measure();
      if (tablet) save.disabled = blocked();
      put.disabled = unavailable || blocked();
    };
    const busy = (value) => {
      pending = value;
      refresh();
    };
    const save = noteButton(input, '판단 기록에 저장', { limit, busy: tablet ? busy : undefined });
    const put = action(
      '터미널에 초안 입력',
      async () => {
        if (put.disabled || !live() || blocked()) return;
        if (state.inputBlocked || id !== state.session || rev !== version || seq !== state.seq || state.phase !== 'ready')
          throw Error('세션 상태가 바뀌었습니다. 다시 확인하세요.');
        const sent = input.value;
        if (!sent.trim()) throw Error('전달할 지시를 입력하세요.');
        busy(true);
        try {
          if (!(await subscriptions.draft(instruction ? { instruction: sent } : sent)) || !live()) return;
          if (input.value !== sent) return tell('수정 전 내용만 입력했습니다. 새 글은 남아 있습니다.');
          input.accepted?.();
          leaveDialog();
          terminal();
        } finally {
          busy(false);
        }
      },
      'primary'
    );
    if (tablet) {
      input.addEventListener('compositionstart', () => { composing = true; refresh(); });
      input.addEventListener('compositionend', () => { composing = false; refresh(); });
      input.addEventListener('input', refresh);
    }
    refresh();
    modal(
      instruction ? '핵심 세션에 보낼 작업 지시' : '핵심 세션에 전달할 내용',
      [
        ...(tablet?.controls || []),
        input,
        node(
          'small',
          '',
          '입력 대기 중인 빈 프롬프트인지 확인하세요. Enter는 보내지 않습니다. 판단 기록은 평문으로 저장됩니다.'
        ),
      ],
      tablet ? [tablet.count, save, put] : [save, put]
    );
    if (input.id === 'tabletDraft') {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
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
          leaveDialog();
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
    if (isCodex()) return subscriptions.open();
    if (!routingUI.privateClaude()) return routingUI.open();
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
        : '목표, 개입 설정, 현재 단계, 이 세션 Hooks의 종류·도구명과 턴별 집계, 완료 기준과 할 일의 개수, 마지막 검증의 상태를 보냅니다. 대화와 터미널 원문은 보내지 않습니다. 아래 발췌는 선택 사항입니다. 비밀 정보를 지우고 확인하세요. 1회 호출 · CLI 예산 옵션 $1.'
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
    if (state.checks?.length) {
      const summary = WeaveChecks.excerpt(state);
      const add = action(
        '테스트 집계 추가 · 이름과 경로 제외',
        () => {
          const next = [area.value, summary].filter(Boolean).join('\n');
          if (next.length > 1600) {
            add.textContent = '발췌를 줄인 뒤 다시 눌러 주세요';
            return;
          }
          area.value = next;
          add.disabled = true;
        },
        'tiny addTestSummary',
        'test'
      );
      inputs.push(add);
    }
    if (state.criteria?.length) {
      const add = action(
        '완료 기준 추가 · 내용과 상태만',
        () => {
          const next = [area.value, WeaveCriteria.outline(state)].filter(Boolean).join('\n');
          if (next.length > 1600) {
            add.textContent = '발췌를 줄인 뒤 다시 눌러 주세요';
            return;
          }
          area.value = next;
          add.disabled = true;
        },
        'tiny',
        'target'
      );
      inputs.push(add);
    }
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
      const gap = WeaveCriteria.summary(state);
      const eligible =
        !WeaveChecks.hold(state) &&
        WeaveChecks.budget(state).left &&
        !gap.hold &&
        mode.value === 'prepare' &&
        !L.abstain(proposed);
      amount.disabled =
        isCodex() ||
        !routingUI.automaticClaude() ||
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
            : '전역 설정은 같은 업무 범위의 프로젝트에만 적용하고, 암호화하여 저장한 뒤 세션 설정을 교체합니다. ') +
        {
          watch: '상태와 근거만 보여줍니다.',
          suggest: '다음 행동과 대안을 제시합니다.',
          prepare: '조건에 맞는 턴이 끝나면 로컬 초안을 준비합니다.',
        }[mode.value];
      preview.replaceChildren(
        node('strong', '', '현재 조건 미리보기'),
        node('p', '', a.hold ? '개입 보류' : (a.auto ? '초안 준비 · ' : '추천 · ') + a.action)
      );
      armNote.textContent = isCodex()
        ? 'Codex에서는 위 방향을 로컬 제안에 사용합니다. 자동 진행은 오토파일럿에서 설정하세요.'
        : !routingUI.automaticClaude()
          ? routingUI.privateHint()
          : WeaveChecks.hold(state)
            ? '테스트 검증에서 결과를 확인한 뒤 예약하세요.'
            : gap.hold
              ? gap.hold + ' 예약 브리핑과 자동 초안 준비를 보류합니다. 직접 요청은 가능합니다.'
              : example
                ? '예약 체험은 흐름 재생에서 동작하며 모델 호출이 없습니다.'
                : '예약은 자동 준비와 Hooks 연결이 필요합니다. 실패 조건은 도구 실패 이벤트 기준입니다. 다음 요청부터 목표·방향, 이벤트의 종류·도구명과 턴별 집계, 기준과 할 일의 개수, 마지막 검증의 상태만 전송하며 원문은 제외합니다. 저장하면 이전 예약이 해제됩니다.';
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
    const quota = WeaveChecks.budget(state);
    const projectLimit = action(
      '프로젝트 한도 · ' + quota.left + ' / ' + quota.limit + '회 남음',
      verification.limits,
      'tiny',
      'bolt'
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
        projectLimit,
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

  on('openMonitor', open);

  on('lensPolicy', settingsDialog);
  on('lensRefresh', () => {
    actionView = 'local';
    const seen = lastView;
    if (!paused) capture(term);
    if (lastView === seen) refresh(true);
    tell('현재 상태를 로컬에서 다시 분석했습니다.');
  });
  on('moreTail', () => {
    const rows = $('tailRows');
    show(rows, rows.hidden);
    if (!rows.hidden) tail();
    else rows.replaceChildren();
    $('moreTail').setAttribute('aria-expanded', String(!rows.hidden));
  });
  on('frames', historyDialog);
  on('freezeTail', () => {
    if (paused) return pause();
    if (fixed) {
      opened.clear();
      turnChoices.clear();
      expandedRanges.clear();
    }
    searchOrigin = null;
    fixed = fixed ? null : live;
    after = 0;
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
    const next = $('findText').value.trim().toLowerCase();
    if (next === query) return;
    const position = streamPosition();
    // Save at most one ordinary page for the life of a search. Do not
    // retain a second long history or substitute an obsolete live view.
    if (
      !query &&
      !essential &&
      !filter &&
      !fixed &&
      !paused &&
      page === 50 &&
      stream.getElementsByClassName('code-line').length <= 300
    ) {
      searchOrigin = {
        source: data(),
        active: state.active,
        files: repo.files,
        opened,
        top: position.oldScroll,
        nodes: Array.from(stream.children),
      };
      stream.replaceChildren();
    }
    opened = new Set();
    essential = false;
    $('essential').setAttribute('aria-pressed', 'false');
    query = next;
    after = 0;
    page = 50;
    if (!query && searchOrigin) {
      const previous = searchOrigin;
      searchOrigin = null;
      if (
        previous.source === data() &&
        previous.active === state.active &&
        previous.files === repo.files
      ) {
        opened = previous.opened;
        stream.replaceChildren(...previous.nodes);
        // Also restore counts and retry links belonging to this exact frame.
        turnHeader(data(), story(data()));
        for (const b of stream.querySelectorAll('.pinEvidence')) b.recheck();
        foldLabel();
        stream.scrollTop = previous.top;
        position.restore();
        return;
      }
    }
    renderGroups(true, position);
  };
  on('foldGroups', () => {
    searchOrigin = null;
    const list = visibleGroups();
    const fold = list.every((g) => opened.has(g.id));
    turnChoices.clear();
    expandedRanges.clear();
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
      if (!fixed) {
        opened.clear();
        turnChoices.clear();
      }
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
    lastTurn: () => {
      if (paused || live.type === 'alternate') return null;
      const t = story(live).turns.at(-1);
      return t ? { checks: t.checks, failed: t.failed, passed: t.passed } : null;
    },
    reset,
    open,
    hide,
    update,
    refresh,
    resumeView,
    bind,
    reference,
    draft,
    briefDialog,
    settingsDialog,
  };
})();
