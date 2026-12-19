'use strict';
// The desktop and offline rehearsal run this same state machine. Only the host
// provides an account verifier, encrypted store, model transport and PTY launcher.
(function (root, bind) {
  if (typeof module === 'object') module.exports = bind;
  else root.WeaveDirectorEngine = bind;
})(
  globalThis,
  function ({
    randomInt,
    check,
    text,
    hasCredential,
    abstain,
    budget,
    D,
    DirectorStore,
    advise,
    launchDirector,
  }) {
    const stale = '판단 시점의 상태가 바뀌었습니다. 최신 브리핑을 확인하세요.';
    const storage = '오토파일럿 기록을 저장할 수 없어 자동 개입을 해제했습니다.';
    const hour = 3600000;
    const bounded = (s, max = 900) =>
      String(s || '')
        .replace(/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .slice(0, max);
    function goalText(s) {
      const goal = text(s, 300).replace(/[\r\n\t]+/g, ' ');
      check(
        goal === bounded(goal) && goal.isWellFormed() && !hasCredential(goal),
        '목표의 제어 문자나 인증 정보를 확인하세요.'
      );
      return goal;
    }
    function eligible(s) {
      const r = s.routing;
      return (
        s.provider === 'claude' &&
        !!r?.privateClaude &&
        ((r.scope === 'personal' && r.kind === 'personal') ||
          (r.scope === 'work' && r.kind === 'company'))
      );
    }

    // A project outlives individual terminals. Only user policy and an audit trail
    // cross an application restart. A grant is bound to one policy and one session.
    class Director {
      constructor(w, deps = {}) {
        this.w = w;
        this.advise = deps.advise || advise;
        this.launch = deps.launch || launchDirector;
        this.store = new DirectorStore(w, w.seal);
        this.policy = D.options();
        this.history = [];
        this.note = '';
        this.revision = randomInt(1, 2 ** 40);
        try {
          const saved = this.store.load();
          if (saved) {
            this.policy = D.options(saved);
            this.history = saved.history;
            this.note = '방향과 판단 기록을 복원했습니다. 자동 개입은 해제 상태입니다.';
          }
        } catch (e) {
          this.note = e.message;
        }
      }
      get armed() {
        return !!this.grant;
      }
      get busy() {
        return !!this.job;
      }
      get active() {
        return this.armed || this.busy;
      }
      get now() {
        return this.w.flight.clock();
      }
      facts() {
        return this.w.snapshot(false);
      }
      // Neither meter reservations, unread counters nor UI refreshes are new user work.
      key(s) {
        const r = this.w.batch.run;
        return JSON.stringify([
          s.seq,
          s.goal,
          s.phase,
          s.active,
          s.session,
          s.routing?.epoch,
          s.tasks,
          s.criteria,
          s.checks?.[0],
          r?.id,
          r?.status,
          r?.awaiting,
          r?.applied,
          r?.archived,
        ]);
      }
      decision(s, trigger = 'update', armed = this.armed) {
        const advice = this.advice && this.evaluated === this.key(s) ? this.advice : null;
        const d = D.evaluate(s, this.policy, {
          run: this.w.batch.run,
          armed,
          directed: !!this.grant?.attached,
          trigger,
          advice,
          now: this.now,
        });
        if (d.proposedGoal === s.goal || this.dismissed === d.proposedGoal) d.proposedGoal = '';
        if (
          d.proposedGoal &&
          advice &&
          s.goal &&
          ['start', 'resume', 'continue', 'investigate'].includes(d.action)
        )
          Object.assign(d, {
            action: 'ask',
            label: '목표 변경 검토',
            reason: '현재 목표와 다른 초안이 있습니다.',
            next: '목표를 비교하고 적용 여부를 결정하세요.',
            auto: false,
            consensus: true,
          });
        return d;
      }
      snapshot(s = this.facts()) {
        const persistent = this.store.available;
        const g = this.grant;
        if (!persistent)
          return {
            ...D.options(),
            revision: this.revision,
            armed: false,
            busy: false,
            left: 0,
            until: 0,
            history: [],
            persistent: false,
            enabled: false,
            advice: false,
            decision: D.evaluate(s, D.options(), { run: this.w.batch.run }),
            note: this.store.blocked ? this.note : '업무 범위와 로컬 암호화 상태를 확인하세요.',
          };
        return {
          ...this.policy,
          revision: this.revision,
          armed: !!g,
          needsReview: !!this.needsReview,
          busy: this.busy,
          until: g?.until || 0,
          left: g?.left || 0,
          decision: this.decision(s),
          history: this.history,
          note: this.note,
          persistent,
          advice: !!this.advice && this.evaluated === this.key(s),
          enabled: persistent && eligible(s) && !!this.w.cap.hooks && !!this.w.cap.batch,
        };
      }
      clear() {
        this.job?.abort();
        this.job = null;
        this.grant = null;
        this.turn = null;
        if (this.w.flight.grant?.directed) this.w.flight.cancel('프로젝트 위임 해제');
      }
      record(
        actor,
        choice,
        reason,
        outcome,
        d = this.decision(this.facts()),
        goal = this.w.journal.data.goal
      ) {
        const item = {
          at: this.now,
          actor,
          choice: bounded(choice),
          reason: bounded(reason || d.reason),
          outcome: bounded(outcome),
          context: bounded(d.current + ' · ' + d.remaining),
          impact: d.impact,
          evidence: d.evidence.slice(0, 8).map((x) => bounded(x, 400)),
          goal: bounded(goal, 300),
        };
        const history = [item, ...this.history].slice(0, 80);
        const revision = this.revision + 1;
        try {
          this.store.save({ ...this.policy, history, revision });
        } catch {
          this.clear();
          this.note = storage;
          return false;
        }
        this.needsReview =
          actor === 'pilot' &&
          !!(d.proposedGoal || d.consensus || d.action === 'complete' || choice === '자동 개입 종료');
        this.history = history;
        this.revision = revision;
        this.note = item.outcome;
        return true;
      }
      cancel(reason, actor = 'user') {
        if (!this.active) return;
        const d = this.decision(this.facts());
        this.clear();
        this.record(
          actor,
          actor === 'user' ? '위임 해제' : '자동 개입 종료',
          reason,
          reason + ' · 추가 요청을 보내지 않습니다.',
          d
        );
        this.w.update();
      }
      changed(reason) {
        this.advice = null;
        this.dismissed = null;
        if (!this.policy.direction && !this.active && !this.history.length) return;
        this.clear();
        this.record(
          'user',
          reason,
          '작업 조건이 바뀌었습니다.',
          '최신 조건으로 다시 판단합니다. 기존 위임은 해제했습니다.'
        );
      }
      save(input, accepted = false) {
        const policy = D.options(input);
        const goal = goalText(input.goal);
        check(
          !hasCredential(policy.direction) && policy.direction.isWellFormed(),
          '방향에 포함된 인증 정보나 문자를 확인하세요.'
        );
        const before = this.policy;
        const previousReview = this.needsReview;
        const oldGoal = this.w.journal.data.goal;
        this.clear();
        const previous = { ...before, history: this.history, revision: this.revision };
        const facts = this.facts();
        this.policy = policy;
        this.advice = null;
        this.dismissed = null;
        const ok = this.record(
          'user',
          accepted ? '목표 초안 적용' : '작업 방향 저장',
          [
            oldGoal && oldGoal !== goal && '이전 목표 · ' + oldGoal,
            D.levels[policy.level],
            policy.direction || '방향 비움',
          ]
            .filter(Boolean)
            .join('\n'),
          '목표와 방향을 갱신했습니다. 새로 위임하기 전까지 직접 판단합니다.',
          this.decision({ ...facts, goal }),
          goal
        );
        if (!ok) {
          this.policy = before;
          throw Error(storage);
        }
        // An encrypted-store failure must never invalidate previously verified criteria.
        try {
          this.w.setGoal(goal, true);
        } catch (e) {
          this.policy = before;
          this.needsReview = previousReview;
          this.history = previous.history;
          this.revision = previous.revision;
          this.note = '목표 저장 실패 · 이전 방향을 유지합니다.';
          try {
            this.store.save(previous);
          } catch {
            this.store.blocked = true;
            this.note = storage;
          }
          throw e;
        }
      }
      consent(op, limit, ask) {
        const connect = op === 'connect',
          start = op === 'start',
          arm = op === 'arm';
        const label = connect
          ? '보호 세션 열기'
          : start
            ? '한 번 시작'
            : arm
              ? '위임 시작'
              : '브리핑 요청';
        const detail = [
          this.w.cwd,
          'Claude · ' + (this.w.routing.settings.scope === 'work' ? '회사 계정' : '개인 계정'),
          connect
            ? '현재 대화를 이어가거나 새 세션을 엽니다. 사용률 확인을 위한 보호 연결이며 작업 지시는 보내지 않습니다. 측정값이 없으면 직접 한 턴 진행하세요.'
            : [
                '목표 · ' + (this.w.journal.data.goal || '초안 검토 전'),
                '개입 · ' +
                  D.levels[this.policy.level] +
                  ' · 최대 ' +
                  limit +
                  '회' +
                  (arm ? ' · 60분 동안 이 프로젝트가 백그라운드에 있어도 적용' : ''),
                '방향 · ' + this.policy.direction,
                !start &&
                  '브리핑은 방향·목표·개입 단계, 업무와 완료 기준 각 앞 8개 제목·상태와 개수, 세션·검증 상태, 최근 이벤트 24개 종류와 도구명을 제한 모드 Claude에 보냅니다. 터미널 본문과 소스는 제외합니다. 브리핑마다 CLI 예산 상한 $1을 요청합니다. 실제 과금과 구독 사용량은 다를 수 있습니다.',
                (start || (arm && this.policy.level >= 3)) &&
                  '실행 시 핵심 Claude 세션은 현재 권한으로 파일을 읽고 변경하거나 명령을 실행할 수 있습니다. 방향과 목표가 세션에 전달됩니다. 권한 요청은 직접 판단하세요.',
                arm &&
                  '브리핑과 실행을 합산합니다. 목표·방향 변경, 중지, 프로젝트 종료 시 위임을 해제합니다. 이미 시작한 턴은 유지됩니다.',
              ]
                .filter(Boolean)
                .join('\n\n'),
        ].join('\n\n');
        return ask('이 프로젝트에서 ' + label + '을 진행할까요?', detail, label);
      }
      async command(req, ask, front = () => true) {
        const w = this.w;
        check(!w.disposed && w.director === this && req && typeof req === 'object' && front(), stale);
        const { op, revision } = req;
        check(op === 'stop' || revision === this.revision, stale);
        if (op === 'stop') {
          this.cancel('사용자가 자동 개입을 중지했습니다.');
          return this.snapshot();
        }
        check(this.store.available, storage);
        const s = this.facts(),
          d = this.decision(s);
        try {
          if (op === 'save') this.save(req);
          else if (op === 'accept') {
            check(d.proposedGoal, stale);
            this.save({ ...this.policy, goal: d.proposedGoal }, true);
          } else if (op === 'dismiss' || op === 'defer') {
            if (op === 'dismiss') {
              check(d.proposedGoal, stale);
              this.dismissed = d.proposedGoal;
            }
            this.clear();
            check(
              this.record(
                'user',
                op === 'dismiss' ? '초안 제외' : '판단 보류',
                d.reason,
                '현재 목표를 유지하고 자동 개입을 멈췄습니다.',
                d
              ),
              storage
            );
          } else {
            check(['arm', 'brief', 'start', 'connect'].includes(op));
            check(
              !this.active &&
                !w.flight.armed &&
                !w.coach.arm &&
                !w.auto.armed &&
                !w.batch.active &&
                !w.batch.locked &&
                !w.coach.busy &&
                !w.validation.busy,
              '기존 예약이나 실행 중인 작업을 먼저 확인하세요.'
            );
            check(
              this.snapshot(s).enabled && !s.pendingPermission && s.phase !== 'approval',
              '업무 범위와 Claude 계정, 권한 요청을 확인하세요.'
            );
            const { level, direction } = this.policy;
            if (op !== 'connect') {
              check(
                level &&
                  direction &&
                  !abstain(this.policy) &&
                  !abstain(w.coach.current) &&
                  w.coach.current.mode !== 'watch',
                '관찰 전용 설정이나 작업 방향을 확인하세요.'
              );
              goalText(s.goal);
            }
            const limit = op === 'arm' ? req.limit : 1;
            check(Number.isInteger(limit) && limit >= 1 && limit <= 10, '호출 상한은 1~10회입니다.');
            if (op === 'connect') check(!s.active, stale);
            if (op === 'start')
              check(level === 4 && !s.active && ['start', 'resume'].includes(d.action), d.reason);
            const authority = w.privateGrant(true);
            const consent = this.consent(op, limit, ask);
            const confirmed = typeof consent?.then === 'function' ? await consent : consent;
            check(w.director === this && !w.disposed && front() && revision === this.revision, stale);
            if (!confirmed) {
              this.record(
                'user',
                '실행 승인 취소',
                '요청 범위와 한도를 검토한 뒤 취소했습니다.',
                '새 세션이나 요청을 시작하지 않았습니다.',
                d
              );
              return this.snapshot();
            }
            w.drain();
            check(
              front() &&
                revision === this.revision &&
                !this.active &&
                this.key(s) === this.key(this.facts()),
              stale
            );
            w.routing.assert(authority);
            if (op === 'connect') {
              await w.startChecked(
                { cols: 110, rows: 32, protect: true, observer: true, resume: !!s.session },
                () => front() && revision === this.revision
              );
              this.record(
                'user',
                '보호 세션 열기',
                '사용률 측정과 이벤트 연결',
                '작업 지시는 보내지 않았습니다.'
              );
            } else {
              const g = {
                op,
                authority,
                until: this.now + hour,
                left: limit,
                goal: s.goal,
                session: s.session,
                pty: w.pty,
              };
              this.grant = g;
              check(
                this.record(
                  'user',
                  op === 'brief' ? 'AI 브리핑 요청' : op === 'start' ? '한 번 시작' : '위임 시작',
                  D.levels[level] + ' · 최대 ' + limit + '회',
                  op === 'arm' ? '진행 상황을 최대 60분 동안 확인합니다.' : '이번 요청만 승인했습니다.',
                  d
                ),
                storage
              );
              await this.cycle(g);
            }
          }
          return this.snapshot();
        } finally {
          w.update();
        }
      }
      valid(g) {
        const w = this.w;
        if (
          !g ||
          this.grant !== g ||
          w.disposed ||
          w.director !== this ||
          this.now >= g.until ||
          !this.store.available ||
          w.journal.data.goal !== g.goal ||
          w.pty !== g.pty ||
          w.auto.armed ||
          w.coach.arm ||
          (w.flight.armed && !g.attached) ||
          (w.journal.data.session !== g.session && w.pending !== g.session)
        )
          return false;
        try {
          w.routing.assert(g.authority);
          return true;
        } catch {
          return false;
        }
      }
      tick() {
        const g = this.grant;
        if (!g) return;
        if (!this.valid(g) || (g.attached && !this.w.flight.grant?.directed))
          return this.cancel(
            this.now >= g.until
              ? '위임 시간이 끝났습니다.'
              : g.attached && !this.w.flight.armed
                ? this.w.flight.note
                : stale,
            'pilot'
          );
        if (!this.busy && !g.attached) void this.cycle(g);
      }
      async cycle(g) {
        const w = this.w;
        if (!this.valid(g)) return this.cancel(stale, 'pilot');
        let changed = false;
        const job = (this.job = new AbortController());
        const valid = () => this.job === job && this.valid(g);
        try {
          const s = this.facts(),
            key = this.key(s);
          const { level } = this.policy;
          const busy = s.active && s.phase === 'busy';
          const ready = s.flight.view;
          const canCheck =
            ready.level === 'normal' &&
            !ready.unverified &&
            budget(s, this.now).left &&
            w.flight.willFit('coach');
          if (s.problem || s.phase === 'approval' || s.phase === 'failed' || s.phase === 'ending')
            return this.cancel(this.decision(s).reason, 'pilot');
          if (
            !canCheck ||
            w.coach.busy ||
            w.batch.active ||
            w.validation.busy ||
            (s.active && !['ready', 'busy'].includes(s.phase)) ||
            s.helpers.some((h) => h.status === 'running') ||
            (busy && (level < 3 || g.op === 'brief'))
          ) {
            if (g.op !== 'arm') throw Error('진행 중인 작업과 최신 한도, 안전 여유를 확인하세요.');
            if (!g.waiting) {
              changed = true;
              g.waiting = true;
              this.record(
                'pilot',
                '상황 관찰',
                this.decision(s).reason,
                '추가 호출 없이 변경을 기다립니다.'
              );
            }
            return;
          }
          if (g.checked === key) return;
          changed = true;
          g.waiting = false;
          g.checked = key;
          const once = g.op !== 'arm';
          if (!busy && g.op !== 'start') {
            w.update();
            const result = await this.advise(w, {
              ...this.policy,
              authority: g.authority,
              valid,
              signal: job.signal,
              onDispatch: () => {
                check(valid() && g.left > 0, stale);
                g.left--;
                check(
                  this.record(
                    'pilot',
                    'Claude 자문',
                    '승인된 요약 범위에서 다음 행동을 확인합니다.',
                    '브리핑 1회 사용'
                  ),
                  storage
                );
                w.update();
              },
            });
            check(valid() && this.key(this.facts()) === key && D.valid(result), stale);
            this.advice = result;
            this.evaluated = key;
            this.dismissed = null;
            const d = this.decision(this.facts());
            check(this.record('pilot', d.label, d.reason, d.next, d), storage);
            if (!g.left && !once)
              this.note = '승인한 호출을 모두 사용했습니다. 추가 요청을 멈췄습니다.';
            if (
              once ||
              !g.left ||
              d.consensus ||
              d.action === 'complete' ||
              ['ask', 'complete', 'hold'].includes(result.action) ||
              result.consensus ||
              result.impact === 'high'
            ) {
              this.clear();
              return;
            }
          }
          // Busy attachment only listens for a future, independently validated Stop.
          // No text is sent to an existing terminal by the scheduler.
          const current = this.facts();
          const candidate = () =>
            this.decision(busy ? { ...this.facts(), phase: 'ready' } : this.facts());
          const d = candidate();
          if (!d.auto || !g.left) {
            if (once || d.consensus || d.action === 'complete') this.cancel(d.reason, 'pilot');
            return;
          }
          const input = {
            ...this.policy,
            investigate:
              d.action === 'investigate' ||
              (this.evaluated === key && this.advice?.action === 'investigate'),
            authority: g.authority,
            reserve: w.flight.config.reserve,
            max: g.left,
            until: g.until,
            wake: false,
            fallback: '변경 없이 직전 실패 원인 한 가지만 확인하고 사용자에게 인계하세요.',
            valid: () => valid() && this.key(this.facts()) === key && candidate().auto,
          };
          if (current.active) {
            await w.verifyClaude(g.authority);
            w.drain();
            check(input.valid(), stale);
            check(
              w.flight.arm(input, () => input.valid(), true),
              stale
            );
            g.attached = true;
            check(
              this.record(
                'pilot',
                '세션 연결',
                d.reason,
                busy
                  ? '진행 중인 턴의 종료 신호에서 다시 판단합니다.'
                  : '다음 직접 요청에서 진행 근거를 확인합니다.',
                d
              ),
              storage
            );
          } else {
            await this.launch(w, {
              ...input,
              resume: !!s.session,
              onDispatch: () => {
                check(this.grant === g && this.job === job && g.left > 0, stale);
                g.left--;
                g.attached = true;
                check(
                  this.record(
                    'pilot',
                    d.label,
                    d.reason,
                    '첫 요청을 예약했습니다. 보호된 연결을 확인합니다.',
                    d
                  ),
                  storage
                );
              },
            });
            if (this.grant !== g) return;
            g.pty = w.pty;
            g.session = w.pending || w.journal.data.session;
            check(g.attached && g.pty && w.flight.grant?.directed, stale);
          }
        } catch (error) {
          if (this.grant === g) {
            this.cancel(error.message || stale, 'pilot');
            if (g.op !== 'arm') throw error;
          }
        } finally {
          if (this.job === job) {
            this.job = null;
            if (changed) this.w.update();
          }
        }
      }
      beforeTurn() {
        const g = this.grant;
        if (!g?.attached || !this.valid(g) || g.left <= 0) return stale;
        const d = this.decision(this.facts(), 'stop');
        if (!d.auto) return d.reason;
        this.turn = d;
        return '';
      }
      observe(e, output) {
        if (e.nested || !this.policy.direction || this.w.disposed) return;
        const g = this.grant;
        if (g?.attached && output?.decision === 'block' && this.turn) {
          g.left--;
          this.record(
            'pilot',
            this.turn.label,
            this.turn.reason,
            '후속 한 단계를 요청했습니다.',
            this.turn
          );
          this.turn = null;
        } else if (g?.attached && !this.w.flight.grant?.directed) {
          this.cancel(this.w.flight.note || stale, 'pilot');
        } else if (['PermissionRequest', 'StopFailure', 'SessionEnd'].includes(e.kind) && g) {
          this.cancel(this.decision(this.facts()).reason, 'pilot');
        } else if (['Stop', 'PermissionRequest', 'StopFailure'].includes(e.kind)) {
          const d = this.decision(this.facts(), 'update', false);
          this.record('pilot', d.label, d.reason, d.next, d);
          this.w.update();
        } else if (e.kind === 'UserPromptSubmit' && g?.attached) {
          this.record(
            'pilot',
            '진행 확인',
            '입력과 현재 세션의 연결을 확인했습니다.',
            '다음 턴 경계에서 다시 판단합니다.'
          );
        }
      }
    }
    return { Director };
  }
);
