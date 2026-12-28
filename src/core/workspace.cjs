'use strict';
const path = require('node:path'),
  fs = require('node:fs'),
  { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { check, size, uuid, launch, reviewPrompt, reviewArgs } = require('./policy.cjs');
const { ReviewWindow, Journal } = require('./journal.cjs');
const { config } = require('./hook.cjs');
const { inherited, gitBash } = require('./statusline.cjs');
const Inbox = require('./hook-inbox.cjs');
const git = require('./git.cjs');
const work = require('./worklist.js');
const R = require('./runway.js');
const claudeOwner = require('./claude-owner.cjs');
const C = require('./criteria.js');
const O = require('./oversight.js');
const { Validation } = require('./validation.cjs');
const { capture, allowed, revisions } = require('./batch.cjs');
// Focus changes, device replies while the TUI restores its screen, and, once a
// full-screen TUI tracks the mouse, a report for every pointer move and wheel
// step. Reading is not an instruction. A click or any key still is. Before the
// terminal is closed to wait for a limit, a moving mouse means someone is there.
function passive(str, leaving) {
  const rest = str.replace(
    /\x1b\[[IO]|\x1b\[[?>]?[\d;]+[Rc]|\x1b\][^\x07]*?(?:\x07|\x1b\\)|\x1b\[<(\d+);\d+;\d+[Mm]/g,
    (all, button) => {
      if (button === undefined) return '';
      const moved = button & 32 && (button & 3) === 3;
      return !leaving && (moved || button & 64) ? '' : all;
    }
  );
  return !rest;
}
const roleNames = { map: '구조 탐색', review: '코드 검토', test: '테스트 설계' };
function resumeIssue(ws) {
  return ws.provider === 'codex' ? require('./codex-owner.cjs').issue(ws) : claudeOwner.issue(ws);
}
class Workspace {
  constructor({
    cwd,
    base,
    bin,
    cap,
    send,
    ptyFactory,
    childFactory = spawn,
    coachStore,
    coachInvoke,
    cipher,
    meter,
    codexMeter,
    codexConfirm,
    routing,
    isForeground = () => true,
    isCurrent = () => true,
    captureVisit = () => () => true,
    clock,
  }) {
    this.cwd = cwd;
    this.routing = routing;
    this.bin = bin;
    this.cap = cap;
    this.send = send;
    this.base = base;
    this.ptyFactory = ptyFactory;
    this.childFactory = childFactory;
    this.journal = new Journal(path.join(base, 'history'), cwd, this);
    this.coach = new (require('./coach.cjs').Coach)(this, coachStore, coachInvoke);
    // Every change of work scope passes through Routing.reset().
    if (routing) routing.onReset = () => this.coach.rescope();
    this.auto = new ReviewWindow();
    this.helpers = new Map();
    this.batch = new (require('./batch.cjs').Batch)(this);
    this.validation = new Validation(this);
    this.generation = 0;
    this.recovery = new (require('./recovery.cjs').Recovery)(this, cipher);
    this.archive = this.journal.file + '.wvr';
    this.pty = null;
    this.inbox = null;
    this.seen = false;
    this.closing = false;
    this.disposed = false;
    this.problem = '';
    // How the session closed: with an error, or by the app to come back to it by
    // itself. The second holds until someone speaks in it again.
    this.broken = this.left = false;
    this.phase = 'idle';
    this.stopped = false;
    this.observerMuted = false;
    const { Meter } = require('./meter.cjs');
    this.meters = { claude: meter || new Meter(), codex: codexMeter || new Meter('codex') };
    this.codexConfirm = codexConfirm;
    this.isForeground = isForeground;
    this.isCurrent = isCurrent;
    this.captureVisit = captureVisit;
    this.seal = cipher;
    this.clock = clock;
    this.bindProvider();
    this.pace = setInterval(() => {
      try {
        if (!this.disposed) {
          this.flight.tick();
          this.director.tick();
          if (this.flight.enabled) {
            const view = this.flight.view();
            // A stale window can invalidate an unchanged reset in the wait level.
            const hold =
              this.flight.status === 'cooldown' ? R.cooldownHold(this.flight.activity(), view) : '';
            const key = view.level + view.wake + hold;
            if (key !== this.lastLevel) {
              this.lastLevel = key;
              this.update();
            }
          }
        }
      } catch (err) {
        this.director.cancel('예약 처리 실패', 'pilot');
        this.flight.cancel('예약 처리 실패 · 세션을 직접 확인하세요.');
        this.problem = err.message;
        this.update();
      }
    }, 1000);
    this.pace.unref();
  }
  get provider() {
    return this.journal.data.provider;
  }
  bindProvider() {
    this.director?.cancel('서비스 변경');
    this.experience?.dispose();
    this.flight?.dispose();
    this.bindOtherQuota();
    this.flight = new (require('./flight.cjs').Flight)(
      this,
      this.meters[this.provider],
      this.seal,
      this.clock
    );
    this.experience = new (require('./experience.cjs').Experience)(this);
    if (this.provider === 'codex') this.flight.enabled = true;
    this.director = new (require('./director-runtime.cjs').Director)(this);
    this.unwatchCodex?.();
    this.unwatchCodex = require('./codex-usage.cjs').watchAccount(this);
  }
  bindOtherQuota() {
    this.otherMeter?.listeners.delete(this.otherChanged);
    this.otherChanged ??= () => {
      if (!this.disposed) this.update();
    };
    this.otherMeter = this.meters[this.provider === 'claude' ? 'codex' : 'claude'];
    this.otherMeter.listeners.add(this.otherChanged);
  }
  selectProvider(provider) {
    check(['claude', 'codex'].includes(provider));
    if (provider === this.provider) return;
    check(!this.active && !this.batch.locked, '진행 중인 세션과 예약을 종료한 후 전환하세요.');
    const { session, learning, alternate } = this.journal.data;
    this.journal.set({
      provider,
      session: alternate.session,
      learning: alternate.learning,
      alternate: { session, learning },
    });
    this.bindProvider();
    this.generation++;
    this.auto.set(false);
    this.helpers.clear();
    this.coach.end();
    this.coach.since = this.journal.data.seq + 1;
    this.problem = '';
    this.begun();
    this.mode = '';
    this.seen = false;
    this.closing = false;
    this.observerMuted = false;
    this.phase = 'idle';
    this.update();
  }
  replaceClaudeMeter(meter, reset = true, preserveTarget = false) {
    check(!this.active);
    if (reset) {
      const data = this.journal.data;
      const prior = this.provider === 'claude' ? data : data.alternate;
      const empty = {
        session: preserveTarget ? prior.session : null,
        learning:
          typeof this.routing?.same === 'function'
            ? prior.learning
            : require('./adapt.js').reset(prior.learning),
      };
      this.journal.set(this.provider === 'claude' ? empty : { alternate: empty });
      this.generation++;
      this.helpers.clear();
      this.coach.end();
      this.coach.since = this.journal.data.seq + 1;
    }
    this.meters.claude = meter;
    if (this.provider === 'claude' || reset) this.bindProvider();
    else {
      this.bindOtherQuota();
      this.director = new (require('./director-runtime.cjs').Director)(this);
    }
  }
  learningFailed(reason) {
    this.director.endComparison();
    this.experience.clear();
    this.director.cancel(reason, 'pilot');
    this.flight.cancel(reason);
    this.update();
  }
  holdCodex() {
    if (this.disposed || this.provider !== 'codex') return;
    this.experience.clear();
    this.flight.cancel('Codex 계정 변경 · 구독을 다시 확인하세요.', 'session');
    this.pty?.finishPermission(this.pty.permission);
  }
  holdClaude() {
    if (this.provider !== 'claude') return;
    const reason = 'Claude 계정 확인이 필요해 추가 요청을 중지했습니다.';
    this.generation++;
    this.experience?.clear();
    if (this.auto?.armed) this.auto.set(false);
    if (this.coach.arm || this.coach.busy) this.coach.clear(reason);
    this.director.endComparison();
    // The previous owner is no longer verified. Leave its checkpoint intact
    // and withdraw the live approval, including a still-open consent dialog.
    if (this.director.active || this.director.pendingApproval) this.director.clear();
    this.flight.cancel(reason, 'session');
    const { engine, run } = this.batch;
    if (engine?.running && !run.reference) engine.interrupt(run, 'cancelled', reason);
    for (const h of this.helpers.values())
      if (h.status === 'running' && !h.proc) h.cancel(reason);
  }
  forgetProfiles() {
    this.director.store.forget();
    this.flight.forget();
    for (const suffix of ['.flight', '.codex.flight'])
      for (const ext of ['', '.tmp']) fs.rmSync(this.journal.file + suffix + ext, { force: true });
    require('./codex-owner.cjs').forget(this);
    claudeOwner.forget(this);
    this.journal.clear();
    this.account = null;
    this.bindProvider();
  }
  async refreshAccount() {
    check(
      this.provider === 'codex' && !this.flight.armed && !this.probe,
      '자동 진행을 해제한 후 다시 시도하세요.'
    );
    if (!this.pty) return require('./codex.cjs').start(this, false, null, true);
    const driver = this.pty;
    check(this.phase === 'ready' && !driver.busy, '입력 대기 상태에서 다시 확인하세요.');
    this.phase = 'checking';
    this.update();
    try {
      await driver.measure({ recheck: true });
      check(driver === this.pty && !this.disposed, 'Codex 연결이 바뀌었습니다.');
      this.problem = '';
    } finally {
      if (driver === this.pty) {
        this.phase = 'ready';
        this.update();
      }
    }
  }
  get active() {
    return (
      this.flight.armed ||
      this.director?.active ||
      this.validation.busy ||
      this.coach.busy ||
      this.batch.active ||
      !!this.probe ||
      !!this.pty ||
      [...this.helpers.values()].some((h) => h.status === 'running')
    );
  }
  // Roster updates need only a small attention projection. Avoid deriving
  // archive availability, the inactive provider and learning panels for peers.
  entry(id, away) {
    const f = this.flight;
    const flight = {
      ...f.activity(),
      view: f.enabled || this.director.armed ? f.view() : null,
    };
    return work.entry(
      id,
      {
        ...this.journal.data,
        name: path.basename(this.cwd) || this.cwd,
        routing: this.routing?.snapshot(),
        phase: this.phase,
        inputBlocked: this.inputBlocked,
        problem: !!this.problem || (!this.pty && !!resumeIssue(this)),
        broken: this.broken,
        missed: this.missed,
        // Only the absolute deadline leaves this view. The permission ticket
        // and the requested operation never travel in the project roster.
        pendingPermissionUntil: this.provider === 'codex' ? this.pty?.pendingPermissionUntil : null,
        active: !!this.pty,
        seen: this.seen,
        observerMuted: this.observerMuted,
        remaining: this.auto.remaining,
        helpers: [...this.helpers.values()],
        coach: this.coach.snapshot(),
        flight,
        director: {
          busy: this.director.busy,
          needsReview: !!this.director.needsReview && this.director.store.available,
          armed: this.director.armed,
          waiting: !!this.director.grant?.waiting,
          until: this.director.grant?.until || 0,
          left: this.director.grant?.left || 0,
          handback: this.director.grant?.handback,
          handbackCue: !!this.director.grant?.handbackCue,
        },
      },
      this.batch.run,
      away,
      f.clock?.()
    );
  }
  snapshot(includeDirector = true) {
    const { alternate, ...current } = this.journal.data;
    const resumeBlocked = resumeIssue(this);
    if (resumeBlocked) current.session = null;
    const pendingPermissionId =
      this.provider === 'codex' ? (this.pty?.pendingPermissionId ?? null) : null;
    const state = {
      checking: !!this.probe,
      routing: this.routing?.snapshot(this.active || !!this.coach.arm || !!this.auto.armed),
      pendingPermission: !!pendingPermissionId,
      pendingPermissionId,
      pendingPermissionUntil: pendingPermissionId ? (this.pty.pendingPermissionUntil ?? null) : null,
      account: this.account,
      otherSession: !!alternate.session,
      otherQuota: this.meters[this.provider === 'claude' ? 'codex' : 'claude'].view(
        this.flight.config.reserve,
        this.flight.clock()
      ),
      cwd: this.cwd,
      name: path.basename(this.cwd) || this.cwd,
      pilot: this.pilot,
      flight: this.flight.snapshot(),
      learnedRisk: this.experience.alert(),
      learningReason: this.journal.learningReason,
      ...current,
      resumeBlocked,
      recovery: this.recovery.info,
      canProtect: this.recovery.available,
      testPanel: this.validation.panel,
      testMatch: this.validation.match,
      coach: this.coach.snapshot(),
      active: !!this.pty,
      inputBlocked: this.inputBlocked,
      armed: this.auto.armed,
      remaining: this.auto.remaining,
      expires: this.auto.expires,
      seen: this.seen,
      observerMuted: this.observerMuted,
      phase: this.phase,
      problem: this.problem || (!this.pty && resumeBlocked) || '',
      broken: this.broken,
      missed: this.missed,
      helpers: [...this.helpers.values()].map(({ proc, cancel, ...h }) => h),
    };
    // A peer can remeasure a shared meter. Its new reading does not restore
    // the identity of this session or justify showing a previous balance.
    const unknown = (provider) =>
      R.project({ provider, unverified: true }, this.flight.config.reserve, this.flight.clock());
    if (state.inputBlocked || (this.provider === 'codex' && this.account?.state === 'changed'))
      state.flight.view = unknown(this.provider);
    if (this.provider !== 'codex' && this.account?.state === 'changed')
      state.otherQuota = unknown('codex');
    if (includeDirector && this.director) state.director = this.director.snapshot(state);
    return state;
  }
  update() {
    this.pendingState = false;
    if (!this.disposed) this.send('state', this.snapshot());
  }
  // Checked before the question and again when applied.
  checkLimits({ limit, strict } = {}) {
    check(
      O.limits.includes(limit) && typeof strict === 'boolean' && !this.batch.locked,
      '한도 또는 적용 조건을 확인하세요.'
    );
  }
  setLimits({ limit, strict }) {
    this.checkLimits({ limit, strict });
    const charges = O.budget(this.journal.data).charges;
    this.journal.set({
      ...require('./journal.cjs').next(this.journal.data, { kind: 'Limits' }),
      policy: { limit, strict, charges },
    });
    this.auto.set(false);
    this.generation++;
    this.director.changed('프로젝트 한도 변경');
    this.flight.cancel('프로젝트 설정 변경');
    this.coach.clear('프로젝트 설정을 변경하여 기존 예약을 해제했습니다.');
    this.update();
    return true;
  }
  consume(kind, team, onDebit) {
    if (team !== undefined && (kind !== 'turn' || !['claude', 'codex'].includes(team))) return false;
    const b = O.budget(this.journal.data);
    if (kind !== 'turn' && !this.flight.willFit(kind === 'coach' ? 'coach' : 'review')) return false;
    if (
      !['review', 'coach', 'follow', 'turn'].includes(kind) ||
      !b.left ||
      this.disposed ||
      (this.closing && kind !== 'turn' && !(kind === 'coach' && !this.pty))
    )
      return false;
    try {
      this.journal.set({
        policy: {
          limit: b.limit,
          strict: b.strict,
          charges: [...b.charges, { kind, time: Date.now(), ...(team ? { team } : {}) }],
        },
      });
    } catch {
      this.auto.set(false);
      this.coach.arm = null;
      this.generation++;
      this.problem = '자동 호출 기록 저장 실패 · 자동 호출을 중단했습니다.';
      this.update();
      return false;
    }
    // A renderer notification can fail after the journal commit.
    onDebit?.();
    if (b.left === 1) {
      this.auto.set(false);
      this.coach.arm = null;
    }
    this.update();
    return true;
  }
  setGoal(goal, byDirector = false, goalEpoch) {
    if (this.journal.data.goal === goal) return;
    const rows = this.journal.data.criteria;
    const criteria = C.invalidate(rows, 'goal');
    const patch = byDirector && goalEpoch ? { goal, goalEpoch } : { goal };
    if (rows === criteria) this.journal.set(patch);
    else this.journal.setCriteria(criteria, patch, 'stale');
    if (!byDirector) this.director.changed('목표 변경');
    this.flight.cancel('목표 변경');
    this.coach.clear('목표 변경 · 기존 AI 예약과 결과를 초기화했습니다.');
    this.update();
  }
  async criterionSource(name) {
    check(allowed(name), '허용된 Git 추적 파일을 선택하세요.');
    const { revision } = await capture(this.bin.git, this.cwd, [name]);
    return { name, revision };
  }
  async criterion(cmd, front = () => true) {
    const before = this.journal.data;
    const source =
      cmd?.op === 'verified' && cmd.proof != null
        ? await this.validation.proof(cmd.proof)
        : cmd?.op === 'verified' && cmd.source != null
          ? await this.criterionSource(cmd.source.name)
          : undefined;
    this.drain();
    check(
      !this.disposed && front() && !this.batch.locked && before.criteria === this.journal.data.criteria,
      '작업 상태가 바뀌었습니다. 기준을 다시 열어 주세요.'
    );
    check(
      cmd?.op !== 'verified' ||
        !this.pty ||
        (!this.inboxHold && !['busy', 'approval', 'ending'].includes(this.phase)),
      '핵심 세션이 입력 대기로 돌아온 뒤 확인하세요.'
    );
    const rows = C.modify(this.journal.data, cmd, randomUUID, source);
    this.journal.setCriteria(rows, {}, cmd.op);
    this.director.changed('완료 기준 변경');
    this.coach.clear('완료 기준 변경 · 기존 AI 예약과 결과를 초기화했습니다.');
    this.update();
    return true;
  }
  invalidateCriteria(why) {
    if (this.disposed) return;
    const rows = this.journal.data.criteria;
    const criteria = C.invalidate(rows, why);
    if (criteria === rows) return;
    this.coach.clear('근거 재확인 필요 · AI 예약과 이전 결과를 초기화했습니다.');
    try {
      this.journal.setCriteria(criteria, {}, 'stale');
    } catch {
      // Even when storage fails, never keep the old positive decision active.
      this.journal.data = { ...this.journal.data, criteria };
      this.problem = '완료 기준 변경을 저장하지 못했습니다. 다시 열기 전에 디스크 상태를 확인하세요.';
    }
    this.update();
  }
  async checkCriteria() {
    const rows = this.journal.data.criteria;
    const names = new Set(
      rows.filter((c) => c.status === 'verified' && c.source).map((c) => c.source.name)
    );
    const proofs = new Map();
    for (const c of rows) {
      if (c.status !== 'verified' || !c.proof || proofs.has(c.proof.id)) continue;
      try {
        proofs.set(c.proof.id, (await this.batch.snapshot(c.proof.names)).revision);
      } catch {
        proofs.set(c.proof.id, '');
      }
    }
    if ((!names.size && !proofs.size) || this.disposed) return;
    let digests;
    try {
      digests = names.size ? await revisions(this.bin.git, this.cwd, [...names]) : new Map();
    } catch {
      digests = new Map();
    }
    if (this.disposed || rows !== this.journal.data.criteria) return;
    this.invalidateCriteria((c) => {
      if (c.proof) return proofs.get(c.proof.id) === c.proof.revision ? '' : 'test';
      if (!c.source) return '';
      const current = digests.get(c.source.name);
      return !current ? 'unavailable' : current !== c.source.revision ? 'file' : '';
    });
  }
  saveNote(value) {
    check(!this.disposed, '현재 프로젝트를 다시 확인하세요.');
    const message = require('./clearance.cjs').noteText(value);
    const seq = this.journal.data.seq + 1;
    try {
      this.journal.add({ kind: 'Note', message });
      this.update();
    } catch {
      if (this.journal.uncertain)
        throw Error('판단 기록의 저장 결과를 확인할 수 없습니다. 다시 저장하기 전에 프로젝트를 다시 열어 기록을 확인하세요.');
      // Journal publishes data only after the primary and mirror commit.
      // A subsequent notification failure must not invite a duplicate save.
      const last = this.journal.data.events.at(-1);
      if (last?.seq === seq && last.kind === 'Note' && last.message === message)
        return { warning: '판단 기록은 저장했습니다. 화면을 갱신하지 못해 프로젝트를 다시 열어야 합니다.' };
      throw Error('판단 기록을 저장하지 못했습니다. 저장 공간과 폴더 권한을 확인하세요.');
    }
  }
  // A session begins, or the person wants no return. One that the app begins by
  // itself has come back only once its words have arrived.
  begun(byItself) {
    this.broken = false;
    if (!byItself) this.left = false;
  }
  // The app closed the session, and will not come back to it.
  get missed() {
    return this.left && !this.flight.armed;
  }
  record(kind, fields = {}, defer = false, learn = true) {
    if (this.disposed) return false;
    if (kind === 'UserPromptSubmit' && !fields.nested) this.left = false;
    const before = this.journal.data.criteria;
    try {
      const event = { ...fields, kind };
      this.journal.add(event, learn ? this.experience.observe(event) : undefined);
      if (before !== this.journal.data.criteria)
        this.coach.clear('근거 재확인 필요 · AI 예약과 이전 결과를 초기화했습니다.');
    } catch {
      if (C.reasonFor({ ...fields, kind })) this.invalidateCriteria(C.reasonFor({ ...fields, kind }));
      const warning = '로컬 기록을 저장할 수 없습니다. 디스크 상태를 확인하세요.';
      if (!this.problem.includes(warning)) this.problem = [this.problem, warning].filter(Boolean).join(' ');
      this.update();
      return false;
    }
    if (defer && !this.problem) this.pendingState = true;
    else this.update();
    return true;
  }
  rememberSession(id) {
    // Only an ID we produced for a fresh terminal can establish ownership.
    // Hooks for /clear, a nested task or an unrelated session cannot sign one.
    if (id === this.pending && !this.seen && !this.resuming) {
      this.routing?.assert(this.coreAuthority);
      claudeOwner.remember(this, id);
    }
    this.journal.set({ session: id });
  }
  pauseInbox(file, transient) {
    const previous = this.inboxHold;
    const attempts = (previous?.attempts || 0) + 1;
    const stopped = !transient || attempts >= Inbox.attempts || this.closing;
    const detail = stopped
      ? '세션 기록 일부를 처리하지 못했습니다. 변경 사항과 완료 기준을 확인하고 세션을 다시 연결하세요.'
      : '세션 기록을 다시 읽고 있습니다. 자동 예약은 해제했습니다.';
    const prior = this.problem === previous?.note ? previous.prior : this.problem;
    const note = [prior, detail].filter(Boolean).join(' ');
    this.inboxHold = { file, attempts, stopped, note, prior };
    this.problem = note;
    this.observerMuted = true;
    if (!previous) {
      // Invalidate pending dispatches as well as the reservations on screen.
      const reason = '세션 기록 확인 필요 · 자동 예약 해제';
      const review = this.auto.armed;
      this.generation++;
      this.auto.set(false);
      this.experience.clear();
      if (this.coach.arm || this.coach.busy) this.coach.clear(reason);
      if (this.flight.grant?.receipt) this.flight.unconfirmed();
      else this.flight.cancel(reason, 'signal');
      this.director.cancel(reason, 'pilot');
      if (review && !stopped && !this.record('Disarmed')) return this.pauseInbox(null, false);
    }
    if (this.phase === 'ready') this.phase = 'checking';
    if (stopped) {
      clearInterval(this.interval);
      if (!['approval', 'ending'].includes(this.phase)) this.phase = 'failed';
      this.invalidateCriteria('blind');
      if (!this.problem.includes(detail)) this.problem += ' ' + detail;
    }
    this.update();
  }
  drain() {
    if (!this.inbox || this.inboxHold?.stopped) return;
    this.coach.tick();
    if (this.auto.expired()) {
      this.auto.set(false);
      this.record('Disarmed');
    }
    let receiving = true;
    let pending = this.inboxHold?.file;
    try {
      const items = Inbox.list(this.inbox, pending);
      receiving = false;
      this.flight.checkReceipt();
      // On exit we can retain one bounded page. Never run an action or
      // learn from the prefix of a session whose ending is unavailable.
      const incomplete = this.closing && items.length > Inbox.batch;
      const blocked = items.length > 0 && (incomplete || this.inputBlocked);
      for (const f of items.slice(0, Inbox.batch)) {
        // Only advance after claiming this file. A sharing violation leaves
        // it at the head of the queue for the next poll, without blocking UI.
        pending = f;
        receiving = true;
        const e = Inbox.take(this.inbox, f);
        receiving = false;
        if (this.inboxHold) {
          this.inboxHold.file = null;
          this.inboxHold.attempts = 0;
        }
        if (e?.kind === 'Meter') {
          if (
            !blocked &&
            this.flight.enabled &&
            e.session === (this.seen ? this.journal.data.session : this.pending)
          ) {
            // The total only grows within a conversation. A smaller one is a
            // cleared or switched conversation still carrying the old limits.
            const before = this.meterApi;
            this.meterApi = e.api;
            if (e.api !== undefined && before !== undefined && e.api <= before) continue;
            const now = this.flight.clock();
            const readAt = e.at ?? now;
            if (!Number.isSafeInteger(readAt) || readAt > now || now - readAt >= 600000) continue;
            if (
              this.flight.meter.sample(e.rates, readAt) &&
              this.flight.grant?.probe &&
              e.session === this.flight.grant.id &&
              require('./runway.js').keys.every(
                (k) =>
                  this.flight.meter.windows[k]?.at === readAt &&
                  readAt >= this.flight.grant.probeAt &&
                  e.rates?.[k]
              )
            )
              this.flight.grant.refreshed = true;
            this.experience.read(e, readAt);
          }
          continue;
        }
        // An event that overtakes an unconfirmed reply must not be attributed
        // to that reply. Process the event itself (especially permissions).
        const queuedAt = Number(f.slice(0, 13));
        const ordered = this.flight.acceptObservation(e, queuedAt);
        if (!e.nested) {
          const session = this.seen ? this.journal.data.session : this.pending;
          if (e.kind !== 'SessionStart' && e.session && e.session !== session) {
            // An old hook can finish after /clear. Release its relay without
            // recording its contents or treating it as the new session's turn.
            this.flight.cancel('다른 작업 세션이 감지됐습니다.', 'session');
            if (uuid(e.ticket)) require('./flight.cjs').reply(this.inbox, f, e);
            continue;
          }
          if (
            e.kind === 'SessionEnd' ||
            (e.kind === 'SessionStart' && this.seen && uuid(e.session) && e.session !== session)
          ) {
            this.generation++;
            this.auto.set(false);
          }
          if (e.mode) this.mode = e.mode;
          if (!blocked) {
            if (e.kind === 'SessionStart' && uuid(e.session)) this.rememberSession(e.session);
            else if (!this.seen && this.pending) this.rememberSession(this.pending);
            this.seen = true;
          }
          this.phase =
            {
              SessionStart: 'ready',
              UserPromptSubmit: 'busy',
              Stop: 'ready',
              StopFailure: 'failed',
              // An interrupted turn has no Stop. The session is back at its prompt.
              Interrupt: 'ready',
              PermissionRequest: 'approval',
              PostToolUse: 'busy',
              PostToolUseFailure: 'busy',
              SessionEnd: 'ending',
            }[e.kind] || this.phase;
        }
        const trigger = !blocked && this.auto.observe(e);
        // Persist and evaluate every hook. Consecutive tool completions need
        // only the latest UI snapshot. Permission and lifecycle events are immediate.
        const defer = e.kind === 'PostToolUse' && !e.ticket && !e.limited && !this.flight.armed;
        if (!this.record(e.kind, e, defer, ordered && !blocked)) return this.pauseInbox(null, false);
        if (blocked) continue;
        const initial = e.kind === 'UserPromptSubmit' && !!this.flight.grant?.initial;
        const relay = (output) => {
          const follow = output?.decision === 'block';
          if (follow || (output && e.kind === 'UserPromptSubmit')) {
            try {
              this.flight.prepareReceipt(e, () => {
                if (follow || initial) this.experience.start();
                this.director.observe(e, output);
                this.update();
              }, follow || initial);
              this.phase = 'busy';
              require('./flight.cjs').reply(this.inbox, f, e, output);
            } catch {
              return this.flight.unconfirmed();
            }
            this.update();
            if (!follow) this.coach.observe(e);
            return;
          }
          if (uuid(e.ticket)) require('./flight.cjs').reply(this.inbox, f, e, output);
          this.director.observe(e, output);
          if (e.ticket || e.limited || this.flight.armed) this.update();
          if (!output?.decision) this.coach.observe(e);
          if (trigger && !this.closing && !output?.decision)
            this.review(
              'review',
              '최근 편집된 코드에서 위험도가 높은 결함과 미검증 항목을 찾아 주세요.',
              true
            ).catch((err) => {
              this.problem = err.message;
              this.record('ReviewFailed');
            });
        };
        if (!this.flight.deferRelay(e, relay)) relay(this.flight.observe(e));
      }
      if (incomplete) return this.pauseInbox(null, false);
      if (this.inboxHold && items.length <= Inbox.batch) {
        if (this.problem === this.inboxHold.note) this.problem = this.inboxHold.prior;
        this.inboxHold = null;
        this.observerMuted = false;
        if (this.phase === 'checking') this.phase = 'ready';
        this.update();
      }
    } catch (err) {
      this.pauseInbox(pending, receiving && Inbox.conflict(err));
    } finally {
      if (this.pendingState) this.update();
    }
  }
  checkInboxOnClose() {
    if (!this.inbox || this.inboxHold?.stopped) return;
    try {
      if (!Inbox.list(this.inbox, this.inboxHold?.file).length) return;
    } catch {
      // A failed final scan cannot establish that the queue was empty.
    }
    this.pauseInbox(null, false);
  }
  cleanup() {
    clearInterval(this.interval);
    this.inboxHold = null;
    const { dir, runStamp } = this;
    this.dir = null;
    this.runStamp = null;
    this.inbox = null;
    if (dir)
      return Inbox.retire(dir, runStamp).then((removed) => {
        if (!removed && !this.disposed)
          this.send('fault', '종료한 세션의 임시 기록 폴더를 정리하지 못했습니다.');
      });
  }
  privateGrant(automatic = false) {
    if (!this.routing) return;
    check(this.provider === 'claude', 'Claude 세션에서만 요청할 수 있습니다.');
    const grant = this.pty ? this.coreAuthority : this.routing.pinClaude();
    this.routing.assert(grant);
    check(!automatic || grant.pin, '자동 요청을 예약하려면 업무 범위와 로그인 계정을 확인하세요.');
    return grant;
  }
  async verifyClaude(grant) {
    if (!this.routing) return;
    try {
      await this.routing.verify(grant);
      check(!this.disposed && this.provider === 'claude', '프로젝트나 서비스가 바뀌었습니다.');
      this.routing.assert(grant);
    } catch (err) {
      if (!this.disposed) this.update();
      throw err;
    }
  }
  async startChecked(options, isFront) {
    if (this.provider === 'codex') return this.start(options);
    const grant = this.privateGrant();
    const generation = this.generation;
    const session = this.journal.data.session;
    await this.verifyClaude(grant);
    check(
      isFront() && generation === this.generation && session === this.journal.data.session,
      '프로젝트나 대화가 달라졌습니다. 다시 시작하세요.'
    );
    return this.start(options, undefined, grant);
  }
  start(
    { resume = false, powershell = false, observer = true, protect = false, cols, rows, mode },
    wakePrompt,
    authority,
    preparedId
  ) {
    check(!this.disposed, '닫힌 프로젝트입니다.');
    check(!this.batch.locked, '패치 적용 중입니다.');
    check(!this.pty, '이미 핵심 세션이 실행 중입니다.');
    if (this.provider === 'codex') return require('./codex.cjs').start(this, resume, wakePrompt);
    this.routing?.assert(authority);
    check(!this.routing || authority.unit === 'private', 'Claude 핵심 세션 권한을 확인하세요.');
    check(this.bin.claude, 'Windows 네이티브 claude.exe가 필요합니다.');
    const id = resume ? this.journal.data.session : preparedId || randomUUID();
    check(id, '이어갈 세션이 없습니다.');
    if (resume) claudeOwner.checkResume(this, id);
    const dims = size({ cols, rows });
    if (!wakePrompt) {
      this.director.cancel('수동 세션 연결');
      this.flight.cancel('수동 세션 연결');
    }
    this.flight.enabled = !!(protect && observer && this.cap.hooks);
    this.flight.startOptions = { ...dims, powershell, observer, protect };
    let settings;
    this.experience.clear();
    this.seen = false;
    this.problem = '';
    this.closing = false;
    this.mode = '';
    this.meterApi = undefined;
    this.observerMuted = !this.cap.hooks || !observer;
    try {
      if (this.cap.hooks && observer) {
        this.dir = fs.mkdtempSync(path.join(this.base, 'run-'));
        this.runStamp = Inbox.identity(this.dir);
        this.inbox = path.join(this.dir, 'inbox');
        Inbox.create(this.inbox);
        settings = path.join(this.dir, 'observer.json');
        fs.writeFileSync(
          settings,
          JSON.stringify(config(this.bin.node, this.inbox, this.flight.enabled, this.ownStatusLine()))
        );
        if (this.flight.grant?.initial) {
          this.flight.signal();
          check(this.flight.armed, this.flight.note);
        }
      }
      const { exe, args, env } = launch(
        this.bin,
        id,
        resume,
        settings,
        powershell,
        wakePrompt,
        mode
      );
      this.pty = this.ptyFactory(exe, args, {
        env: this.routing?.env(env) ?? env,
        cwd: this.cwd,
        ...dims,
        useConpty: true,
        name: 'xterm-256color',
      });
      const proc = this.pty;
      this.coreAuthority = authority;
      proc.onData((data) => {
        if (this.pty === proc && !this.disposed) this.send('data', data);
      });
      proc.onExit(({ exitCode }) => {
        if (this.pty !== proc || this.disposed) return;
        this.closing = true;
        this.generation++;
        this.drain();
        this.checkInboxOnClose();
        this.cleanup();
        this.pty = null;
        this.coreAuthority = null;
        this.seen = false;
        this.pending = null;
        this.auto.set(false);
        this.coach.end();
        this.phase = 'idle';
        let parked = false;
        try {
          parked = this.flight.exited();
        } catch {
          this.problem = this.flight.note;
        }
        if (exitCode !== 0 && !this.stopped && !parked) {
          this.broken = true;
          this.problem = [this.problem, 'Claude Code가 종료되었습니다. 종료 코드 ' + exitCode]
            .filter(Boolean)
            .join(' ');
        }
        this.experience.clear();
        this.director.cancel('핵심 세션 종료', 'pilot');
        this.record(this.stopped ? 'Closed' : 'Exited');
      });
      this.phase = 'started';
      this.stopped = false;
      this.begun(wakePrompt);

      this.pending = id;
      this.resuming = resume;
      if (this.inbox) this.interval = setInterval(() => this.drain(), 350);
      else this.rememberSession(id);
      this.coach.started();
      if (this.observerMuted) this.invalidateCriteria('blind');
      this.record('Started');
    } catch (err) {
      this.kill();
      this.cleanup();
      throw err;
    }
  }
  // The status line this session would show without Weave.
  ownStatusLine() {
    const home =
      this.routing?.configDir ||
      process.env.CLAUDE_CONFIG_DIR ||
      path.join(require('node:os').homedir(), '.claude');
    return { own: inherited(this.cwd, home), bash: gitBash(this.bin.git) };
  }
  kill() {
    this.director.cancel('직접 종료');
    this.flight.cancel('직접 종료');
    this.closing = true;
    this.generation++;
    this.coach.end();
    this.stopped = true;
    this.auto.set(false);
    this.pty?.kill();
    this.probe?.kill();
  }
  // A status refresh can revoke a live terminal. Check its original grant
  // locally on every write, without spawning a login probe per keystroke.
  get inputBlocked() {
    if (this.provider === 'codex') return !!this.pty?.inputBlocked;
    if (!this.pty || this.provider !== 'claude' || !this.routing) return false;
    try {
      this.routing.assert(this.coreAuthority);
      return false;
    } catch {
      return true;
    }
  }
  input(str) {
    check(typeof str === 'string' && str.length <= 1048576);
    // Ignore what the terminal sends without an instruction from the user.
    if (
      this.flight.armed &&
      (this.flight.status !== 'armed' || (/[\x03\x1b]/.test(str) && !str.startsWith('\x1b['))) &&
      str &&
      !passive(str, this.flight.status === 'cooldown')
    ) {
      this.director.cancel('직접 입력');
      this.flight.cancel('직접 입력 · 자동 진행과 복귀 취소');
    }
    if (this.closing || this.disposed) return;
    if (!this.inputBlocked) this.pty?.write(str);
    else if (this.provider === 'codex' && (str === '\x1b' || str === '\x03')) this.pty.interrupt();
  }
  resize(dims) {
    const { cols, rows } = size(dims);
    if (!this.closing && !this.disposed) this.pty?.resize(cols, rows);
  }
  // The lasting conditions of a review reservation. Checked before the question
  // and again when armed; arm() also checks the session after draining events.
  armable() {
    check(
      this.pty && this.seen && this.cap.review,
      '핵심 세션의 Hooks와 최신 Claude Code가 필요합니다.'
    );
    this.privateGrant(true);
    check(!this.flight.armed, '오토파일럿을 먼저 해제하세요.');
    check(O.budget(this.journal.data).left, '프로젝트의 자동 호출 한도를 확인하세요.');
  }
  arm(enabled, count = 1) {
    if (enabled) {
      this.armable();
      const session = this.journal.data.session;
      this.drain();
      check(
        !this.observerMuted &&
          !this.closing &&
          this.phase !== 'ending' &&
          this.journal.data.session === session,
        '세션이 바뀌었습니다. 자동 검토할 대상을 다시 확인하세요.'
      );
      check(O.budget(this.journal.data).left, '프로젝트의 자동 호출 한도를 확인하세요.');
    } else this.generation++;
    this.auto.set(enabled, count);
    this.record(enabled ? 'Armed' : 'Disarmed');
  }
  // What a read-only review needs. Checked before the question and again when it starts.
  reviewable(role, automatic = false) {
    check(!this.batch.locked, '패치 적용 중입니다.');
    check(this.cap.review, '현재 Claude Code에서는 제한 모드를 확인하지 못했습니다.');
    check(Object.hasOwn(roleNames, role), '알 수 없는 역할입니다.');
    const authority = this.privateGrant(automatic);
    check(
      [...this.helpers.values()].filter((h) => h.status === 'running').length < 2,
      '동시에 두 개의 보조 작업만 실행합니다.'
    );
    return authority;
  }
  async review(role, request, automatic = false, valid = null) {
    const authority = this.reviewable(role, automatic);
    const current = [...this.helpers.values()];
    if (current.length >= 8) this.helpers.delete(current.find((h) => h.status !== 'running').id);
    const id = randomUUID();
    const generation = this.generation;
    const h = {
      id,
      name: roleNames[role],
      role,
      automatic,
      status: 'running',
      time: Date.now(),
      result: '',
    };
    this.helpers.set(id, h);
    this.record('ReviewStarted');
    let buffer = '',
      timer;
    const done = (state, message) => {
      if (h.status !== 'running') return;
      clearTimeout(timer);
      h.proc = null;
      h.status = state;
      h.result = message.slice(0, 32000);
      // Start order can differ from completion order. Only link a result to
      // its own persisted event, never the previous one after a failed write.
      const kind =
        state === 'done' ? 'ReviewDone' : state === 'cancelled' ? 'ReviewCancelled' : 'ReviewFailed';
      const before = this.journal.data.seq;
      this.record(kind, {}, true);
      const event = this.journal.data.events.at(-1);
      if (event?.seq > before && event.kind === kind) {
        h.completedSeq = event.seq;
        this.update();
      }
    };
    h.cancel = (reason = '사용자가 중단했습니다.') => {
      h.proc?.kill();
      done('cancelled', reason);
    };
    try {
      const { files } = await git.status(this.bin.git, this.cwd);
      if (h.status !== 'running' || this.disposed) return id;
      if (valid) {
        await this.checkCriteria();
      }
      if (this.routing) {
        try {
          await this.verifyClaude(authority);
        } catch {
          done('cancelled', '계정이나 업무 범위가 바뀌어 검토를 보내지 않았습니다.');
          return id;
        }
        if (h.status !== 'running' || this.disposed) return id;
      }
      if (valid) {
        this.drain();
        if (!valid()) {
          done('cancelled', '세션 상태가 바뀌어 후속 조사를 취소했습니다.');
          return id;
        }
      } else if (automatic) this.drain();
      this.routing?.assert(authority);
      if (
        automatic &&
        (generation !== this.generation ||
          !this.pty ||
          this.closing ||
          this.phase === 'approval' ||
          !this.consume(valid ? 'follow' : 'review'))
      ) {
        done('cancelled', '진행 상태나 자동 호출 한도를 확인하세요.');
        return id;
      }
      this.flight.guard('review');
      const prompt = reviewPrompt(role, request, files);
      const proc = this.childFactory(this.bin.claude, reviewArgs(), {
        cwd: this.cwd,
        windowsHide: true,
        shell: false,
        env: this.routing?.env() ?? { ...process.env },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      h.proc = proc;
      proc.stdin.on('error', () => {});
      proc.on('error', () => done('failed', 'CLI를 시작할 수 없습니다.'));
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (part) => {
        if (h.status !== 'running') return;
        buffer += part;
        if (buffer.length > 1048576) {
          proc.kill();
          done('failed', '응답 크기 제한을 초과했습니다.');
        }
      });
      proc.on('close', (code) => {
        try {
          const result = JSON.parse(buffer);
          if (code || result.is_error || typeof result.result !== 'string') throw Error();
          done('done', result.result);
        } catch {
          done(
            'failed',
            '응답을 확인하지 못했습니다. CLI 로그인, 조직 정책, 버전, 사용 한도를 확인하세요.'
          );
        }
      });
      timer = setTimeout(() => {
        proc.kill();
        done('failed', '180초 제한에 도달했습니다.');
      }, 180000);
      proc.stdin.end(prompt);
    } catch {
      done('failed', '검토를 시작할 수 없습니다.');
    }
    return id;
  }
  dispose() {
    this.checkInboxOnClose();
    this.disposed = true;
    this.unwatchCodex?.();
    this.releaseProfile?.();
    this.director.cancel('프로젝트 닫힘');
    clearInterval(this.pace);
    this.otherMeter?.listeners.delete(this.otherChanged);
    this.experience.dispose();
    this.flight.dispose();
    this.validation.cancel();
    this.batch.dispose();
    try {
      this.kill();
    } catch {}
    for (const h of this.helpers.values()) if (h.status === 'running') h.cancel();
    this.cleanup();
  }
}
module.exports = { Workspace };
