'use strict';
const glyph = {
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
  el.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + glyph[name] + '"/></svg>';
  return el;
}
const icon = (n) => paint(node('i'), n);
all('[data-i]').forEach((e) => paint(e, e.dataset.i));
const show = (el, yes = true) => (el.hidden = !yes);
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
const time = (t) =>
  new Date(t).toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit' });
const tell = (msg) => {
  clearTimeout(timeout);
  $('toast').textContent = msg;
  show($('toast'));
  timeout = setTimeout(() => show($('toast'), false), 3900);
};
const safe =
  (fn) =>
  async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      tell(e.message || String(e));
    }
  };
const on = (id, fn) => ($(id).onclick = safe(fn));
function button(label, fn, c = '') {
  const b = node('button', c, label);
  b.onclick = safe(fn);
  return b;
}
function modal(title, content, actions = []) {
  if (tab === 'web') api.hide();
  $('title').textContent = title;
  $('body').replaceChildren(...content);
  $('actions').replaceChildren(...actions);
  $('dialog').showModal();
}
function edit(type) {
  const isGoal = type === 'goal';
  const a = node('textarea');
  a.maxLength = isGoal ? 300 : 800;
  a.rows = 4;
  a.placeholder = isGoal
    ? '지금 지켜야 하는 목표와 제약'
    : '결정, 이유, 미해결 사항을 짧게 남기세요.';
  a.value = isGoal ? state.goal : '';
  modal(
    isGoal ? '작업 목표' : '판단 기록 남기기',
    [
      a,
      node(
        'small',
        '',
        isGoal
          ? '화면에 고정되는 개인 메모입니다. Claude Code에 자동 전달되지 않습니다.'
          : '이 프로젝트의 로컬 기록에 평문으로 저장합니다. 비밀 정보는 적지 마세요.'
      ),
    ],
    [
      button(
        '저장',
        async () => {
          if (!a.value.trim() && !isGoal) return;
          await api[type](a.value.trim());
          $('dialog').close();
        },
        'primary'
      ),
    ]
  );
  a.focus();
}
function checks() {
  return [
    ['Claude Code', info.claude ? info.version || '발견됨' : '설치 필요', info.claude],
    ['PowerShell 7', info.pwsh ? '사용 가능' : '선택 사항', info.pwsh],
    ['Node.js · Hooks', info.hooks ? '사용 가능' : '연결 확인 필요', info.hooks],
    ['Git', info.git ? '사용 가능' : '선택 사항', info.git],
    [
      '자동 위임',
      example ? '예시 모드' : info.batch && info.git ? '사용 가능' : 'CLI 또는 Git 확인',
      !!(example || (info.batch && info.git)),
    ],
    ['제한 모드 검토', info.review ? '사용 가능' : 'CLI 업데이트 필요', info.review],
  ].map(([k, v, ok]) => {
    const div = node('div', 'check', k);
    div.append(node('span', ok ? 'mint' : 'amber', v));
    return div;
  });
}
function settings() {
  const actions = [];
  if (!example)
    actions.push(
      button('자체 진단', () => {
        const report = node(
          'pre',
          'diagnose',
          '사용자 프로젝트 대신 임시 Git 저장소에서 작업합니다. 실제 Claude Code를 호출하지 않습니다.'
        );
        const go = button(
          '검사 시작',
          async () => {
            go.disabled = true;
            report.textContent = 'ConPTY와 변경안 적용을 검사하고 있습니다…';
            try {
              report.textContent = await api.probe();
            } catch (err) {
              report.textContent = err.message;
            } finally {
              go.disabled = false;
            }
          },
          'primary'
        );
        modal(
          'Windows 자체 진단',
          [report],
          [button('결과 복사', () => copy(report.textContent)), go]
        );
      })
    );

  if (state)
    actions.push(
      button('로컬 기록 삭제', async () => {
        if (await api.forget()) {
          term.reset();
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
          : 'Windows x64 · 실제 권한 요청은 Claude Code 터미널에서 확인하세요.'
      ),
      ...checks(),
      node(
        'p',
        '',
        state
          ? '목표와 메모, 최근 세션 ID, 이벤트 300개는 평문입니다. 사용자가 저장한 위임 결과는 코드 조각을 포함해 별도로 암호화합니다. 터미널 원문은 기록하지 않습니다.'
          : 'Node.js가 없으면 Hooks 기록 없이 터미널만 사용할 수 있습니다.'
      ),
    ],
    actions
  );
}
function newHelper() {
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
  a.placeholder = '조사할 파일이나 검증할 가설을 입력하세요.';
  modal(
    '새 보조 작업',
    [
      select,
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
  const h = state.helpers.find((h) => h.id === selected);
  if (!h) {
    switchTab('term');
    return;
  }
  const row = node('div', 'row');
  row.append(
    node('strong', 'mint', labels[h.status]),
    node('time', '', time(h.time)),
    node('div', 'space')
  );
  if (h.status === 'running') row.append(button('중단', () => api.cancel(h.id)));
  else if (h.status === 'done') row.append(button('결과 복사', () => copy(h.result)));
  row.append(button('터미널로', () => switchTab('term')));
  $('worker').replaceChildren(
    row,
    node('h2', '', h.name),
    node(
      'p',
      '',
      h.automatic ? '편집 후 자동 검토 · 1회' : '독립된 읽기 전용 작업 · 핵심 세션과 대화 분리'
    ),
    node('pre', '', h.result || '현재 파일을 살펴보고 있습니다…')
  );
}
const labels = { running: '진행 중', done: '완료', failed: '오류', cancelled: '중단됨' };
const phases = {
  idle: '실행 전',
  started: '터미널 연결됨',
  ready: '입력 대기',
  busy: '작업 중',
  failed: '턴 오류',
  ending: '종료 중',
  approval: '권한 요청 확인',
};
function agent(h) {
  const active = h ? selected === h.id && tab === 'worker' : tab === 'term';
  const b = button(
    '',
    () => {
      if (h) selected = h.id;
      switchTab(h ? 'worker' : 'term');
    },
    'agent' + (active ? ' selected' : '')
  );
  b.dataset.role = h?.role || 'core';
  const wrap = node('span');
  wrap.append(
    node('b', '', h?.name || 'Claude Code'),
    node('small', '', h ? labels[h.status] + ' · ' + time(h.time) : phases[state.phase])
  );
  b.append(icon(h ? (h.role === 'map' ? 'search' : h.role) : 'terminal'), wrap);
  if (h?.status === 'running' || (!h && state.active))
    b.append(node('div', 'space'), node('b', 'dot on'));
  return b;
}
function describe(e) {
  const kinds = {
    Started: ['터미널 시작', 'terminal'],
    SessionStart: ['세션 연결', 'terminal'],
    UserPromptSubmit: ['요청 전달', 'arrow'],
    PermissionRequest: ['권한 요청', 'review', 'note'],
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
  };
  return kinds[e.kind] || ['이벤트', 'clock'];
}
function eventRow(e, long = false) {
  const [title, key, tone] = describe(e);
  const row = node('div', 'event'),
    track = node('div', 'track ' + (tone || ''));
  track.append(icon(key));
  const line = node('div');
  line.append(node('b', '', title));
  const msg = e.message || [e.nested ? '하위 에이전트' : '', e.tool].filter(Boolean).join(' · ');
  if (msg) line.append(node('small', '', long || msg.length < 60 ? msg : msg.slice(0, 58) + '…'));
  const when = node('time', '', time(e.time));
  when.title = new Date(e.time).toLocaleString('ko-KR');
  row.append(track, line, when);
  return row;
}
function summary() {
  const unseen = state.events.filter((e) => e.seq > state.read),
    writes = unseen.filter(
      (e) =>
        e.kind === 'PostToolUse' && ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(e.tool)
    ).length;
  const reviews = unseen.filter((e) => e.kind === 'ReviewDone').length,
    errors = unseen.filter((e) =>
      ['ReviewFailed', 'StopFailure', 'PostToolUseFailure'].includes(e.kind)
    ).length;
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
function brief() {
  const { unseen, txt } = summary();
  const title = node(
    'h3',
    '',
    state.phase === 'approval'
      ? '권한 요청 확인'
      : unseen.length
        ? '마지막 확인 이후'
        : '최신 기록 확인됨'
  );
  const p = node(
    'p',
    '',
    state.phase === 'approval' ? '터미널에서 요청이 여전히 대기 중인지 확인하세요.' : txt
  );
  const stats = node('div', 'stats');
  for (const [title, value, t] of [
    ['새 이벤트', unseen.length, 'log'],
    ['변경 파일', repo.info ? '—' : repo.files.length, 'git'],
  ]) {
    const b = button('', () => switchTab(t));
    b.append(node('b', '', String(value)), node('span', '', title));
    stats.append(b);
  }
  $('brief').replaceChildren(title, p, stats);
  $('timeline').replaceChildren(
    ...state.events
      .slice(-18)
      .reverse()
      .map((e) => eventRow(e))
  );
  if (!state.events.length)
    $('timeline').append(node('small', '', '세션을 실행하면 이벤트가 여기에 쌓입니다.'));
}
function log() {
  const { unseen, txt } = summary();
  const row = node('div', 'row');
  row.append(
    button('판단 기록 남기기', () => edit('note')),
    button('현재까지 확인', mark, 'primary')
  );
  const items = [node('h2', '', '마지막 확인 이후'), node('p', '', txt), row];
  for (const group of [unseen, state.events.filter((e) => e.seq <= state.read)]) {
    if (group.length && group !== unseen) items.push(node('h3', 'muted', '확인한 기록'));
    let day = '';
    for (const e of [...group].reverse()) {
      const d = new Date(e.time).toLocaleDateString('ko-KR');
      if (day !== d) {
        day = d;
        items.push(node('h3', '', d));
      }
      items.push(eventRow(e, true));
    }
  }
  $('log').replaceChildren(...items);
}
function showAgents() {
  const core = agent();
  core.id = 'core';
  $('core').replaceWith(core);
  $('helpers').replaceChildren(...[...state.helpers].sort((a, b) => b.time - a.time).map(agent));
  $('arm').setAttribute('aria-checked', String(state.armed));
  $('armCount').disabled = state.armed;
  $('armHint').textContent = state.armed
    ? '남은 검토 ' + state.remaining + '회 · ' + time(state.expires) + '까지'
    : '편집 턴마다 검토 · 읽기 전용';
  $('arm').disabled = !state.active || !state.seen || !info.review;
}
function sync(s) {
  if (!s) return;
  const last = state;
  state = s;
  $('projectName').textContent = s.name;
  $('project').title = s.cwd;
  $('editGoal').textContent = s.goal || '이 작업에서 지켜야 할 목표를 적어 두세요.';
  $('problem').textContent = s.problem || '';
  show($('problem'), !!s.problem);
  show($('launch'), !s.active);
  show($('stop'), s.active);
  show($('interrupt'), s.active);
  show($('prompt'), example && s.active);
  $('start').disabled = !info.claude;
  $('ps').disabled = !info.pwsh;
  $('observer').disabled = !info.hooks;
  if (!info.hooks) $('observer').checked = false;
  show($('resume'), !!s.session && info.claude);
  $('runText').textContent = info.claude
    ? '기본 권한으로 시작합니다. Claude Code의 요청은 터미널에서 확인하세요.'
    : 'Windows 네이티브 claude.exe를 설치한 뒤 앱을 다시 여세요.';
  $('ptyDot').className = 'dot' + (s.active ? ' on' : '');
  $('live').textContent = example
    ? '예시 데이터'
    : s.active
      ? s.seen
        ? 'Hooks 연결'
        : s.observerMuted
          ? '기록 꺼짐'
          : '연결 대기'
      : '로컬 기록';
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
  showAgents();
  brief();
  if (tab === 'worker') worker();
  if (tab === 'log') log();
  if (
    last &&
    last.seq !== s.seq &&
    ['Stop', 'ReviewDone', 'Exited'].includes(s.events.at(-1)?.kind)
  )
    refreshGit();
  requestAnimationFrame(resize);
}
async function refreshGit() {
  const ticket = ++gen;
  try {
    const res = await api.git();
    if (gen !== ticket) return;
    repo = res;
    $('branch').replaceChildren();
    if (res.branch) $('branch').append(icon('branch'), document.createTextNode(res.branch));
    $('count').textContent = res.files.length || '';
    brief();
    if (tab === 'git') files();
  } catch (err) {
    tell(err.message);
  }
}
function files() {
  $('patch').replaceChildren();
  $('files').replaceChildren();
  if (!repo.files.length)
    $('files').append(node('p', '', repo.info || '현재 변경 사항이 없습니다.'));
  const current = gen;
  for (const f of repo.files) {
    const b = button('', async () => {
      all('#files button').forEach((el) => el.classList.toggle('active', el === b));
      $('patch').textContent = '변경 내용을 읽는 중…';
      const str = await api.diff(f.name);
      if (current !== gen || !b.classList.contains('active')) return;
      const lines = str.split('\n');
      $('patch').replaceChildren(
        ...lines
          .slice(0, 2200)
          .map((line) => node('div', line[0] === '+' ? 'ins' : line[0] === '-' ? 'del' : '', line))
      );
      if (lines.length > 2200) $('patch').append('… 표시 제한');
    });
    b.append(node('span', '', f.status), document.createTextNode(f.name));
    $('files').append(b);
  }
  if (example) $('files').firstElementChild?.click();
}
function bounds() {
  const { x, y, width, height } = $('surface').getBoundingClientRect();
  return { x, y, width, height };
}
function resize() {
  if (tab === 'term' && term && $('console').clientWidth > 60 && $('console').clientHeight > 40) {
    fit.fit();
    if (state?.active) api.size({ cols: term.cols, rows: term.rows });
  }
  if (tab === 'web') api.bounds(bounds());
}
function switchTab(t) {
  if (tab === 'web' && t !== 'web') api.hide();
  tab = t;
  all('.panel').forEach((el) => show(el, el.id === t));
  all('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  if (innerWidth <= 740) main.classList.remove('slim');
  showAgents();
  if (t === 'git') refreshGit();
  if (t === 'log') log();
  if (t === 'worker') worker();
  requestAnimationFrame(() => {
    resize();
    if (t === 'term' && !example && state.active) term.focus();
  });
}
function sampleText() {
  const mint = '\x1b[38;2;135;228;192m',
    dim = '\x1b[38;2;145;158;171m',
    clear = '\x1b[0m',
    peach = '\x1b[38;2;239;166;126m',
    bold = '\x1b[1m';
  const lines = [
    peach + '  ▐▛███▜▌   ' + clear + bold + 'Claude Code' + clear + dim + '  /  interactive',
    peach + '  ▝▜█████▛▘  ' + clear + dim + 'D:\\work\\ledger-api',
    peach + '    ▘▘ ▝▝',
    '',
    clear + '❯ 결제 재시도 시 중복 승인을 막아 줘.',
    '',
    mint + '● ' + clear + '기존 승인 경로와 테스트를 확인했습니다.',
    '',
    mint + '● ' + clear + bold + 'Read' + clear + '(src/payments/authorize.ts)',
    mint + '● ' + clear + bold + 'Update' + clear + '(src/payments/authorize.ts)',
    dim + '  └  ' + mint + '+  const existing = await keys.find(request.key);',
    mint + '     +  if (existing) return existing;',
    '',
    mint + '● ' + clear + bold + 'Bash' + clear + '(npm test -- authorize)',
    dim + '  └  ' + mint + 'PASS' + dim + '   8 passed  ·  1.42s',
    '',
    mint + '● ' + clear + '중복 요청 처리와 회귀 테스트를 추가했습니다.',
    clear + '  동시 요청에서 발생할 수 있는 경합은 별도 검증이 필요합니다.',
    '',
    dim + '  4 files changed   ' + mint + '+38  ' + peach + '−7' + clear,
    '',
  ];
  term.write(lines.map((s) => s + clear).join('\r\n'));
}
function openTerm() {
  term?.dispose();
  $('console').replaceChildren();
  term = new Terminal({
    convertEol: false,
    disableStdin: example,
    fontFamily: '"Cascadia Mono", Consolas, "Liberation Mono", "Malgun Gothic", monospace',
    fontSize: innerWidth < 1200 ? 13 : 14,
    lineHeight: 1.35,
    scrollback: 6500,
    cursorBlink: !example,
    cursorInactiveStyle: 'none',
    theme: {
      background: '#0f1216',
      foreground: '#dbe2e7',
      cursor: '#89e8c2',
      selectionBackground: '#37574f',
    },
  });
  fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open($('console'));
  term.onData((s) => {
    if (state.active && !example) api.input(s);
  });
  term.attachCustomKeyEventHandler((e) => {
    if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC') {
      safe(() => copy(term.getSelection()))();
      return false;
    }
    if (e.altKey && ['Digit0', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'KeyF'].includes(e.code))
      return false;
    return true;
  });
  resize();
  if (example) sampleText();
}
async function copy(s) {
  if (!s) return tell('복사할 영역을 선택하세요.');
  await navigator.clipboard.writeText(s);
  tell('복사했습니다.');
}
function project(s) {
  show($('welcome'), false);
  show($('guide'), !!s.pilot);
  show(main);
  repo = { files: [] };
  state = null;
  sync(s);
  switchTab('term');
  openTerm();
  refreshGit();
  boardOpenProject();
}
async function openFolder() {
  if (example) return settings();
  const s = await api.open();
  if (s) project(s);
}
async function begin(resume) {
  if (loading) return;
  loading = true;
  try {
    const saved = term.buffer.active.length;
    if (saved > term.rows || term.buffer.active.cursorY) term.writeln('\r\n── 새 연결 ──\r\n');
    await api.start({
      resume,
      observer: $('observer').checked,
      powershell: $('ps').checked,
      cols: term.cols,
      rows: term.rows,
    });
    if (example) sampleText();
    term.focus();
  } finally {
    loading = false;
  }
}
async function mark() {
  await api.read();
  tell('이 시점까지 확인했습니다.');
  if (innerWidth <= 740) main.classList.remove('slim');
}
async function boot(simulated) {
  example = simulated;
  api = example ? window.attachScenario(window.makeExample()) : window.desk;
  api.ondata((chunk) => term?.write(chunk));
  api.onstate(sync);
  api.onfault(tell);
  api.onlocation((address) => ($('url').value = address));
  const data = await api.init();
  info = data.info;
  show($('demoLabel'), example);
  $('cli').textContent = info.version || 'CLI 미연결';
  $('checks').replaceChildren(...checks());
  if (data.state) project(data.state);
  else show($('welcome'));
  if (example)
    $('browserHint').textContent =
      '예시 모드는 오프라인입니다. Windows 앱에서 HTTPS 페이지를 열 수 있습니다.';
}
on('health', settings);
on('demoLabel', settings);
on('choose', openFolder);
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
        '이 폴더의 PowerShell에서 아래 명령을 실행하면 처음에는 5개 중 2개가 실패합니다.'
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
    guide();
  }
});
on('project', openFolder);
on('examples', () => boot(true));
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
on('add', newHelper);
on('close', () => $('dialog').close());
on('note', () => edit('note'));
on('goalLine', () => edit('goal'));
on('mark', mark);
on('all', () => switchTab('log'));
on('gitRefresh', refreshGit);
on('toggle', () => {
  main.classList.remove('focus');
  main.classList.toggle('slim');
});
on('focus', () => {
  if (state) {
    boardMode(false);
    main.classList.remove('slim');
    main.classList.toggle('focus');
    switchTab('term');
  }
});
on('go', () =>
  example
    ? tell('예시 모드에서는 웹에 연결하지 않습니다.')
    : api.browse({ address: $('url').value, bounds: bounds() })
);
on('back', () => api.previous?.());
on('reload', () => api.refresh?.());
on('demoSubmit', () => {
  const input = $('demoInput');
  if (input.value.trim()) api.input(input.value);
  input.value = '';
  input.focus();
});
$('demoInput').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.isComposing) $('demoSubmit').click();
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
  if (e.code === 'KeyF') $('focus').click();
});
const observer = new ResizeObserver(() => requestAnimationFrame(resize));
observer.observe($('surface'));
observer.observe($('console'));
