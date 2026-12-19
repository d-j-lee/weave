// In-memory example only. No IPC, network calls, disk access or CLI commands.
window.makeExample = () => {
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
    name: 'ledger-api',
    cwd: 'D:\\work\\ledger-api',
    active: true,
    phase: 'ready',
    seen: true,
    goal: '결제 재시도 시 중복 승인을 막고 회귀 테스트를 추가한다.',
    helpers: [
      {
        id: 'rev',
        name: '코드 검토',
        role: 'review',
        status: 'done',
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
    node: true,
    pwsh: true,
    git: true,
    hooks: true,
    review: true,
    version: 'Claude Code · 예시',
  };
  const emit = () => api.cb(structuredClone(state));
  function push(kind, message = '', tool = '') {
    state.events.push({ kind, message, tool, time: Date.now(), seq: ++state.seq });
    emit();
  }
  const api = {
    init: async () => ({ info, state: structuredClone(state) }),
    onstate: (f) => (api.cb = f),
    ondata: (f) => (api.write = f),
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
    read: () => {
      state.read = state.seq;
      emit();
    },
    note: (m) => push('Note', m),
    start() {
      state.active = true;
      state.seen = true;
      state.phase = 'ready';
      push('SessionStart');
    },
    stop() {
      state.active = false;
      state.armed = false;
      state.phase = 'idle';
      push('Closed');
    },
    arm: (x) => {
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
          api.review({ role: 'review', request: '예약된 검토' });
        }
      } else if (cmd === '/status')
        api.write('  변경 4개 · 병렬 요청 검증 필요 · 행위는 모두 예시입니다.\r\n');
      else
        api.write(
          '  /status  작업 요약     /edit  편집 턴 모의 실행\r\n  예시 모드에서는 실제 명령이 실행되지 않습니다.\r\n'
        );
    },
  };
  return api;
};
