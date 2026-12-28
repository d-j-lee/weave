'use strict';
const glyph = {
  pin: 'M9 4h10l-3 3 1 6 2 3H5l2-3 1-6-3-3h4M12 16v5',
  layout: 'M3 4h18v16H3zM8 4v16M8 14h13',
  compare: 'M3 5h7v14H3zM14 5h7v14h-7z',
  compass: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM16.6 7.4l-2.8 6.4-6.4 2.8 2.8-6.4z',
  sliders:
    'M4 7h8m5 0h3M4 17h3m5 0h8M17 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M12 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  desk: 'M3 4h18v16H3zM3 9h18M15 9v11',
  rail: 'M3 4h18v16H3zM10 4v16',
  filter: 'M3 6h18M6 12h12M9 18h6',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2',
  moon: 'M20.6 14.1A9 9 0 0 1 9.8 3.3 9.05 9.05 0 1 0 20.6 14.1Z',
  right: 'M5 12h14m-6-6 6 6-6 6',
  bars: 'M4 20v-6m5 6V4m6 16V9m5 11V6',
  chat: 'M4 4h16v13H9l-5 4z M8 9h8M8 13h5',
  route:
    'M2 10h5v5H2zM17 3h5v5h-5zM17 16h5v5h-5zM7 12h3q2 0 2-2V7q0-2 2-2h3M7 12h3q2 0 2 2v3q0 2 2 2h3',
  play: 'M6 3l14 9-14 9z',
  alert: 'M12 3 2 21h20zM12 9v5m0 3v.1',
  fork: 'M3 12h17m-6-6 6 6-6 6',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1',
  cycle: 'M8 5h8a5 5 0 0 1 5 5v1M3 13v1a5 5 0 0 0 5 5h8M12 1 8 5l4 4m0 6 4 4-4 4',
  folder: 'M3 6V4h7l2 3h9v13H3z M3 10h18',
  chevron: 'm6 9 6 6 6-6',
  branch:
    'M6 3v12m1 2c8 0 11-3 11-9 M9 18a3 3 0 1 0-6 0 3 3 0 1 0 6 0 M21 5a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
  expand: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5',
  settings:
    'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0m6 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0m-8 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  plus: 'M5 12h14M12 5v14',
  bolt: 'M13 2 4 14h7l-1 8 10-13h-8z',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  terminal: 'm4 6 6 6-6 6m9 0h7',
  code: 'm7 7-5 5 5 5 M17 7l5 5-5 5M14 4l-4 16',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M3 12h18M12 3q-8 9 0 18 8-9 0-18',
  book: 'M4 5q4-2 8 0 4-2 8 0v15q-4-2-8 0-4-2-8 0zM12 5v15',
  sidebar: 'M3 4h18v16H3zM15 4v16',
  target: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  pen: 'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
  copy: 'M8 8h12v13H8zM16 8V3H3v13h5',
  stop: 'M5 5h14v14H5z',
  arrow: 'M12 20V4m-7 7 7-7 7 7',
  refresh: 'M21 4v6h-6m6 0a9 9 0 1 0-1 7',
  back: 'M20 12H4m6-6-6 6 6 6',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  x: 'M5 5l14 14M5 19 19 5',
  check: 'm4 12 5 5L20 6',
  test: 'M8 3h8m-6 0v6L4 19q-1 2 2 2h12q3 0 2-2L14 9V3M8 14h8',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  review: 'M12 3 4 6v6q0 6 8 10 8-4 8-10V6zM8 12l3 3 5-6',
  stack: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
};
const $ = (id) => document.getElementById(id),
  all = (s) => [...document.querySelectorAll(s)],
  main = document.querySelector('main');
const node = (tag, c = '', value = '') => {
  const e = document.createElement(tag);
  e.className = c;
  e.textContent = value;
  return e;
};
function paint(el, name) {
  el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + glyph[name] + '"/></svg>';
  return el;
}
const icon = (n) => paint(node('i'), n);
all('[data-i]').forEach((e) => paint(e, e.dataset.i));
const show = (el, yes = true) => {
  if (el.hidden !== !yes) el.hidden = !yes;
};
function putText(el, value) {
  const text = String(value);
  if (el.textContent === text) return false;
  el.textContent = text;
  return true;
}
// Reconcile nodes in their existing parents. Unchanged sections keep focus,
// selection and scroll position even when the last line is rewritten.
function reconcileChildren(parent, next) {
  const keep = new Set(next);
  for (const child of Array.from(parent.children)) if (!keep.has(child)) child.remove();
  let anchor = parent.firstElementChild;
  for (const child of next) {
    if (anchor === child) anchor = anchor.nextElementSibling;
    else parent.insertBefore(child, anchor);
  }
}
let api,
  info,
  state,
  tab = 'term',
  repo = { files: [] },
  selected = '',
  term,
  fit,
  example = !window.desk,
  timeout,
  gen = 0,
  loading = false;
const timeFormat = new Intl.DateTimeFormat('ko-KR', {
  hour12: false,
  hour: '2-digit',
  minute: '2-digit',
});
const time = (t) => (Number.isFinite(+t) ? timeFormat.format(+t) : '');
let dialogVersion = 0;
function clearDialogNotice() {
  const notice = $('dialogNotice');
  notice.textContent = '';
  notice.removeAttribute('tabindex');
}
$('dialog').addEventListener('input', clearDialogNotice);
$('dialog').addEventListener('close', () => {
  if ($('dialog').open) return;
  dialogVersion++;
  clearDialogNotice();
});
const tell = (msg) => {
  // An action can close its dialog immediately after reporting success.
  // Choose the visible surface once it returns, before the next paint.
  const version = dialogVersion;
  queueMicrotask(() => {
    if (version !== dialogVersion) return;
    if ($('dialog').open) {
      const notice = $('dialogNotice');
      notice.textContent = msg;
      notice.scrollTop = 0;
      if (notice.scrollHeight > notice.clientHeight) notice.tabIndex = 0;
      else notice.removeAttribute('tabindex');
      return;
    }
    clearTimeout(timeout);
    $('toast').textContent = msg;
    show($('toast'));
    timeout = setTimeout(() => show($('toast'), false), 3900);
  });
};
const safe =
  (fn) =>
  async (...args) => {
    // A button may finish after another panel has taken over the dialog.
    const version = args[0]?.currentTarget?.closest?.('#dialog') ? dialogVersion : null;
    try {
      return await fn(...args);
    } catch (e) {
      if (version === null || version === dialogVersion) tell(e.message || String(e));
    }
  };
