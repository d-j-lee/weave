'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { check, uuid } = require('./policy.cjs');
const { replaceSync } = require('./replace.cjs');
const { abstain } = require('./lens.js');
const O = require('./oversight.js'),
  C = require('./criteria.js'),
  R = require('./runway.js');
const { Meter } = require('./meter.cjs');
const inbox = require('./hook-inbox.cjs');
const { mailbox, wakePrompt, skipsChecks, replyWindow, relayBudget } = require('./hook.cjs');
const { directorOptions, deadline } = require('./director-launch.cjs');
const History = require('./flight-history.cjs');
const timeline = require('./turn-window.cjs');
const { ownerFields, acceptOwner } = require('./record-scope.cjs');
const { secure } = require('./session-owner.cjs');
const hour = 3600000;
const probeTimeout = 120000;
const modeHold =
  '권한 확인을 건너뛸 수 있는 모드(bypassPermissions·plan)에서는 자동 진행을 쓸 수 없습니다. 모드를 바꾸고 짧은 요청을 한 번 보낸 뒤 다시 허용하세요.';
const accountHold = '로그인 계정과 업무 범위를 다시 확인하세요. 자동 진행을 중지했습니다.';
const directive =
  '한 번에 한 단위(검증할 수 있는 변경 하나와 그 확인)만 수행하세요. 목표를 달성하면 WEAVE_DONE, 사람의 판단이나 권한 승인이 필요하거나 더 진행할 수 없으면 WEAVE_HOLD를 응답 마지막 줄에 단독으로 쓰세요. 권한 승인을 대신하거나 임의로 범위를 넓히지 마세요. 사용자가 이 방향을 처음 정한 뒤에 대화에서 달리 말했으면 그 말을 따르세요. 방향이 다시 전달된 것은 새 지시가 아닙니다. 사용자가 하지 말라고 했거나 미뤄 둔 것은 방향이 분명히 풀지 않은 한 계속 지키세요. 그래서 진행할 수 없으면 무엇이 어긋나는지 적고 WEAVE_HOLD로 멈추세요.';
const investigate =
  '이번 요청은 확인 전용입니다. 변경이나 추가 위임 없이 가장 중요한 사실 한 가지만 확인하고 근거와 함께 사용자에게 인계하세요.';
function reply(dir, file, e, output) {
  if (!uuid(e.ticket)) return;
  const target = mailbox(dir, e.ticket).answer;
  let data = Buffer.alloc(0);
  if (output) {
    const nonce = crypto.randomBytes(12);
    const c = crypto.createCipheriv(
      'aes-256-gcm',
      crypto
        .createHash('sha256')
        .update(e.ticket + path.basename(file, '.json'))
        .digest(),
      nonce
    );
    const bytes = Buffer.concat([c.update(JSON.stringify(output), 'utf8'), c.final()]);
    data = Buffer.concat([nonce, c.getAuthTag(), bytes]);
  }
  fs.writeFileSync(target + '.tmp', data, { mode: 0o600, flag: 'wx' });
  replaceSync(target + '.tmp', target);
  setTimeout(() => {
    try {
      fs.rmSync(target, { force: true });
    } catch {}
  }, replyWindow + 700).unref();
}
class Flight {
  // One idle session may need a fresh grant after a failed parking check.
  // This notice is never saved with the checkpoint or restored on restart.
  #wakeReview = false;
  // The app closed the session to come back to it by itself, and will not.
  #missed = false;
  #timing = null;

