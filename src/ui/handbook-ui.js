'use strict';
const handbook = (() => {
  const H = WeaveHandbook,
    root = $('handbook'),
    page = $('hbPage'),
    panel = $('hbArticle'),
    field = $('hbSearch');
  const byId = new Map(H.topics.map((t) => [t.id, t]));
  const index = $('hbIndex'),
    picker = $('hbPicker');
  const group = (tag, c, ...children) => {
    const e = node(tag, c);
    e.append(...children);
    return e;
  };
  const el = (c, ...children) => group('div', c, ...children);
  const label = (txt, c = '') => node('span', c, txt);
  const btn = (txt, action, c = '', symbol = '') => {
    const b = button('', action, c);
    if (symbol) b.append(icon(symbol));
    b.append(label(txt));
    return b;
  };
  let current = H.topics[0],
    step = 0,
    previous = null,
    scroll = 0,
    keyboardTarget = null;
  let scenario;
  const active = () => !root.hidden;
  function reset() {
    leave(false);
    current = H.topics[0];
    step = scroll = 0;
    field.value = '';
    scenario = null;
    panel.replaceChildren();
    filter();
  }
  function open() {
    if (active() || $('dialog').open || !info) return;
    previous = {
      board: !$('board').hidden,
      run: boardRun,
      focus: keyboardTarget || document.activeElement,
    };
    keyboardTarget = null;
    if (!previous.board && tab === 'web') api.hide();
    show(workspace, false);
    show($('board'), false);
    for (const id of ['openMonitor', 'openBoard']) $(id).classList.remove('picked');
    $('openHandbook').classList.add('picked');
    $('openHandbook').setAttribute('aria-pressed', 'true');
    putText(
      $('hbReturnLabel'),
      previous.board ? '위임 검토로' : state ? '작업실로' : '시작 화면으로'
    );
    show(root);
    if (!panel.childElementCount) render();
    sync();
    page.scrollTop = scroll;
    page.focus({ preventScroll: true });
  }
  function leave(restore = true) {
    if (!active()) return;
    scroll = page.scrollTop;
    show(root, false);
    const p = previous;
    previous = null;
    $('openHandbook').classList.remove('picked');
    $('openHandbook').setAttribute('aria-pressed', 'false');
    $(p.board ? 'openBoard' : 'openMonitor').classList.add('picked');
    show($('board'), p.board);
    show(workspace, !p.board);
    if (p.board) {
      if (boardRun !== p.run) drawBoard();
    } else if (state) {
      monitor.refresh();
      requestFit();
      if (restore && tab === 'web')
        requestAnimationFrame(() => {
          if (tab === 'web' && !workspace.hidden && !main.hidden && !$('dialog').open)
            safe(() => api.reveal?.(bounds()))();
        });
    }
    if (restore) {
      const target =
        p.focus?.isConnected && p.focus !== document.body
          ? p.focus
          : $(p.board ? 'openBoard' : 'openMonitor');
      target.focus({ preventScroll: true });
    }
  }
  // This strip can react to real state, independently of the fictional labs.
  function sync() {
    if (!active()) return;
    const b = $('hbContext'),
      waiting = state?.active && state.phase === 'approval';
    const f = state?.flight;
    const limited = f?.enabled && ['limited', 'wait'].includes(f.view?.level);
    const label = waiting
      ? '권한 요청 확인'
      : state?.problem
        ? '세션 점검'
        : latestRun?.awaiting
          ? '배정 확인'
          : limited
            ? '한도 확인'
            : '';
    const target = waiting || state?.problem ? 'term' : latestRun?.awaiting ? 'board' : 'quota';
    if (b.dataset.target !== target) b.dataset.target = target;
    show(b, !!label);
    putText(b, label);
    const slot = $('hbActions');
    if (slot) renderActions(slot);
  }
  on('hbContext', () => jump($('hbContext').dataset.target));
  on('hbReturn', () => leave());
  for (const id of ['openMonitor', 'openBoard']) {
    $(id).addEventListener(
      'click',
      (e) => {
        if (active() && previous.board === (id === 'openBoard')) {
          e.stopImmediatePropagation();
          leave();
        }
      },
      true
    );
  }
  $('openHandbook').addEventListener('pointerdown', () => {
    if (!active()) keyboardTarget = document.activeElement;
  });
  on('openHandbook', () => (active() ? leave() : open()));
  // Keep F1 and IME composition in the live terminal available to the CLI.
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.isComposing || e.keyCode === 229 || $('dialog').open) return;
      const toggle =
        (e.altKey && !e.ctrlKey && !e.shiftKey && e.code === 'Digit6') ||
        (e.key === 'F1' &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.shiftKey &&
          !e.target.closest?.('#console'));
      if (toggle) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) active() ? leave() : open();
      } else if (active() && e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (field.value) {
          field.value = '';
          filter();
          field.focus();
        } else leave();
      } else if (
        active() &&
        e.key === '/' &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.target.closest?.('input,textarea,select')
      ) {
        e.preventDefault();
        field.focus();
      }
    },
    true
  );
  // Only navigation and forms are reachable from help. No generic click-by-id dispatch.
  const destinations = {
    term: ['터미널 보기', () => switchTab('term')],
    settings: ['환경 설정 열기', settings],
    appearance: ['보기 설정 열기', () => deskUI.display()],
    provider: ['구독과 사용량 보기', () => subscriptions.open()],
    goal: ['작업 목표 열기', () => edit('goal')],
    inbox: ['확인할 일 보기', () => deskUI.inbox()],
    search: ['출력 검색 열기', () => studio.go('search')],
    git: ['Git 변경 보기', () => switchTab('git')],
    history: ['기록 보기', () => switchTab('log')],
    validation: ['테스트 검증 보기', () => switchTab('validation')],
    pins: ['모은 근거 보기', () => deskUI.openPins()],
    board: ['위임 검토 보기', () => boardMode(true)],
    team: [
      '협업 설정 열기',
      async () => {
        boardMode(true);
        if (!$('newRun').disabled) await startForm(undefined, true);
      },
    ],
    director: ['프로젝트 오토파일럿 열기', () => directorUI.open()],
    quota: ['세션 오토파일럿 열기', () => flightUI.open()],
    palette: ['업무 찾기 열기', () => workUI.palette()],
    recap: ['복귀 요약 보기', () => workUI.recap()],
    task: ['할 일 작성 열기', () => workUI.taskForm()],
    handoff: ['인계문 검토', handoff],
    learn: ['프로젝트 학습 보기', () => learningUI.open()],
    example: ['작업실 예시 열기', () => boot(true)],
    pilot: ['실습 안내 열기', guide],
    home: ['시작 화면으로', () => {}],
  };
  function route(id) {
    if (id === 'settings' || id === 'appearance') return id;
    if (id === 'example') return !state ? 'example' : example ? 'inbox' : 'settings';
    if (id === 'pilot') return state?.pilot ? 'pilot' : !state ? 'home' : 'settings';
    if (!state) return 'home';
    if (id === 'director' && !state.director) return 'provider';
    if ((id === 'board' || id === 'team') && api.secondary) return 'palette';
    if (id === 'team' && isCodex()) return 'provider';
    if (id === 'team' && latestRun?.status === 'running') return 'board';
    if (id === 'search' && !state.active) return 'term';
    return id;
  }
  async function jump(id) {
    const key = route(id),
      target = destinations[key];
    if (!target) return;
    leave(false);
    if (!['home', 'example', 'board', 'team'].includes(key) && state) boardMode(false);
    if (key === 'home') $('choose').focus();
    await target[1]();
  }
  function renderActions(slot) {
    const requested = current.steps[step].action;
    const key = route(requested);
    if (slot.dataset.destination === key) return;
    slot.dataset.destination = key;
    const go = btn(destinations[key][0], () => jump(requested), 'hb-go');
    go.append(icon('arrow'));
    slot.replaceChildren(go);
    if (!state && key === 'home')
      slot.append(btn('예시로 시작', () => jump('example'), 'hb-alt', 'play'));
    if (requested === 'team' && key === 'provider')
      slot.append(label('협업은 Claude Code 프로젝트에서 시작합니다.', 'hb-small'));
    if (key === 'settings' && requested === 'pilot')
      slot.append(label('Windows 첫 화면에서 새 실습 저장소를 만드세요.', 'hb-small'));
    if (key === 'settings' && requested === 'example')
      slot.append(label('Windows 첫 화면에서 예시를 시작할 수 있습니다.', 'hb-small'));
  }
  function choose(hit) {
    const next = byId.get(hit.id);
    if (!next) return;
    if (current !== next) scenario = null;
    current = next;
    step = hit.step ?? 0;
    field.value = '';
    filter();
    render();
    page.scrollTop = 0;
    if (hit.note !== undefined) {
      const target = panel.querySelectorAll('.hb-faq details')[hit.note];
      target.open = true;
      target.querySelector('summary').focus();
    } else if (hit.keys) {
      $('hbKeys').focus();
    } else {
      $('hbTitle').focus({ preventScroll: true });
    }
  }
  function filter() {
    const searching = !!field.value.trim();
    show(index, !searching);
    show(picker, !searching);
    show($('hbResults'), searching);
    const list = $('hbHits');
    list.replaceChildren();
    if (!searching) return;
    const rows = H.search(field.value);
    putText(
      $('hbCount'),
      rows.length
        ? '검색 결과 ' + rows.length + '건'
        : '일치하는 안내가 없습니다. 다른 단어로 검색해 보세요.'
    );
    for (const hit of rows) {
      const t = byId.get(hit.id);
      const b = btn(hit.label, () => choose(hit), 'hb-hit');
      b.prepend(node('small', '', t.label));
      list.append(b);
    }
  }
  field.oninput = filter;
  field.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      $('hbHits').firstElementChild?.click();
    }
    if (e.key === 'ArrowDown' && $('hbHits').childElementCount) {
      e.preventDefault();
      $('hbHits').firstElementChild.focus();
    }
  };
  $('hbHits').onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const b = e.target.closest('button');
      (e.key === 'ArrowUp' ? b.previousElementSibling || field : b.nextElementSibling || b).focus();
    }
  };
  let lastGroup = '';
  for (const topic of H.topics) {
    if (topic.group !== lastGroup) {
      lastGroup = topic.group;
      index.append(node('h3', '', lastGroup));
    }
    const b = btn(topic.label, () => choose({ id: topic.id }), 'hb-topic', topic.icon);
    b.dataset.topic = topic.id;
    index.append(b);
    picker.add(new Option(topic.label, topic.id));
  }
  picker.onchange = () => choose({ id: picker.value });
  function select(i, user = false) {
    step = i;
    const s = current.steps[i];
    for (const b of panel.querySelectorAll('[data-stop]')) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.stop) === i));
    }
    const slot = el('hb-actions');
    slot.id = 'hbActions';
    renderActions(slot);
    const title = node('h2', '', s.title);
    const detail = $('hbDetail');
    detail.replaceChildren(
      el('hb-detail-head', label(s.name, 'hb-part'), label(s.path, 'hb-path')),
      title,
      node('p', 'hb-body', s.body),
      el('hb-bottom', el('hb-tip', icon('compass'), label(s.tip)), slot)
    );
    if (user && matchMedia('(max-width: 740px)').matches)
      detail.scrollIntoView({ block: 'nearest' });
  }
  function diagram() {
    const lanes = current.lanes || current.steps.map((_, i) => [i]);
    const graph = el('hb-graph' + (current.choice ? ' hb-choice' : ''));
    graph.setAttribute('role', 'group');
    graph.setAttribute('aria-label', current.diagram);
    for (const [n, lane] of lanes.entries()) {
      const box = el('hb-lane');
      for (const i of lane) {
        const s = current.steps[i];
        const b = button('', () => select(i, true), 'hb-node');
        b.dataset.stop = i;
        b.setAttribute('aria-controls', 'hbDetail');
        b.append(
          el('hb-dot', icon(s.icon)),
          el('hb-node-text', node('b', '', s.name), node('small', '', s.caption))
        );
        box.append(b);
      }
      if (n && !current.choice) graph.append(el('hb-edge', icon('right')));
      graph.append(box);
    }
    const detail = el('hb-detail');
    detail.id = 'hbDetail';
    detail.setAttribute('aria-live', 'polite');
    return el(
      'hb-map',
      el(
        'hb-map-title',
        node('strong', '', current.diagram),
        label(current.example || '단계를 선택해 자세히 보기')
      ),
      graph,
      detail
    );
  }
  function render() {
    const t = current;
    for (const b of index.querySelectorAll('button')) {
      if (b.dataset.topic === t.id) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    picker.value = t.id;
    putText($('hbCrumb'), t.group + '  /  ' + t.label);
    const heading = node('h1', '', t.title);
    heading.id = 'hbTitle';
    heading.tabIndex = -1;
    panel.replaceChildren(heading, node('p', 'hb-intro', t.intro), diagram());
    select(step);
    if (t.lab === 'team') panel.append(teamLab());
    if (t.lab === 'quota') panel.append(quotaLab());
    if (t.id === 'help') {
      const keys = group('section', 'hb-keys', node('h2', '', '자주 쓰는 단축키'));
      keys.tabIndex = -1;
      keys.id = 'hbKeys';
      const list = el('hb-key-grid');
      for (const [key, action] of H.shortcuts)
        list.append(el('hb-key', node('kbd', '', key), label(action)));
      keys.append(
        list,
        node(
          'p',
          'hb-small',
          '원본 터미널에서는 F1을 CLI에 전달합니다. 안내를 열 때는 Alt+6을 사용하세요.'
        )
      );
      panel.append(keys);
    }
    const notes = group('section', 'hb-faq', node('h2', '', '알아두면 좋은 점'));
    for (const [name, text] of t.notes) {
      notes.append(
        group(
          'details',
          '',
          group('summary', '', label(name), icon('chevron')),
          node('p', '', text)
        )
      );
    }
    const related = group('nav', 'hb-links', node('strong', '', '이어서 보기'));
    related.setAttribute('aria-label', '관련 안내');
    for (const id of t.links) {
      const link = byId.get(id),
        b = btn(link.label, () => choose({ id }), 'hb-jump', link.icon);
      b.append(icon('right'));
      related.append(b);
    }
    panel.append(notes, related);
  }

  function lab(title) {
    const box = group(
      'section',
      'hb-lab',
      el(
        'hb-lab-title',
        icon('sliders'),
        node('h2', '', title),
        label('가상 예시 · 설정 변경 없음')
      )
    );
    const controls = el('hb-controls'),
      result = el('hb-result');
    result.setAttribute('role', 'status');
    box.append(controls, result);
    return { box, controls, result };
  }
  function option(labelText, options, value, changed) {
    const input = node('select');
    input.setAttribute('aria-label', labelText);
    for (const [id, text] of options) input.add(new Option(text, id));
    input.value = value;
    input.onchange = () => changed(input.value);
    return group('label', 'hb-input', label(labelText), input);
  }
  function teamLab() {
    const { box, controls, result } = lab('구현과 재작업에 필요한 호출 수');
    const p = (scenario ??= { builders: 2, repair: true, left: 10 });
    const draw = () => {
      const a = H.allocation(p.builders, p.repair, p.left);
      const summary = !a.canStart
        ? '첫 검토에 필요한 호출 수가 부족합니다.'
        : !a.canFinish
          ? '첫 검토까지 가능하고 재작업은 보류할 수 있습니다.'
          : '프로젝트 예산 안에 들어옵니다. 실제 실행 전 두 서비스의 구독 여유도 확인합니다.';
      result.dataset.tone = a.canFinish ? 'ok' : 'warn';
      result.replaceChildren(
        el(
          'hb-metrics',
          metric('첫 검토', a.initial + '회'),
          metric('재작업', a.extra + '회'),
          metric('최대', a.total + '회'),
          metric('Claude', a.claude + '회'),
          metric('Codex', a.codex + '회')
        ),
        node('p', '', summary)
      );
      panel.querySelector('[data-stop="2"]').classList.toggle('hb-optional', a.builders === 1);
      putText(
        panel.querySelector('[data-stop="2"] small'),
        a.builders === 1 ? '예시에서 제외' : 'Codex · 선택'
      );
    };
    controls.append(
      option(
        '구현 상한',
        [
          [1, '1세션'],
          [2, '2세션'],
        ],
        p.builders,
        (v) => {
          p.builders = +v;
          draw();
        }
      ),
      option(
        '재작업',
        [
          [1, '1회 허용'],
          [0, '허용 안 함'],
        ],
        Number(p.repair),
        (v) => {
          p.repair = v === '1';
          draw();
        }
      ),
      option(
        '프로젝트 잔여',
        [4, 5, 6, 9, 10, 11, 12].map((n) => [n, n + '회']),
        p.left,
        (v) => {
          p.left = +v;
          draw();
        }
      )
    );
    box.append(
      node(
        'p',
        'hb-small',
        '파일 2개를 가정한 예시입니다. 검토자 2명은 유지되고, 재작업에서는 첫 배정을 재사용합니다. 호출 수는 요금이나 토큰 수와 다른 단위입니다.'
      )
    );
    draw();
    return box;
  }
  function metric(name, value) {
    return el('hb-metric', label(name), node('strong', '', value));
  }
  function quotaLab() {
    const { box, controls, result } = lab('남은 한도에 따른 다음 행동');
    const p = (scenario ??= { hour: 21, week: 50, event: 'normal' });
    const reserve = 15;
    const draw = () => {
      const { view, kind, why } = H.rehearsal(p.hour, p.week, reserve, p.event);
      result.dataset.kind = kind;
      result.dataset.tone = ['normal', 'short'].includes(kind) ? 'ok' : 'warn';
      const values = el('hb-gauges');
      for (const [i, row] of view.rows.entries()) {
        const bar = el('hb-bar'),
          fill = node('b'),
          marker = node('i');
        fill.style.width = row.left + '%';
        marker.style.left = reserve + '%';
        bar.append(fill, marker);
        const price = view.actions.find((a) => a.kind === 'normal').estimate[i];
        values.append(
          el(
            'hb-scale',
            node('strong', '', row.label),
            bar,
            label(row.left + '%'),
            label('일반 진행 기준 ' + (price + reserve) + '% 초과', 'hb-small')
          )
        );
      }
      result.replaceChildren(
        values,
        el(
          'hb-verdict',
          node(
            'strong',
            '',
            { normal: '일반 진행', short: '짧은 검증', wait: '대기', hold: '자동 진행 중지' }[kind]
          ),
          label(why)
        )
      );
    };
    const percentages = [0, 10, 15, 16, 17, 18, 19, 21, 23, 24, 35, 50, 80].map((n) => [
      n,
      n + '%',
    ]);
    controls.append(
      option('5시간 잔여', percentages, p.hour, (v) => {
        p.hour = +v;
        draw();
      }),
      option('7일 잔여', percentages, p.week, (v) => {
        p.week = +v;
        draw();
      }),
      option(
        '작업 상황',
        [
          ['normal', '정상 진행'],
          ['approval', '사람의 판단 필요'],
          ['stale', '관측 만료'],
          ['failure', '실패 대처 미지정'],
        ],
        p.event,
        (v) => {
          p.event = v;
          draw();
        }
      )
    );
    box.append(
      node(
        'p',
        'hb-small',
        '표시선은 안전 여유 15%입니다. 승인 1회가 남은 상황에서 기본 예상 소모량을 사용합니다. 실제 계정의 구간, 관측 시각과 학습값에 따라 결과가 달라질 수 있습니다.'
      )
    );
    draw();
    return box;
  }
  return { open, leave, reset, sync };
})();