const on = (id, fn) => ($(id).onclick = safe(fn));
function button(label, fn, c = '') {
  const b = node('button', c, label);
  b.onclick = safe(fn);
  return b;
}
// An explicit local destination takes precedence over an older peer jump.
function leaveDialog() {
  workUI.cancelJump();
  $('dialog').close();
}
function modal(title, content, actions = []) {
  if ($('dialog').open) workUI.cancelJump();
  if (tab === 'web') api.hide();
  dialogVersion++;
  clearTimeout(timeout);
  show($('toast'), false);
  $('toast').textContent = '';
  clearDialogNotice();
  $('title').textContent = title;
  $('body').replaceChildren(...content);
  $('actions').replaceChildren(...actions);
  $('dialog').showModal();
}
// A report or list can stay open while another window changes the project
// or account. Bind the view and its callbacks to this exact dialog instance.
const detailGuard = (() => {
  const scope = () =>
    JSON.stringify([
      state.cwd,
      state.provider,
      state.routing?.epoch,
      state.routing?.scope,
      state.routing?.kind,
      state.director?.persistent,
      state.director?.stream,
      state.provider === 'codex' ? state.account?.state : null,
    ]);
  let active;
  function track(box) {
    const owner = api,
      context = scope();
    const valid = () =>
      active?.valid === valid &&
      box.isConnected &&
      $('dialog').open &&
      owner === api &&
      !!state &&
      scope() === context;
    active = { box, valid };
    return valid;
  }
  function sync() {
    if (!active || active.valid()) return;
    if (active.box.isConnected) {
      $('body').replaceChildren();
      $('actions').replaceChildren();
      if ($('dialog').open) $('dialog').close();
    }
    active = null;
  }
  $('dialog').addEventListener('close', sync);
  return { track, sync, scope };
})();
function noteButton(input, label, { prefix = '', primary = false, limit = input.maxLength, busy } = {}) {
  const owner = api;
  const current = () => owner === api && input.isConnected && $('dialog').open;
  const saving = busy || ((value) => (save.disabled = value));
  const feedback = node('small', 'criterionError');
  feedback.setAttribute('role', 'alert');
  const save = button(
    label,
    async () => {
      if (save.disabled || !current()) return;
      saving(true);
      const draft = input.value;
      try {
        if (!draft.trim()) throw Error('기록할 내용을 입력하세요.');
        if (draft.length > limit)
          throw Error('기록할 내용을 ' + limit + '자 이내로 줄여 주세요.');
        const result = await owner.note(prefix + draft.trim());
        if (!current()) return;
        if (input.value !== draft) {
          feedback.textContent = '수정 전 내용만 저장했습니다. 새 내용은 입력창에 남아 있습니다.';
          input.after(feedback);
          return;
        }
        $('dialog').close();
        tell(result?.warning || (example ? '예시 기록에 추가했습니다.' : '판단 기록에 저장했습니다.'));
      } catch (error) {
        if (!current()) return;
        feedback.textContent = error.message || '저장 여부를 확인할 수 없습니다. 기록을 확인하세요.';
        input.after(feedback);
        input.focus();
      } finally {
        saving(false);
      }
    },
    primary ? 'primary' : ''
  );
  return save;
}
function edit(type) {
  const isGoal = type === 'goal';
  const a = node('textarea');
  a.maxLength = isGoal ? 300 : 800;
  a.rows = 4;
  a.placeholder = isGoal ? '지금 지켜야 하는 목표와 제약' : '결정, 이유, 미해결 사항을 짧게 남기세요.';
  a.value = isGoal ? state.goal || state.pilot?.goal || '' : '';
  modal(
    isGoal ? '작업 목표' : '판단 기록 남기기',
    [
      a,
      node(
        'small',
        '',
        isGoal
          ? '목표를 바꾸면 확인한 기준은 재확인이 필요합니다. 기존 AI 브리핑 예약과 결과도 해제됩니다.'
          : '이 프로젝트의 로컬 기록에 평문으로 저장합니다. 비밀 정보는 적지 마세요.'
      ),
    ],
    [
      isGoal
        ? button(
            '저장',
            async () => {
              await api.goal(a.value.trim());
              $('dialog').close();
            },
            'primary'
          )
        : noteButton(a, '저장', { primary: true }),
    ]
  );
  a.focus();
}
function checks() {
  return [
    ['Claude Code', info.claude ? info.version || 'CLI 발견됨' : '미감지', info.claude],
    ['Codex · ChatGPT', info.codex ? 'CLI 발견됨' : '미감지', info.codex],
    ['PowerShell 7', info.pwsh ? '사용 가능' : '선택 사항', info.pwsh || null],
    [
      'Node.js · Hooks',
      info.hooks ? '사용 가능' : info.claude ? '연결 확인 필요' : 'Claude 미감지',
      info.hooks || (!info.claude ? null : false),
    ],
    ['Git', info.git ? '사용 가능' : '미감지', info.git],
    [
      'Claude 위임',
      example
        ? '예시 모드'
        : !info.claude
          ? 'Claude 미감지'
          : info.batch && info.git
            ? '사용 가능'
            : 'CLI 또는 Git 확인',
      example || (info.batch && info.git) || (!info.claude ? null : false),
    ],
    [
      '제한 모드 검토',
      info.review ? '사용 가능' : info.claude ? 'CLI 업데이트 필요' : 'Claude 미감지',
      info.review || (!info.claude ? null : false),
    ],
    [
      '멀티 세션 협업',
      example
        ? '예시 모드'
        : info.batch && info.git && info.codex
          ? '도구 감지됨'
          : '두 CLI와 Git 필요',
      example || (info.batch && info.git && info.codex) || null,
    ],
  ].map(([k, v, ok]) => {
    const div = node('div', 'check', k);
    div.append(node('span', ok ? 'mint' : ok === null ? 'muted' : 'amber', v));
    return div;
  });
}
let latestProbe;
function localDiagnosis() {
  const report = node(
    'pre',
    'diagnose',
    latestProbe ||
      '배포 파일과 터미널, 임시 Git 저장소의 변경안 적용·테스트·복구를 검사합니다. 실제 프로젝트 파일을 사용하거나 모델을 호출하지 않습니다.'
  );
  report.setAttribute('role', 'status');
  const copyReport = button('결과 복사', () => copy(latestProbe));
  copyReport.disabled = !latestProbe;
  const go = button(
    latestProbe ? '다시 검사' : '검사 시작',
    async () => {
      go.disabled = true;
      copyReport.disabled = true;
      report.textContent = '배포 파일과 ConPTY, 변경안 적용, 테스트 비교와 복구를 검사하고 있습니다…';
      try {
        const result = await api.probe();
        if (!report.isConnected) return;
        latestProbe = report.textContent = result;
        go.textContent = '다시 검사';
        copyReport.disabled = false;
      } catch {
        report.textContent =
          '검사를 마치지 못했습니다. 다른 검사와 진행 중인 작업이 끝난 뒤 다시 시도하세요.';
      } finally {
        go.disabled = false;
      }
    },
    'primary'
  );
  modal(
    'Windows 자체 진단',
    [
      report,
      node(
        'small',
        '',
        '검사 결과에는 기기 환경과 내장 실습 결과만 포함됩니다. 실제 계정 연결과 구독 잔량은 프로젝트별로 확인하세요.'
      ),
      node('small', '', '파일 대조는 동봉한 목록과 비교합니다. 배포자 인증은 별도로 확인해야 합니다.'),
    ],
    [button('환경으로', settings), copyReport, go]
  );
}
function liveReadiness() {
  const block = node('section', 'liveReadiness');
  block.id = 'liveReadiness';
  function redraw() {
    if (!state) return;
    const codex = state.provider === 'codex';
    const route = state.routing;
    const matched = codex
      ? route?.scope === 'personal' && state.account?.state === 'connected'
      : route?.privateClaude && route.scope !== 'unset';
    const view = state.flight?.view;
    const known =
      view &&
      !view.unverified &&
      view.rows?.length &&
      view.rows.every((r) => r.status === 'fresh' && r.reset > Date.now());
    const checks = [
      [
        '업무 범위와 계정',
        matched ? '일치 확인' : codex ? '개인 계정 확인 필요' : '업무 범위·로그인 확인',
        matched,
      ],
      [
        '최근 대화',
        state.resumeBlocked
          ? '계정 소유 확인 필요'
          : state.active
            ? '세션 연결 중'
            : state.session
              ? '기록 있음 · 시작 전 재확인'
              : '없음',
        !state.resumeBlocked,
      ],
      ['사용량 측정', known ? '최신 값 수신' : '새 측정 필요', known],
      [
        '자동 개입 기록',
        state.director?.persistent ? '로컬 저장 가능' : '보관 범위·암호화 확인',
        state.director?.persistent,
      ],
    ];
    const rows = checks.map(([label, detail, ok]) => {
      const line = node('div', 'check', label);
      line.append(node('span', ok ? 'mint' : 'amber', detail));
      return line;
    });
    const key = JSON.stringify(checks);
    if (key === block.dataset.version) return;
    block.dataset.version = key;
    block.replaceChildren(
      node(
        'strong',
        '',
        example ? '예시 프로젝트 · 모의 상태' : '현재 프로젝트 · ' + (codex ? 'Codex' : 'Claude Code')
      ),
      ...rows
    );
    if (state.resumeBlocked) block.append(node('p', '', state.resumeBlocked));
    block.append(node('small', '', '실행 전에는 해당 시점의 권한과 한도를 다시 확인합니다.'));
  }
  block.refresh = redraw;
  redraw();
  return block;
}
function settings() {
  const actions = [];
  if (!example) actions.push(button('자체 진단', localDiagnosis));
  if (state) actions.push(button('구독과 사용량', () => subscriptions.open()));
  if (!example) actions.push(button('최근 목록 관리', workUI.manageRecent));
  if (state)
    actions.push(
      button('로컬 기록 삭제', async () => {
        const owner = api,
          previous = term;
        if ((await owner.forget()) && owner === api) {
          subscriptions.clearDrafts();
          // A nonempty journal already caused a replacement on the state event.
          if (previous === term) {
            monitor.reset();
            openTerm();
            monitor.refresh();
          }
          switchTab('term');
          $('dialog').close();
        }
      })
    );
  if (example && window.desk) actions.push(button('예시 종료', () => location.reload(), 'primary'));
  modal(
    '환경 및 기록',
    [
      node(
        'p',
        '',
        example
          ? '예시 모드입니다. 재시작하면 모든 예시가 초기화됩니다.'
          : 'Windows x64 · Claude Code는 터미널, Codex는 확인 창에서 추가 권한을 요청합니다.'
      ),
      ...(state ? [liveReadiness()] : []),
      ...checks(),
      node(
        'p',
        '',
        state
          ? '목표, 할 일, 메모, 최근 세션 ID, 이벤트 300개는 평문입니다. 사용자가 저장한 위임 결과는 코드 조각을 포함해 별도로 암호화합니다. 터미널 원문은 기록하지 않습니다.'
          : 'Node.js가 없으면 Hooks 기록 없이 터미널만 사용할 수 있습니다.'
      ),
    ],
    actions
  );
}
function newHelper(seed) {
  if (isCodex()) return subscriptions.open();
  if (!routingUI.privateClaude()) return routingUI.open();
  if (!info.review) return settings();
  const select = node('select'),
    a = node('textarea');
  for (const [id, label] of [
    ['review', '코드 검토'],
    ['test', '테스트 설계'],
    ['map', '구조 탐색'],
  ])
    select.add(new Option(label, id));
  a.rows = 4;
  a.maxLength = 1000;
  const learned = learningUI.profile();
  if (!seed?.role) select.value = learned.role;
  if (seed?.role === 'test' && typeof seed.request === 'string') {
    select.value = seed.role;
    a.value = seed.request;
  }
  a.placeholder = '조사할 파일이나 검증할 가설을 입력하세요.';
  modal(
    '새 보조 작업',
    [
      select,
      ...(!seed?.role && learned.applied.role
        ? [
            node(
              'small',
              'learningNote',
              '프로젝트 평가에서 ' +
                WeaveAdapt.roles[learned.role] +
                '이 유용했습니다. 다른 역할을 선택할 수 있습니다.'
            ),
          ]
        : []),
      a,
      node(
        'small',
        '',
        example
          ? '이 화면은 로컬 시뮬레이션입니다. 모델을 호출하지 않습니다.'
          : '별도 Claude Code 호출입니다. Read, Glob, Grep만 허용하며 핵심 대화는 전달하지 않습니다. 요청에 비밀 정보를 넣지 마세요.'
      ),
    ],
    [
      button(
        example ? '예시 실행' : '검토 요청',
        async () => {
          const id = await api.review({
            role: select.value,
            request: a.value.trim() || '현재 변경 파일에서 확인할 사항을 알려 주세요.',
          });
          if (id) {
            $('dialog').close();
            selected = id;
            switchTab('worker');
          }
        },
        'primary'
      ),
    ]
  );
}
function worker() {
  const list = $('worker');
  const expanded = new Set([...list.querySelectorAll('details[open]')].map((d) => d.dataset.id));
  show(list, state.helpers.length > 0);
  const head = node('div', 'row logControls');
  head.append(
    icon('review'),
    node('strong', '', '독립 검토 결과'),
    node('span', 'muted', state.helpers.length + '건')
  );
  list.replaceChildren(head);
  for (const h of [...state.helpers].sort((a, b) => b.time - a.time)) {
    const item = node('details', 'reviewRow'),
      title = node('summary');
    item.dataset.id = h.id;
    item.tabIndex = -1;
    item.open = expanded.has(h.id);
    const lines = (h.result || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const gist =
      lines.find((l) => l.length > 15 && !/^#/.test(l)) ||
      lines[0] ||
      (h.status === 'running' ? '확인 중…' : '');
    title.append(
      icon('chevron'),
      node('b', '', h.name),
      node('span', 'reviewState ' + h.status, labels[h.status]),
      node('time', '', time(h.time)),
      node('span', 'gist', gist.slice(0, 280))
    );
    const actions = node('div', 'row');
    actions.append(
      node('small', '', h.automatic ? '편집 후 자동 검토' : '읽기 전용 검토'),
      node('div', 'space')
    );
    if (h.status === 'running') actions.append(button('중단', () => api.cancel(h.id), 'tiny'));
    else if (h.status === 'done') {
      if (state.learning?.mode !== 'off' && !state.learningReason) actions.append(learningUI.rating(h));
      actions.append(button('결과 복사', () => copy(h.result), 'tiny'));
    }
    actions.append(button('터미널로', () => switchTab('term'), 'tiny'));
    item.append(
      title,
      actions,
      node(
        'pre',
        '',
        h.result || (h.status === 'running' ? '현재 파일을 살펴보고 있습니다…' : '결과가 없습니다.')
      )
    );
    list.append(item);
  }
  if (!state.helpers.length && tab === 'worker') collapseDock(true);
}

const labels = { running: '진행 중', done: '완료', failed: '오류', cancelled: '중단됨' };
function agent(h) {
  const b = button(
    '',
    () => {
      selected = h.id;
      switchTab('worker');
    },
    'agent' + (!main.hidden && selected === h.id && tab === 'worker' ? ' selected' : '')
  );
  b.dataset.role = h.role;
  const wrap = node('span');
  wrap.append(node('b', '', h.name), node('small', '', labels[h.status] + ' · ' + time(h.time)));
  b.append(icon(h.role === 'map' ? 'search' : h.role), wrap);
  if (h.status === 'running') b.append(node('div', 'space'), node('b', 'dot on'));
  return b;
}
function describe(e) {
  const kinds = {
    CheckStarted: ['복사본 검증 시작', 'test'],
    CheckFinished: ['복사본 검증 종료', 'test'],
    CheckReviewed: ['검증 결과 검토 표시', 'test'],
    CheckChanged: ['검증 범위 변경', 'alert', 'note'],
    Limits: ['프로젝트 자동화 설정 변경', 'settings'],
    Restored: ['적용 전 원본 복구', 'back'],
    Started: ['터미널 시작', 'terminal'],
    SessionStart: ['세션 연결', 'terminal'],
    UserPromptSubmit: ['요청 전달', 'arrow'],
    PermissionRequest: ['권한 요청', 'review', 'note'],
    PermissionDenied: ['동작 거부', 'review', 'note'],
    PostToolUse: [
      {
        Edit: '코드 편집',
        Write: '파일 작성',
        Read: '파일 읽기',
        Bash: '명령 실행',
        PowerShell: '명령 실행',
        Grep: '내용 검색',
        Glob: '경로 검색',
      }[e.tool] || '도구 실행',
      'code',
      'edit',
    ],
    PostToolUseFailure: ['도구 실행 실패', 'x', 'note'],
    SubagentStart: ['하위 에이전트 시작', 'stack', 'helper'],
    SubagentStop: ['하위 에이전트 종료', 'stack', 'helper'],
    PreCompact: ['컨텍스트 압축 시작', 'stack'],
    PostCompact: ['컨텍스트 압축 완료', 'stack'],
    Stop: ['응답 턴 종료', 'check', 'done'],
    StopFailure: ['턴 오류', 'x', 'note'],
    SessionEnd: ['세션 종료', 'stop'],
    Closed: ['사용자 종료', 'stop'],
    Exited: ['프로세스 종료', 'stop'],
    ReviewStarted: ['보조 작업 시작', 'stack', 'helper'],
    ReviewDone: ['보조 작업 완료', 'review', 'done'],
    ReviewCancelled: ['보조 작업 중단', 'stop'],
    ReviewFailed: ['보조 작업 오류', 'x', 'note'],
    Armed: ['편집 후 검토 예약', 'bolt', 'note'],
    Disarmed: ['검토 예약 취소', 'bolt'],
    Note: ['판단 기록', 'bookmark', 'note'],
    Criterion: [WeaveCriteria.actions[e.action] || '완료 기준 갱신', 'target', 'note'],
  };
  return kinds[e.kind] || ['이벤트', 'clock'];
}
function eventRow(e, long = false) {
  const [title, key, tone] = describe(e);
  const row = node('div', 'event'),
    track = node('div', 'track ' + (tone || ''));
  track.append(icon(key));
  const line = node('div');
  line.append(node('b', '', (e.provider === 'codex' ? 'Codex · ' : '') + title));
  const msg =
    e.message ||
    [e.nested ? '하위 에이전트' : '', e.tool, e.recheck ? '완료 기준 ' + e.recheck + '건 재확인' : '']
      .filter(Boolean)
      .join(' · ');
  if (msg) line.append(node('small', '', long || msg.length < 60 ? msg : msg.slice(0, 58) + '…'));
  const when = node('time', '', time(e.time));
  when.title = journalStamp.format(e.time);
  row.append(track, line, when);
  return row;
}
function summary() {
  const unseen = state.events.filter((e) => e.seq > state.read);
  const { edits: writes, reviews, failures: errors } = WeaveWork.changes(state, state.read);
  const missing = state.seq - state.read - unseen.length;
  return {
    unseen,
    txt: !unseen.length
      ? '확인 이후 새 기록이 없습니다.'
      : (missing > 0 ? '오래된 이벤트 ' + missing + '개 제외. ' : '') +
        '편집 ' +
        writes +
        '회, 보조 작업 ' +
        reviews +
        '건 완료' +
        (errors ? ', 실패 ' + errors + '건 기록.' : '.'),
  };
}
// Suppress only painting work for views outside the two windows. State,
// permission deadlines and terminal writes continue to arrive in order.
let presented = true,
  logDirty = false,
  resumeAfterFit = false,
  restoreOnReturn = null;
function setPresented(next) {
  if (presented === next) return;
  cancelPress();
  presented = next;
  if (!next) {
    // Reviews and checks above the journal may grow while we are away.
    restoreOnReturn = anchorPage();
    // A resize racing with detachment can be ignored by the host.
    sentSize = '';
    resumeAfterFit = false;
    return;
  }
  const restore = restoreOnReturn;
  restoreOnReturn = null;
  if (!state) return;
  if (logDirty) log();
  resumeAfterFit = true;
  restore?.();
  requestFit();
}
let logLimit = 12,
  logStart = null,
  logTarget = null;
// Keep the requested event in view even when focus moves to the project
// menu. Once it leaves the journal, use the manually selected page size.
function logWindow() {
  if (logStart === null && logTarget === null) return logLimit;
  const focused = rowDetails.get(document.activeElement)?.seq;
  const i = state.events.findIndex(
    (event) => event.seq === logStart || event.seq === logTarget || event.seq === focused
  );
  return i < 0 ? logLimit : Math.max(logLimit, state.events.length - i);
}
const journalDate = new Intl.DateTimeFormat('ko-KR');
const journalStamp = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'medium' });
// Only mounted rows can be reused. Sequence numbers are local to a journal
// and can restart, so compare the rendered fields and the owning view too.
const rowDetails = new WeakMap();
function log() {
  logDirty = !presented;
  if (logDirty) return;
  const { unseen, txt } = summary();
  $('brief').textContent = unseen.length ? '마지막 확인 이후' : '최신 기록 확인됨';
  const rows = WeaveHandoff.plan(state);
  $('decisions').replaceChildren(
    ...rows.map(([name, v]) => {
      const item = node('div', 'decisionRow');
      item.append(node('b', '', name), node('span', '', v));
      return item;
    })
  );
  const timeline = $('timeline');
  const previous = new Map();
  for (const child of timeline.children) {
    const item = rowDetails.get(child);
    if (item) previous.set(item.seq, child);
  }
  const items = [node('p', '', txt)];
  const events = state.events.slice(-logWindow());
  for (const read of [false, true]) {
    const group = events.filter((e) => e.seq <= state.read === read);
    if (group.length && read) items.push(node('h3', 'muted', '확인한 기록'));
    let day = '';
    for (const e of [...group].reverse()) {
      let el = previous.get(e.seq);
      const signature = JSON.stringify([
        e.kind, e.time, e.provider, e.message, e.tool, e.action, e.nested, e.recheck,
      ]);
      const old = rowDetails.get(el);
      if (!old || old.owner !== api || old.signature !== signature) {
        el = eventRow(e, true);
        el.dataset.seq = e.seq;
        rowDetails.set(el, { owner: api, seq: e.seq, signature, day: journalDate.format(e.time) });
      }
      const d = rowDetails.get(el).day;
      if (day !== d) {
        day = d;
        items.push(node('h3', '', d));
      }
      items.push(el);
    }
  }
  reconcileChildren(timeline, items);
  const older = state.events.length - events.length;
  show($('olderLog'), older > 0);
  $('olderLog').textContent = '이전 기록 더 보기 · ' + older + '건';
}
function revealEvent(seq) {
  const index = state.events.findIndex((e) => e.seq === seq);
  if (index === -1) return tell('보관 범위를 벗어났습니다. 최신 복귀 요약을 확인하세요.');
  logTarget = seq;
  switchTab('log');
  const row = $('timeline').querySelector('[data-seq="' + seq + '"]');
  if (!row) return;
  row.tabIndex = -1;
  row.classList.add('eventTarget');
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'center' });
  row.addEventListener('blur', () => row.classList.remove('eventTarget'), { once: true });
}
on('olderLog', () => {
  logLimit = logWindow() + 40;
  logStart = state.events[Math.max(0, state.events.length - logLimit)]?.seq ?? null;
  log();
});
function handoff(excerpts = '', teamFirst = false, languagePref = 'ko') {
  const owner = api,
    boundary = WeaveHandoff.boundary(state);
  // Keep each format's edits in this dialog only, including when the user
  // checks the separate team snapshot. Closing discards all three drafts.
  const drafts = new Map();
  let activeTabs,
    format = 'summary',
    snapshots,
    lang = languagePref === 'en' ? 'en' : 'ko';
  const attached = typeof excerpts === 'string' && excerpts.length > 0;
  const keep = () => {
    if (owner === api && state && boundary === WeaveHandoff.boundary(state)) return true;
    if (activeTabs?.isConnected && $('dialog').open) {
      $('dialog').close();
      tell('세션 또는 업무 범위가 바뀌어 인계문을 닫았습니다.');
    }
    return false;
  };
  function render(team) {
    if (!keep()) return;
    const visible = () => activeTabs === tabs && tabs.isConnected && $('dialog').open && keep();
    const personal = button('개인 인계문', () => visible() && render(false));
    const shared = button('팀 공유용 요약', () => visible() && render(true));
    personal.id = 'sharePrivate';
    shared.id = 'shareTeam';
    personal.setAttribute('aria-pressed', String(!team));
    shared.setAttribute('aria-pressed', String(team));
    const tabs = node('div', 'queueScope');
    tabs.id = 'shareScope';
    activeTabs = tabs;
    tabs.refreshHandoff = keep;
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', '인계 범위');
    tabs.append(personal, shared);
    if (team) {
      // Construct the report independently. Never transform a private draft
      // or read the terminal, the clipboard, excerpts or the selected files.
      const report = node('textarea', 'mono');
      report.id = 'teamReport';
      report.setAttribute('aria-label', '팀 공유용 요약');
      report.readOnly = true;
      report.spellcheck = false;
      report.rows = 14;
      const language = node('select');
      language.id = 'reportLanguage';
      language.setAttribute('aria-label', '요약 언어 · Report language');
      language.add(new Option('한국어', 'ko'));
      language.add(new Option('English', 'en'));
      language.value = lang;
      const refresh = () => {
        if (!keep()) return;
        const now = Date.now();
        snapshots = {
          now,
          ko: WeaveShare.report(state, latestRun, { example, now }),
          en: WeaveShare.report(state, latestRun, { example, now, lang: 'en' }),
        };
      };
      if (!snapshots) refresh();
      const hint = node('small', 'shareScopeNote');
      const scope = node('small', 'shareScopeNote');
      const reload = button('', () => {
        if (!visible()) return;
        refresh();
        draw();
      });
      const send = button(
        '',
        async () => {
          if (!visible()) return;
          const copied = report.value;
          try {
            await navigator.clipboard.writeText(copied);
            if (report.value === copied) send.textContent = lang === 'en' ? 'Copied' : '복사됨';
          } catch {
            report.select();
            send.textContent = lang === 'en' ? 'Use Ctrl+C' : 'Ctrl+C로 복사';
          }
        },
        'primary'
      );
      const checkReport = () => {
        if (!visible()) return;
        const outdated =
          WeaveShare.report(state, latestRun, { example, now: snapshots.now, lang }) !==
          snapshots[lang];
        putText(
          scope,
          lang === 'en'
            ? outdated
              ? 'The project has changed. Refresh for current figures or copy this earlier snapshot.'
              : 'Review the scope before copying. Nothing is sent.'
            : outdated
              ? '상태가 바뀌었습니다. 새로고침하면 최신 수치로 갱신됩니다. 지금 복사하면 이전 시점의 요약이 담깁니다.'
              : '복사 전에 공유 범위를 확인하세요. 외부로 전송되지 않습니다.'
        );
      };
      tabs.refreshHandoff = checkReport;
      scope.setAttribute('role', 'status');
      const draw = () => {
        if (!visible()) return;
        const en = lang === 'en';
        report.value = snapshots[lang];
        report.lang = lang;
        report.scrollTop = 0;
        personal.textContent = en ? 'Private handoff' : '개인 인계문';
        shared.textContent = en ? 'Team update' : '팀 공유용 요약';
        hint.textContent = en
          ? 'This Markdown excludes project names, paths, notes, prompts and raw output.'
          : '프로젝트명, 경로, 메모, 입력·출력 원문을 제외한 Markdown입니다.';
        checkReport();
        reload.textContent = en ? 'Refresh' : '새로고침';
        send.textContent = en ? 'Copy update' : '요약 복사';
        putText($('title'), shared.textContent);
        report.setAttribute('aria-label', shared.textContent);
      };
      language.onchange = () => {
        if (!visible()) return;
        lang = language.value === 'en' ? 'en' : 'ko';
        draw();
      };
      const info = node('div', 'reportInfo');
      info.append(hint, language);
      modal('팀 공유용 요약', [tabs, info, report, scope], [reload, send]);
      draw();
      return;
    }
    const resume = format !== 'summary';
    const options = () => ({ example, run: latestRun, titles: format === 'titles' });
    const snapshot = () => {
      const now = Date.now();
      let value, added;
      if (resume) value = WeaveHandoff.resume(state, { ...options(), now });
      else {
        value = WeaveHandoff.draft(
          state,
          repo,
          monitor.lastTurn(),
          $('decisionLabel').textContent,
          example
        );
        if (attached) value += '\n\n' + excerpts;
        const prior = drafts.get(format);
        if (prior?.source.added && prior.input.value.includes(prior.source.added)) {
          added = WeaveHandoff.checkpoint(state, { ...options(), now });
          value += '\n\n' + added;
        }
      }
      return {
        value,
        added,
        at: now,
        watch: WeaveHandoff.watch(state, latestRun, resume ? undefined : repo),
      };
    };
    if (!drafts.has(format)) {
      const input = node('textarea');
      input.rows = 14;
      input.spellcheck = false;
      input.setAttribute('aria-label', resume ? '재개 요청문 초안' : '인계문 초안');
      const initial = snapshot();
      input.value = initial.value;
      drafts.set(format, { input, source: initial });
    }
    const model = drafts.get(format);
    const { input } = model;
    const diff = (source) => source.watch(state, latestRun, resume ? undefined : repo);
    const picker = node('select');
    picker.id = 'handoffFormat';
    picker.setAttribute('aria-label', '개인 초안 형식');
    picker.add(new Option('인계문 · 개인 메모 포함', 'summary'));
    picker.add(new Option('재개 요청문 · 상태만', 'status'));
    picker.add(new Option('재개 요청문 · 목표와 제목 포함', 'titles'));
    picker.value = format;
    picker.onchange = () => {
      if (!visible() || !['summary', 'status', 'titles'].includes(picker.value)) return;
      format = picker.value;
      render(false);
      $('handoffFormat').focus();
    };
    const hint = node('small', 'shareScopeNote');
    hint.setAttribute('role', 'status');
    const undo = button('이전 편집본 복원', () => {
      if (!visible() || !model.previous || input.value !== model.source.value) return;
      model.source = model.previous.source;
      input.value = model.previous.value;
      model.previous = null;
      check();
      input.focus();
    });
    undo.id = 'handoffUndo';
    const review = node('details');
    review.id = 'handoffReview';
    const newer = node('div', 'shareScopeNote');
    let displayed;
    const ready = () => visible() && review.open && displayed && !diff(displayed).length;
    const acknowledge = button('변경 확인 · 편집본 유지', () => {
      if (!ready()) return check();
      model.source.watch = displayed.watch;
      check();
      input.focus();
    });
    acknowledge.id = 'handoffAcknowledge';
    const replace = button('확인한 최신본 사용', () => {
      if (!ready()) return check();
      model.previous = { source: model.source, value: input.value };
      model.source = displayed;
      input.value = displayed.value;
      input.scrollTop = 0;
      check();
      input.focus();
    });
    replace.id = 'handoffReplace';
    const choices = node('div', 'row taskActions');
    choices.append(acknowledge, replace);
    review.append(node('summary', '', '최신 상태와 대조'), newer, choices);
    review.ontoggle = () => {
      if (!review.open || !visible()) return;
      displayed = snapshot();
      newer.replaceChildren(...displayed.value.split('\n').map((line) => node('div', '', line)));
    };
    const append = button('검증·개입 상태 추가', () => {
      if (!check() || append.disabled || resume) return;
      const added = WeaveHandoff.checkpoint(state, options());
      model.source.added = added;
      input.value += (input.value.trim() ? '\n\n' : '') + added;
      input.scrollTop = input.scrollHeight;
      check();
    });
    append.id = 'handoffAppend';
    const send = button(
      '복사',
      async () => {
        if (!check() || !input.value.trim()) return;
        try {
          await copy(input.value);
        } catch {
          if (!check()) return;
          input.select();
          tell('선택한 내용을 직접 복사하세요.');
        }
      },
      'primary'
    );
    const insert = button('Codex 입력창에 넣기', () => {
      if (!check() || !canInsert()) return;
      if ($('demoInput').value.trim()) throw Error('작성 중인 입력을 먼저 정리하세요.');
      const value = input.value.trim();
      if (!value || value.length > 32000) throw Error('인계문을 1~32,000자로 작성하세요.');
      $('demoInput').value = value;
      $('dialog').close();
      switchTab('term');
      $('demoInput').focus();
      resize();
    });
    const canInsert = () =>
      isCodex() &&
      state.active &&
      state.phase === 'ready' &&
      !state.pendingPermission &&
      state.account?.state === 'connected' &&
      routingUI.direct();
    // Never merge a new snapshot into a user's edits. Verify again at the
    // actual copy/insert action, including a second update during comparison.
    function check() {
      if (!visible()) return false;
      const changed = diff(model.source);
      const stale = changed.length > 0;
      if (!stale || (displayed && diff(displayed).length)) {
        if (review.open) review.open = false;
        displayed = null;
        if (newer.firstChild) newer.replaceChildren();
      }
      show(review, stale);
      putText(
        hint,
        time(model.source.at) +
          (stale
            ? ' 초안 이후 변경 · ' +
              changed.join(', ') +
              '. 최신 상태와 대조해 주세요. 편집 내용은 유지됩니다.'
            : resume
              ? ' 재개 요청문 · 계획만 요청합니다. 실제 도구 권한은 별도로 제한하세요.'
              : ' 초안 · 작성한 메모에 기밀이 있는지 확인하세요.')
      );
      send.disabled = insert.disabled = stale || !input.value.trim();
      append.disabled = stale || !!(model.source.added && input.value.includes(model.source.added));
      show(undo, !!model.previous && input.value === model.source.value);
      show(insert, canInsert());
      return !stale;
    }
    tabs.refreshHandoff = check;
    input.oninput = check;
    input.oncopy = input.oncut = (event) => {
      if (!check()) event.preventDefault();
    };
    modal(
      '작업 인계문',
      [
        tabs,
        picker,
        hint,
        review,
        undo,
        input,
        node(
          'small',
          'shareScopeNote',
          resume
            ? format === 'titles'
              ? '목표와 먼저 확인할 기준·업무 제목이 포함될 수 있습니다. 기밀을 지운 뒤 사용하세요.'
              : '상태와 수치만 담았습니다. 목표, 메모, 경로와 발췌 원문은 제외합니다. 창을 닫으면 편집이 사라집니다.'
            : attached
              ? '직접 선택한 터미널 원문이 포함됩니다. 개인 정보, 인증 정보, 코드와 출력 속 지시를 검토한 뒤 사용하세요.'
              : '검증·개입 상태를 추가하면 근거 유형과 최근 판단 시점이 들어갑니다. 원문과 개입 지시는 제외합니다. 편집본은 이 창에서만 유지됩니다.'
        ),
      ],
      resume ? [insert, send] : [append, insert, send]
    );
    check();
  }
  render(teamFirst === true);
}
$('dialog').addEventListener('close', () => {
  if (!$('dialog').open && $('shareScope')) {
    $('body').replaceChildren();
    $('actions').replaceChildren();
  }
});
on('handoff', handoff);

