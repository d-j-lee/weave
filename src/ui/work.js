'use strict';
// A small projection for the switcher. Project contents stay in the owning renderer.
const workUI = (() => {
  const W = WeaveWork;
  let snapshot = { items: [] },
    away,
    demos,
    activeDemo,
    lastHash = '';
  const close = () => $('dialog').close();
  const go = (target) => {
    if (target === 'criteria') {
      monitor.open();
      return criteriaUI.list();
    }
    if (target === 'tasks') return tasks();
    if (target === 'monitor') return monitor.open();
    if (target === 'board') return boardMode(true);
    if (target === 'review') {
      const h = state.helpers.findLast((h) => ['done', 'failed'].includes(h.status));
      if (h) selected = h.id;
      target = h ? 'worker' : 'log';
    }
    boardMode(false);
    switchTab(target);
  };
  const current = () => snapshot.items.find((x) => x.id === snapshot.self);
  function arrival({ since, target }) {
    if (!state) return;
    if (Number.isSafeInteger(since)) {
      const d = W.changes(state, since);
      if (d.count) {
        away = { ...d, since };
        const label = '복귀 요약 · 새 기록 ' + d.count + '건';
        $('returnInfo').textContent = label;
        show($('returnInfo'));
        tell(label + '  /  편집 ' + d.edits + ' · 실패 ' + d.failures + ' · 검토 ' + d.reviews);
      }
    }
    if (target) go(target);
    else if (!workspace.hidden && !main.hidden && tab === 'web') api.reveal?.(bounds());
    if (!example && latestRun?.status === 'ready') safe(() => api.recheck(latestRun.id))();
    safe(refreshGit)();
    requestFit();
  }
  function mock() {
    if (!demos) {
      demos = [
        window.attachScenario(window.makeExample()),
        window.makeExample(1),
        window.makeExample(2),
      ];
      activeDemo = demos[0];
      for (const [i, a] of demos.entries()) {
        a.id = 'demo-' + i;
        a.pauseAll = async () => {
          for (const o of demos) {
            const s = o.inspect();
            if (s.armed) o.arm(false);
            if (s.coach.remaining || s.coach.status === 'working') await o.cancelCoach();
          }
          return true;
        };
        a.share = (policy) =>
          demos.forEach((o) => {
            if (o !== a) o.inherit(policy);
          });
        a.worklist = async () => ({
          self: a.id,
          items: demos.map((o) => W.entry(o.id, o.inspect(), o.run, o.away)),
        });
        const prepare = a.prepare,
          flow = a.onflow;
        a.prepare = async () => {
          a.run = await prepare();
          await fetchList();
          return a.run;
        };
        a.onflow = (f) =>
          flow((r) => {
            a.run = r;
            if (a === activeDemo) f(r);
            safe(fetchList)();
          });
        a.onstate = (f) =>
          (a.cb = (s) => {
            if (a === activeDemo) f(s);
            safe(fetchList)();
          });
        const listen = a.ondata;
        a.ondata = (f) =>
          listen((s) => {
            if (a === activeDemo) f(s);
          });
        a.switchWork = async ({ id, attention }) => {
          const dest = demos.find((d) => d.id === id);
          if (!dest) return;
          const target = attention ? W.attention(dest.inspect(), dest.run).target : null;
          if (dest !== activeDemo) {
            a.away = state.seq;
            a.unsent = $('demoInput').value;
            $('demoInput').value = dest.unsent || '';
            $('worker').replaceChildren();
            $('timeline').replaceChildren();
            $('brief').replaceChildren();
            $('patch').replaceChildren();
            $('files').replaceChildren();
            selected = '';
            activeDemo = dest;
            await boot(true);
          }
          const since = dest.away;
          dest.away = undefined;
          await fetchList();
          arrival({ since, target });
        };
      }
    }
    return activeDemo;
  }
  function bind() {
    api.onroster?.(render);
    api.onarrival?.(arrival);
  }
  async function fetchList() {
    const source = api;
    const list = await source.worklist();
    if (api === source) render(list);
  }
  function jump(id, attention = false) {
    return api.switchWork({ id, attention });
  }
  function displayName(p) {
    const duplicate =
      snapshot.items.filter((other) => other.name.toLowerCase() === p.name.toLowerCase()).length >
      1;
    return duplicate ? '[' + p.id.slice(0, 6) + '] ' + p.name : p.name;
  }
  function headerLabel() {
    return current() ? displayName(current()) : state?.name;
  }
  function badge(p, i) {
    const b = node(
      'span',
      'workMonogram',
      p.name
        .split(/[\s_.-]+/)
        .map((t) => t.charAt(0))
        .join('')
        .slice(0, 2)
        .toUpperCase() || '•'
    );
    b.dataset.color = String(i % 5);
    return b;
  }
  function status(p) {
    const t = node('span', 'workStatus', (p.provider === 'codex' ? 'Codex · ' : '') + p.label);
    t.dataset.rank = p.rank;
    t.prepend(node('b'));
    return t;
  }
  const queue = () =>
    [...(state?.tasks || [])].sort((a, b) => Number(a.waiting) - Number(b.waiting));
  function render(list) {
    snapshot = list;
    if (!state || !list.items.length) return;
    const hash = JSON.stringify(list);
    if (lastHash === hash) return;
    lastHash = hash;
    $('projectName').textContent = headerLabel();
    show($('workMenu'));
    const reserved = list.items.reduce((sum, p) => sum + p.reserved, 0);
    $('workQuota').textContent = reserved ? '예약 ' + reserved + '회' : '브리핑 중';
    show($('workQuota'), reserved > 0 || list.items.some((p) => p.briefing));
    const need = list.items.filter((p) => p.rank <= 2).length;
    $('workTotal').textContent = list.items.length;
    $('workBadge').textContent = need;
    show($('workBadge'), !!need);
    $('workMenu').title = '업무 전환과 명령 검색 · 우선 확인 ' + need + '건 (Ctrl+Shift+P)';
    show($('openMore'), !example);
    if ($('dialog').open) {
      document.querySelector('.jumpSummary')?.refresh();
      document.querySelector('.jumpList')?.refresh();
    }
    const focus = document.activeElement?.dataset?.project;
    $('workList').replaceChildren(
      ...list.items.map((p, i) => {
        const here = p.id === list.self;
        const b = button('', () => jump(p.id, here), 'workRow' + (here ? ' selected' : ''));
        b.dataset.project = p.id;
        b.title = displayName(p) + ' · ' + p.detail;
        if (here) b.setAttribute('aria-current', 'true');
        const label = node('span', 'workName');
        label.append(node('strong', '', displayName(p)), status(p));
        b.append(badge(p, i), label);
        if (p.delta) b.append(node('span', 'workDelta mono', '+' + p.delta));
        else if (here) b.append(icon('chevron'));
        return b;
      })
    );
    if (focus)
      all('#workList button')
        .find((b) => b.dataset.project === focus)
        ?.focus({ preventScroll: true });
  }
  function update(last) {
    if (!last || last.seq > state.seq) {
      away = null;
      show($('returnInfo'), false);
    }
    if (last && JSON.stringify(last.tasks) === JSON.stringify(state.tasks)) return;
    const list = queue();
    $('taskCount').textContent = list.length;
    const box = $('workTasks');
    box.replaceChildren();
    for (const t of list.slice(0, 2)) {
      const b = button('', () => tasks(t.id), 'workTask');
      b.append(icon(t.waiting ? 'clock' : 'fork'), node('span', '', t.title));
      b.title = (t.waiting ? '대기 · ' : '') + t.title + ' ' + t.reason;
      box.append(b);
    }
    if (!list.length) box.append(button('다음 행동 남기기', () => taskForm(), 'newTodo'));
    if (list.length > 2)
      box.append(button('전체 ' + list.length + '건 보기', () => tasks(), 'newTodo'));
  }
  function taskForm(t, seed = '') {
    const title = node('input'),
      reason = node('textarea'),
      waiting = node('input');
    title.placeholder = '다음에 할 구체적인 행동';
    title.maxLength = 140;
    title.value = t?.title || seed.slice(0, 140);
    title.setAttribute('aria-label', '할 일');
    reason.rows = 3;
    reason.maxLength = 280;
    reason.value = t?.reason || seed.slice(140, 420);
    reason.placeholder = '결정 근거, 완료 조건 또는 기다리고 있는 답변';
    reason.setAttribute('aria-label', '근거 또는 조건');
    waiting.type = 'checkbox';
    waiting.checked = t?.waiting || false;
    const toggle = node('label', 'row');
    toggle.append(waiting, document.createTextNode('다른 사람이나 선행 작업의 응답 대기'));
    const save = button(
      t ? '수정 저장' : '할 일 추가',
      async () => {
        if (!title.value.trim()) return title.focus();
        await api.task({
          op: t ? 'edit' : 'add',
          id: t?.id,
          title: title.value,
          reason: reason.value,
          waiting: waiting.checked,
        });
        close();
        tell('저장했습니다 · ' + state.name);
      },
      'primary'
    );
    title.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) save.click();
    };
    const actions = [...(state.tasks?.length ? [button('목록', () => tasks())] : []), save];
    if (t)
      actions.unshift(
        button(
          '삭제',
          async (e) => {
            if (!e.currentTarget.dataset.again) {
              e.currentTarget.dataset.again = 'yes';
              e.currentTarget.textContent = '삭제 확인';
              return;
            }
            await api.task({ op: 'remove', id: t.id });
            tasks();
          },
          'danger'
        )
      );
    const group = node('div', 'taskForm');
    if (seed.length > 140)
      group.append(
        node('small', '', '긴 제안은 제목과 조건에 나눴습니다. 최대 420자까지 확인 후 저장하세요.')
      );
    group.append(
      title,
      reason,
      toggle,
      node(
        'small',
        '',
        example
          ? '예시에서만 유지합니다.'
          : '이 폴더의 로컬 기록에 평문으로 저장합니다. 비밀 정보는 제외하세요.'
      )
    );
    modal(state.name + ' · ' + (t ? '할 일 수정' : '새 할 일'), [group], actions);
    title.focus();
  }
  function tasks(first) {
    const list = queue(),
      box = node('div', 'taskSheet');
    if (!list.length) {
      close();
      return tell('남은 할 일이 없습니다.');
    }
    for (const t of list) {
      const item = node('section', 'taskCard');
      const focus = t.id === first || (!first && t === list[0]);
      const head = button('', () => tasks(t.id), 'taskSelect');
      head.append(
        icon(t.waiting ? 'clock' : 'fork'),
        node('strong', '', t.title),
        node('small', '', t.waiting ? '대기' : t === list[0] ? '다음' : '예정')
      );
      item.append(head);
      if (focus) {
        item.classList.add('active');
        const d = W.changes(state, t.seq);
        if (t.reason) item.append(node('p', '', t.reason));
        item.append(
          node(
            'small',
            '',
            d.count
              ? '저장 후 기록 ' +
                  d.count +
                  '건 · 편집 ' +
                  d.edits +
                  '회 · 실패 ' +
                  d.failures +
                  '건' +
                  (d.partial ? ' · 일부 집계' : '')
              : '저장 후 새 기록 없음'
          )
        );
        const actions = node('div', 'row taskActions');
        const apply = async (op) => {
          await api.task({ op, id: t.id });
          if (op === 'done' && list.length === 1) {
            close();
            tell('완료 내역을 판단 기록에 남겼습니다.');
          } else tasks();
        };
        actions.append(button('수정', () => taskForm(t)));
        if (t.waiting || t !== list[0]) actions.append(button('먼저 하기', () => apply('first')));
        actions.append(
          button('전달 초안', () => monitor.draft([t.title, t.reason].filter(Boolean).join(' · '))),
          button('완료 기록', () => apply('done'), 'primary')
        );
        item.append(actions);
      }
      box.append(item);
    }
    modal(
      state.name + ' · 이어 할 일',
      [
        box,
        node(
          'small',
          '',
          '완료 기록은 내 판단을 남깁니다. 실제 실행이나 검증은 별도로 확인하세요.'
        ),
      ],
      [button('할 일 추가', () => taskForm(), 'primary')]
    );
    requestAnimationFrame(() => box.querySelector('.active')?.scrollIntoView({ block: 'nearest' }));
  }
  function recap() {
    const d = away || W.changes(state, state.read),
      p = current(),
      t = queue()[0];
    const group = node('div', 'recap');
    const stats = node('div', 'recapStats');
    for (const [k, v] of [
      ['턴 종료', d.turns],
      ['편집', d.edits],
      ['실패', d.failures],
      ['검토 완료', d.reviews],
    ]) {
      const item = node('div');
      item.append(node('strong', k === '실패' && v ? 'coral' : '', v), node('small', '', k));
      stats.append(item);
    }
    const note = state.events.findLast((e) => e.kind === 'Note');
    group.append(
      node('strong', '', state.goal || state.name),
      node(
        'small',
        '',
        (away ? '다른 프로젝트를 보는 동안' : '마지막 확인 이후') +
          ' · 새 기록 ' +
          d.count +
          '건' +
          (d.partial ? ' · 최근 300건만 집계' : '')
      ),
      stats
    );
    const gap = WeaveCriteria.summary(state);
    if (gap.total) group.append(node('small', '', '완료 기준 · ' + gap.text));
    if (note) group.append(node('small', '', '마지막 판단 기록'), node('p', '', note.message));
    if (t)
      group.append(
        node('small', '', t.waiting ? '응답 대기' : '이어 할 일'),
        node('p', '', t.title)
      );
    group.append(status(p), node('p', '', p.detail));
    const done = () => {
      away = null;
      show($('returnInfo'), false);
      close();
    };
    modal(
      '업무 복귀 · ' + state.name,
      [group],
      [
        button('기록 보기', () => {
          done();
          go('log');
        }),
        button(
          '확인할 위치로',
          () => {
            done();
            go(p.target);
          },
          'primary'
        ),
      ]
    );
  }
  function palette() {
    const input = node('input', 'jumpSearch'),
      list = node('div', 'jumpList');
    input.placeholder = '프로젝트, 할 일, 명령 검색';
    input.setAttribute('aria-label', '업무 검색');
    input.autocomplete = 'off';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'workResults');
    list.id = 'workResults';
    list.setAttribute('role', 'listbox');
    const banner = node('div', 'jumpSummary');
    const help = node('small', 'jumpHint', '↑ ↓  이동        Enter  열기        Esc  닫기');
    let cursor = 0,
      choices = [];
    function select(i) {
      cursor = i;
      choices.forEach((b, j) => b.setAttribute('aria-selected', j === i ? 'true' : 'false'));
      if (choices[i]) {
        input.setAttribute('aria-activedescendant', choices[i].id);
        choices[i].scrollIntoView({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    }
    function fill() {
      const q = input.value.trim().toLocaleLowerCase();
      list.replaceChildren();
      choices = [];
      let prev;
      const add = (group, mark, title, meta, f, extra = '') => {
        if (q && ![title, meta, extra].join(' ').toLocaleLowerCase().includes(q)) return;
        if (prev !== group) {
          list.append(node('div', 'jumpGroup', group));
          prev = group;
        }
        const b = button(
          '',
          async () => {
            close();
            await f();
          },
          'jumpChoice'
        );
        b.dataset.key = group + '-' + title;
        b.id = 'jump-' + choices.length;
        b.setAttribute('role', 'option');
        b.tabIndex = -1;
        b.append(
          typeof mark === 'string' ? icon(mark) : mark,
          node('span', '', title),
          node('small', '', meta)
        );
        list.append(b);
        choices.push(b);
      };
      const order = snapshot.items
        .map((p, i) => ({ ...p, i }))
        .sort((a, b) => a.rank - b.rank || b.delta - a.delta);
      for (const p of order) {
        const tag = p.id === snapshot.self ? '현재 · ' : '';
        const n = choices.length;
        add(
          '프로젝트 · 우선 확인 순',
          badge(p, p.i),
          displayName(p),
          tag +
            p.label +
            (p.delta ? ' · +' + p.delta : '') +
            (p.reserved ? ' · 예약 ' + p.reserved + '회' : ''),
          () => jump(p.id, true),
          p.detail
        );
        if (n !== choices.length) {
          choices.at(-1).dataset.key = p.id;
          const col = choices.at(-1).children[1];
          col.append(node('small', 'jumpReason', p.detail));
        }
      }
      if (!example)
        add(
          '프로젝트 · 우선 확인 순',
          'plus',
          '프로젝트 추가',
          '최대 ' + W.limit + '개',
          openFolder
        );
      for (const t of queue())
        add(
          state.name + ' · 할 일',
          t.waiting ? 'clock' : 'bookmark',
          t.title,
          t.waiting ? '응답 대기' : '열기',
          () => tasks(t.id),
          t.reason
        );
      for (const [mark, label, f, key] of [
        ['plus', '할 일 추가', () => taskForm()],
        [
          'list',
          '확인할 일과 근거',
          () => {
            boardMode(false);
            deskUI.inbox();
          },
        ],
        [
          'pin',
          '모은 근거와 인계',
          () => {
            boardMode(false);
            deskUI.openPins();
          },
        ],
        ['layout', '보기 설정', deskUI.display],
        ['book', 'Weave 사용 안내 · 개념과 흐름', () => handbook.open(), 'Alt 6'],
        ['pulse', '복귀 요약', recap],
        ['target', '작업 목표 수정', () => edit('goal')],
        ['check', '완료 기준과 근거', criteriaUI.list],
        ['test', '테스트 검증과 복구', () => go('validation')],
        ['settings', '프로젝트 자동 호출 한도', verification.limits],
        ['pen', '판단 기록 남기기', () => edit('note')],
        ['terminal', '원본 터미널', () => go('term'), 'Alt 1'],
        ['branch', 'Git 변경 파일', () => go('git'), 'Alt 2'],
        ['globe', '웹 브라우저', () => go('web'), 'Alt 3'],
        ['book', '기록 보기', () => go('log'), 'Alt 4'],
        ['copy', '작업 인계문 작성', handoff],
        ['pulse', '작업 요약', () => go('monitor'), 'Alt 5'],
        ...(!api.secondary ? [['route', '위임 검토', () => go('board'), 'Alt 0']] : []),
        ['cycle', '구독과 사용량', subscriptions.open],
        ...(!api.secondary && !isCodex()
          ? [
              [
                'route',
                'Claude 지휘 · 멀티 세션 협업',
                () => {
                  boardMode(true);
                  return startForm(undefined, true);
                },
              ],
            ]
          : []),
        ['review', '독립 검토 요청', newHelper],
        ['bolt', 'AI 브리핑 요청', () => monitor.briefDialog(false)],
        ['settings', '개입 설정', monitor.settingsDialog],
        ['settings', '환경 및 기록 설정', settings],
        ...(!example ? [['x', '현재 프로젝트 닫기', () => api.closeWork()]] : []),
      ])
        add('현재 프로젝트 명령', mark, label, key || '', f);
      if (!choices.length) list.append(node('p', '', '일치하는 업무가 없습니다.'));
      list.scrollTop = 0;
      select(0);
    }
    input.oninput = fill;
    input.onkeydown = (e) => {
      if (e.isComposing || !choices.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        select((cursor + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        choices[cursor].click();
      }
    };
    function summary() {
      const n = snapshot.items.reduce((sum, p) => sum + p.reserved, 0);
      const count = snapshot.items.filter((p) => p.briefing).length;
      const important = snapshot.items.filter((p) => p.rank <= 2).length;
      banner.replaceChildren(
        node('span', '', '먼저 확인 ' + important + '건'),
        node('span', '', '예약 ' + n + '회 · 브리핑 중 ' + count + '건')
      );
      if (n || count) {
        const pause = button(
          '전체 예약 해제',
          async () => {
            if (await api.pauseAll()) {
              close();
              tell('전체 예약 해제 · 이미 실행한 독립 검토와 위임 작업은 계속됩니다.');
            }
          },
          'stopAll'
        );
        banner.append(pause);
      }
    }
    banner.refresh = summary;
    summary();
    modal('업무 전환', [input, banner, list, help]);
    list.refresh = () => {
      const old = choices[cursor]?.dataset.key;
      const scroll = list.scrollTop;
      fill();
      const match = choices.findIndex((b) => b.dataset.key === old);
      if (match >= 0) {
        list.scrollTop = scroll;
        select(match);
      }
    };
    fill();
    input.focus();
  }
  on('taskNew', () => taskForm());
  on('openMore', openFolder);
  on('workMenu', palette);
  on('workQuota', palette);
  on('returnInfo', recap);
  $('dialog').addEventListener('close', () => {
    if (!$('dialog').open && state && !workspace.hidden && !main.hidden && tab === 'web')
      safe(() => api.reveal?.(bounds()))();
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (!state || e.isComposing || !e.ctrlKey || e.altKey || $('dialog').open) return;
      if (
        (e.code === 'KeyK' && !e.shiftKey && !e.target.closest?.('#console,textarea,input')) ||
        (e.shiftKey && e.code === 'KeyP')
      ) {
        e.preventDefault();
        e.stopPropagation();
        palette();
      }
    },
    true
  );
  function keyHint() {
    $('workMenu').querySelector('kbd').textContent = document.activeElement?.closest?.(
      '#console,input,textarea'
    )
      ? 'Ctrl ⇧ P'
      : 'Ctrl K';
  }
  document.addEventListener('focusin', keyHint);
  document.addEventListener('focusout', () => requestAnimationFrame(keyHint));
  return { bind, update, fetchList, palette, mock, taskForm, recap, headerLabel };
})();
