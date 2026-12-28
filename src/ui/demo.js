// In-memory example only. No IPC, network calls, disk access or CLI commands.
window.makeExample = (index = 0, fork, pool) => {
  const start = Date.now(),
    stamp = (n) => start - n * 60000;
  const inputs = [
    ['Started', '', 23],
    ['SessionStart', '', 22],
    ['UserPromptSubmit', '', 21],
    ['PostToolUse', 'Read', 19],
    ['SubagentStart', '', 18],
    ['PostToolUse', 'Grep', 17],
    ['SubagentStop', '', 16],
    ['PostToolUse', 'Edit', 14],
    ['PostToolUse', 'Write', 13],
    ['PostToolUse', 'Bash', 9],
    ['Note', '', 7, '중복 승인 방지를 위해 키 보관 기간을 24시간으로 유지한다.'],
    ['ReviewStarted', '', 6],
    ['ReviewDone', '', 4],
    ['Stop', '', 2],
  ];
  const state = {
    provider: 'claude',
    routing: {
      epoch: 0,
      privateClaude: true,
      scope: 'personal',
      kind: 'personal',
      reason: 'gmail',
      locked: false,
      custom: false,
      domain: '',
    },
    otherSession: false,
    account: { state: 'connected', plan: 'Plus · 예시' },
    ...WeaveChecks.initial(),
    learning: WeaveAdapt.empty(),
    name: 'ledger-api',
    cwd: 'D:\\work\\ledger-api',
    active: true,
    phase: 'ready',
    seen: true,
    goal: '결제 재시도 시 중복 승인 방지 및 회귀 테스트',
    helpers: [
      {
        id: 'rev',
        name: '코드 검토',
        role: 'review',
        status: 'done',
        completedSeq: inputs.findIndex(([kind]) => kind === 'ReviewDone') + 1,
        time: stamp(4),
        result:
          '검토 결과 · 예시\n\n동일한 요청 키를 재사용하는 흐름은 확인했습니다. 서로 다른 인스턴스에서 동시에 같은 키가 들어오는 경우는 검증되지 않았습니다.\n\n근거\nsrc/payments/authorize.ts 42행\n조회와 저장 사이에 외부 승인 호출이 있습니다.\n\n제안\n저장소에 원자적으로 키를 선점하고, 두 요청이 동시에 도착하는 통합 테스트를 추가하세요.',
      },
      {
        id: 'test',
        name: '테스트 설계',
        role: 'test',
        status: 'done',
        time: stamp(11),
        result:
          '테스트 설계 · 예시\n\n1. 동일한 키로 두 번 요청했을 때 승인 호출은 1회다.\n2. 같은 키로 금액이 달라지면 충돌을 반환한다.\n3. TTL 경계와 병렬 요청을 독립적으로 검증한다.',
      },
    ],
    events: inputs.map(([kind, tool, n, message], i) => ({
      seq: i + 1,
      time: stamp(n),
      kind,
      tool,
      message,
    })),
    read: 7,
    seq: inputs.length,
    session: 'example',
    armed: false,
  };
  // Replayed observations use the same rolling estimator as the native app.
  if (index === 0) {
    const A = WeaveAdapt;
    const samples = [];
    const seed = (k, values, b) =>
      values.forEach((a, i) =>
        samples.push([k, 'seed' + i, a, b, start - (values.length - i) * 1200000])
      );
    seed('cost', [11, 14, 10, 13, 15, 12, 14, 13], 1);
    seed('check', [1, 0, 1, 1, 1, 0]);
    seed('role', [1, 0, 1], 'test');
    ['direct-0', 'look-1', 'direct-0', 'look-1', 'direct-1', 'look-1'].forEach((v, i) =>
      samples.push([
        'flow',
        'seed' + i,
        1,
        'Bash-' + v,
        start - (i < 3 ? 8 - i * 2 : 6 - i) * 1200000,
        'ES',
      ])
    );
    for (const i of [9, 7, 5])
      samples.push(['flow', 'safe' + i, 0, undefined, start - i * 1200000, 'RE']);
    seed('view', [1, 0]);
    for (const sample of samples.sort((x, y) => x[4] - y[4]))
      state.learning = A.record(state.learning, ...sample);
  }
  const changes = [
    [
      ' M',
      'src/payments/authorize.ts',
      '@@ -39,3 +39,6 @@\n export async function authorize(request: Payment) {\n-  return gateway.charge(request);\n+  const existing = await keys.find(request.key);\n+  if (existing) return existing;\n+  const result = await gateway.charge(request);\n+  return keys.save(request.key, result);\n }',
    ],
    [
      ' M',
      'src/payments/keys.ts',
      '@@ -7,2 +7,3 @@\n+export const KEY_TTL_HOURS = 24;\n export const keys = new KeyStore();',
    ],
    [
      'A ',
      'tests/authorize.spec.ts',
      '@@ -0,0 +1,4 @@\n+it("reuses an approval", async () => {\n+  const first = await authorize(payment);\n+  expect(await authorize(payment)).toEqual(first);\n+});',
    ],
    [' M', 'docs/payments.md', '@@ -1 +1,2 @@\n # Payments\n+동일 키 유효기간은 24시간이다.'],
  ];
  const info = {
    claude: true,
    codex: true,
    node: true,
    pwsh: true,
    git: true,
    hooks: true,
    review: true,
    version: 'Claude Code · 예시',
  };
  let director;
  // The displayed lock is a snapshot. Check the live work again before changing accounts.
  const routeLocked = () =>
    !!(
      state.active ||
      state.armed ||
      director.active ||
      director.running ||
      state.coach.until ||
      state.coach.status === 'working' ||
      state.checks[0]?.status === 'running' ||
      state.helpers.some((h) => h.status === 'running') ||
      api.run?.status === 'running'
    );
  const routeSnapshot = () => ({ ...state.routing, locked: routeLocked() });
  const inspect = () => structuredClone({ ...director.snapshot(), routing: routeSnapshot() });
  const emit = () => api.cb?.(inspect());
  function push(kind, message = '', tool = '', action) {
    if (kind === 'SessionStart') api.screen = '';
    const why = WeaveCriteria.reasonFor({ kind, tool });
    if (why) {
      const rows = WeaveCriteria.invalidate(state.criteria, why);
      if (rows !== state.criteria) {
        state.criteria = rows;
        cancel();
      }
    }
    state.events.push({
      provider: state.provider,
      kind,
      message,
      tool,
      action,
      time: Date.now(),
      seq: ++state.seq,
    });
    emit();
  }
  const api = {
    learn: async (cmd) => {
      if (cmd.op === 'simulate') {
        const cases = {
          cost: [cmd.high ? 14 : 5, 1],
          check: [+cmd.high],
          flow: [+cmd.high],
          view: [+cmd.high],
          role: [+cmd.high, 'test'],
        };
        state.learning = WeaveAdapt.record(
          state.learning,
          cmd.key,
          'ex' + state.learning.revision,
          ...cases[cmd.key]
        );
      } else {
        state.learning = WeaveAdapt.edit(state.learning, cmd, state);
        if (['reset', 'mode', 'switch'].includes(cmd.op)) director.stop('프로젝트 학습 설정 변경');
      }
      emit();
      return true;
    },
    init: async () => ({ info, state: inspect() }),
    routeProbe: async () => routeSnapshot(),
    routeSave: async ({ scope, domain, profile }) => {
      if (routeLocked()) throw Error('세션과 예약을 종료하고 업무 범위를 변경하세요.');
      if (
        !['personal', 'work', 'unset'].includes(scope) ||
        !['keep', 'default', 'choose'].includes(profile)
      )
        throw Error('업무 구분과 로그인 설정을 확인하세요.');
      const site = domain.trim().toLowerCase();
      if (
        site &&
        (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(site) || ['gmail.com', 'googlemail.com'].includes(site))
      )
        throw Error('회사 이메일 도메인을 입력하세요.');
      const custom = profile === 'choose' || (profile === 'keep' && state.routing.custom);
      const kind = custom ? (site ? 'company' : 'unknown') : 'personal';
      if (
        scope === state.routing.scope &&
        site === state.routing.domain &&
        custom === state.routing.custom &&
        profile !== 'choose'
      )
        return routeSnapshot();
      state.routing = {
        epoch: state.routing.epoch + 1,
        privateClaude:
          (scope === 'personal' && kind === 'personal') ||
          (scope === 'work' && kind === 'company'),
        scope,
        domain: site,
        custom,
        kind,
        reason: !custom ? 'gmail' : site ? 'domain' : 'unmatched',
        locked: false,
      };
      // Match Workspace.replaceClaudeMeter, including when Claude is inactive.
      // The project journal, tests, criteria and unsent drafts stay with the project.
      const prior = state.provider === 'claude' ? state : alt;
      const empty = { session: null, helpers: [], learning: WeaveAdapt.reset(prior.learning) };
      if (state.provider === 'claude') {
        Object.assign(state, empty);
        api.screen = '';
      } else {
        alt = empty;
        state.otherSession = false;
      }
      cancel();
      coach.override = null;
      coach.since = state.seq + 1;
      director.rebind();
      emit();
      return routeSnapshot();
    },
    onstate: (f) => (api.cb = f),

    onfault() {},
    onlocation() {},
    size() {},
    bounds() {},
    hide() {},
    git: async () => ({
      branch: 'feat/idempotency',
      files: changes.map(([status, name]) => ({ name, status })),
    }),
    diff: async (name) => changes.find((row) => row[1] === name)?.[2],
    goal: (g) => {
      state.goal = g;
      emit();
    },
    read: ({ through = state.seq } = {}) => {
      if (!Number.isSafeInteger(through) || through < 0 || through > state.seq)
        throw Error('확인 범위를 다시 선택하세요.');
      state.read = Math.max(state.read, through);
      emit();
    },
    note: (m) => push('Note', WeaveClearance.noteText(m)),
    start({ resume, observer, protect } = {}) {
      if (state.active) throw Error('이미 연결된 세션입니다.');
      if (state.provider === 'claude' && !state.routing.privateClaude)
        throw Error('업무에 맞는 Claude 프로필을 확인하세요.');
      if (state.provider === 'codex' && state.routing.scope !== 'personal')
        throw Error('개인 업무에서만 Codex를 직접 시작할 수 있습니다.');
      if (resume && !state.session) throw Error('이어갈 대화가 없습니다.');
      director.manual({ observer, protect });
      if (!resume) state.session = crypto.randomUUID();
      state.active = true;
      state.seen = !state.observerMuted;
      state.phase = 'ready';
      push('SessionStart');
      api.write(
        '\r\n  ' +
          (state.provider === 'claude' ? 'Claude Code' : 'Codex') +
          ' · ' +
          (resume ? '대화 재개' : '새 세션') +
          ' · 오프라인 예시\r\n  요청을 입력하세요. 실제 명령이나 모델 호출은 실행되지 않습니다.\r\n'
      );
      // Replay the original payment example only on its own fresh manual session.
      if (!secondary && !resume && state.provider === 'claude') api.trace(false);
    },
    stop() {
      state.active = false;
      state.seen = false;
      state.armed = false;
      state.phase = 'idle';
      push('Closed');
    },
    arm: (x) => {
      if (x && director.active) throw Error('프로젝트 오토파일럿을 먼저 중지하세요.');
      if (x && !WeaveChecks.budget(state).left) throw Error('자동 호출 한도를 확인하세요.');
      state.armed = !!x;
      state.remaining = x || 0;
      state.expires = Date.now() + 30 * 60 * 1000;
      push(x ? 'Armed' : 'Disarmed');
    },
    async review({ role, request }) {
      const h = {
        id: String(Date.now()),
        role,
        name: { review: '코드 검토', map: '구조 탐색', test: '테스트 설계' }[role],
        status: 'running',
        time: Date.now(),
        result: '',
      };
      state.helpers.push(h);
      push('ReviewStarted');
      setTimeout(() => {
        if (h.status !== 'running') return;
        h.status = 'done';
        h.result =
          '예시 응답 · ' +
          request +
          '\n\n' +
          (role === 'map'
            ? 'authorize → keys.find → gateway.charge → keys.save'
            : state.helpers[role === 'test' ? 1 : 0]?.result || '검토 예시가 완료되었습니다.');
        h.completedSeq = state.seq + 1;
        push('ReviewDone');
      }, 1300);
      return h.id;
    },
    cancel(id) {
      const h = state.helpers.find((x) => x.id === id);
      if (h) {
        h.status = 'cancelled';
        push('ReviewCancelled');
      }
    },
    forget() {
      state.learning = WeaveAdapt.empty();
      state.helpers = [];
      state.goal = '';
      state.read = 0;
      state.seq = 0;
      state.events = [];
      state.session = null;
      emit();
      return true;
    },
    input(q) {
      if (q === '\x1b') {
        api.write('\r\n  Esc · 예시 입력 중지\r\n');
        return;
      }
      const cmd = q.trim();
      api.write('\r\n\x1b[38;2;135;228;192m❯ \x1b[0m' + cmd.replace(/[\x00-\x1f\x7f]/g, '') + '\r\n');
      if (cmd === '/edit') {
        push('PostToolUse', '', 'Edit');
        push('Stop');
        api.write('  예시 편집 턴을 마쳤습니다.\r\n');
        if (state.armed && Date.now() < state.expires) {
          state.armed = --state.remaining > 0;
          if (charge('review')) api.review({ role: 'review', request: '예약된 검토' });
        }
      } else if (cmd === '/status')
        api.write('  변경 4개 · 병렬 요청 검증 필요 · 행위는 모두 예시입니다.\r\n');
      else
        api.write(
          '  /status  작업 요약     /edit  편집 턴 모의 실행\r\n  예시 모드에서는 실제 명령이 실행되지 않습니다.\r\n'
        );
    },
  };
  // This scenario uses the same PTY renderer as the live app. All replies are fixed.
  const coach = (state.coach = {
    global: WeaveLens.defaults(),
    override: null,
    remaining: 0,
    until: 0,
    status: 'idle',
    since: 1,
  });
  let replay = 0,
    reply = 0;
  const policy = () => coach.override || coach.global;
  const clearBrief = () => {
    reply++;
    coach.result = null;
    coach.status = 'idle';
    coach.note = '';
  };
  const cancel = () => {
    clearBrief();
    coach.investigation = false;
    coach.remaining = 0;
    coach.until = 0;
  };
  api.configureCoach = async ({ scope, policy: p }) => {
    cancel();
    if (scope === 'global') coach.global = p;
    if (scope === 'reset') coach.global = WeaveLens.defaults();
    coach.override = scope === 'session' ? p : null;
    emit();
    return true;
  };
  api.cancelCoach = async () => {
    cancel();
    emit();
    return true;
  };
  const charge = (kind) => {
    const b = WeaveChecks.budget(state);
    if (!b.left) return false;
    state.policy.charges = [...b.charges, { time: Date.now(), kind }];
    if (b.left === 1) {
      state.remaining = coach.remaining = 0;
      state.armed = coach.investigation = false;
    }
    return true;
  };
  api.limits = async ({ strict, limit }) => {
    cancel();
    state.armed = false;
    state.remaining = 0;
    state.policy = { ...state.policy, strict, limit };
    director.changed('프로젝트 한도 변경');
    push('Limits');
    return true;
  };
  api.reserveCoach = async (a) => {
    const n = a?.n || 0;
    if (n && director.active) throw Error('프로젝트 오토파일럿을 먼저 중지하세요.');
    if (n && WeaveCriteria.summary(state).hold) throw Error('완료 기준을 확인한 뒤 예약하세요.');
    if (n && WeaveChecks.hold(state)) throw Error('테스트 결과를 확인한 뒤 예약하세요.');
    if (n && !WeaveChecks.budget(state).left) throw Error('자동 호출 한도를 확인하세요.');
    if (secondary && n) throw Error('예약 재생 예시는 ledger-api에서 사용할 수 있습니다.');
    coach.investigation = !!a?.investigation;
    coach.remaining = n;
    coach.until = n ? Date.now() + 1800000 : 0;
    emit();
    return true;
  };
  api.briefCoach = async (excerpt, automatic = false) => {
    if (automatic && (WeaveChecks.hold(state) || !charge('coach'))) return false;
    const ticket = ++reply;
    coach.status = 'working';
    coach.result = null;
    emit();
    await new Promise((r) => setTimeout(r, 720));
    if (ticket !== reply) return false;
    const p = policy(),
      send =
        WeaveLens.abstain(p) || p.mode === 'watch'
          ? 'wait'
          : p.mode === 'prepare'
            ? 'prepare'
            : 'suggest';
    const fail = WeaveLens.signal(state.events).failures > 0;
    coach.result = {
      time: Date.now(),
      decision: send,
      automatic,
      cost: 0,
      summary: fail
        ? '동시 요청 검증에서 실패 신호가 관찰됐습니다.'
        : '최근 턴이 끝났습니다. 저장소 수준의 검증이 남았습니다.',
      risk: '실제 다중 인스턴스와 결제사 재시도는 확인되지 않았습니다.',
      action: fail
        ? '키를 먼저 선점한 뒤 동일 키 요청을 동시에 실행해 보세요.'
        : '두 인스턴스의 동시 요청에서도 승인 함수를 한 번만 호출하는지 확인하세요.',
      alternative: '코드를 더 바꾸기 전에 실패 재현 조건과 저장 계약만 합의하세요.',
      draft:
        send === 'wait'
          ? ''
          : [
              p.direction,
              '동일한 키의 성공과 실패가 어떻게 공유되는지 재현하고 호출 횟수로 검증해 주세요.',
            ]
              .join(' ')
              .trim()
              .slice(0, 790),
    };
    coach.status = 'done';
    if (automatic && fail && coach.investigation && send === 'prepare' && charge('follow')) {
      coach.investigation = false;
      const result = coach.result;
      result.helper = await api.review({
        role: 'test',
        request: '상주 AI가 실패 신호를 확인해 요청한 독립 테스트 검토',
      });
    }
    emit();
    return true;
  };
  const oldStop = api.stop,
    oldForget = api.forget,
    oldGoal = api.goal;
  api.stop = () => {
    replay++;
    cancel();
    coach.override = null;
    director.stop('직접 종료');
    director.interrupt();
    oldStop();
  };
  api.forget = () => {
    replay++;
    cancel();
    coach.override = null;
    return oldForget();
  };
  api.goal = (g) => {
    cancel();
    if (g !== state.goal) {
      state.criteria = WeaveCriteria.invalidate(state.criteria, 'goal');
      state.goal = g;
      state.goalEpoch = crypto.getRandomValues(new Uint32Array(1))[0] + 1;
      director.changed('목표 변경');
    }
    oldGoal(g);
  };
  const mint = '\x1b[38;2;135;228;192m',
    reset = '\x1b[0m',
    red = '\x1b[38;2;255;155;140m';
  const first = [
    ['UserPromptSubmit', '', '❯ 결제 재시도 시 중복 승인을 막아 줘.'],
    [
      'PostToolUse',
      'Read',
      '● Read(src/payments/authorize.ts)\n  └  결제 처리 경로와 저장 순서 확인\n● Read(src/payments/keys.ts)\n  └  키 보관 기간 24시간',
    ],
    [
      'PostToolUse',
      'Edit',
      '● Update(src/payments/authorize.ts)\n  − return gateway.charge(input);\n  + const saved = await payments.get(key);\n  + if (saved) return saved;\n  + const result = await gateway.charge(input);\n  + return payments.set(key, result);',
    ],
    ['PostToolUse', 'Bash', '● Bash(npm test -- authorize)\n  PASS  8 passed  ·  1.42s'],
    [
      'PostToolUseFailure',
      'Bash',
      '● Bash(npm test -- concurrency)\n  FAIL  동일 키 요청 4개에서 승인 함수가 4회 호출됨\n  Expected  1\n  Received  4\n  at tests/authorize.spec.ts:42',
    ],
    [
      'Stop',
      '',
      '● 요청이 동시에 도착하면 중복 승인이 발생합니다.\n  승인 전에 요청 키를 선점하는 방식이 필요합니다.',
    ],
  ];
  const fixed = [
    ['UserPromptSubmit', '', '❯ 키를 먼저 선점하고 같은 테스트를 다시 실행해 줘.'],
    [
      'PostToolUse',
      'Edit',
      '● Update(src/payments/authorize.ts)\n  − const result = await gateway.charge(input);\n  + return payments.runOnce(key, () => gateway.charge(input));',
    ],
    [
      'PostToolUse',
      'Bash',
      '● Bash(npm test -- concurrency)\n  PASS  9 passed  ·  1.36s\n  Expected  1\n  Received  1',
    ],
    [
      'Stop',
      '',
      '● 단일 프로세스의 동시 요청 검증을 마쳤습니다.\n  여러 인스턴스가 같은 저장소를 쓸 때의 동작은 확인이 필요합니다.',
    ],
  ];
  api.trace = async (play, repair = false) => {
    const id = ++replay;
    clearBrief();
    if (!play) {
      if (state.events.at(-1)?.kind === 'Stop') state.events.pop();
      state.events.push(
        {
          provider: state.provider,
          kind: 'PostToolUseFailure',
          tool: 'Bash',
          time: stamp(3),
          seq: ++state.seq,
        },
        { provider: state.provider, kind: 'Stop', tool: '', time: stamp(2), seq: ++state.seq }
      );
      emit();
    }
    for (const [kind, tool, s] of repair ? fixed : first) {
      if (play) await new Promise((r) => setTimeout(r, kind === 'UserPromptSubmit' ? 30 : 850));
      if (id !== replay) return;
      if (play && tool === 'Bash') {
        api.write('  검사 실행 중…');
        await new Promise((r) => setTimeout(r, 430));
        if (id !== replay) return;
        api.write('\r\x1b[2K');
      }
      const out = s
        .split('\n')
        .map((l) => (l.includes('FAIL') ? red : /^●|^❯|PASS|\+ /.test(l) ? mint : '') + l + reset)
        .join('\r\n');
      api.write(out + '\r\n');
      if (play) {
        state.phase = kind === 'Stop' ? 'ready' : 'busy';
        push(kind, '', tool);
      }
    }
    if (
      play &&
      coach.remaining &&
      Date.now() < coach.until &&
      WeaveLens.matches(policy(), WeaveLens.signal(state.events))
    ) {
      coach.remaining--;
      api.briefCoach('', true);
    }
  };

  // Each demo project has its own terminal history and event stream. Nothing goes to disk.
  const profiles = [
    ['ledger-api', '동일 키 4건으로 회귀 검증', '재시도 후 승인 호출이 한 번인지 확인'],
    ['identity-api', '접근 범위 다시 확인', '읽기 요청의 대상과 운영 파일 포함 여부 확인'],
    ['storefront-web', '키보드 탐색 결과 공유', '디자인팀의 포커스 이동 규칙 확인 대기'],
  ];
  const [name, title, reason] = fork
    ? [
        'weave-' + (fork.label.replace(/ +/g, '-') || 'session') + '-demo' + index,
        '병렬 세션 연습',
        '예시와 실제 작업 폴더의 차이를 확인하세요.',
      ]
    : profiles[index];
  const secondary = index !== 0;
  state.tasks = [
    { id: 'seed-' + index, title, reason, at: stamp(3), seq: state.seq, waiting: index === 2 },
  ];
  if (secondary) {
    state.name = name;
    state.cwd = 'D:\\work\\' + name;
    state.session = 'demo-' + index;
    state.goal =
      index === 1
        ? '인증 토큰 갱신 실패 시 재시도 범위를 검토한다.'
        : '키보드만으로 상품 필터를 열고 닫을 수 있게 한다.';
    state.phase = index === 1 ? 'approval' : 'ready';
    state.helpers = [];
    state.read = 0;
    state.events = (
      index === 1
        ? ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PermissionRequest']
        : ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PostToolUse', 'Stop']
    ).map((kind, i) => ({
      kind,
      seq: i + 1,
      time: stamp(7 - i),
      tool: i === 2 ? 'Read' : i === 3 ? (index === 1 ? 'Read' : 'Bash') : '',
    }));
    state.seq = state.tasks[0].seq = state.events.length;
    changes.splice(0, changes.length);
    if (index === 2)
      changes.push([
        ' M',
        'src/Filter.tsx',
        '@@ -7 +7 @@\n-  return null;\n+  trigger.current?.focus();',
      ]);
  }
  if (fork) {
    if (fork.routing) state.routing = structuredClone(fork.routing);
    Object.assign(state, {
      provider: fork.provider,
      session: null,
      active: false,
      seen: false,
      phase: 'idle',
      goal: '',
      tasks: [],
      events: [],
      read: 0,
      seq: 0,
    });
  }
  state.criteria = secondary
    ? []
    : [
        {
          id: 'repeat',
          title: '순차 재시도 시 기존 승인 반환',
          status: 'verified',
          note: '동일 키로 두 번 요청해 반환값 일치를 확인함',
          at: stamp(4),
          seq: state.seq,
        },
        {
          id: 'race',
          title: '같은 키로 4건 동시 요청 시 승인 1회',
          status: 'blocked',
          note: '단일 프로세스에서 승인 함수가 4회 호출됨',
          at: stamp(2),
          seq: state.seq,
        },
        {
          id: 'shared',
          title: '서버 두 대에서 중복 승인 방지',
          status: 'pending',
          note: '',
          at: stamp(2),
          seq: state.seq,
        },
      ];
  api.listScope = async () => changes.map((x) => x[1]);
  api.criterionSource = async (name) => ({ name, revision: '7d9c3e198c03'.padEnd(64, '0') });
  api.criterion = async (cmd) => {
    const proof = state.checks[0];
    if (
      cmd.proof &&
      (!proof ||
        proof.id !== cmd.proof ||
        proof.status !== 'passed' ||
        (proof.runId && !api.run?.applied))
    )
      throw Error('현재 코드가 테스트 통과본과 다릅니다.');
    const source = cmd.proof
      ? {
          id: proof.id,
          revision: proof.target,
          names: proof.names,
          total: proof.result.total,
          time: proof.time,
        }
      : cmd.source
        ? await api.criterionSource(cmd.source.name)
        : undefined;
    if (cmd.op === 'verified' && ['approval', 'busy'].includes(state.phase))
      throw Error('세션 입력 대기 후 확인하세요.');
    state.criteria = WeaveCriteria.modify(state, cmd, () => crypto.randomUUID(), source);
    director.changed('완료 기준 변경');
    cancel();
    push('Criterion', '', '', cmd.op);
    return true;
  };
  api.changed = (applied) => {
    const x = state.checks?.[0];
    if (x?.result) {
      const target = (applied ? 'b' : 'a').repeat(64);
      state.testMatch = x.target === target ? 'target' : x.revision === target ? 'original' : '';
      if (!state.testMatch) {
        x.status = 'stale';
        x.reviewed = false;
      }
    }
    state.criteria = WeaveCriteria.invalidate(state.criteria, 'patch');
    cancel();
    emit();
  };
  api.testEvent = (record, panel, kind) => {
    if (kind === 'CheckFinished') state.learning = WeaveAdapt.testResult(state.learning, record);
    state.checks = [record, ...state.checks.filter((x) => x.id !== record.id)].slice(0, 8);
    state.testPanel = panel;
    state.testMatch = record.result ? (record.runId ? 'original' : 'target') : '';
    if (WeaveChecks.attention(state)) cancel();
    if (kind) push(kind);
    else emit();
  };
  api.ackValidation = async ({ id, status }) => {
    const x = state.checks?.[0];
    if (x?.id !== id || x.status !== status || !WeaveChecks.attention(state))
      throw Error('최근 검증을 다시 확인하세요.');
    x.reviewed = true;
    push('CheckReviewed');
    return true;
  };
  api.draft = async (s) => {
    const note = typeof s === 'string';
    const text = (note ? s : s.instruction).replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ').trim();
    return (note ? '검토 메모 · ' : '작업 지시 · ') + text;
  };
  api.secondary = secondary;
  api.inspect = inspect;
  api.expire = () => director.expire();
  api.director = async (req) => structuredClone(await director.command(req));
  api.seedDirector = (goal, direction) => director.seed(goal, direction);
  api.previewScenario = (value) => director.scenario(value);
  api.previewStep = () => director.step();
  api.autopilot = async (input) => {
    if (input !== false) throw Error('예시 위임은 프로젝트 오토파일럿에서 설정하세요.');
    director.stop('세션 자동 진행 해제');
    return true;
  };
  api.task = async (cmd) => {
    const { tasks, message } = WeaveWork.modify(state, cmd, () => crypto.randomUUID());
    state.tasks = tasks;
    director.changed('등록한 업무 변경', { recordIdle: false });
    if (message) push('Note', message);
    else emit();
    return true;
  };
  const oldConfigure = api.configureCoach;
  api.inherit = (policy) => {
    coach.global = policy;
    if (!coach.override) {
      cancel();
      director.changed('전역 방향 변경');
    }
    emit();
  };
  api.configureCoach = async (input) => {
    const result = await oldConfigure(input);
    director.changed('개입 정책 변경');
    emit();
    if (['reset', 'global'].includes(input.scope)) api.share?.(coach.global);
    return result;
  };
  const resetAll = api.forget;
  api.forget = () => {
    director.stop('프로젝트 기록 삭제');
    director.interrupt();
    Object.assign(state, WeaveChecks.initial(), { testPanel: null, testMatch: '' });
    state.tasks = [];
    state.criteria = [];
    alt = { session: null, helpers: [], learning: WeaveAdapt.empty() };
    state.otherSession = false;
    state.provider = 'claude';
    api.screen = '';
    director.reset();
    return resetAll();
  };
  if (secondary) {
    api.git = async () => ({
      branch: fork ? 'weave/' + name.slice(6) : index === 1 ? 'fix/token-refresh' : 'a11y/filter',
      files: changes.map(([status, name]) => ({ name, status })),
    });
    api.prepare = async () => null;
    api.trace = async () =>
      api.write(
        (index === 1
          ? '❯ 토큰 갱신 정책을 정리해 줘.\n● Read(src/auth/refresh.ts)\n  └  만료된 토큰만 한 번 재발급합니다.\n● 설정 파일을 추가로 읽기 전에 범위를 확인하세요.\n  권한 요청 예시 · Read(config/session.json)\n  예시에서 /deny 를 입력하면 거절 후 재검토합니다.'
          : '❯ 필터를 닫으면 원래 버튼으로 돌아가게 해 줘.\n● Read(src/Filter.tsx)\n  └  키보드 이벤트와 포커스 복귀 경로 확인\n● Update(src/Filter.tsx)\n  + trigger.current?.focus();\n● Bash(npm test -- keyboard)\n  PASS  6 passed  ·  0.62s\n● Tab과 Esc 키 동작을 확인했습니다. 스크린 리더 검증은 남았습니다.'
        ).replaceAll('\n', '\r\n') + '\r\n'
      );
    api.arm = (x) => {
      if (x) throw Error('예약 재생 예시는 ledger-api에서 사용할 수 있습니다.');
    };
    api.review = async ({ role, request }) => {
      const h = {
        id: String(Date.now()),
        role,
        name: '범위 검토',
        time: Date.now(),
        status: 'done',
        completedSeq: state.seq + 1,
        result: request + '\n\n' + reason,
      };
      state.helpers.push(h);
      push('ReviewDone');
      return h.id;
    };
    api.briefCoach = async () => {
      coach.status = 'done';
      coach.result = {
        time: Date.now(),
        decision: index === 1 ? 'human' : 'suggest',
        summary: state.goal,
        risk: reason,
        action: title,
        alternative: '추가 조사에 앞서 검토 범위를 확정하세요.',
        draft: title,
        cost: 0,
      };
      emit();
      return true;
    };
    api.onflow = () => {};
  }
  let display;
  api.screen = '';
  api.ondata = (f) => {
    display = f;
  };
  api.write = (s) => {
    api.screen = (api.screen + s).slice(-150000);
    display?.(s);
  };
  let alt = { session: null, helpers: [], learning: WeaveAdapt.empty() };
  api.provider = async (provider) => {
    if (provider === state.provider) return;
    if (state.active || director.active) throw Error('먼저 세션과 예약을 종료하세요.');
    const { session, helpers, learning } = state;
    Object.assign(state, alt, { provider, otherSession: !!session, seen: false });
    alt = { session, helpers, learning };
    director.rebind();
    api.screen = '';
    emit();
  };
  api.refreshAccount = async () => director.refreshAccount();
  api.codexSend = async ({ message }) => {
    if (!state.active || state.provider !== 'codex') return;
    push('UserPromptSubmit');
    api.write('\r\n❯ ' + message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ') + '\r\n');
    push('PostToolUse', '', 'PowerShell');
    api.write(
      '● PowerShell(npm test)\r\n  PASS · 예시 테스트를 확인했습니다. 실제 요청은 전송하지 않았습니다.\r\n'
    );
    push('Stop');
  };
  const special = api.input;
  api.input = (q) => {
    if (!state.active) return;
    const cmd = q.trim();
    if (q === '\x1b') {
      director.stop('직접 입력');
      if (!director.interrupt()) special(q);
      return;
    }
    if (state.provider !== 'claude') return;
    if (state.phase === 'approval') {
      if (cmd === '/deny') {
        director.deny();
      } else api.write('  권한 확인 대기 · /deny 를 입력하면 거절합니다.\r\n');
      return;
    }
    if (!routingAllowed()) throw Error('업무에 맞는 Claude 계정을 확인하세요.');
    if (director.running) throw Error('진행 중인 예시 턴을 먼저 확인하세요.');
    if (cmd === '/status' && secondary)
      return api.write(
        '  ' +
          (state.phase === 'ready' ? '요청 대기' : '상태 확인') +
          ' · 예시 프로젝트 · 자동 개입 ' +
          (director.active ? '켜짐' : '꺼짐') +
          '\r\n'
      );
    if (cmd === '/help' || cmd === '/status' || (cmd === '/edit' && !director.active))
      return special(q);
    if (cmd) director.user(cmd);
  };
  function routingAllowed() {
    return state.routing.privateClaude;
  }
  const trace = api.trace;
  api.trace = async (play, repair) => {
    if (fork)
      return api.write(
        state.active ? '병렬 작업 · 오프라인 예시입니다. 실제 요청이나 파일 변경은 없습니다.\r\n' : ''
      );
    if (state.provider === 'codex')
      return api.write(
        'Codex · ChatGPT Plus · 오프라인 예시\r\n❯ 지금 남은 검증은?\r\n● PowerShell(npm test)\r\n  PASS  8건 통과\r\n● 병렬 요청의 중복 승인을 확인했습니다. 운영 환경 검증은 남아 있습니다.\r\n'
      );
    if (play && (director.active || director.running))
      throw Error('자동 개입과 진행 중인 예시 턴을 먼저 중지하세요.');
    if (play && !repair) api.screen = '';
    return trace(play, repair);
  };
  director = WeaveDirectorDemo.create({ state, api, push, emit, cancel, charge, pool });
  let restored = false;
  api.restoreScreen = () => {
    if (api.screen) display?.(api.screen);
    else if (!restored && state.active) api.trace(false);
    restored = true;
  };

  return api;
};