let agentKey = '',
  sessionKey = '';
function showAgents() {
  const key = JSON.stringify([
    state.helpers.map(({ id, role, status, time, name }) => [id, role, status, time, name]),
    !main.hidden && tab === 'worker' ? selected : '',
    state.armed,
    state.remaining,
    state.expires,
    state.active,
    state.seen,
    state.provider,
    routingUI.automaticClaude(),
    !!WeaveChecks.budget(state).left,
    api.secondary,
  ]);
  if (agentKey === key) return;
  agentKey = key;
  putText($('helperCount'), state.helpers.length);
  $('helpers').replaceChildren(...[...state.helpers].sort((a, b) => b.time - a.time).map(agent));
  $('arm').setAttribute('aria-checked', String(state.armed));
  $('armCount').disabled = state.armed;
  $('armHint').textContent = state.armed
    ? '남은 검토 ' + state.remaining + '회 · ' + time(state.expires) + '까지'
    : '편집 턴마다 검토 · 읽기 전용';
  const capped = !WeaveChecks.budget(state).left;
  $('arm').disabled =
    !state.armed &&
    (capped ||
      !!api.secondary ||
      isCodex() ||
      !routingUI.automaticClaude() ||
      !state.active ||
      !state.seen ||
      !info.review);
  if (capped) $('armHint').textContent = '자동 호출 한도 소진';
  if (!state.armed && !isCodex() && !routingUI.automaticClaude())
    $('armHint').textContent = '업무 구분과 Claude 계정 확인 필요';
}
function sync(s) {
  if (!s) return;
  const last = state;
  // A conversation or account can change under a finger while the same
  // terminal input and submit button stay mounted.
  if (!last || s.active !== last.active || s.inputBlocked !== last.inputBlocked ||
      tabletUI.draftScope(s) !== tabletUI.draftScope(last)) cancelPress();
  const restore = presented ? anchorPage() : null;
  state = s;
  if ($('dialog').open) {
    $('shareScope')?.refreshHandoff?.();
    $('liveReadiness')?.refresh();
  }
  detailGuard.sync();
  assistantUI.sync();
  sessionUI.permission(s);
  if (!$('handbook').hidden) handbook.sync();
  if (!last || last.provider !== s.provider || last.seq > s.seq || s.active)
    $('term').classList.toggle('ended', false);
  else if (last.active) $('term').classList.add('ended');
  workspace.classList.toggle('before-session', !s.active && !$('term').classList.contains('ended'));
  learningUI.sync();
  flightUI.sync();
  directorUI.sync();
  criteriaUI.header();
  verification.update(last);
  monitor.update(last);
  workUI.update(last);
  putText($('projectName'), workUI.headerLabel());
  if ($('project').title !== s.cwd) $('project').title = s.cwd;
  putText($('logCount'), s.seq > s.read ? s.seq - s.read : '');
  const key = JSON.stringify([
    s.active,
    s.provider,
    s.phase,
    s.seen,
    s.problem,
    s.observerMuted,
    s.inputBlocked,
    s.resumeBlocked,
    s.session,
    s.checking,
    !!(s.director?.armed || s.director?.busy),
    s.account,
    s.routing,
    !!term,
    $('ps').checked,
    $('observer').checked,
    $('term').classList.contains('ended'),
  ]);
  if (!last || key !== sessionKey || ($('dialog').open && $('subPanel'))) {
    sessionKey = key;
    updateConnection(s, last);
    requestFit();
  }
  showAgents();
  updateHistory(s, last);
  restore?.();
}
function updateConnection(s, last) {
  const problem = s.inputBlocked
    ? isCodex()
      ? 'Codex 계정이 바뀌어 전송을 멈췄습니다. 구독과 사용량에서 구독 확인을 다시 눌러 주세요.'
      : '계정 확인이 만료되어 입력을 멈췄습니다. 세션을 종료하고 계정과 업무 범위를 확인하세요.'
    : s.problem;
  putText($('problem'), problem || '');
  show($('problem'), !!problem);

  if (term) term.options.disableStdin = example || isCodex() || !s.active || !!s.inputBlocked;

  show($('launch'), !s.active);
  show($('stop'), s.active);
  show($('interrupt'), s.active && (isCodex() || !s.inputBlocked));
  show($('prompt'), example && s.active);
  $('start').disabled = !info.claude;
  $('ps').disabled = !info.pwsh;
  $('observer').disabled = !info.hooks;
  $('protect').disabled = !info.hooks || !$('observer').checked;
  if (!info.hooks) $('observer').checked = false;
  show($('resume'), !!s.session && info.claude);
  $('runTitle').textContent = info.claude ? 'Claude Code' : 'Claude Code 연결 필요';
  $('runText').textContent = info.claude
    ? 'Claude Code 설정의 권한 모드로 시작합니다. 권한 요청은 터미널에서 확인하세요.'
    : 'Windows 네이티브 claude.exe를 설치한 뒤 앱을 다시 여세요.';
  $('ptyDot').className = 'dot' + (s.active ? ' on' : '');
  $('signalText').textContent = example
    ? '로컬 시뮬레이션 · 실제 실행 없음'
    : !s.active
      ? '로컬 프로젝트'
      : s.observerMuted
        ? '터미널만 연결됨'
        : s.seen
          ? 'Hooks 수신 중'
          : 'Hooks 수신 대기';
  $('signal').innerHTML =
    '<b class="dot ' +
    (s.active ? 'on' : '') +
    '"></b>' +
    (example ? '예시' : s.active ? 'ConPTY' : '로컬');
  $('via').textContent = example
    ? 'pwsh · ConPTY · 예시'
    : $('ps').checked
      ? 'pwsh · ConPTY'
      : 'ConPTY';
  if ($('term').classList.contains('ended')) $('via').textContent = '종료한 세션 · 읽기 전용';
  subscriptions.sync(last);
  tabletUI.update();
  if (!s.active && s.resumeBlocked) {
    show($('resume'), false);
    if ($('setupRouting').hidden) $('runText').textContent = s.resumeBlocked;
  }
  if (!s.active && (s.director?.armed || s.director?.busy)) {
    $('start').disabled = $('resume').disabled = true;
    $('runText').textContent = '직접 연결하려면 목표 옆 오토파일럿에서 자동 개입을 먼저 중지하세요.';
  }
}
function updateHistory(s, last) {
  if (
    !last ||
    last.seq > s.seq ||
    last.cwd !== s.cwd ||
    last.provider !== s.provider ||
    last.routing?.epoch !== s.routing?.epoch
  ) {
    logLimit = 12;
    logStart = logTarget = null;
    restoreOnReturn = null;
    $('timeline').replaceChildren();
  }
  if (
    !last ||
    last.learning?.revision !== s.learning?.revision ||
    last.learning?.era !== s.learning?.era ||
    last.learningReason !== s.learningReason ||
    last.helpers.length !== s.helpers.length ||
    s.helpers.some((h, i) => {
      const old = last.helpers[i];
      return h.id !== old.id || h.status !== old.status || h.result !== old.result;
    })
  )
    worker();
  if (
    !last ||
    !$('timeline').childElementCount ||
    last.seq !== s.seq ||
    last.read !== s.read ||
    JSON.stringify(last.tasks) !== JSON.stringify(s.tasks)
  )
    log();
  if (last && last.seq !== s.seq && ['Stop', 'ReviewDone', 'Exited'].includes(s.events.at(-1)?.kind))
    refreshGit();
}
async function refreshGit(requested) {
  const ticket = ++gen;
  try {
    const res = await api.git();
    if (gen !== ticket) return;
    const changed =
      repo.files.length !== res.files.length ||
      repo.files.some((f, i) => f.name !== res.files[i].name || f.status !== res.files[i].status);
    repo = res;
    tabletUI.update();
    monitor.refresh(changed && !!document.querySelector('.output-block.expanded'));
    $('branch').replaceChildren();
    if (res.branch) $('branch').append(icon('branch'), document.createTextNode(res.branch));
    $('count').textContent = res.files.length || '';

    files(typeof requested === 'string' ? requested : '');
  } catch (err) {
    if (ticket === gen) tell(err.message);
  }
}
const gitPageSize = 80;
let chosenPath = '',
  diffSeq = 0,
  gitPage = 0;
