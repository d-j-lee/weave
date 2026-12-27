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
    capacity,
    D,
    DirectorStore,
    advise,
    launchDirector,
  }) {
    const Trace =
      typeof module === 'object' ? require('./decision-trace.js') : globalThis.WeaveDecisionTrace;
    const I = typeof module === 'object' ? require('./intervention.js') : globalThis.WeaveIntervention;
    const stale = '판단 시점의 상태가 바뀌었습니다. 최신 브리핑을 확인하세요.';
    const storage = '오토파일럿 기록을 저장할 수 없어 자동 개입을 해제했습니다.';
    const expired = '위임 시간이 끝났습니다.';
    const hour = 3600000;
    const editTools = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
    const lastPhase = {
      waiting: '다음 판단을 기다리던 위임의 종료 기록이 없습니다.',
      advising: '요청한 브리핑의 결과가 기록되지 않았습니다.',
      starting: '첫 요청을 예약한 뒤 세션의 시작 여부를 확인하지 못했습니다.',
      attached: '연결했던 세션에서 다음 요청을 확인하기 전에 기록이 끊겼습니다.',
      turn: '진행 중이던 턴의 종료 기록이 없습니다.',
    };
    function reviewPoint({ stage, used, limit }) {
      const reason = lastPhase[stage];
      const next = ['turn', 'starting'].includes(stage)
        ? '중복 실행을 피하려면 변경 파일과 최근 검증 결과를 대조한 뒤 다시 위임하세요.'
        : '마지막 판단과 구독 여유를 확인한 뒤 필요하면 다시 위임하세요.';
      return {
        action: 'ask',
        label: '중단 지점 확인',
        reason,
        next,
        impact: stage === 'starting' || stage === 'turn' ? 'high' : 'medium',
        auto: false,
        consensus: true,
        evidence: [
          '중단 전 차감 기록 ' + used + '/' + limit + '회 · 마지막 저장 기준',
          '프로젝트 차감은 더 많을 수 있습니다. 실제 처리 여부는 미확인입니다.',
        ],
      };
    }
    function bounded(s, max = 900) {
      // Errors and earlier project facts can come from outside the policy
      // form. Screen before truncation, so trimming cannot split a credential.
      const value = String(s || '').replace(
        /[\p{Bidi_Control}\x00-\x08\x0b-\x0c\x0e-\x1f\x7f-\x9f]/gu,
        ' '
      );
      if (hasCredential(value)) return '인증 정보가 포함될 수 있어 내용을 생략했습니다.';
      return value.slice(0, max).toWellFormed();
    }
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
        this.paused = false;
        this.note = '';
        this.interruption = null;
        this.revision = randomInt(1, 2 ** 40);
        // Revisions can only be compared within this live, account-bound director.
        this.stream = this.revision;
        this.endComparison();
        try {
          const saved = this.store.load();
          if (!saved && this.store.legacy)
            this.note =
              '이전 기록은 로그인 계정을 확인할 수 없어 보존만 합니다. 작업 방향을 새로 입력하세요.';
          if (saved) {
            this.policy = D.options(saved);
            this.history = saved.history;
            this.paused = saved.paused === true;
            this.interruption = saved.inflight || saved.interruption || null;
            this.needsReview = !!(this.interruption || saved.needsReview);
            this.note = this.interruption
              ? '이전 위임을 해제했습니다. 자동으로 재실행하지 않습니다.'
              : saved.needsReview
                ? saved.history.find((item) => item.actor === 'pilot')?.outcome ||
                  '마지막 판단을 확인하세요.'
                : '방향과 판단 기록을 복원했습니다. 자동 개입은 해제 상태입니다.';
            // A missing end marker has no known cause. Append one receipt on
            // reopening, then keep the notice until the operator responds.
            if (saved.inflight) {
              const point = reviewPoint(saved.inflight);
              this.record(
                'pilot',
                point.label,
                point.reason,
                this.note,
                { ...point, current: '프로젝트 다시 열기', remaining: point.next },
                { goal: saved.history[0]?.goal || '' }
              );
            }
          }
        } catch {
          this.store.blocked = true;
          this.note = '오토파일럿 기록을 복원하지 못했습니다. 기존 기록을 보존합니다.';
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
          s.goalEpoch,
          s.learning?.mode,
          s.learning?.era,
          s.phase,
          s.active,
          s.session,
          s.resumeBlocked,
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
      adaptation(s) {
        return I.constrain(I.profile(this.history, s, this.paused, this.now), this.grant?.bounds);
      }
      evaluate(s, trigger = 'update', armed = this.armed) {
        const advice = this.advice && this.evaluated === this.key(s) ? this.advice : null;
        const d = D.evaluate(s, this.policy, {
          run: this.w.batch.run,
          armed,
          directed: !!this.grant?.attached,
          trigger,
          advice,
          now: this.now,
        });
        // Spacing or full-width ASCII differences in an echoed goal are not a proposal.
        const plain = (v) =>
          String(v || '')
            .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
            .replace(/\s+/g, ' ')
            .trim();
        if (plain(d.proposedGoal) === plain(s.goal) || this.dismissed === d.proposedGoal)
          d.proposedGoal = '';
        if (this.interruption && !this.armed && !d.consensus) {
          const point = reviewPoint(this.interruption);
          return { ...d, ...point, evidence: [...point.evidence, ...d.evidence] };
        }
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
        const cue = this.grant?.handbackCue;
        if (cue && (d.auto || (s.phase === 'busy' && d.action === 'wait')))
          return {
            ...d,
            action: 'hold',
            label: '턴 뒤 인계',
            reason: cue,
            next: '이번 턴이 끝나면 다음 요청을 멈춥니다. 출력과 변경 파일을 대조하세요.',
            target: 'terminal',
            auto: false,
          };
        // The underlying policy and any handback are authoritative. Adaptive
        // changes only narrow an otherwise eligible automatic intervention.
        if (trigger === 'policy' || trigger === 'attach' || !this.history.length) return d;
        return I.apply(d, this.adaptation(s), s.active ? 'follow' : 'first', this.policy.level);
      }
      // Only observations prepared for a receipt get a trace. The live UI
      // and hypothetical readiness checks use the plain projection.
      decision(s, trigger, armed) {
        const d = this.evaluate(s, trigger, armed);
        const g = this.grant;
        const at = this.now;
        const trace = Trace.capture(s, d, {
          revision: this.revision + 1,
          level: this.policy.level,
          armed: !!g,
          left: g?.left,
          limit: g?.limit,
          now: at,
        });
        return { ...d, at, trace };
      }
      // Keep the reading that qualified the request, even if the reservation
      // changes the meter. Only the grant count reflects this debit.
      debit(g, d) {
        g.pendingTurnDebit = false;
        g.left--;
        if (d.trace?.grant) d.trace.grant.used = g.limit - g.left;
      }
      // Project criteria are shared. A switch, reopen or opt-out breaks
      // comparisons with live state even when past feedback is still valid.
      endComparison() {
        this.comparison = randomInt(1, 2 ** 46);
      }
      canObserve() {
        const j = this.w.journal;
        return !j.learningReason && ['auto', 'observe'].includes(j.data.learning?.mode);
      }
      // The debit describes this decision, independently of the preceding
      // turn whose tool results might be saved on the same row.
      markPoint(g, d, kind, slot) {
        const used = g.limit - g.left;
        if (!d.trace?.grant || (kind === 'wait' && used) || !this.canObserve()) return;
        d.point = {
          kind,
          span: this.comparison,
          grant: g.group,
          slot,
          era: this.w.journal.data.learning.era ?? 0,
          used,
        };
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
            waiting: false,
            attached: false,
            limit: 0,
            interruption: null,
            left: 0,
            until: 0,
            history: [],
            persistent: false,
            enabled: false,
            advice: false,
            decision: D.evaluate(s, D.options(), { run: this.w.batch.run }),
            note: this.store.accountHold
              ? s.provider === 'codex'
                ? '개인 업무 범위에서 원래 Codex 로그인을 확인하세요. 확인 전에는 기록을 열거나 변경하지 않습니다.'
                : '이전 기록을 보호하고 있습니다. 구독과 사용량에서 원래 Claude 로그인과 설정 폴더를 확인하세요.'
              : this.store.blocked
                ? this.note
                : '업무 범위와 로컬 암호화 상태를 확인하세요.',
          };
        return {
          ...this.policy,
          stream: this.stream,
          revision: this.revision,
          armed: !!g,
          waiting: !!g?.waiting,
          attached: !!g?.attached,
          ...(g?.handback ? { handback: g.handback, handbackCue: g.handbackCue || '' } : {}),
          limit: g?.limit || 0,
          interruption: this.interruption && { ...this.interruption },
          needsReview: !!this.needsReview,
          busy: this.busy,
          until: g?.until || 0,
          left: g?.left || 0,
          decision: this.evaluate(s),
          adaptation: this.adaptation(s),
          comparison: this.comparison,
          history: this.history,
          note: s.resumeBlocked || this.note,
          persistent,
          advice: !!this.advice && this.evaluated === this.key(s),
          enabled:
            persistent && !s.resumeBlocked && eligible(s) && !!this.w.cap.hooks && !!this.w.cap.batch,
        };
      }
      clear() {
        const job = this.job;
        const grant = this.grant;
        this.pendingApproval = null;
        this.job = null;
        this.grant = null;
        this.turn = null;
        grant?.monitor?.end();
        job?.abort();
        const flight = this.w.flight.grant;
        if (grant && flight?.directed && (!flight.owner || flight.owner === grant))
          this.w.flight.cancel('프로젝트 위임 해제');
      }
      record(
        actor,
        choice,
        reason,
        outcome,
        d = this.decision(this.facts()),
        { goal = this.w.journal.data.goal, resolve = false, final = false, preserveReview = false } = {}
      ) {
        const item = {
          at: d.at ?? this.now,
          actor,
          choice: bounded(choice),
          reason: bounded(reason || d.reason),
          outcome: bounded(outcome),
          context: bounded(d.current + ' · ' + d.remaining),
          impact: d.impact,
          evidence: d.evidence.slice(0, 8).map((x) => bounded(x, 400)),
          goal: bounded(goal, 300),
          // A restart notice has no observation of the interrupted decision.
          ...(d.trace ? { trace: d.trace } : {}),
          ...(d.effect ? { effect: d.effect } : {}),
          ...(d.point ? { point: d.point } : {}),
          ...(d.adjustment ? { adjustment: d.adjustment } : {}),
          ...(d.rating ? { rating: d.rating } : {}),
          ...(d.followup ? { followup: d.followup } : {}),
          ...(d.override === undefined ? {} : { override: d.override }),
          ...(d.cut ? { cut: true } : {}),
        };
        const paused = d.override ?? this.paused;
        const history = [item, ...this.history].slice(0, 80);
        const revision = this.revision + 1;
        const g = this.grant;
        // A one-off briefing may be requested to investigate an interruption.
        // Keep its debit in history without replacing the unresolved checkpoint.
        const interruption = resolve ? null : this.interruption;
        const needsReview =
          !!interruption ||
          (preserveReview && !!this.needsReview) ||
          (actor === 'pilot' &&
            !!(
              d.proposedGoal ||
              d.consensus ||
              d.action === 'complete' ||
              choice === '자동 개입 종료'
            ));
        try {
          this.store.save({
            ...this.policy,
            ...(paused ? { paused: true } : {}),
            history,
            revision,
            ...(needsReview ? { needsReview } : {}),
            ...(interruption ? { interruption } : {}),
            ...(g && !final && !interruption
              ? { inflight: { stage: g.stage, at: item.at, used: g.limit - g.left, limit: g.limit } }
              : {}),
          });
        } catch {
          this.endComparison();
          this.clear();
          this.note = storage;
          this.needsReview = true;
          return false;
        }
        this.needsReview = needsReview;
        this.interruption = interruption;
        this.history = history;
        this.paused = paused;
        this.revision = revision;
        if (!preserveReview || !needsReview) this.note = item.outcome;
        return true;
      }
      unconfirmed(owner, reason) {
        if (!owner || this.grant !== owner) return;
        // Keep the exact debit visible even after a late Stop or a restart.
        // A missing callback cannot tell us whether Claude acted on the turn.
        this.interruption ??= {
          stage: owner.stage,
          at: this.now,
          used: owner.limit - owner.left,
          limit: owner.limit,
        };
        this.cancel(reason, 'pilot');
      }
      cancel(reason, actor = 'user') {
        this.pendingApproval = null;
        if (!this.active) return;
        const d = this.decision(this.facts());
        if (actor === 'pilot' && this.grant?.completed) d.effect = this.grant.completed;
        if (this.grant?.pendingTurnDebit) {
          this.debit(this.grant, d);
          reason = '후속 1회 차감 · 전송 전 중단 · ' + reason;
        }
        if (this.grant?.handbackCue) {
          const { handback, handbackCue, limit, left, followups = 0 } = this.grant;
          reason += ' · 자동 후속 ' + followups + '회 차감';
          d.evidence.unshift(
            '이번 위임의 인계 조건 · ' + D.handbacks[handback],
            handbackCue + ' · 위임 ' + (limit - left) + '/' + limit + '회 차감'
          );
        }
        if (this.grant?.unexpectedEdit)
          reason =
            '확인 전용 요청 중 편집 도구 사용을 감지했습니다. 변경 사항을 확인하세요. · ' + reason;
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
      changed(reason, { recordIdle = true } = {}) {
        this.advice = null;
        this.dismissed = null;
        if (!this.active && (!recordIdle || (!this.policy.direction && !this.history.length))) {
          // A reflection can already be open. Invalidate its revision even
          // when this edit needs no history entry and the event cursor is unchanged.
          this.revision++;
          return;
        }
        this.clear();
        const saved = this.record(
          'user',
          reason,
          '작업 조건이 바뀌었습니다.',
          '최신 조건으로 다시 판단합니다. 기존 위임은 해제했습니다.'
        );
        // The shared work changed even if the private receipt could not be written.
        if (!saved) this.revision++;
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
        const previous = {
          ...before,
          ...(this.paused ? { paused: true } : {}),
          history: this.history,
          revision: this.revision,
          ...(this.interruption ? { interruption: this.interruption } : {}),
          ...(previousReview ? { needsReview: true } : {}),
        };
        const facts = { ...this.facts() };
        // The encrypted receipt is written before the shared goal. Give both
        // sides the same identity without altering the live journal on failure.
        if (oldGoal !== goal) facts.goalEpoch = randomInt(1, 2 ** 46);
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
          {
            ...this.decision(D.withGoal(facts, goal), 'policy'),
            cut:
              goal !== oldGoal ||
              policy.level !== before.level ||
              policy.direction !== before.direction,
          },
          { goal }
        );
        if (!ok) {
          this.policy = before;
          throw Error(storage);
        }
        // An encrypted-store failure must never invalidate previously verified criteria.
        try {
          this.w.setGoal(goal, true, facts.goalEpoch);
        } catch (e) {
          this.policy = before;
          this.needsReview = previousReview;
          this.interruption = previous.interruption || null;
          this.history = previous.history;
          this.revision = previous.revision;
          this.note = '목표 저장 실패 · 이전 방향을 유지합니다.';
          try {
            // The restored history may predate this director's live revision seed.
            this.store.save({
              ...previous,
              revision: previous.history[0]?.trace?.revision ?? previous.revision,
            });
          } catch {
            this.store.blocked = true;
            this.note = storage;
          }
          throw e;
        }
      }
      interventionNotice(p) {
        if (!p.enabled || this.policy.level < 3) return '';
        const summary = (x) =>
          this.policy.level === 3 && x.policy === 'inspect' ? '자동 요청 전에 직접 확인' : x.summary;
        return [
          '첫 자동 요청 · ' + summary(p.first),
          '자동 후속 · ' + summary(p.follow),
          '사용자의 승인 범위에서만 적용합니다. 한도와 개별 권한을 매번 다시 확인합니다.',
        ].join('\n');
      }
      // Preference and reported use are independent. A correction to one
      // cannot retract the other, acknowledge a handback or grant permission.
      feedback(s, req) {
        const p = this.adaptation(s);
        check(
          !this.active &&
            !this.pendingApproval &&
            !s.flight?.armed &&
            !s.pendingPermission &&
            s.phase !== 'approval' &&
            !s.learningReason &&
            this.canObserve() &&
            p.mode !== 'off',
          stale
        );
        const d = this.decision(s, 'policy');
        let choice, reason;
        if (req.op === 'rate' || req.op === 'outcome') {
          const sample = p.samples.find((x) => x.id === req.id);
          check(!sample?.readOnly, '기록 보관 한도에 도달한 결과는 읽기만 할 수 있습니다.');
          const use = req.op === 'outcome';
          const labels = use ? I.outcomes : I.ratings;
          const value = use ? req.outcome : req.rating;
          const previous = use ? sample?.outcome : sample?.rating;
          check(
            sample && (use ? I.validOutcome(value) : I.validRating(value)) && previous !== value,
            stale
          );
          d[use ? 'followup' : 'rating'] = { id: sample.id, value };
          choice = (use ? '개입 결과 · ' : '개입 평가 · ') + labels[value];
          reason =
            (sample.slot === 'first' ? '첫 자동 요청' : '자동 후속') +
            ' · 도구 ' +
            sample.tools +
            '회 중 오류 ' +
            sample.errors +
            '회 · ' +
            (previous === 'none' ? (use ? '결과 미기록' : '평가 전') : labels[previous]) +
            ' → ' +
            labels[value];
        } else {
          check(p.mode === 'auto' && req.paused === !p.paused, stale);
          d.override = req.paused;
          choice = req.paused ? '개입 조정 보류' : '개입 조정 재개';
          reason = req.paused
            ? '기존 규칙만 적용합니다. 관측은 유지합니다.'
            : '다음 위임부터 현재 목표의 근거를 다시 대조합니다.';
        }
        check(
          this.record('user', choice, reason, '실행하거나 새 권한을 부여하지 않았습니다.', d, {
            preserveReview: true,
          }),
          storage
        );
      }
      consent(op, limit, ask, bounds, handback) {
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
                arm &&
                  this.interruption &&
                  lastPhase[this.interruption.stage] +
                    ' 새 위임을 승인하면 이전 중단 확인을 마칩니다. 먼저 변경 파일과 검증 기록을 대조하세요.',
                '목표 · ' + (this.w.journal.data.goal || '초안 검토 전'),
                '개입 · ' +
                  D.levels[this.policy.level] +
                  ' · 최대 ' +
                  limit +
                  '회' +
                  (arm ? ' · 60분 동안 이 프로젝트가 백그라운드에 있어도 적용' : ''),
                '방향 · ' + this.policy.direction,
                handback &&
                  (handback === 'standard'
                    ? '인계 · 기본 조건만 적용합니다.'
                    : '이번 위임 · ' +
                      D.handbacks[handback] +
                      ' 신호가 있는 턴이 끝나면 인계합니다. 연결 후 관측한 도구 결과가 기준입니다. 하위 작업이나 미식별 도구도 인계합니다. 현재 턴을 중단하지 않으며 셸을 통한 변경은 놓칠 수 있습니다.'),
                (arm || start) && this.interventionNotice(bounds),
                !start &&
                  '브리핑은 방향·목표·개입 단계, 업무와 완료 기준의 남은 것부터 각 8개 제목·상태와 개수, 세션·검증 상태, 이 세션 이벤트의 종류·도구명과 턴별 집계, 이번 위임에서 앞서 받은 판단을 제한 모드 Claude에 보냅니다. 터미널 본문과 소스는 제외합니다. 브리핑마다 CLI 예산 상한 $1을 요청합니다. 실제 과금과 구독 사용량은 다를 수 있습니다.',
                (start || (arm && this.policy.level >= 3)) &&
                  '실행 시 핵심 Claude 세션은 사용자의 Claude Code 권한 모드로 파일을 읽고 변경하거나 명령을 실행할 수 있습니다. 방향과 목표가 세션에 전달됩니다. 권한 요청은 직접 판단하세요.',
                arm &&
                  '브리핑과 실행을 합산합니다. 목표·방향 변경, 중지, 프로젝트 종료 시 위임을 해제합니다. 이미 시작한 턴은 유지됩니다.',
              ]
                .filter(Boolean)
                .join('\n\n'),
        ].join('\n\n');
        return ask('이 프로젝트에서 ' + label + '을 진행할까요?', detail, label);
      }
      // Only the host can attach a one-shot monitor. Never read it from a renderer request.
      async command(req, ask, front = () => true, monitor) {
        const w = this.w;
        check(!w.disposed && w.director === this && req && typeof req === 'object' && front(), stale);
        const { op, revision } = req;
        if (monitor) check(op === 'start' || op === 'brief', stale);
        check(op === 'stop' || revision === this.revision, stale);
        if (op === 'stop') {
          this.cancel('사용자가 자동 개입을 중지했습니다.');
          return this.snapshot();
        }
        check(this.store.available, storage);
        const s = this.facts();
        let d = this.decision(s);
        let approval;
        try {
          if (op === 'rate' || op === 'outcome' || op === 'pauseLearning') this.feedback(s, req);
          else if (op === 'save') this.save(req);
          else if (op === 'reflect') {
            check(!this.active && !this.pendingApproval && req.seq === s.seq, stale);
            const { choice, reason, impact, outcome } = D.reflection(req);
            check(!hasCredential(reason), '판단 이유에서 인증 정보를 제외하세요.');
            // Recording a reason (including a deferral) is independent of
            // acknowledging the last interrupted execution.
            check(this.record('user', choice, reason, outcome, { ...d, impact }), storage);
          } else if (op === 'accept') {
            check(d.proposedGoal, stale);
            this.save({ ...this.policy, goal: d.proposedGoal }, true);
          } else if (op === 'dismiss' || op === 'defer') {
            const acknowledge = op === 'defer' && !!this.interruption;
            if (op === 'dismiss') {
              check(d.proposedGoal, stale);
              this.dismissed = d.proposedGoal;
            }
            this.clear();
            check(
              this.record(
                'user',
                op === 'dismiss' ? '초안 제외' : acknowledge ? '중단 확인' : '판단 보류',
                acknowledge ? lastPhase[this.interruption.stage] : d.reason,
                acknowledge
                  ? '중단 기록을 확인했습니다. 이전 위임은 해제 상태입니다.'
                  : '현재 목표를 유지하고 자동 개입을 멈췄습니다.',
                d,
                { resolve: acknowledge }
              ),
              storage
            );
          } else {
            check(['arm', 'brief', 'start', 'connect'].includes(op));
            check(!s.resumeBlocked, s.resumeBlocked);
            const available = () =>
              !this.active &&
              !w.flight.armed &&
              !w.coach.arm &&
              !w.auto.armed &&
              !w.batch.active &&
              !w.batch.locked &&
              !w.coach.busy &&
              !w.validation.busy;
            check(
              !this.pendingApproval && available(),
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
            // Capture a primitive before the asynchronous confirmation. A new grant
            // never inherits an earlier boundary, including after a restart.
            const selectable = op === 'arm' && level >= 3;
            const handback = selectable && req.handback === undefined ? 'standard' : req.handback;
            check(
              selectable
                ? typeof handback === 'string' && Object.hasOwn(D.handbacks, handback)
                : handback === undefined,
              '이번 위임의 인계 조건을 확인하세요.'
            );
            if (op === 'connect') check(!s.active, stale);
            if (op === 'start')
              check(
                !this.interruption &&
                  level === 4 &&
                  !s.active &&
                  ['start', 'resume'].includes(d.action),
                d.reason
              );
            const authority = w.privateGrant(true);
            // Capture a value before presenting the dialog. The live batch
            // and even members of a snapshot can change while it is open.
            const key = this.key(s);
            approval = this.pendingApproval = {};
            const current = () =>
              approval === this.pendingApproval &&
              w.director === this &&
              !w.disposed &&
              front() &&
              revision === this.revision &&
              this.store.available;
            const ready = () => current() && available() && key === this.key(this.facts());
            const bounds = op === 'arm' || op === 'start' ? this.adaptation(s) : null;
            const consent = this.consent(op, limit, ask, bounds, handback);
            const confirmed = typeof consent?.then === 'function' ? await consent : consent;
            check(current(), stale);
            if (confirmed !== true) {
              // A cancellation needs no stable work key. The dialog may have
              // outlived the state presented when it opened.
              d = this.decision(this.facts());
              this.record(
                'user',
                '실행 승인 취소',
                '요청 범위와 한도를 검토한 뒤 취소했습니다.',
                '새 세션이나 요청을 시작하지 않았습니다.',
                d,
                { preserveReview: true }
              );
              return this.snapshot();
            }
            w.drain();
            check(ready(), stale);
            w.routing.assert(authority);
            if (op === 'connect') {
              await w.startChecked(
                { cols: 110, rows: 32, protect: true, observer: true, resume: !!s.session },
                ready
              );
              check(w.director === this && !w.disposed && revision === this.revision, stale);
              this.record(
                'user',
                '보호 세션 열기',
                '사용률 측정과 이벤트 연결',
                '작업 지시는 보내지 않았습니다.',
                this.decision(this.facts()),
                { preserveReview: true }
              );
            } else {
              this.pendingApproval = null;
              const since = this.now;
              const g = {
                op,
                authority,
                monitor,
                since,
                bounds,
                handback,
                group: randomInt(1, 2 ** 46),
                goalEpoch: s.goalEpoch,
                until: since + hour,
                stage: 'waiting',
                limit,
                left: limit,
                goal: s.goal,
                session: s.session,
                pty: w.pty,
              };
              this.grant = g;
              // The work key does not cover quota freshness. Even an unchanged
              // project may need to wait by the time consent is granted.
              d = this.decision(this.facts());
              check(
                this.record(
                  'user',
                  op === 'brief' ? 'AI 브리핑 요청' : op === 'start' ? '한 번 시작' : '위임 시작',
                  D.levels[level] +
                    ' · 최대 ' +
                    limit +
                    '회' +
                    (handback ? ' · 인계 조건 ' + D.handbacks[handback] : ''),
                  op === 'arm' ? '진행 상황을 최대 60분 동안 확인합니다.' : '이번 요청만 승인했습니다.',
                  d,
                  { resolve: op === 'arm' }
                ),
                storage
              );
              await this.cycle(g);
            }
          }
          return this.snapshot();
        } finally {
          if (approval === this.pendingApproval) this.pendingApproval = null;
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
          (g.monitor && !g.monitor.authorized()) ||
          this.now < g.since ||
          this.now >= g.until ||
          !this.store.available ||
          w.journal.data.goal !== g.goal ||
          w.journal.data.goalEpoch !== g.goalEpoch ||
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
      // A return from sleep may precede the next timer. Never run a cycle
      // from focus or navigation alone.
      expire() {
        if (this.grant && this.now >= this.grant.until) this.cancel(expired, 'pilot');
      }
      tick() {
        const g = this.grant;
        if (!g) return;
        if (!this.valid(g) || (g.attached && !this.w.flight.grant?.directed))
          return this.cancel(
            this.now >= g.until
              ? expired
              : g.attached && !this.w.flight.armed
                ? this.w.flight.note
                : stale,
            'pilot'
          );
        if (!this.busy && !g.attached) void this.cycle(g);
      }
      async cycle(g) {
        const w = this.w;
        if (!g || this.grant !== g || this.busy || g.attached) return;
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
          const cap = capacity(s, { armed: true, until: g.until }, this.now);
          const canCheck =
            ready.level === 'normal' && !ready.unverified && cap.left && w.flight.willFit('coach');
          if (s.problem || s.phase === 'approval' || s.phase === 'failed' || s.phase === 'ending')
            return this.cancel(this.evaluate(s).reason, 'pilot');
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
            // The meter can age out with no PTY, journal write or new decision.
            // Publish only a change in the wait, never a per-second countdown.
            const wait = [ready.level, cap.left, cap.checkAt, cap.missing, cap.constrained].join('/');
            changed = g.wait !== wait;
            g.wait = wait;
            if (!g.waiting) {
              changed = true;
              g.waiting = true;
              const d = this.decision(s);
              this.markPoint(g, d, 'wait', s.active ? 'follow' : 'first');
              this.record('pilot', '상황 관찰', d.reason, '추가 호출 없이 변경을 기다립니다.', d);
            }
            return;
          }
          if (g.op === 'arm') {
            const held = I.holdReason(this.adaptation(s), s.active ? 'follow' : 'first', level);
            if (held) return this.cancel(held, 'pilot');
          }
          if (g.checked === key) {
            if (g.waiting) {
              changed = true;
              g.waiting = false;
              this.note = '대기 조건이 해제됐습니다. 새 작업 근거가 생기면 다시 판단합니다.';
            }
            return;
          }
          changed = true;
          g.waiting = false;
          g.checked = key;
          const once = g.op !== 'arm';
          if (!busy && g.op !== 'start') {
            w.update();
            const result = await this.advise(w, {
              ...this.policy,
              earlier: g.given || [],
              authority: g.authority,
              valid,
              signal: job.signal,
              onDispatch: () => {
                check(valid() && g.left > 0, stale);
                g.left--;
                g.stage = 'advising';
                // A paid briefing ends a no-call interval at dispatch, even
                // if it never returns or its final receipt cannot be saved.
                const debit = this.decision(this.facts());
                if (once) this.endComparison();
                else this.markPoint(g, debit, 'dispatch', s.active ? 'follow' : 'first');
                check(
                  this.record(
                    'pilot',
                    'Claude 자문',
                    '승인된 요약 범위에서 다음 행동을 확인합니다.',
                    '브리핑 1회 사용',
                    debit
                  ),
                  storage
                );
                w.update();
              },
            });
            check(valid() && this.key(this.facts()) === key && D.valid(result), stale);
            this.advice = result;
            // Kept with the grant alone. It ends with it and is never stored.
            g.given = [...(g.given || []), result].slice(-3);
            this.evaluated = key;
            this.dismissed = null;
            const d = this.decision(this.facts());
            const final =
              once ||
              !g.left ||
              d.consensus ||
              d.action === 'complete' ||
              ['ask', 'complete', 'hold'].includes(result.action) ||
              result.consensus ||
              result.impact === 'high';
            g.stage = 'waiting';
            if (final && g.op === 'arm') this.markPoint(g, d, 'advice', s.active ? 'follow' : 'first');
            check(this.record('pilot', d.label, d.reason, d.next, d, { final }), storage);
            if (final) {
              if (g.monitor)
                g.monitor.advice = {
                  action: result.action,
                  impact: result.impact,
                  consensus: result.consensus || d.consensus || !!d.proposedGoal,
                };
              if (!g.left && !once)
                this.note = '승인한 호출을 모두 사용했습니다. 추가 요청을 멈췄습니다.';
              this.clear();
              w.update();
              return;
            }
          }
          // Busy attachment only listens for a future, independently validated Stop.
          // No text is sent to an existing terminal by the scheduler.
          const current = this.facts();
          const candidate = (facts = this.facts()) =>
            this.evaluate(
              busy ? { ...facts, phase: 'ready' } : facts,
              facts.active ? 'attach' : 'update'
            );
          const d = current.active ? candidate(current) : this.decision(current);
          if (!d.auto || !g.left) {
            if (once || d.consensus || d.action === 'complete') this.cancel(d.reason, 'pilot');
            return;
          }
          const input = {
            ...this.policy,
            single: !current.active && d.adjustment === 'single',
            investigate:
              (!current.active && d.adjustment === 'inspect') ||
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
            g.stage = busy ? 'turn' : 'attached';
            // The ready candidate only established eligibility to attach.
            // An ongoing turn still needs a Stop and an independent decision.
            const attached = this.decision(this.facts());
            check(
              this.record(
                'pilot',
                '세션 연결',
                attached.reason,
                busy
                  ? '현재 턴의 종료 신호가 오면 진행 근거와 한도를 다시 확인한 뒤 후속 요청 여부를 결정합니다.'
                  : '다음 직접 요청에서 진행 근거를 확인합니다.',
                attached
              ),
              storage
            );
          } else {
            await this.launch(w, {
              ...input,
              resume: !!s.session,
              onDispatch: () => {
                check(this.grant === g && this.job === job && g.left > 0, stale);
                this.debit(g, d);
                this.markPoint(g, d, 'send', 'first');
                g.attached = true;
                g.stage = 'starting';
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
            check(g.attached && g.pty && w.flight.grant?.directed && valid(), stale);
          }
        } catch (error) {
          if (this.grant === g) {
            this.cancel(this.now >= g.until ? expired : error.message || stale, 'pilot');
            if (g.op !== 'arm') throw error;
          }
        } finally {
          if (this.job === job) {
            this.job = null;
            if (changed) this.w.update();
          } else if (changed && !this.active && this.note === storage && this.w.director === this)
            this.w.update();
        }
      }
      // The handback is an execution limit even when learning is off. Observe
      // only this attachment, never journal history or terminal screen text.
      observeHandback(e) {
        const g = this.grant;
        const flight = this.w.flight.grant;
        if (
          !g?.attached ||
          !g.handback ||
          g.handback === 'standard' ||
          !flight?.started ||
          flight.owner !== g ||
          flight.id !== g.session
        )
          return;
        const tool = e.kind === 'PostToolUse' || e.kind === 'PostToolUseFailure';
        if (e.nested || e.background || e.kind === 'SubagentStart' || e.kind === 'SubagentStop') {
          g.uncertain = true;
        } else if (tool) {
          if (!e.session || e.session !== g.session) return;
          if (!e.tool || e.tool === 'Agent' || flight.unidentifiedTool) g.uncertain = true;
          if (e.kind === 'PostToolUseFailure') g.errors = (g.errors || 0) + 1;
          else if (g.handback === 'edit' && editTools.has(e.tool)) g.edits = (g.edits || 0) + 1;
          else if (!g.uncertain) return;
        } else return;
        g.handbackCue = [
          g.edits && '편집 도구 사용 ' + g.edits + '회',
          g.errors && '도구 오류 ' + g.errors + '회',
          g.uncertain && '도구 관측 범위 불명확',
        ]
          .filter(Boolean)
          .join(' · ');
      }
      // Start observation only after relay has returned successfully. A
      // direct prompt, foreign event, or ambiguous nested tool breaks attribution.
      observeDelivery(e, output) {
        const g = this.grant;
        if (!g?.attached) return;
        const flight = this.w.flight.grant;
        const data = this.w.journal.data;
        if (
          g.uncertain ||
          (['PostToolUse', 'PostToolUseFailure'].includes(e.kind) &&
            (!e.tool || e.tool === 'Agent' || flight?.unidentifiedTool)) ||
          e.nested ||
          e.background ||
          !e.session ||
          e.session !== g.session ||
          !flight?.directed ||
          flight.owner !== g ||
          flight.id !== g.session ||
          !this.canObserve() ||
          this.w.problem ||
          [
            'SubagentStart',
            'SubagentStop',
            'Interrupt',
            'SessionStart',
            'SessionEnd',
            'PermissionRequest',
            'PermissionDenied',
            'StopFailure',
          ].includes(e.kind)
        ) {
          g.observation = null;
          return;
        }
        const initial =
          e.kind === 'UserPromptSubmit' &&
          output?.hookSpecificOutput?.hookEventName === 'UserPromptSubmit';
        const follow = e.kind === 'Stop' && output?.decision === 'block' && this.recordedStops.has(e);
        if (initial || follow) {
          const style = flight.delivery;
          if (!style) return;
          g.observation = {
            v: 1,
            id: this.revision,
            grant: g.group,
            used: g.limit - g.left,
            at: this.now,
            goalEpoch: g.goalEpoch ?? 0,
            era: data.learning.era ?? 0,
            slot: initial ? 'first' : 'follow',
            style,
            tools: 0,
            errors: 0,
          };
        } else if (g.observation && ['PostToolUse', 'PostToolUseFailure'].includes(e.kind)) {
          if (g.observation.style === 'inspect' && e.kind === 'PostToolUse' && editTools.has(e.tool)) {
            g.unexpectedEdit = true;
            g.observation = null;
            return;
          }
          g.observation.tools++;
          if (e.kind === 'PostToolUseFailure') g.observation.errors++;
        } else if (e.kind === 'Stop' || e.kind === 'UserPromptSubmit') g.observation = null;
      }
      // Called after host validation, before Flight consumes the next slot or
      // clears its last grant. The next receipt writes both facts atomically.
      finishTurn(e) {
        const g = this.grant;
        // The final Stop is validated by Flight even with learning disabled.
        const flight = this.w.flight.grant;
        if (g?.monitor?.delivered && flight?.owner === g && this.valid(g)) {
          const { steps, edits, failures } = flight;
          g.monitor.stop = {
            steps,
            edits,
            failures,
            halt: !!e.halt,
            inspect: flight.delivery === 'inspect',
          };
        }
        const x = g?.observation;
        if (!x) return;
        g.observation = null;
        const now = this.now;
        const data = this.w.journal.data;
        if (
          !this.valid(g) ||
          !g.attached ||
          e.session !== g.session ||
          e.background ||
          e.nested ||
          (x.slot === 'follow') !== e.chain ||
          now < x.at ||
          now - x.at > hour ||
          !this.canObserve() ||
          (data.learning.era ?? 0) !== x.era
        )
          return;
        g.completed = I.effect({ ...x, at: now });
      }
      // A Stop passes through the synchronous admission gate and later the
      // general observer. Never retry a failed receipt in the second pass.
      recordedStops = new WeakSet();
      beforeTurn(e) {
        const g = this.grant;
        if (
          e?.kind !== 'Stop' ||
          this.recordedStops.has(e) ||
          !g?.attached ||
          this.w.flight.grant?.owner !== g ||
          !this.valid(g) ||
          g.left <= 0
        )
          return stale;
        if (g.unexpectedEdit) return stale;
        const d = this.decision(this.facts(), 'stop');
        if (!d.auto) return d.reason;
        if (!d.trace?.grant) return stale;
        this.turn = { event: e, action: d.action, single: d.adjustment === 'single', decision: d };
        return '';
      }
      commitTurn(e, g) {
        const flight = this.w.flight.grant;
        const turn = this.turn;
        this.turn = null;
        if (
          !turn ||
          turn.event !== e ||
          !g?.attached ||
          flight?.owner !== g ||
          !this.valid(g) ||
          g.left <= 0 ||
          flight.left !== g.left - 1 ||
          turn.decision.trace.revision !== this.revision + 1
        )
          return false;
        this.recordedStops.add(e);
        const d = turn.decision;
        d.effect = g.completed;
        g.completed = null;
        this.debit(g, d);
        this.markPoint(g, d, 'send', 'follow');
        g.followups = (g.followups || 0) + 1;
        g.stage = 'turn';
        return this.record(
          'pilot',
          d.label,
          d.reason,
          '후속 요청 1회를 차감했습니다. 실제 전송과 처리 여부는 세션에서 확인하세요.',
          d
        );
      }
      observe(e, output) {
        this.observeHandback(e);
        this.observeDelivery(e, output);
        if (e.nested || !this.policy.direction || this.w.disposed) return;
        const g = this.grant;
        // A late Stop can arrive after the operator has already received control.
        // Only a new foreground prompt may start another ordinary turn here.
        if (e.kind === 'SessionStart' || e.kind === 'SessionEnd') this.reviewPrompt = null;
        if (!g && this.needsReview && (e.kind === 'Stop' || e.kind === 'UserPromptSubmit')) {
          const last = this.history.find((item) => item.actor === 'pilot');
          if (last?.choice === '자동 개입 종료') {
            if (e.kind === 'Stop') {
              if (e.background || this.reviewPrompt !== last) return;
              this.reviewPrompt = null;
            } else if (!e.background) this.reviewPrompt = last;
          }
        }
        if (g?.monitor && g.attached && !e.background && e.session && e.session === g.session) {
          const flight = this.w.flight.grant;
          if (
            e.kind === 'UserPromptSubmit' &&
            output?.hookSpecificOutput?.hookEventName === 'UserPromptSubmit' &&
            flight?.owner === g &&
            flight.delivery
          )
            g.monitor.delivered = true;
          if (
            ['PermissionRequest', 'PermissionDenied', 'StopFailure', 'Interrupt', 'SessionEnd'].includes(
              e.kind
            )
          )
            g.monitor.interrupted = e.kind;
        }
        if (g?.attached && !this.w.flight.grant?.directed) {
          this.cancel(this.w.flight.note || stale, 'pilot');
        } else if (this.recordedStops.has(e)) {
          return;
        } else if (['PermissionRequest', 'StopFailure', 'SessionEnd'].includes(e.kind) && g) {
          this.cancel(this.evaluate(this.facts()).reason, 'pilot');
        } else if (['Stop', 'PermissionRequest', 'StopFailure'].includes(e.kind)) {
          const d = this.decision(this.facts(), 'update', false);
          this.record('pilot', d.label, d.reason, d.next, d);
          this.w.update();
        } else if (e.kind === 'UserPromptSubmit' && g?.attached) {
          g.stage = 'turn';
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
