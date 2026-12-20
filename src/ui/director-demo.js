// In-memory adapters for the same Director used in the Windows main process.
// No desk bridge, real credentials, subprocesses, disk access or network calls.
(function (root) {
  'use strict';
  const R = WeaveRunway;
  function check(ok, why = '요청을 확인하세요.') {
    if (!ok) throw Error(why);
  }
  function text(value, max = 500) {
    check(typeof value === 'string' && value.length <= max && !value.includes('\0'));
    return value.trim();
  }
  // Model responses are illustrative. Nothing here certifies a real task or
  // promotes the simulated wording to a verified criterion.
  function assessment(s, direction) {
    const first = WeaveLens.safe(direction.split('\n')[0], 300).toWellFormed();
    const draft = first.replace(/^(?:목표|goal)\s*[:·]\s*/i, '');
    const explicit = first !== draft;
    const related =
      !!s.goal && s.goal.split(/\s+/).some((word) => word.length >= 2 && first.includes(word));
    const goal = (!s.goal || explicit || related) && draft ? draft : s.goal || '확인할 결과 정하기';
    const gap = WeaveCriteria.summary(s);
    const permission = s.phase === 'approval';
    const next = gap.first?.title || s.tasks?.find((t) => !t.waiting)?.title;
    const docs = /링크|안내|문서|\b(?:docs?|links?|guide|readme)\b/i.test(goal);
    const failed = WeaveLens.signal(s.events).failures > 0;
    const answer = {
      action: 'continue',
      impact: 'low',
      consensus: false,
      goal,
      done: gap.total ? '등록된 기준에서 확인한 근거만 반영했습니다.' : '검증된 완료 기준이 없습니다.',
      current: s.active
        ? '최근 턴의 진행 근거를 검토했습니다.'
        : s.session
          ? '중단한 대화와 현재 목표를 대조했습니다.'
          : '첫 작업의 범위를 확인했습니다.',
      remaining: next
        ? '다음 항목 · ' + next
        : docs
          ? '내부 링크의 대상 파일과 외부 주소를 구분해 확인하세요.'
          : '정상 입력과 경계 입력의 근거를 확인하세요.',
      next: docs
        ? '사용 안내의 내부 링크부터 확인하세요.'
        : '예시 계획에서 가장 작은 검증 항목부터 확인하세요.',
      reason: '현재 목표 안에서 한 단위씩 검증할 수 있습니다.',
    };
    if (s.name === 'ledger-api' && gap.blocked)
      Object.assign(answer, {
        done: '순차 재시도 시 기존 승인을 반환했습니다.',
        current: '동시 요청 4건에서 중복 승인이 관찰됐습니다.',
        remaining: '키를 먼저 선점한 뒤 동일한 조건으로 재검증하세요.',
      });
    if (permission || gap.blocked || gap.stale || goal !== s.goal)
      Object.assign(answer, {
        action: 'ask',
        consensus: true,
        impact: permission ? 'high' : 'medium',
        reason: goal !== s.goal ? '목표 초안을 확인해야 합니다.' : '진행을 막는 조건이 남아 있습니다.',
        next: goal !== s.goal ? '제안된 목표를 검토하세요.' : '범위와 검증 근거를 확인하세요.',
      });
    else if (failed)
      Object.assign(answer, {
        action: 'investigate',
        impact: 'medium',
        reason: '도구 실패가 기록됐습니다.',
        next: '원인을 한 가지만 확인하세요.',
      });
    return answer;
  }

  class MemoryStore {
    constructor(w) {
      this.rows = w.rows;
      this.key = w.storageKey;
      this.available = true;
    }
    load() {
      return this.rows.get(this.key);
    }
    save(data) {
      this.rows.set(this.key, data);
    }
  }
  const { Director } = WeaveDirectorEngine({
    D: WeaveDirector,
    check,
    text,
    hasCredential: WeaveClearance.hasCredential,
    abstain: WeaveLens.abstain,
    capacity: WeaveMission.capacity,
    randomInt: () => crypto.getRandomValues(new Uint32Array(1))[0] + 1,
    DirectorStore: MemoryStore,
    async advise(w, request) {
      check(request.valid());
      const answer = assessment(w.journal.data, request.direction);
      w.reserve('coach');
      request.onDispatch();
      // Keep an actual cancellation boundary between billing and completion.
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 520);
        request.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(Error('브리핑을 중지했습니다.'));
          },
          { once: true }
        );
      });
      check(request.valid());
      return answer;
    },
    async launchDirector(w, input) {
      check(input.valid() && !w.pty && !w.flight.armed);
      w.reserve('normal');
      w.flight.attach(input, true);
      input.onDispatch();
      w.open(input.resume, true);
    },
  });

  function create({ state: s, api, push, emit, cancel, charge, pool }) {
    const meter = WeavePreviewMeter.create(s, Date.now, pool);
    const rows = new Map();
    let mode = 'normal',
      last = '',
      protectedSession = true,
      queued,
      heartbeat;
    let director;
    const turns = WeavePreviewTurns.create({
      state: s,
      write: (data) => api.write(data),
      emit,
      push,
      onEvent: observe,
      delivery: () => flight.grant?.delivery,
    });
    const scope = () => [s.provider, s.routing.epoch].join('/');
    const flight = {
      clock: Date.now,
      config: R.defaults(),
      grant: null,
      note: '',
      get armed() {
        return !!this.grant;
      },
      willFit(kind) {
        return meter.can(kind);
      },
      cancel(note) {
        if (!this.grant) return;
        this.note = note;
        this.grant = null;
        queued = null;
      },
      attach(input, initial) {
        const left = input.max - Number(initial);
        this.grant = {
          directed: true,
          id: s.session,
          started: !initial && s.phase === 'busy',
          owner: director.grant,
          initial,
          investigate: input.investigate,
          single: initial && input.single === true,
          progress: false,
          handled: false,
          chain: false,
          finish: !left,
          left,
          fallback: input.fallback,
        };
        this.note = initial
          ? '첫 요청 확인 중'
          : this.grant.started
            ? '현재 턴의 종료 신호 대기'
            : '다음 직접 요청 대기';
      },
      arm(input, confirm) {
        check(protectedSession && s.active && !this.armed && confirm());
        this.attach(input, false);
        return true;
      },
      snapshot() {
        const g = this.grant;
        return {
          enabled: protectedSession,
          config: this.config,
          armed: !!g,
          status: g ? (g.started ? 'active' : 'armed') : this.note ? 'hold' : 'off',
          note: this.note,
          remaining: g?.left || 0,
          until: g?.owner?.until || 0,
          wakesLeft: 0,
          wakeAt: 0,
          history: [],
          view: meter.view(),
          intent: g
            ? {
                failed: !!g.failed,
                handled: g.handled,
                progress: !g.started || g.progress,
                finish: !!g.finish,
                ...(g.owner?.handbackCue ? { returning: true } : {}),
              }
            : null,
        };
      },
    };
    const w = {
      rows,
      flight,
      journal: { data: s },
      cap: { hooks: true, batch: true },
      get cwd() {
        return s.cwd;
      },
      get storageKey() {
        const { scope, domain, kind, custom } = s.routing;
        // Like the host, restore history for this profile and work scope only.
        // Runtime approvals still use the strictly increasing routing epoch.
        return JSON.stringify([s.provider, scope, domain, kind, !!custom]);
      },
      get director() {
        return director;
      },
      get pty() {
        return s.active ? s.session : null;
      },
      get batch() {
        return { run: api.run, active: api.run?.status === 'running' };
      },
      get coach() {
        return {
          current: s.coach.override || s.coach.global,
          arm: !!s.coach.until,
          busy: s.coach.status === 'working',
        };
      },
      get validation() {
        return { busy: s.checks?.[0]?.status === 'running' };
      },
      get auto() {
        return { armed: s.armed };
      },
      routing: {
        get settings() {
          return s.routing;
        },
        assert(grant) {
          check(
            grant === scope() &&
              s.provider === 'claude' &&
              s.routing.privateClaude &&
              s.routing.scope !== 'unset',
            '예시 프로젝트와 계정을 확인하세요.'
          );
        },
      },
      privateGrant() {
        const key = scope();
        this.routing.assert(key);
        return key;
      },
      async verifyClaude(grant) {
        this.routing.assert(grant);
      },
      drain() {},
      setGoal(value, byDirector, goalEpoch) {
        if (s.goal !== value) {
          s.criteria = WeaveCriteria.invalidate(s.criteria, 'goal');
          s.goalEpoch = goalEpoch;
        }
        s.goal = value;
        cancel();
      },
      reserve(kind) {
        check(meter.can(kind), meter.view().why);
        check(charge(kind === 'coach' ? 'coach' : 'turn'), '프로젝트 자동 호출 한도를 확인하세요.');
        meter.take(kind);
      },
      async startChecked(options, valid) {
        check(valid() && !s.active);
        if (mode === 'cold') {
          meter.sample();
          mode = 'normal';
        }
        this.open(options.resume, false);
      },
      open(resume, automatic) {
        check(!s.active && s.provider === 'claude');
        if (!resume) s.session = crypto.randomUUID();
        check(s.session);
        protectedSession = true;
        Object.assign(s, { active: true, seen: true, phase: 'ready', observerMuted: false });
        push('SessionStart');
        api.write('\r\n  Claude Code · ' + (resume ? '대화 재개' : '새 세션') + ' · 오프라인 예시\r\n');
        if (automatic) {
          flight.grant.id = s.session;
          queued = { automatic: true, mode, resume };
        } else api.write('  한도 보호 연결 · 직접 요청을 기다립니다.\r\n');
      },
      snapshot() {
        return { ...s, flight: flight.snapshot() };
      },
      update() {
        // start() must see the fully attached grant and the new session ID.
        if (queued && !director.busy && director.grant?.attached) {
          const next = queued;
          queued = null;
          if (!turns.start(next)) director.cancel('예시 세션 연결을 확인하세요.', 'pilot');
        }
        emit();
        schedule();
      },
    };
    function schedule() {
      clearTimeout(heartbeat);
      if (director.armed)
        heartbeat = setTimeout(() => {
          director.tick();
          schedule();
        }, 1000);
    }
    function observe(e) {
      // Only fixture captions reach the preview. Keep the event journal metadata-only.
      last = e.summary || (e.kind === 'Interrupt' ? '예시 턴을 중지했습니다.' : '');
      const g = flight.grant;
      // Simulate the loss of a host after the first tool result. Drop all
      // in-memory execution authority and reopen from the last receipt alone.
      if (mode === 'interrupted' && g && e.kind === 'PostToolUse') {
        mode = 'normal';
        meter.setScenario(mode);
        Object.assign(s, { active: false, seen: false, phase: 'idle' });
        // In this rehearsal the same operator stays in the recovery editor.
        const stream = director.stream;
        director.clear();
        rebind();
        director.stream = stream;
        last = '위임 도중 예시 프로젝트를 다시 열었습니다. 세션 요청을 자동으로 반복하지 않습니다.';
        api.write('  오프라인 예시 · 중단 후 프로젝트 다시 열기\r\n');
        push('Closed');
        return false;
      }
      let output;
      if (g) {
        if (!director.valid(g.owner) || g.id !== e.session) flight.cancel('위임 상태 변경');
        else if (['PermissionRequest', 'StopFailure', 'SessionEnd', 'Interrupt'].includes(e.kind))
          flight.cancel('권한, 중단 또는 세션 종료 · 직접 확인하세요.');
        else if (e.kind === 'UserPromptSubmit') {
          if (g.started || g.initial !== e.automatic) flight.cancel('새 직접 요청 · 기존 진행 해제');
          else {
            g.started = true;
            g.progress = false;
            if (g.investigate || g.single) g.finish = true;
            if (g.initial) {
              g.initial = false;
              g.delivery = g.investigate ? 'inspect' : g.single ? 'single' : 'advance';
              output = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit' } };
            }
            flight.note = '방향과 중단 조건을 요청에 연결했습니다.';
          }
        } else if (e.kind === 'PostToolUse' || e.kind === 'PostToolUseFailure') {
          g.progress = true;
          if (e.kind === 'PostToolUseFailure') g.failed = true;
        } else if (e.kind === 'Stop') {
          if (g.delivery && e.automatic && g.chain === e.chain && !s.problem) director.finishTurn(e);
          const progress = e.progress !== false && g.progress;
          const choice = R.decision(
            meter.view(),
            { ...flight.config, fallback: g.fallback },
            {
              blocked: !!e.halt || g.chain !== e.chain,
              remaining: g.left,
              progress,
              failed: g.failed,
              handled: g.handled,
            }
          );
          if (g.owner.handbackCue && g.chain === e.chain)
            flight.cancel('지정한 조건으로 인계 · ' + g.owner.handbackCue);
          else if (g.finish) flight.cancel('마지막 승인 단계를 마쳤습니다. 결과를 확인하세요.');
          else if (e.halt) flight.cancel('완료 또는 판단 요청 신호 · 근거를 확인하세요.');
          else if (!['normal', 'short'].includes(choice.kind)) flight.cancel(choice.text);
          else {
            const hold = director.beforeTurn(e);
            if (hold) flight.cancel(hold);
            else {
              try {
                const single = director.turn?.single === true;
                if (
                  choice.kind === 'normal' &&
                  (g.investigate || director.turn?.action === 'investigate')
                )
                  choice.kind = 'short';
                w.reserve(choice.kind);
                g.left--;
                g.chain = true;
                g.progress = false;
                g.handled ||= !!g.failed;
                g.failed = false;
                g.finish = single || !g.left || choice.kind === 'short';
                check(
                  flight.grant === g &&
                    director.commitTurn(e, g.owner) &&
                    flight.grant === g &&
                    director.valid(g.owner),
                  '후속 요청 기록이나 위임 상태를 확인하세요.'
                );
                g.delivery = choice.kind === 'short' ? 'inspect' : single ? 'single' : 'advance';
                flight.note = g.finish ? '마지막 승인 단계' : '다음 한 단위를 예약했습니다.';
                output = { decision: 'block' };
              } catch (error) {
                flight.cancel(error.message);
              }
            }
          }
        }
      }
      director.observe(e, output);
      emit();
      return output?.decision === 'block';
    }
    function rebind() {
      last = '';
      clearTimeout(heartbeat);
      queued = null;
      flight.grant = null;
      flight.note = '';
      director = new Director(w);
    }
    rebind();
    return {
      snapshot() {
        const state = w.snapshot();
        const data = director.snapshot(state);
        return {
          ...state,
          otherQuota: meter.view(s.provider === 'codex' ? 'claude' : 'codex'),
          director: { ...data, persistent: false },
          preview: { scenario: mode, last, running: turns.running, waiting: !!director.grant?.waiting },
        };
      },
      seed(goal, direction) {
        check(!s.active && !s.session && !s.goal && !director.history.length);
        director.save({ goal, direction, level: 4 });
      },
      async command(req) {
        const owner = director;
        const answer = await owner.command(
          req,
          (...args) => directorUI.confirm(...args),
          () => req.op === 'stop' || api.isCurrent?.() !== false
        );
        return { ...answer, persistent: false };
      },
      expire() {
        director.expire();
      },
      stop(reason) {
        if (!director.canObserve()) director.endComparison();
        director.cancel(reason);
      },
      changed(reason, options) {
        director.changed(reason, options);
      },
      get active() {
        return director.active;
      },
      get running() {
        return turns.running;
      },
      user(prompt) {
        if (turns.running || s.phase === 'approval')
          throw Error('현재 턴이나 권한 요청을 먼저 확인하세요.');
        return turns.start({ prompt, mode });
      },
      deny() {
        last = '예시 권한 요청을 거절했습니다. 요청한 파일을 읽지 않았습니다.';
        s.phase = 'ready';
        push('Stop');
        api.write('  예시 요청 거절 · 현재 읽은 코드만 근거로 사용합니다.\r\n');
      },
      interrupt() {
        return turns.cancel();
      },
      step() {
        return turns.step();
      },
      scenario(value) {
        check(
          [
            'normal',
            'cold',
            'limited',
            'approval',
            'editing',
            'failure',
            'stalled',
            'interrupted',
          ].includes(value) &&
            !turns.running &&
            !director.busy &&
            (!director.armed || director.grant.waiting),
          '진행 중인 예시 작업을 먼저 확인하세요.'
        );
        mode = value;
        meter.setScenario(value);
        if (value === 'normal' && meter.view().level === 'unknown') meter.sample();
        emit();
        director.tick();
      },
      refreshAccount() {
        meter.sample('codex');
        emit();
      },
      manual({ observer = true, protect = true }) {
        check(!director.active, '프로젝트 오토파일럿을 먼저 중지하세요.');
        last = '';
        protectedSession = !!(observer && protect);
        s.observerMuted = !observer;
        if (mode === 'cold' && protectedSession) {
          meter.sample();
          mode = 'normal';
        }
      },
      rebind,
      reset() {
        rows.clear();
        mode = 'normal';
        meter.reset();
        protectedSession = true;
        rebind();
      },
    };
  }
  root.WeaveDirectorDemo = { create };
})(globalThis);