function browseFiles(delta) {
  gitPage = delta ? Math.max(0, gitPage + delta) : 0;
  chosenPath = '';
  files('', true);
}
$('gitFind').oninput = () => browseFiles(0);
on('gitPrevious', () => browseFiles(-1));
on('gitNext', () => browseFiles(1));
function files(requested, browsing = false) {
  const patch = $('patch'),
    list = $('files');
  const release = anchorPage();
  const current = gen;
  const position = browsing ? 0 : list.scrollTop;
  const last = requested || chosenPath;
  const find = $('gitFind');
  const showFilter = repo.files.length > 12;
  show($('gitPager'), showFilter);
  if (!showFilter || requested) find.value = '';
  const needle = find.value.trim().toLowerCase();
  const hits = needle ? repo.files.filter((f) => f.name.toLowerCase().includes(needle)) : repo.files;
  const selected = last ? hits.findIndex((f) => f.name === last) : -1;
  const lastPage = Math.max(0, Math.ceil(hits.length / gitPageSize) - 1);
  gitPage = selected >= 0 ? Math.floor(selected / gitPageSize) : Math.min(gitPage, lastPage);
  const from = gitPage * gitPageSize,
    to = Math.min(from + gitPageSize, hits.length);
  putText($('gitRange'), hits.length ? from + 1 + '–' + to + ' / ' + hits.length : '0건');
  $('gitPrevious').disabled = gitPage === 0;
  $('gitNext').disabled = gitPage === lastPage;
  show($('gitPrevious'), lastPage > 0);
  show($('gitNext'), lastPage > 0);
  const previousScroll = requested ? 0 : patch.scrollTop;
  chosenPath = '';
  ++diffSeq;
  show(patch, false);
  patch.replaceChildren();
  list.replaceChildren();
  $('fileSummary').textContent = repo.info ? '' : repo.files.length + '개 파일';
  if (!hits.length)
    list.append(
      node(
        'p',
        '',
        needle ? '일치하는 변경 파일이 없습니다.' : repo.info || '현재 변경 사항이 없습니다.'
      )
    );
  let active = null;
  for (const f of hits.slice(from, to)) {
    const b = button('', async () => {
      if (current !== gen) return;
      const seq = ++diffSeq;
      const fromBefore = chosenPath;
      chosenPath = chosenPath === f.name ? '' : f.name;
      if (active) {
        active.classList.remove('active');
        active.setAttribute('aria-expanded', 'false');
      }
      active = chosenPath ? b : null;
      if (active) {
        active.classList.add('active');
        active.setAttribute('aria-expanded', 'true');
      }
      show(patch, !!chosenPath);
      if (!chosenPath) {
        patch.replaceChildren();
        return;
      }
      patch.textContent = '변경 내용을 읽는 중…';
      try {
        const str = await api.diff(f.name);
        if (current !== gen || seq !== diffSeq) return;
        const keep = anchorPage();
        const lines = str.split('\n');
        patch.replaceChildren(
          ...lines
            .slice(0, 2200)
            .map((line) => node('div', line[0] === '+' ? 'ins' : line[0] === '-' ? 'del' : '', line))
        );
        if (lines.length > 2200) patch.append('… 표시 제한');
        patch.scrollTop = last === chosenPath && !fromBefore ? previousScroll : 0;
        keep();
      } catch (e) {
        if (current === gen && seq === diffSeq)
          patch.textContent = e.message || '파일을 다시 선택하세요.';
      }
    });
    b.title = f.name;
    b.dataset.name = f.name;
    b.setAttribute('aria-expanded', 'false');
    b.append(node('span', '', f.status), node('b', '', f.name));
    const tag =
      f.status === '??'
        ? '미추적'
        : /[U]/.test(f.status)
          ? '충돌'
          : f.status[0] === ' '
            ? '작업 트리'
            : f.status[1] === ' '
              ? '스테이지'
              : '양쪽';
    b.append(node('small', '', tag));
    list.append(b);
  }
  list.scrollTop = position;
  const again = [...list.querySelectorAll('button')].find((b) => b.dataset.name === last);
  if (requested && (!again || repo.files.find((f) => f.name === requested)?.status === '??')) {
    tell('파일 상태가 달라졌습니다. 최신 변경 목록을 확인하세요.');
  } else if (again) {
    again.click();
    if (requested)
      list.scrollTop += again.getBoundingClientRect().top - list.getBoundingClientRect().top;
  } else if (example && !last && !browsing && !needle && !gitPage)
    list.querySelector('button')?.click();
  release();
}