  constructor(ws, meter, cipher, clock = () => Date.now()) {
    this.ws = ws;
    this.clock = clock;
    this.cipher = cipher;
    Object.assign(this, History.location(ws));
    this.meter = meter || new Meter();
    this.config = R.defaults();
    this.status = 'off';
    this.note = '';
    this.enabled = false;
    this.wakeAt = 0;
    this.history = [];
    this.changed = () => {
      if (!ws.disposed) {
        if (this.grant?.receipt?.reserved) this.checkReceipt();
        this.signal();
        ws.update();
      }
    };
    this.meter.listeners.add(this.changed);
    this.restoreCheckpoint();
  }
  // Codex exposes its identity only after the initial asynchronous measurement.
  // Never reload over a live session or grant.
  restoreVerified() {
    if (!this.deferred || this.armed || this.ws.disposed || this.scope !== History.scope(this.ws))
      return;
    if (!History.accountMatches(this.ws, this.scope)) return;
    this.restoreCheckpoint();
  }
  restoreCheckpoint() {
    const { ws, cipher } = this;
    this.deferred = false;
    try {
      const stat = fs.lstatSync(this.file, { throwIfNoEntry: false });
      if (
        !stat &&
        this.scope &&
        (fs.existsSync(this.legacy) || (this.previous && fs.existsSync(this.previous)))
      ) {
        this.status = 'hold';
        this.note = '이전 진행 지점은 계정 범위를 확인할 수 없어 보존만 합니다. 새 방향을 입력하세요.';
      }
      if (stat && !History.accountMatches(ws, this.scope)) {
        this.deferred = true;
        this.status = 'hold';
        this.note = '기존 진행 지점의 로그인 계정을 확인하세요.';
        return;
      }
      if (stat) {
        check(
          secure(cipher) && stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size < 32768
        );
        const bytes = fs.readFileSync(this.file);
        const raw = cipher.decryptString(bytes);
        check(!bytes.equals(Buffer.from(raw)));
        const p = JSON.parse(raw);
        check(
          (this.scope ? p.scope === this.scope : !p.scope) &&
            uuid(p.session) &&
            Number.isSafeInteger(p.time) &&
            typeof p.note === 'string' &&
            typeof p.goal === 'string'
        );
        if (!acceptOwner(ws, this.scope, p.owner)) {
          this.deferred = true;
          this.status = 'hold';
          this.note = '로그인 계정이 달라 저장된 진행 지점을 보호했습니다. 원래 계정을 확인하세요.';
          return;
        }
        const config =
          p.directed === true
            ? directorOptions({ ...p.config, direction: 'Weave' }).config
            : R.options(p.config);
        const { history, scope, owner, ...point } = p;
        check(History.accountMatches(ws, this.scope));
        this.config = config;
        this.history = History.restore(history);
        this.point = { ...point, config: this.config };
        this.note = '저장한 진행 지점 · 재시작 후 자동 실행은 해제됩니다.';
        this.status = 'saved';
      }
    } catch {
      this.blocked = true;
      this.status = 'error';
      this.note = '이어가기 기록을 해독할 수 없습니다. 자동 진행을 중지했습니다.';
    }
  }
  // Run-local flags hold no user text. Regular tool calls never wait for the UI.
  signal() {
    const dir = this.ws.inbox;
    if (!dir || !this.enabled) return;
    try {
      for (const [key, active] of [
        ['relay.active', this.armed],
        ['reserve.low', this.armed && this.view().level !== 'normal'],
      ]) {
        const file = path.join(dir, key);
        if (active) {
          if (!fs.existsSync(file)) fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
        } else if (fs.existsSync(file)) fs.unlinkSync(file);
      }
    } catch {
      this.discardReceipt();
      this.grant = null;
      this.status = 'error';
      this.note = '진행 신호 저장 실패 · 자동 진행 해제';
    }
  }
  get armed() {
    return !!this.grant;
  }
  forecast() {
    return require('./adapt.js').profile(this.ws.journal.data.learning, this.clock()).normal;
  }
  view() {
    return this.meter.view(this.config.reserve, this.clock(), this.forecast());
  }
  activity(allowed) {
    const g = this.grant;
    const w = this.ws;
    return {
      enabled: this.enabled,
      armed: this.armed,
      status: this.status,
      remaining: g?.left || 0,
      wakesLeft: g && this.config.wake ? this.config.cycles - g.wakes : 0,
      wakeAt: this.wakeAt,
      confirming: !!(g?.receipt && (allowed ?? this.canShowCheckpoint())),
      wakeMissed: this.#missed && !g,
      wakeReview: !!(
        this.#wakeReview &&
        !g &&
        this.status === 'hold' &&
        w.pty &&
        !w.closing &&
        w.phase === 'ready' &&
        this.point?.session === w.journal.data.session &&
        this.point?.goal === w.journal.data.goal &&
        (allowed ?? this.canShowCheckpoint())
      ),
      intent: g
        ? {
            failed: !!g.failed,
            handled: !!g.handled,
            progress: !g.started || !!g.progress,
            reduced: !!g.reduced,
            finish: !!g.finish,
            ...(g.owner?.handbackCue ? { returning: true } : {}),
          }
        : null,
    };
  }
  canShowCheckpoint() {
    const { routing, provider, account } = this.ws;
    if (this.scope !== History.scope(this.ws) || routing?.broken) return false;
    if (!routing) return true;
    if (provider === 'codex')
      return (
        routing.settings.scope === 'personal' &&
        account?.state === 'connected' &&
        History.accountMatches(this.ws, this.scope)
      );
    return (
      routing.privateClaude &&
      routing.settings.scope !== 'unset' &&
      History.accountMatches(this.ws, this.scope)
    );
  }
  snapshot() {
    const allowed = this.canShowCheckpoint();
    const x = allowed ? this.point : null,
      g = this.grant;
    const same =
      x && x.session === this.ws.journal.data.session && x.goal === this.ws.journal.data.goal;
    return {
      ...this.activity(allowed),
      note: allowed
        ? g?.receipt
          ? 'Claude Code 훅의 요청 출력을 확인하고 있습니다.'
          : this.note
        : this.deferred
          ? '진행 지점을 보호하고 있습니다. 원래 로그인 계정을 확인하세요.'
          : '',
      config: allowed ? this.config : R.defaults(),
      until: this.grant?.until || 0,
      view: this.view(),
      history: same ? this.history : [],
      point: x ? { ...x, same } : null,
    };
  }
  save(status, note, kind, view, reason) {
    const w = this.ws,
      g = this.grant;
    this.status = status;
    this.note = note;
    if (!g) return;
    const point = {
      config: this.config,
      ...(g.directed ? { directed: true } : {}),
      session: g.id,
      goal: g.goal,
      time: this.clock(),
      left: g.left,
      wakes: g.wakes,
      until: g.until,
      lastTool: g.lastTool || '',
      edits: g.edits,
      steps: g.steps,
      failures: g.failures,
      handled: g.handled,
      wakeAt: this.wakeAt,
      note,
      status,
      criteria: C.summary(w.journal.data).text,
      check: O.summary(w.journal.data.checks?.[0]),
    };
    let temporary;
    try {
      check(
        !this.blocked &&
          !this.deferred &&
          this.scope === History.scope(w) &&
          secure(this.cipher) &&
          History.accountMatches(w, this.scope)
      );
      // Only transitions append evidence. Frequent tool saves reuse these records.
      const history = kind
        ? History.append(kind === 'arm' ? [] : this.history, point, kind, view || this.view(), reason)
        : this.history;
      const fields = ownerFields(w, this.scope);
      const payload = JSON.stringify({
        ...point,
        history,
        ...fields,
        ...(this.scope ? { scope: this.scope } : {}),
      });
      const bytes = this.cipher.encryptString(payload);
      check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length < 32768);
      check(!bytes.equals(Buffer.from(payload)) && this.cipher.decryptString(bytes) === payload);
      const tmp = this.file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
      const fd = fs.openSync(tmp, 'wx', 0o600);
      temporary = tmp;
      try {
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      check(
        this.scope === History.scope(w) &&
          History.accountMatches(w, this.scope) &&
          acceptOwner(w, this.scope, fields.owner)
      );
      replaceSync(tmp, this.file);
      this.point = point;
      this.history = history;
    } catch {
      if (temporary) {
        try {
          fs.rmSync(temporary, { force: true });
        } catch {}
      }
      this.discardReceipt();
      this.grant = null;
      this.signal();
      this.status = 'error';
      this.wakeAt = 0;
      this.note = '암호화한 진행 지점을 저장할 수 없어 자동 진행을 취소했습니다.';
      throw Error(this.note);
    }
  }
  forget() {
    this.cancel('기록 삭제');
    History.forget(this.ws);
    this.blocked = false;
    this.deferred = false;
    this.point = null;
    this.history = [];
    this.status = 'off';
    this.note = '';
    this.config = R.defaults();
    this.enabled = false;
  }
  cancel(note, reason = 'external', view) {
    this.#wakeReview = false;
    if (reason === 'external') this.#missed = false;
    if (!this.grant) return;
    // What the person does ends it too, and needs no word.
    this.#missed =
      reason !== 'external' &&
      (this.status === 'parked' ||
        (this.status === 'waking' && ['timing', 'signal', 'eligibility'].includes(reason)));
    clearTimeout(this.grant.relay);
    this.discardReceipt();
    this.wakeAt = 0;
    try {
      if (this.scope !== History.scope(this.ws) || !History.accountMatches(this.ws, this.scope)) {
        this.status = 'hold';
        this.note = accountHold;
      } else {
        const review = reason === 'quota' && ['cooldown', 'parking'].includes(this.status);
        this.save('hold', note, 'hold', view, reason);
        this.#wakeReview = review;
      }
    } catch {}
    this.grant = null;
    this.wakeAt = 0;
    this.signal();
    this.ws.update();
  }
  // Publishing an answer commits the debit, not the delivery. A receipt
  // proves only that the local hook wrote stdout, never model execution.
  prepareReceipt(e, confirmed, reserved) {
    const w = this.ws,
      g = this.grant;
    check(g && !g.receipt && this.valid(e));
    const files = mailbox(w.inbox, e.ticket);
    const end = timeline.deadline(g, e.at + replyWindow);
    delete g.initialDeadline;
    const opened = this.clock();
    check(opened < end);
    g.receipt = {
      ...files,
      opened,
      end,
      confirmed,
      reserved,
      pty: w.pty,
      generation: w.generation,
      // Allow two mailbox polls for collection, never for emitting the reply.
      collectBy: end + 700,
    };
    fs.writeFileSync(files.permit, String(end), { flag: 'wx', mode: 0o600 });
  }
  discardReceipt(confirmed = false) {
    const r = this.grant?.receipt;
    if (!r) return;
    delete this.grant.receipt;
    if (!confirmed) {
      this.ws.experience.clear();
      if (this.ws.phase === 'busy') this.ws.phase = 'failed';
    }
    for (const file of [r.permit, r.answer, r.sent]) {
      try {
        fs.rmSync(file, { force: true });
      } catch {} // The temporary session directory is removed on exit.
    }
  }
  unconfirmed(
    note = '자동 요청의 출력을 확인하지 못했습니다. 재전송하지 않습니다. 터미널과 변경 사항을 확인하세요.'
  ) {
    const w = this.ws,
      owner = this.grant?.owner;
    w.experience.clear();
    w.phase = 'failed';
    this.cancel(note, 'signal');
    if (owner) w.director.unconfirmed(owner, note);
  }
  acceptObservation(event, queued) {
    const grant = this.grant;
    if (!grant) return true;
    const start = timeline.observation(event, queued, this.clock(), grant.since);
    if (start !== null) {
      this.checkReceipt(start);
      return grant === this.grant;
    }
    const note = '승인 이후의 작업인지 확인되지 않습니다. 터미널을 확인하세요.';
    if (grant.receipt || grant.confirmedAt || grant.initial) this.unconfirmed(note);
    else {
      this.ws.experience.clear();
      this.cancel(note, 'timing');
    }
    return false;
  }
  checkReceipt(eventAt) {
    const w = this.ws,
      g = this.grant,
      r = g?.receipt;
    // A queued event can predate the output even if the polling pass that
    // first sees it also sees the receipt. Ties have no reliable ordering.
    if (eventAt !== undefined && g?.confirmedAt && eventAt <= g.confirmedAt)
      return this.unconfirmed(
        '자동 요청과 세션 신호의 순서를 확인할 수 없습니다. 터미널을 확인하세요.'
      );
    if (!r) return;
    const now = this.clock();
    if (
      w.pty !== r.pty ||
      w.generation !== r.generation ||
      w.closing ||
      w.disposed ||
      now < g.since ||
      now >= g.until ||
      now >= r.collectBy ||
      !this.currentAccount() ||
      (g.owner && !w.director.valid(g.owner))
    )
      return this.unconfirmed();
    let completed;
    try {
      const sent = fs.lstatSync(r.sent, { throwIfNoEntry: false });
      if (!sent && eventAt === undefined) {
        if (r.reserved && !this.reserveIntact(this.view()))
          this.unconfirmed('요청을 확인하는 중 한도가 바뀌었습니다. 터미널을 확인하세요.');
        return;
      }
      if (sent?.isFile() && sent.size === 13) completed = Number(fs.readFileSync(r.sent, 'utf8'));
    } catch {
      return this.unconfirmed();
    }
    if (
      !Number.isSafeInteger(completed) ||
      completed < r.opened ||
      completed >= r.end ||
      completed > now ||
      (eventAt !== undefined && eventAt <= completed) ||
      fs.existsSync(r.permit) ||
      fs.existsSync(r.answer)
    )
      return this.unconfirmed();
    g.confirmedAt = completed;
    this.discardReceipt(true);
    r.confirmed();
  }
  dispose() {
    this.meter.listeners.delete(this.changed);
    this.cancel('프로젝트 닫힘 · 마지막 지점부터 다시 확인하세요.');
  }
  willFit(kind) {
    if (!this.enabled && !Object.keys(this.meter.windows).length && !this.meter.limited) return true;
    const view = this.view();
    return !!view.actions.find((a) => a.kind === kind)?.ok;
  }
  guard(kind) {
    if (this.enabled || Object.keys(this.meter.windows).length || this.meter.limited) {
      this.meter.take(kind, this.config.reserve, this.clock());
    }
  }
  reserveTurn(kind, onDebit) {
    const g = this.grant,
      now = this.clock(),
      reserve = this.config.reserve,
      learned = this.forecast();
    const fits = (at) =>
      this.meter.view(reserve, at, learned).actions.some((a) => a.kind === kind && a.ok);
    if (
      !g ||
      now < g.since ||
      now >= g.until ||
      !this.currentAccount() ||
      !fits(now) ||
      !this.ws.consume('turn', undefined, onDebit)
    )
      return false;
    // A local debit writes to disk, then notifies the workspace. Recheck time,
    // ownership and quota after that boundary. A cancelled debit stays counted.
    const at = this.clock();
    if (
      this.grant !== g ||
      at < now ||
      at >= g.until ||
      this.ws.disposed ||
      !this.currentAccount() ||
      !fits(at)
    )
      return false;
    this.meter.take(kind, reserve, at, learned);
    const after = this.view();
    return (
      this.grant === g &&
      this.currentAccount() &&
      !this.ws.disposed &&
      this.clock() < g.until &&
      this.reserveIntact(after)
    );
  }
  reserveIntact({ unverified, rows, reserve }) {
    return (
      !this.meter.limited &&
      !unverified &&
      rows.every(({ status, left }) => status === 'fresh' && left > reserve)
    );
  }
  currentAccount() {
    const grant = this.grant;
    try {
      if (this.ws.provider === 'codex') {
        if (this.ws.inputBlocked) return false;
        this.ws.routing?.assertDirect();
      }
      if (grant?.authority) this.ws.routing.assert(grant.authority);
      return true;
    } catch {
      return false;
    }
  }
  eligibility(paid = false) {
    const w = this.ws,
      d = w.journal.data;
    if (!this.currentAccount()) return accountHold;
    if (this.grant && this.clock() < this.grant.since)
      return '시스템 시각이 승인 이전으로 바뀌었습니다. 시간을 확인하세요.';
    if (
      this.grant &&
      (this.grant.id !== d.session || this.grant.goal !== d.goal || this.grant.until <= this.clock())
    )
      return '세션이나 목표가 바뀌었거나 예약 시간이 끝났습니다.';
    // After suspend, RPC completions can run before the first scheduler tick.
    if (this.status === 'waking' && this.clock() - this.grant?.probeAt > probeTimeout)
      return '복귀 응답 시간 초과 · 직접 확인하세요.';
    if (w.problem || w.disposed || w.phase === 'approval' || w.phase === 'failed')
      return '세션 오류 또는 권한 확인이 필요합니다.';
    if (
      w.batch.active ||
      w.validation.busy ||
      w.coach.busy ||
      [...w.helpers.values()].some((h) => h.status === 'running')
    )
      return '다른 작업이 진행 중입니다.';
    if (w.coach.current.mode === 'watch' || abstain(w.coach.current) || abstain(this.config))
      return '관찰 전용 지시를 확인하세요.';
    // The launch has already paid for the first hook, possibly the last
    // available turn. No later hook inherits this allowance.
    if (!paid && !this.grant?.initial && !O.budget(d, this.clock()).left)
      return '프로젝트 자동 호출 한도를 소진했습니다.';
    return O.hold(d) || C.summary(d).hold;
  }
  // An initial prompt uses the first approved turn. Attaching to an existing
  // operator turn starts with the full allowance for later Stop responses.
  prepareGrant({ authority, id, goal, until, guide, initial, attached = false }) {
    if (!this.scope && this.ws.routing && !this.point) {
      // A session may acquire a profile after its workspace was first opened.
      // An existing bound file must be loaded and validated before any write.
      const next = History.location(this.ws);
      check(!fs.existsSync(next.file), '계정 설정을 다시 열어 진행 지점을 확인하세요.');
      Object.assign(this, next);
    }
    check(
      !this.blocked && this.scope === History.scope(this.ws),
      '진행 지점의 계정 범위와 기록을 확인하세요.'
    );
    check(
      !this.deferred && History.accountMatches(this.ws, this.scope),
      '기존 진행 지점의 로그인 계정이나 설정 폴더를 확인하세요.'
    );
    this.wakeAt = 0;
    this.#wakeReview = false;
    this.#missed = false;
    this.grant = {
      authority,
      id,
      goal,
      since: this.clock(),
      until,
      ...(guide ? { directed: true, guide, owner: this.ws.director?.grant } : {}),
      ...(initial ? { initial, finish: this.config.max === 1 } : {}),
      left: this.config.max - (initial ? 1 : 0),
      edits: 0,
      steps: 0,
      failures: 0,
      handled: false,
      started: attached,
      chain: false,
      wakes: 0,
      progress: false,
    };
  }
  arm(input, confirm, directed = false) {
    const request = this.prepareArm(input, directed);
    if (confirm(request.plan, request.view, request.goal) !== true) return false;
    return this.commitArm(request);
  }
  // Measure a plan without leaving it active. A caller with an asynchronous
  // question shows request.plan between prepareArm and commitArm.
  prepareArm(input, directed = false) {
    const w = this.ws,
      d = w.journal.data,
      { config, guide } = directed ? directorOptions(input) : { config: R.options(input) };
    if (directed) {
      check(w.provider === 'claude' && w.routing && w.coreAuthority?.pin, accountHold);
      check(['busy', 'ready'].includes(w.phase), '핵심 세션 상태를 확인하세요.');
      deadline(input.until, this.clock());
    }
    check(
      !w.coach.arm && !w.auto.armed,
      '자동 진행을 시작하려면 기존 브리핑과 편집 검토 예약을 해제하세요.'
    );
    check(
      !this.armed && this.enabled && w.pty && w.seen && !w.closing && uuid(d.session),
      '한도 보호와 이벤트가 연결된 핵심 세션이 필요합니다.'
    );
    check(w.provider !== 'claude' || !skipsChecks(w.mode), modeHold);
    if (w.provider === 'codex')
      check(w.phase === 'ready' && !w.pty.busy, 'Codex가 입력 대기 상태일 때 설정하세요.');
    check(d.goal, '작업 목표를 먼저 설정하세요.');
    check(!abstain(config), '개입 금지 지시를 확인하세요.');
    check(this.cipher?.isEncryptionAvailable(), 'Windows의 로컬 암호화를 사용할 수 없습니다.');
    const requiresPin = w.provider !== 'codex' && !!w.routing;
    const authority = requiresPin ? w.coreAuthority : null;
    if (requiresPin) {
      check(authority?.pin, '자동 진행 전에 업무 범위와 Claude 로그인 계정을 확인하세요.');
      w.routing.assert(authority);
      check(authority.unit === 'private', accountHold);
      require('./claude-owner.cjs').checkResume(w, d.session);
    }
    // Other work keeps running while the question is open. Restore the active
    // configuration before returning so nothing observes an unapproved plan.
    const saved = this.config;
    this.config = config;
    try {
      const reason = this.eligibility();
      check(!reason, reason);
      const view = this.view();
      check(['short', 'normal'].includes(view.level), view.why);
      const { pty, generation, phase, provider } = w;
      return {
        input,
        directed,
        config,
        guide,
        plan: guide || config,
        view,
        goal: d.goal,
        session: d.session,
        data: d,
        pty,
        generation,
        phase,
        provider,
        authority,
        requiresPin,
        opened: this.clock(),
      };
    } finally {
      this.config = saved;
    }
  }
  commitArm(request) {
    const w = this.ws,
      { input, directed, config, guide, data: d, goal, session } = request,
      { pty, generation, phase, provider, authority, requiresPin, opened } = request;
    check(
      w.journal.data === d &&
        d.goal === goal &&
        d.session === session &&
        w.pty === pty &&
        w.provider === provider &&
        w.generation === generation &&
        w.phase === phase &&
        w.seen &&
        this.enabled &&
        !this.armed &&
        !w.disposed &&
        !w.closing &&
        !w.coach.arm &&
        !w.auto.armed &&
        this.clock() >= opened &&
        (provider !== 'codex' || !pty.busy) &&
        (!requiresPin || w.coreAuthority === authority),
      '세션이 바뀌었습니다.'
    );
    const saved = this.config;
    this.config = config;
    try {
      // A question may remain open through sleep or a window reset. Never activate
      // a plan on the strength of the pre-dialog measurement alone.
      const current = this.view();
      check(['short', 'normal'].includes(current.level), current.why);
      const changed = this.eligibility();
      check(!changed, changed);
      if (authority) {
        w.routing.assert(authority);
        require('./claude-owner.cjs').checkResume(w, session);
      }
      // A session can already be working when the user enables the Director.
      // Wait for fresh tool evidence, never submit text to an existing prompt.
      const attached = directed && w.phase === 'busy';
      this.prepareGrant({
        authority,
        id: d.session,
        goal: d.goal,
        guide,
        attached,
        until: directed ? deadline(input.until, this.clock()) : this.clock() + config.days * 24 * hour,
      });
      this.save(
        attached ? 'active' : 'armed',
        attached ? '현재 턴의 작업 근거와 종료 신호를 기다립니다.' : '다음 직접 요청부터 진행합니다.',
        'arm',
        current
      );
      this.signal();
      check(this.armed, this.note);
      w.update();
      return true;
    } catch (err) {
      this.config = saved;
      throw err;
    }
  }
  // Name where the time went when a request misses its reply budget.
  late(note, e) {
    const t = this.#timing;
    if (!Number.isSafeInteger(e?.at)) return note;
    const s = (ms) => (Math.max(0, ms) / 1000).toFixed(1) + '초';
    const parts = ['이벤트 후 ' + s(this.clock() - e.at)];
    if (t?.at === e.at) {
      parts.push('수거·기록 ' + s(t.claimed - e.at));
      if (t.result === 'timeout') parts.push('계정 확인 미완료');
      else if (t.verified) parts.push('계정 확인·대기 ' + s(t.verified - t.claimed));
    }
    return note + ' (' + parts.join(' · ') + ')';
  }
  // Keep the mailbox synchronous for ordinary tool events. Only the two
  // hooks that can send the goal or authorize another turn wait for auth.
  deferRelay(e, send) {
    const g = this.grant,
      w = this.ws;
    if (!g?.authority?.pin || e.nested) return false;
    if (g.relay) {
      this.cancel('계정 확인 중 새 이벤트가 도착했습니다. 직접 확인하세요.', 'activity');
      return false;
    }
    if (!['UserPromptSubmit', 'Stop'].includes(e.kind) || !this.valid(e)) return false;
    const { inbox, pty, generation } = w;
    const timing = { at: e.at, claimed: this.clock(), verified: 0, result: '' };
    const finish = (result) => {
      if (this.grant !== g || !g.relay) return;
      clearTimeout(g.relay);
      timing.verified = this.clock();
      timing.result = result;
      if (w.disposed || w.inbox !== inbox || w.pty !== pty || w.generation !== generation || w.closing)
        return this.cancel('세션 상태가 달라졌습니다.', 'session');
      this.#timing = timing;
      try {
        // The next mailbox poll may still be up to 350 ms away. Honor a queued
        // permission request, user turn, or meter update before replying.
        if (result === 'verified') w.drain();
        if (this.grant !== g) return;
        g.relay = null;
        if (result === 'failed') this.cancel(accountHold, 'session');
        else if (result === 'timeout' || !this.valid(e))
          this.cancel(this.late('계정 확인 시간 초과 · 직접 확인하세요.', e), 'timing');
        send(this.grant === g ? this.observe(e) : undefined);
      } catch {
        const reason = '자동 진행 신호 처리 실패 · 직접 확인하세요.';
        try {
          this.cancel(reason, 'signal');
        } finally {
          if (g.owner?.pendingTurnDebit && g.owner === w.director?.grant)
            w.director.cancel(reason, 'pilot');
        }
      } finally {
        this.#timing = null;
      }
    };
    // Expire before the hook stops waiting. A delayed check cannot spend a
    // turn, reactivate a cancelled grant or reply into a different inbox.
    g.relay = setTimeout(
      () => finish('timeout'),
      Math.max(1, e.at + relayBudget - this.clock())
    ).unref();
    w.routing.verify(g.authority).then(
      () => finish('verified'),
      () => finish('failed')
    );
    return true;
  }
  observe(e) {
    const w = this.ws,
      g = this.grant;
    if (e.nested) return;
    this.#wakeReview = false;
    this.#missed = false;
    if (g && e.kind === 'SessionStart' && g.started && this.status !== 'waking')
      return this.cancel('세션 재연결 · 자동 진행을 해제했습니다.', 'session');
    if (e.kind === 'StopFailure' && e.limited) this.meter.rateLimit(this.clock());
    if (!g) return;
    if (!this.currentAccount()) return this.cancel(accountHold, 'session');
    if (g.owner && !w.director?.valid?.(g.owner))
      return this.cancel('프로젝트 위임이 해제되었거나 달라졌습니다.', 'session');
    if (g.owner && !e.session && ['PostToolUse', 'PostToolUseFailure'].includes(e.kind))
      return this.cancel('도구 결과의 세션을 확인하지 못했습니다.', 'session');
    if (e.session && e.session !== g.id)
      return this.cancel('다른 작업 세션이 감지됐습니다.', 'session');
    if (e.kind === 'SessionEnd' && this.status === 'parking') return;
    if (skipsChecks(e.mode)) return this.cancel(modeHold, 'permission');
    if (e.kind === 'PermissionDenied')
      return this.cancel('자동 모드가 거부한 동작이 있습니다 · 직접 확인하세요.', 'permission');
    if (['PermissionRequest', 'SessionEnd', 'StopFailure', 'Interrupt'].includes(e.kind)) {
      return this.cancel(
        e.limited
          ? '한도 초과로 중단 · 초기화 후 미완료 항목을 다시 확인하세요.'
          : '권한, 중단 또는 세션 종료 · 직접 확인하세요.',
        e.limited ? 'limit' : e.kind === 'PermissionRequest' ? 'permission' : 'session'
      );
    }
    if (['parking', 'cooldown'].includes(this.status))
      return this.cancel('대기 중 새 이벤트가 도착했습니다.', 'activity');
    if (g.initial && !['SessionStart', 'UserPromptSubmit'].includes(e.kind))
      return this.cancel('시작 확인 전에 다른 작업이 감지됐습니다.', 'activity');
    if (e.kind === 'UserPromptSubmit') {
      if (e.directorNonce && !g.initial)
        return this.cancel('이전 위임의 시작 요청입니다. 새 요청을 직접 확인하세요.', 'signal');
      if (this.status === 'waking') {
        if (!this.valid(e) || g.probe) return this.cancel('자동 복귀 대상이 달라졌습니다.', 'session');
        g.probe = true;
        g.started = true;
        g.progress = true;
        g.chain = false;
        return;
      }
      if (g.started)
        return this.cancel('새 요청을 감지하여 이전 자동 진행을 취소했습니다.', 'activity');
      if (!this.valid(e)) return this.cancel('요청을 현재 세션과 연결할 수 없습니다.', 'session');
      const initial = g.initial;
      if (
        initial &&
        (e.directorNonce !== initial.nonce ||
          this.clock() >= initial.expires ||
          (initial.valid && initial.valid() !== true))
      )
        return this.cancel('시작 요청이 일치하지 않거나 확인 시간이 지났습니다.', 'signal');
      const reason = this.eligibility();
      if (reason) return this.cancel(reason, 'eligibility');
      const v = this.view();
      if (initial && !this.reserveIntact(v))
        return this.cancel('시작 한도 조건이 달라졌습니다. 직접 확인하세요.', 'quota', v);
      if (initial) {
        g.initialDeadline = initial.expires;
        delete g.initial;
      }
      g.started = true;
      g.turnAt = this.clock();
      // The director supplied this prompt. Wait for a tool event before
      // spending another call. Manual session prompts retain their semantics.
      g.progress = !g.directed;
      const guide = g.guide || this.config;
      if (guide.investigate || (initial && guide.single)) g.finish = true;
      const short = !initial && v.level !== 'normal';
      this.save(
        'active',
        short ? '작업 확대 보류 · 인계 우선' : '방향과 중단 조건을 요청에 연결했습니다.',
        'start',
        v
      );
      if (this.grant !== g) return;
      if (
        !this.valid(e) ||
        this.eligibility(!!initial) ||
        (initial && this.clock() >= initial.expires) ||
        (g.owner && !w.director?.valid?.(g.owner)) ||
        w.closing ||
        !w.pty
      )
        return this.cancel(this.late('첫 요청 확인 기한이나 세션 상태가 달라졌습니다.', e), 'timing');
      // Attaching to a user's prompt also returns context, but the Director
      // did not send that request and must not learn from it as its own.
      if (initial && g.owner)
        g.delivery = guide.investigate ? 'inspect' : guide.single ? 'single' : 'advance';
      return {
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: [
            directive,
            '목표 · ' + g.goal,
            '작업 방향 · ' + guide.direction,
            guide.fallback ? '문제 발생 시 · ' + guide.fallback : '',
            guide.investigate ? investigate : '',
            short
              ? '한도 여유가 작거나 미확인입니다. 범위를 넓히지 말고 현재 근거와 남은 일만 정리하세요.'
              : '',
          ]
            .filter(Boolean)
            .join('\n'),
        },
      };
    }
    if (!g.started) return;
    if (
      this.status === 'waking' &&
      ((!g.probe && e.kind === 'Stop') ||
        ['PostToolUse', 'PostToolUseFailure', 'SubagentStart'].includes(e.kind))
    )
      return this.cancel('복귀 확인 범위가 달라졌습니다. 직접 확인하세요.', 'signal');
    if (['PostToolUse', 'PostToolUseFailure'].includes(e.kind)) {
      g.steps++;
      const known = require('./hook.cjs').TOOLS.includes(e.tool);
      g.lastTool = known ? e.tool : '기타';
      if (g.owner) g.unidentifiedTool = !known;
      g.progress = true;
      if (e.kind === 'PostToolUseFailure') {
        g.failures++;
        g.failed = true;
      }
      if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(e.tool)) g.edits++;
      const view = this.view(),
        level = view.level;
      if (e.kind === 'PostToolUse' && this.valid(e) && level !== 'normal' && g.warned !== level) {
        g.warned = level;
        this.save('active', '여유 감소 · 현재 근거와 다음 단계 정리 요청', 'warning', view);
        return {
          hookSpecificOutput: {
            hookEventName: 'PostToolUse',
            additionalContext:
              '구독 잔여량이 작거나 불확실합니다. 새 도구 호출과 변경을 멈추고, 지금까지의 결과·검증 근거·미완료 항목만 짧게 정리한 뒤 이번 응답을 마치세요.',
          },
        };
      }
      if (g.failed || g.edits || level !== 'normal') this.save('active', '작업 중 · 진행 근거 저장');
    }
    if (e.kind !== 'Stop') return;
    const matching =
      this.valid(e) &&
      e.chain === g.chain &&
      !w.closing &&
      w.pty &&
      !e.background &&
      (!g.delivery || (e.at >= g.turnAt && e.at < g.until && this.clock() >= g.turnAt));
    // The last authorized turn has evidence too. A halt ends continuation,
    // but its marker alone says nothing about success or failure.
    if (
      matching &&
      g.delivery &&
      g.owner?.attached &&
      g.owner.session === g.id &&
      w.provider === 'claude' &&
      !w.problem &&
      ['ready', 'busy'].includes(w.phase) &&
      w.journal.data.session === g.id &&
      w.journal.data.goal === g.goal &&
      this.clock() < g.until
    ) {
      w.director.finishTurn(e);
      if (this.grant !== g) return;
    }
    // A project may reclaim control at this boundary, including after an
    // attached operator turn. Do not park, reserve a fallback or spend a call.
    if (matching && g.owner?.handbackCue)
      return this.cancel('지정한 조건으로 인계 · ' + g.owner.handbackCue, 'eligibility');
    if (g.finish)
      return this.cancel('마지막 승인 단계를 마쳤습니다. 결과를 확인하세요.', 'exhausted');
    if (!matching || e.halt)
      return this.cancel(
        e.halt
          ? '완료 또는 판단 요청 신호 · 근거를 확인하세요.'
          : '중복 또는 예상과 다른 종료 신호입니다.',
        'signal'
      );
    const reason = this.eligibility();
    if (reason) return this.cancel(reason, 'eligibility');
    const v = this.view();
    const decision = R.decision(v, g.guide || this.config, {
      failed: g.failed,
      handled: g.handled,
      remaining: g.left,
      progress: g.progress,
    });
    if (decision.kind === 'hold')
      return this.cancel(
        decision.text,
        !g.left ? 'exhausted' : !g.progress ? 'noProgress' : 'failure',
        v
      );
    if (g.reduced && (!['short', 'wait'].includes(v.level) || g.failed))
      return this.cancel('짧은 검증 완료 · 직접 확인하세요.', 'exhausted');
    if (
      decision.kind === 'wait' ||
      g.reduced ||
      (g.probe &&
        (!g.refreshed ||
          !(this.meter.keys || R.keys).every((k) => this.meter.windows[k]?.at >= g.probeAt)))
    ) {
      const wake = g.reduced ? v.normalAt : v.wake;
      if (
        !g.probe &&
        g.wakes < this.config.cycles &&
        this.config.wake &&
        e.idle &&
        wake > this.clock() &&
        wake < g.until &&
        (v.level === 'wait' || (g.reduced && v.level === 'short')) &&
        !v.unverified &&
        // A peer's temporary review hold can clear before the provider resets.
        // Keep this terminal open instead of parking it for the whole window.
        v.rows.every((r) => r.status === 'fresh' && !r.held) &&
        !w.auto.armed &&
        !w.coach.arm
      ) {
        this.wakeAt = wake;
        g.parkAt = this.clock() + 8000;
        this.save(
          'cooldown',
          '8초 뒤 대기 조건을 다시 확인합니다. 입력하면 취소됩니다.',
          'cooldown',
          v
        );
      } else {
        this.cancel(
          '진행 지점 저장 · ' + (g.probe ? '새 사용률 확인이 필요합니다.' : v.why),
          g.probe || v.level === 'unknown' ? 'freshness' : 'quota',
          v
        );
      }
      return;
    }
    // All gates run synchronously in the host immediately before emitting the Stop response.
    let single = false;
    if (g.directed) {
      const hold = w.director?.beforeTurn?.(e);
      if (this.grant !== g) return;
      if (hold !== '' || !this.valid(e) || this.clock() >= g.until)
        return this.cancel(
          (typeof hold === 'string' && hold) || '오토파일럿 승인 상태가 바뀌었습니다.',
          'eligibility',
          v
        );
      single = !!g.owner && w.director.turn?.single === true;
      // The model may narrow scope, never supply the command. Only the
      // user's own direction and this fixed verification request are sent.
      if (
        decision.kind === 'normal' &&
        (g.guide.investigate || w.director?.turn?.action === 'investigate')
      ) {
        decision.kind = 'short';
        decision.text = g.guide.direction + '\n' + investigate;
      }
    }
    const reserved = this.reserveTurn(decision.kind, () => {
      // The project charge survives a missed response deadline. Account for
      // it on the session and the owner's receipt even if no request follows.
      g.left--;
      if (g.owner) g.owner.pendingTurnDebit = true;
    });
    // Charging notifies every meter listener synchronously. Losing the
    // relay or the operator's grant during notification must win over Stop.
    if (this.grant !== g) return;
    if (!reserved) return this.cancel('한도 소진 또는 저장 실패', 'eligibility');
    if (!this.valid(e))
      return this.cancel(this.late('후속 응답 기한이나 세션 상태가 달라졌습니다.', e), 'timing');
    if (this.eligibility(true) || (g.owner && !w.director?.valid?.(g.owner)))
      return this.cancel('한도 예약 중 오토파일럿 승인이 달라졌습니다.', 'eligibility');
    // Distinguish initiating the wake check from choosing a real follow-up.
    const kind = g.probe
      ? g.failed
        ? 'resumeFallback'
        : decision.kind === 'short'
          ? 'resumeShort'
          : 'resume'
      : g.failed
        ? 'fallback'
        : decision.kind;
    g.handled ||= !!g.failed;
    g.failed = false;
    g.chain = true;
    g.progress = false;
    g.probe = false;
    this.save(
      'active',
      decision.kind === 'short'
        ? '한 가지 검증과 인계로 범위를 줄였습니다.'
        : '다음 한 단위를 예약했습니다.',
      kind,
      v
    );
    if (this.grant !== g) return;
    if (g.owner) {
      // A host receipt must be durable before an automatic Stop reply. A
      // failed save can itself revoke this grant. Never release the debit.
      const committed = w.director?.commitTurn?.(e, g.owner);
      if (this.grant !== g) return;
      if (committed !== true || !w.director?.valid?.(g.owner))
        return this.cancel('후속 요청 기록이나 위임 상태를 확인하세요.', 'eligibility');
    }
    if (!this.valid(e) || this.eligibility(true) || !w.pty || w.closing)
      return this.cancel(this.late('응답 기한이나 세션 상태가 달라졌습니다.', e), 'timing');
    if (g.owner) {
      g.turnAt = this.clock();
      g.delivery = decision.kind === 'short' ? 'inspect' : single ? 'single' : 'advance';
    }
    g.reduced = decision.kind === 'short' && !g.handled;
    if (decision.kind === 'short' && (!this.config.wake || g.wakes >= this.config.cycles || g.handled))
      g.finish = true;
    if (single || g.finish || !g.left) {
      g.finish = true;
      this.note = '마지막 승인 단계 · 종료 후 직접 확인하세요.';
    }
    return {
      decision: 'block',
      reason: (g.directed ? '목표 · ' + g.goal + '\n' : '') + decision.text + ' ' + directive,
    };
  }
  valid(e) {
    return (
      uuid(e.ticket) &&
      e.session === this.grant?.id &&
      Number.isSafeInteger(e.at) &&
      e.at <= this.clock() + 500 &&
      this.clock() - e.at < relayBudget
    );
  }
  tick() {
    this.checkReceipt();
    const w = this.ws,
      g = this.grant,
      now = this.clock();
    if (!g) return;
    this.signal();
    if (!this.armed) return;
    if (!this.currentAccount()) return this.cancel(accountHold, 'session');
    if (now < g.since) return this.cancel('승인 이후 시스템 시각이 바뀌었습니다.', 'timing');
    if (now >= g.until || w.disposed) return this.cancel('승인 기간이 끝났습니다.', 'timing');
    if (g.initial && now >= g.initial.expires)
      return this.cancel('첫 요청 확인 시간 초과 · 직접 확인하세요.', 'timing');
    if (this.meter.limited) return this.cancel('한도 초과 신호 · 자동 진행 해제', 'limit');
    if (this.status === 'cooldown' && now >= g.parkAt) {
      if (
        now - g.parkAt > 15000 ||
        (w.provider !== 'codex' && !inbox.quiet(w.inbox))
      )
        return this.cancel('입력 또는 대기 상태가 바뀌었습니다.', 'activity');
      const reason = this.eligibility();
      const view = this.view();
      const cooldown = this.activity();
      if (
        reason ||
        w.phase !== 'ready' ||
        !w.pty ||
        w.closing ||
        w.coach.arm ||
        w.auto.armed
      )
        return this.cancel(reason || '대기 조건이 달라졌습니다.', 'eligibility');
      if (R.cooldownHold(cooldown, view))
        return this.cancel('복귀 한도 조건이 달라져 자동 진행을 해제했습니다.', 'quota', view);
      const target = w.pty;
      this.save('parking', '세션 연결 정리 중', 'parking');
      const at = this.clock();
      if (this.grant !== g) return;
      // The checkpoint write can outlast a reading. Recheck the original
      // candidate just before closing, even though save advanced the status.
      if (
        w.pty !== target ||
        w.closing ||
        w.phase !== 'ready' ||
        at < now ||
        at - g.parkAt > 15000 ||
        at >= this.wakeAt ||
        this.eligibility() ||
        (w.provider !== 'codex' && !inbox.quiet(w.inbox))
      )
        return this.cancel('세션을 닫기 전 대기 조건이 바뀌었습니다.', 'activity');
      const latest = this.view();
      if (R.cooldownHold(cooldown, latest))
        return this.cancel('복귀 한도 조건이 달라져 자동 진행을 해제했습니다.', 'quota', latest);
      target.kill();
    } else if (this.status === 'parked' && now >= this.wakeAt) {
      if (now - this.wakeAt > 5 * 60000)
        return this.cancel('예약 시각 경과 · 직접 복귀하세요.', 'timing');
      if (this.meter.waking > now) return;
      if (g.authority) return (g.rechecking ??= this.#verifyWake(g));
      this.#wake(g);
    } else if (this.status === 'waking' && now - g.probeAt > probeTimeout)
      this.cancel('복귀 응답 시간 초과 · 직접 확인하세요.', 'timing');
  }
  async #verifyWake(g) {
    let checked = false;
    try {
      await this.ws.routing.verify(g.authority);
      checked = true;
      if (this.grant === g) this.#wake(g);
    } catch {
      if (this.grant === g) {
        if (checked) this.cancel('자동 복귀 처리 실패 · 직접 확인하세요.', 'signal');
        else this.cancel(accountHold, 'session');
      }
    } finally {
      g.rechecking = null;
    }
  }
  #wake(g) {
    const w = this.ws,
      now = this.clock();
    if (this.status !== 'parked' || now < this.wakeAt)
      return this.cancel('예약 상태가 바뀌었습니다.', 'timing');
    const reason = this.eligibility();
    if (reason || w.pty || g.wakes >= this.config.cycles || this.meter.limited)
      return this.cancel(reason || '자동 복귀 조건이 바뀌었습니다.', 'eligibility');
    if (this.meter.waking > now) return;
    if (now - this.wakeAt > 5 * 60000)
      return this.cancel('예약 시각 경과 · 직접 복귀하세요.', 'timing');
    const v = this.view();
    // wake already applies the short estimate and peak to every non-expired window.
    if (v.wake > now) return this.cancel('다른 한도의 안전 여유가 부족합니다.', 'quota');
    if (
      now < this.meter.lastDebitAt ||
      v.unverified ||
      v.rows.some((x) => x.status === 'unknown' || x.at > now)
    )
      return this.cancel('다른 한도 확인이 필요합니다.', 'freshness');
    // Claude starts with the prompt. Codex validates the resumed thread and
    // account asynchronously and charges only when ready to send the probe.
    if (w.provider !== 'codex') {
      const blocked = require('./claude-owner.cjs').issue(w, true);
      if (blocked) return this.cancel(blocked, 'session');
      if (!w.consume('turn')) return this.cancel('프로젝트 한도 소진', 'exhausted');
      // A delayed journal write or another workspace changing the shared meter
      // must not authorize an old wake. Do not bill the last project call twice.
      if (this.grant !== g) return;
      const at = this.clock();
      const current = this.view();
      if (
        at < now ||
        at - this.wakeAt > 5 * 60000 ||
        this.eligibility(true) ||
        w.pty ||
        this.meter.limited ||
        this.meter.waking > at ||
        current.wake > at ||
        current.unverified ||
        current.rows.some((x) => x.status === 'unknown' || x.at > at)
      )
        return this.cancel('복귀 준비 중 시각이나 구독 상태가 달라졌습니다.', 'eligibility');
      // Publish the cooldown before notifying other projects of the charge.
      this.meter.waking = at + 60000;
      this.meter.reserveProbe(at);
      if (this.grant !== g) return;
      if (this.meter.limited || this.eligibility(true) || w.pty)
        return this.cancel('복귀 요청 전 승인 또는 한도 조건이 바뀌었습니다.', 'eligibility');
    }
    // One explicitly approved reconciliation prompt, never an assumed full allowance.
    g.wakes++;
    g.reduced = false;
    g.refreshed = false;
    g.warned = null;
    g.probe = false;
    g.probeAt = this.clock();
    const scheduled = this.wakeAt;
    this.wakeAt = 0;
    this.meter.waking = g.probeAt + 60000;
    this.save('waking', '기존 세션에서 재개 확인 · 새 사용률 대기', 'probe', v);
    const launchTime = this.clock();
    if (
      this.grant !== g ||
      launchTime < now ||
      launchTime - scheduled > 5 * 60000 ||
      this.meter.limited ||
      this.eligibility(w.provider !== 'codex') ||
      w.pty
    )
      return this.cancel('예약 시각 또는 복귀 조건이 달라졌습니다.', 'timing');
    // Come back in the mode the user approved, not in a default set meanwhile.
    const mode = w.mode || 'default';
    w.start({ ...this.startOptions, resume: true, mode }, wakePrompt, g.authority);
    this.signal();
  }
  exited() {
    if (this.status === 'parking' && this.grant) {
      this.save('parked', '진행 지점 저장 · 초기화 시 기존 세션으로 복귀 예정', 'parked');
      return true;
    }
    this.cancel('세션 종료 · 자동 진행 해제', 'session');
    return false;
  }
}
module.exports = { Flight, reply, wakePrompt };