function bounds() {
  const { x, y, width, height } = $('surface').getBoundingClientRect();
  return { x, y, width, height };
}
let fitFrame = 0,
  sentSize = '';
function requestFit() {
  if (!fitFrame) fitFrame = requestAnimationFrame(resize);
}
function resize() {
  if (fitFrame) cancelAnimationFrame(fitFrame);
  fitFrame = 0;
  if (!presented) return;
  if (term && $('console').clientWidth > 60 && $('console').clientHeight > 40) {
    fit.fit();
    const key = state?.active
      ? JSON.stringify([state.provider, state.session, term.cols, term.rows])
      : '';
    if (key && key !== sentSize) api.size({ cols: term.cols, rows: term.rows });
    sentSize = key;
  }
  // Capture the returned terminal at its attached dimensions. Fitting can
  // reflow the whole buffer and schedule a second, otherwise redundant read.
  if (resumeAfterFit) {
    resumeAfterFit = false;
    monitor.resumeView();
  }
  if (tab === 'web' && !workspace.hidden && !main.hidden && !$('dialog').open) api.bounds(bounds());
}
// Work sections share a single scrollable document and one mounted terminal.
// The native browser needs a stationary rectangle, so it opens in a focused reading view.
const workspace = $('monitor'),
  column = document.querySelector('.lens-center');
const pageScroller = () => (matchMedia('(max-width:760px)').matches ? workspace : column);
const focused = () => workspace.classList.contains('full-tool') || tab === 'web';
const sections = ['term', 'git', 'validation', 'worker', 'log'];
let savedPlace = null;
function anchorPage() {
  if (!state || workspace.hidden || focused()) return () => {};
  const scroller = pageScroller();
  if (!scroller.scrollTop && !$('term').contains(document.activeElement)) return () => {};
  const top = scroller.getBoundingClientRect().top + $('dockBar').offsetHeight;
  let target = sections
    .map($)
    .filter((e) => e.offsetHeight && e.getBoundingClientRect().top <= top + 1)
    .at(-1);
  // Active input may be partway down the first page. Preserve the actual
  // prompt position even when more summary rows appear above it.
  const terminal = $('term');
  const area = terminal.getBoundingClientRect();
  if (
    !target &&
    terminal.contains(document.activeElement) &&
    area.top < scroller.getBoundingClientRect().bottom &&
    area.bottom > top
  )
    target = terminal;
  if (!target) return () => {};
  const child = target.id === 'log' ? '[data-seq]' : target.id === 'worker' ? 'details' : '';
  const visible =
    child && target.getBoundingClientRect().top < top - 20
      ? [...target.querySelectorAll(child)].find(
          (e) => e.getBoundingClientRect().bottom > top && e.getBoundingClientRect().top < top + 80
        )
      : null;
  const key = target.id === 'log' ? 'seq' : 'id';
  const y = (visible || target).getBoundingClientRect().top;
  const old = visible?.dataset[key];
  return () => {
    if (!target.offsetHeight || focused()) return;
    let now = visible || target;
    if (visible && !target.contains(visible))
      now = [...target.querySelectorAll(child)].find((e) => e.dataset[key] === old);
    if (now) scroller.scrollTop += now.getBoundingClientRect().top - y;
  };
}
function currentSection() {
  const scroller = pageScroller();
  const y = scroller.getBoundingClientRect().top + $('dockBar').offsetHeight + 20;
  if (scroller.scrollTop && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 3)
    return 'log';
  return (
    sections.filter((k) => $(k).offsetHeight && $(k).getBoundingClientRect().top <= y).at(-1) || 'term'
  );
}
function syncLinks() {
  const active = focused() ? tab : currentSection();
  all('[data-tab]').forEach((b) => {
    const highlight = b.dataset.tab === active;
    b.classList.toggle('active', highlight);
    if (highlight) b.setAttribute('aria-current', 'location');
    else b.removeAttribute('aria-current');
  });
}
function dockControls() {
  const large = workspace.classList.contains('full-tool');
  workspace.dataset.tool = tab;
  workspace.classList.toggle('web-tool', tab === 'web');
  show($('web'), tab === 'web');
  show($('dockGrip'), !focused());
  $('focus').setAttribute('aria-pressed', String(large));
  $('focus').title = large ? '확대 해제 (터미널 밖 Alt + F)' : '현재 구간 확대 (터미널 밖 Alt + F)';
  $('focus').setAttribute('aria-label', $('focus').title);
  const up = $('closeDock');
  up.title = focused() ? '작업 페이지로 복귀' : '작업 경과로 이동 (Alt + 5)';
  up.setAttribute('aria-label', up.title);
  paint(up.querySelector('i'), focused() ? 'back' : 'arrow');
  syncLinks();
}
function savePlace() {
  if (!focused()) savedPlace = { y: pageScroller().scrollTop, line: $('lensStream').scrollTop };
}
function collapseDock(restore = false) {
  if (tab === 'web') api.hide();
  if (!restore && $('term').contains(document.activeElement))
    $('openMonitor').focus({ preventScroll: true });
  tab = 'term';
  show(main);
  workspace.classList.remove('full-tool');
  dockControls();
  const scroll = pageScroller();
  scroll.scrollTop = restore && savedPlace ? savedPlace.y : 0;
  if (restore && savedPlace) $('lensStream').scrollTop = savedPlace.line;
  savedPlace = null;
  syncLinks();
  requestFit();
}
function jumpTo(t) {
  const el =
    t === 'worker'
      ? [...$('worker').querySelectorAll('details')].find((d) => d.dataset.id === selected) ||
        $('worker')
      : $(t);
  const scroller = pageScroller();
  scroller.scrollTop +=
    el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - $('dockBar').offsetHeight;
  if (t !== 'term') el.focus({ preventScroll: true });
}
function switchTab(t, requested) {
  if (t !== tab) cancelPress();
  workUI.cancelJump();
  handbook.leave(false);
  if (!state) return;
  if (workspace.hidden) monitor.open();
  if (t === 'web') savePlace();
  if (tab === 'web' && t !== 'web') {
    api.hide();
    workspace.classList.remove('full-tool');
    savedPlace = null;
  }
  tab = t;
  show(main);
  if (t === 'worker') {
    worker();
    const item = [...$('worker').querySelectorAll('details')].find((d) => d.dataset.id === selected);
    if (item) item.open = true;
  }
  dockControls();
  showAgents();
  if (t === 'git') refreshGit(requested);
  if (t === 'log') log();
  if (!focused()) jumpTo(t);
  requestAnimationFrame(() => {
    if (main.hidden || workspace.hidden || tab !== t) return;
    resize();
    if (t === 'web' && !$('dialog').open) safe(() => api.reveal?.(bounds()))();
    if (t === 'term') {
      if (!state.active) {
        const launch = $('setupRouting').hidden ? $('start') : $('setupRouting');
        launch.focus({ preventScroll: true });
      } else if (example || isCodex()) $('demoInput').focus({ preventScroll: true });
      else term?.focus();
    }
  });
}
function setupDock() {
  const grip = $('dockGrip');
  const height = () => Number(grip.getAttribute('aria-valuenow'));
  // Reserve enough space for a typical six-step turn above the input on a desktop.
  const baseline = () => {
    // Wider workspaces fit the goal and its controls on the same line.
    const reserved = innerHeight > 830 ? 700 : innerWidth >= 1200 ? 552 : 588;
    return Math.max(24, Math.min(42, Math.floor((1 - reserved / innerHeight) * 100)));
  };
  let custom = false;
  function change(v, manual = true) {
    custom = manual;
    const n = Math.max(24, Math.min(85, Math.round(v)));
    grip.setAttribute('aria-valuenow', n);
    grip.setAttribute(
      'aria-valuetext',
      Math.max(innerHeight <= 830 ? 180 : 206, Math.round((innerHeight * n) / 100)) + '픽셀'
    );
    column.style.setProperty('--terminal-height', n + 'dvh');
  }
  grip.onpointerdown = (e) => {
    if (e.button !== 0) return;
    grip.setPointerCapture(e.pointerId);
    grip.dataset.y = e.clientY;
    grip.dataset.start = height();
  };
  grip.onpointermove = (e) => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    change(Number(grip.dataset.start) + ((e.clientY - Number(grip.dataset.y)) * 100) / innerHeight);
  };
  grip.onkeydown = (e) => {
    if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      change(height() + (e.key === 'ArrowDown' ? 5 : -5));
    }
  };
  grip.ondblclick = () => change(baseline(), false);
  const preset = (n) => change(n || baseline(), !!n);
  grip.addEventListener('preset', (event) => preset(event.detail));
  let preferred = 0;
  try {
    preferred = Number(localStorage.getItem('weave-ui-height')) || 0;
  } catch {}
  preset(preferred);
  window.addEventListener('resize', () => {
    if (!custom) change(baseline(), false);
  });
  column.addEventListener('scroll', syncLinks, { passive: true });
  workspace.addEventListener('scroll', syncLinks, { passive: true });
  on('closeDock', () => collapseDock(focused()));
  on('focus', () => {
    if (!state) return;
    if (workspace.hidden) monitor.open();
    if (workspace.classList.contains('full-tool') && tab !== 'web') return collapseDock(true);
    if (!focused()) {
      savePlace();
      tab = currentSection();
    }
    workspace.classList.toggle('full-tool');
    dockControls();
    requestFit();
  });
  on('growStory', () => {
    const open = workspace.classList.toggle('long-story');
    $('growStory').setAttribute('aria-pressed', String(open));
    $('growStory').title = open ? '경과 높이 복원' : '경과 전체 높이로 보기';
    $('growStory').setAttribute('aria-label', $('growStory').title);
    if (!open) $('lensStream').scrollTop = $('lensStream').scrollHeight;
  });
}
setupDock();

function openTerm() {
  const owner = api,
    previous = term,
    refocus = previous && document.activeElement === previous.textarea;
  sentSize = '';
  term = null;
  // End an in-progress IME composition while its viewport still exists.
  // Detach ownership first so blur cannot send text into the next session.
  previous?.blur();
  previous?.dispose();
  $('console').replaceChildren();
  const current = new Terminal({
    convertEol: false,
    disableStdin: example || isCodex() || !state.active || !!state.inputBlocked,
    ...TerminalLook.look(deskUI.font()),
    cursorBlink: !example,
    cursorInactiveStyle: 'none',
  });
  term = current;
  fit = new FitAddon.FitAddon();
  current.loadAddon(fit);
  current.open($('console'));
  current.onData((s) => {
    if (
      current === term &&
      owner === api &&
      !example &&
      state?.active &&
      state.provider === 'claude' &&
      !state.inputBlocked
    )
      owner.input(s);
  });
  current.attachCustomKeyEventHandler((e) => {
    if (current !== term || owner !== api) return false;
    if ((e.ctrlKey && e.shiftKey && e.code === 'KeyP') || (e.altKey && e.code === 'Digit6'))
      return false;
    if (TerminalLook.copies(e)) {
      safe(() => copy(current.getSelection()))();
      return false;
    }
    // Alt+F stays with the CLI (word forward). The focus toggle works outside the terminal.
    if (e.altKey && ['Digit0', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'].includes(e.code))
      return false;
    return true;
  });
  resize();
  monitor.bind(current);
  if (refocus && !current.options.disableStdin) current.focus();
}
async function copy(s) {
  if (!s) return tell('복사할 영역을 선택하세요.');
  await navigator.clipboard.writeText(s);
  tell('복사했습니다.');
}
function project(s) {
  handbook.reset();
  latestRun = boardRun = null;
  agentKey = sessionKey = '';
  monitor.reset();
  $('jumpTerminal').disabled = $('goalLine').disabled = false;
  workUI.clearShelf();
  show($('welcome'), false);
  show($('environment'), false);
  workspace.classList.remove('no-project', 'long-story', 'web-tool');
  $('growStory').setAttribute('aria-pressed', 'false');
  $('growStory').title = '경과 전체 높이로 보기';
  $('growStory').setAttribute('aria-label', $('growStory').title);
  $('tailRows').hidden = true;
  $('moreTail').setAttribute('aria-expanded', 'false');
  chosenPath = selected = '';
  gitPage = 0;
  $('gitFind').value = '';
  show($('gitPager'), false);
  tab = 'term';
  savedPlace = null;
  $('worker').replaceChildren();
  $('files').replaceChildren();
  $('fileSummary').textContent = '';
  $('branch').textContent = '';
  $('count').textContent = '';
  show($('patch'), false);
  $('patch').replaceChildren();
  show($('guide'), !!s.pilot);
  workspace.classList.remove('full-tool');
  show(workspace);
  show(main);
  repo = { files: [] };
  state = null;
  sync(s);
  monitor.open();
  show($('toggleRail'));
  openTerm();
  if (example) api.restoreScreen();
  refreshGit();
  boardOpenProject();
}
async function openFolder() {
  if (example) return settings();
  const s = await api.open();
  if (s) {
    project(s);
    await workUI.fetchList();
  }
}
async function begin(resume) {
  if (loading) return;
  if (state.director?.armed || state.director?.busy)
    return tell('프로젝트 오토파일럿을 먼저 중지하세요.');
  if (isCodex() ? !routingUI.direct() : !routingUI.privateClaude()) return routingUI.open();
  loading = true;
  try {
    show($('launch'), false);
    resize();
    await api.start({
      resume,
      observer: $('observer').checked,
      protect: $('observer').checked && $('protect').checked,
      powershell: $('ps').checked,
      cols: term.cols,
      rows: term.rows,
    });
    if (isCodex()) $('demoInput').focus();
    else term.focus();
  } finally {
    show($('launch'), !state.active);
    loading = false;
  }
}
async function mark() {
  await api.read({ through: state.seq });
  tell('이 시점까지 확인했습니다.');
}
async function boot(simulated) {
  example = simulated;
  api = example ? workUI.mock() : window.desk;
  workUI.bind();
  studio.init();
  deskUI.init();
  const owner = api;
  owner.ondata((chunk) => {
    if (owner === api) term?.write(chunk);
  });
  owner.onstate((s) => {
    if (owner === api) sync(s);
  });
  api.onreference?.(monitor.reference);
  api.onfault(tell);
  api.onlocation((address) => ($('url').value = address));
  const data = await owner.init();
  if (owner !== api) return;
  info = data.info;
  show($('demoLabel'), example);
  $('cli').textContent = info.version || (info.codex ? 'Codex CLI 감지됨' : 'CLI 미감지');
  $('checks').replaceChildren(...checks());
  if (data.state) {
    project(data.state);
    await workUI.fetchList();
  } else {
    workspace.classList.add('no-project');
    $('jumpTerminal').disabled = $('goalLine').disabled = true;
    show(workspace);
    show(main);
    show($('welcome'));
    if (!data.incident) workUI.loadShelf();
    show($('environment'));
    $('localReadiness').textContent =
      info.claude && info.codex
        ? '두 CLI를 찾았습니다. 프로젝트별로 사용할 서비스를 선택하세요.'
        : info.codex
          ? 'Codex로 시작할 수 있습니다. Claude 지휘에는 Claude Code도 필요합니다.'
          : info.claude
            ? 'Claude Code로 시작할 수 있습니다. 협업에는 Codex CLI도 필요합니다.'
            : '감지된 에이전트 CLI가 없습니다. 오프라인 예시로 작업 흐름을 먼저 살펴보세요.';
    $('lensStatus').textContent = '세션 대기';
    $('lensSource').textContent = 'Windows 네이티브';
    $('lensGoal').textContent = '첫 작업 시작';
  }
  if (example)
    $('browserHint').textContent =
      '예시 모드는 오프라인입니다. Windows 앱에서 HTTPS 페이지를 열 수 있습니다.';
  if (data.incident && !example) {
    await api.viewReady(data.incident);
    if (!data.state) workUI.loadShelf();
    requestFit();
    const notes = [
      node(
        'p',
        '',
        '이전 터미널 화면과 저장하지 않은 입력은 복원되지 않습니다. 요청을 다시 보내지 않았습니다.'
      ),
    ];
    if (data.state) {
      notes.unshift(
        node('p', '', '이 프로젝트의 자동 진행 예약을 해제했습니다. 다른 프로젝트의 예약은 유지됩니다.')
      );
      notes.push(
        node(
          'p',
          '',
          data.state.active
            ? '기존 세션은 연결되어 있습니다. 실행 중인 작업과 변경 파일을 확인한 뒤 입력하세요.'
            : '작업 기록과 변경 파일을 대조한 뒤 다음 요청을 결정하세요.'
        )
      );
    }
    modal('작업실 화면을 복구했습니다', notes, [button('확인', () => $('dialog').close(), 'primary')]);
  }
}
on('health', settings);
// These shortcuts only navigate the in-memory examples. Never dispatch a CLI command.
let tourEnglish = false;
let openingExample = false;
async function openDirectorExample() {
  if (!example || !state || openingExample) return;
  openingExample = true;
  try {
    $('dialog').close();
    if ((await api.tryDirector()) !== false && example) directorUI.open();
  } finally {
    openingExample = false;
  }
}
on('tryDirector', openDirectorExample);
function demoTour(en = tourEnglish) {
  if (!example || !state) return;
  tourEnglish = en === true;
  const choose = (ko, english) => (tourEnglish ? english : ko);
  const steps = node('div', 'demoSteps');
  steps.lang = tourEnglish ? 'en' : 'ko';
  const language = button(choose('English', '한국어'), () => demoTour(!tourEnglish));
  language.id = 'tourLanguage';
  const hero = node('div', 'tourIntro');
  hero.append(
    node('b', '', choose('같은 결제 요청이 네 번 도착하면?', 'One payment, four concurrent requests.')),
    node(
      'small',
      '',
      choose(
        '예시 프로젝트에서 근거를 찾고 다음 결정을 내려 보세요. 모델을 호출하거나 원본 파일을 바꾸지 않습니다.',
        'Explore the Korean interface with sample data. No model calls or changes to real files. Reopen Tour to pick another step.'
      )
    )
  );
  const navigation = [
    [
      'alert',
      '실패 근거 찾기',
      'Trace the test failure',
      'ledger-api의 실패 단서에서 기대 1회와 실제 4회를 대조합니다.',
      'Open the failure marked 1 vs 4 in ledger-api to inspect the original output.',
      () => {
        monitor.open();
        const failure = document.querySelector('#lensStream .has-fail .block-head');
        if (failure) {
          if (!failure.closest('.expanded')) failure.click();
          failure.scrollIntoView({ block: 'center' });
          failure.focus({ preventScroll: true });
        } else deskUI.inbox();
      },
    ],
    [
      'stack',
      '여러 프로젝트 비교',
      'Find the waiting project',
      '권한 확인과 검토 대기를 함께 봅니다. 항목을 열어도 권한은 승인되지 않습니다.',
      'Check identity-api first. Opening its permission request leaves the decision to you.',
      () => deskUI.inbox(true),
    ],
    [
      'route',
      '변경안 검토',
      'Inspect the proposed fix',
      '검토가 적용을 차단한 이유를 읽고 코드 차이를 대조합니다.',
      'Follow the review graph and inspect the diff. Look for a race between reading and saving a payment.',
      () => boardMode(true),
    ],
    [
      'lock',
      '팀에 진행 상황 전달',
      'Prepare a team update',
      '원문과 프로젝트명을 뺀 Markdown 요약을 검토합니다.',
      'Read a Markdown snapshot in English. Only a deliberate copy puts it on your clipboard.',
      () => handoff('', true, tourEnglish ? 'en' : 'ko'),
    ],
  ];
  for (const [i, [mark, ko, title, detail, hint, open]] of navigation.entries()) {
    const b = button('', async () => {
      $('dialog').close();
      if ((i === 0 || i === 2) && api.secondary) await api.switchWork({ id: 'demo-0' });
      if (example) open();
    });
    b.dataset.tour = String(i + 1);
    const label = node('span');
    label.append(node('strong', '', choose(ko, title)), node('small', '', choose(detail, hint)));
    b.append(icon(mark), label, icon('right'));
    steps.append(b);
  }
  const trial = button(choose('오토파일럿 체험', 'Try autopilot'), openDirectorExample);
  trial.id = 'tourDirector';
  trial.setAttribute('aria-haspopup', 'dialog');
  const actions = [language, trial, button(choose('환경 및 기록', 'Settings'), settings)];
  if (window.desk)
    actions.push(button(choose('예시 종료', 'Exit demo'), () => location.reload(), 'primary'));
  modal(choose('예시 둘러보기', 'Weave tour'), [hero, steps], actions);
}
on('demoLabel', () => demoTour());

on('choose', openFolder);
on('jumpTerminal', () => switchTab('term'));
function guide() {
  const folder = state.cwd;
  modal(
    '실습 · 동시 요청 8개를 한 번만 처리하기',
    [
      node('p', '', '실습 폴더를 만들 때 모델을 호출하지 않습니다. 테스트는 직접 실행합니다.'),
      node('p', 'mono', folder),
      node(
        'p',
        '',
        '무료 참조 실습은 고정된 변경안을 준비합니다. 변경안을 검토하고 원본과 비교하세요. 처음에는 5개 중 2개가 실패합니다. PowerShell에서 직접 실행할 수도 있습니다.'
      ),
      node('p', 'mono', 'node --test once.test.cjs'),
      node(
        'p',
        '',
        '새 작업에 목표와 once.cjs를 준비했습니다. 실제 위임에는 전송 확인과 비용이 따릅니다. 패치를 검토한 뒤 신뢰할 수 있을 때만 테스트를 다시 실행하세요. 성공 기준은 5개 모두 통과입니다.'
      ),
    ],
    [
      button('경로 복사', () => copy(folder)),
      button('무료 참조 실습', verification.reference, 'pilotReference'),
      button(
        '실습 설정 열기',
        () => {
          $('dialog').close();
          return startForm(state.pilot);
        },
        'primary'
      ),
    ]
  );
}
on('guide', guide);
on('pilot', async () => {
  const s = await api.pilot();
  if (s) {
    project(s);
    await workUI.fetchList();
    guide();
  }
});
on('project', () => (state ? workUI.palette() : openFolder()));
on('examples', () => boot(true));
on('teamExample', async () => {
  await boot(true);
  boardMode(true);
  await startForm(undefined, true);
});
on('openCheck', settings);
$('observer').onchange = () => {
  $('protect').disabled = !$('observer').checked;
};
on('start', () => begin(false));
on('resume', () => begin(true));
on('stop', () => api.stop());
on('copy', () => copy(term.getSelection()));
on('interrupt', () => {
  api.input('\x1b');
  term.focus();
});
on('arm', () => api.arm(state.armed ? false : Number($('armCount').value)));
on('newHelper', newHelper);

on('close', () => $('dialog').close());
on('note', () => edit('note'));
on('goalLine', () => edit('goal'));
on('mark', mark);

on('gitRefresh', refreshGit);
on('go', () =>
  example
    ? tell('예시 모드에서는 웹에 연결하지 않습니다.')
    : api.browse({ address: $('url').value, bounds: bounds() })
);
on('back', () => api.previous?.());
on('reload', () => api.refresh?.());
const submitting = new WeakSet();
on('demoSubmit', async () => {
  if (!state || submitting.has(api)) return;
  const input = $('demoInput'),
    message = input.value,
    session = state.session,
    provider = state.provider,
    owner = api;
  if (!message.trim()) return;
  submitting.add(owner);
  try {
    if (isCodex()) await owner.codexSend({ session, message });
    else if (example) owner.input(message);
    else return;
  } finally {
    submitting.delete(owner);
  }
  if (
    owner === api &&
    session === state?.session &&
    provider === state?.provider &&
    message === input.value
  ) {
    input.value = '';
    input.focus();
  }
});
$('demoInput').onkeydown = (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.repeat && (e.key === 'Enter' || e.key === 'Escape')) {
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && isCodex()) {
    e.preventDefault();
    api.input('\x1b');
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('demoSubmit').click();
  }
};
$('url').onkeydown = (e) => {
  if (e.key === 'Enter') $('go').click();
};
all('[data-tab]').forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
document.addEventListener('keydown', (e) => {
  if (!state || $('dialog').open || !e.altKey) return;
  const page = ['term', 'git', 'web', 'log'][Number(e.key) - 1];
  if (page) {
    boardMode(false);
    e.preventDefault();
    switchTab(page);
  }
  if (e.code === 'Digit5') {
    e.preventDefault();
    monitor.open();
  }
  if (e.code === 'KeyF' && !e.target.closest?.('#console')) {
    e.preventDefault();
    if ($('handbook').hidden) $('focus').click();
  }
});
const observer = new ResizeObserver(requestFit);
observer.observe($('surface'));
observer.observe($('console'));
