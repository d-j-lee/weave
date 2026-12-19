'use strict';
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { stripVTControlCharacters } = require('node:util');
const { check, uuid, text } = require('./policy.cjs');
const { CodexRPC } = require('./codex-rpc.cjs');
const usage = require('./codex-usage.cjs');
const clean = (s) =>
  stripVTControlCharacters(String(s ?? ''))
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\n/g, '\r\n');
const same = (a, b) => typeof a === 'string' && path.isAbsolute(a) && path.relative(a, b) === '';
function verifyThread(r, cwd, id) {
  const s = r?.sandbox,
    t = r?.thread;
  check(
    uuid(t?.id) &&
      (!id || id === t.id) &&
      same(r.cwd, cwd) &&
      same(t.cwd, cwd) &&
      r.modelProvider === 'openai' &&
      t.modelProvider === 'openai' &&
      r.approvalPolicy === 'on-request' &&
      r.approvalsReviewer === 'user' &&
      s?.type === 'workspaceWrite' &&
      s.networkAccess === false &&
      Array.isArray(s.writableRoots) &&
      s.writableRoots.every((p) => same(p, cwd)) &&
      ['notLoaded', 'idle'].includes(t.status?.type),
    'Codex 세션의 폴더, 실행 상태 또는 권한 설정을 확인하지 못해 연결을 중단했습니다.'
  );
  return t.id;
}
const authFailure = 'ChatGPT 계정이 변경되었습니다. 세션을 다시 연결하세요.';
const permissionTimeout = 120000;
const supported = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'];
function decision(method, p, item) {
  if (!supported.includes(method) || !p.itemId || !item || item.id !== p.itemId) return;
  let body;
  if (
    item.type === 'commandExecution' &&
    method === supported[0] &&
    p.command &&
    p.command === item.command &&
    p.cwd === item.cwd &&
    !p.networkApprovalContext &&
    !p.environmentId
  )
    body = ['명령 실행', p.cwd, p.command];
  if (
    item.type === 'fileChange' &&
    method === supported[1] &&
    !p.grantRoot &&
    item.changes?.length &&
    item.changes.every((x) => x.path && x.diff)
  )
    body = ['파일 변경', ...item.changes.flatMap((x) => [JSON.stringify([x.path, x.kind]), x.diff])];
  if (!body || body.some((x) => typeof x !== 'string' || clean(x).replace(/\r\n/g, '\n') !== x)) return;
  const detail = body.join('\n\n');
  if (detail.length <= 2400) return detail;
}

class CodexSession {
  constructor(w, probe = false) {
    this.w = w;
    this.probe = probe;
    this.rpc = new CodexRPC(
      w.bin.codex,
      (m) => this.notify(m),
      (reason) => this.exit(reason),
      w.childFactory
    );
  }
  get live() {
    return (
      !this.rpc.closed && !this.w.disposed && (this.probe ? this.w.probe === this : this.w.pty === this)
    );
  }
  get busy() {
    return !!this.turn || this.sending;
  }
  out(s) {
    if (this.live && !this.probe) this.w.send('data', clean(s));
  }
  event(kind, fields = {}) {
    const w = this.w;
    const e = { kind, session: this.id, ticket: randomUUID(), at: w.flight.clock(), ...fields };
    w.record(kind, e);
    const result = w.flight.observe(e);
    w.update();
    return result;
  }
  assertDirect() {
    const w = this.w;
    w.routing?.assertDirect();
    check(
      this.live &&
        this.owner &&
        this.owner === w.flight.meter.owner &&
        w.account?.state === 'connected',
      authFailure
    );
  }
  canReview() {
    try {
      this.assertDirect();
      return true;
    } catch {
      return false;
    }
  }
  async measure(record = true, current = () => true) {
    this.readStarted = true;
    const raw = await this.rpc.request('account/read', { refreshToken: false });
    check(this.live && current());
    let data = null;
    if (usage.accountInfo(raw).state === 'connected') {
      try {
        data = await this.rpc.request('account/rateLimits/read', {}, 10000);
      } catch {}
    }
    check(this.live && current());
    if (!this.owner && this.routingPlan != null && this.routingPlan !== usage.accountInfo(raw).plan) {
      this.w.account = { state: 'changed' };
      this.w.flight.meter.unverified = true;
      this.w.flight.meter.notify();
      throw Error(authFailure);
    }
    if (!data && usage.accountInfo(raw).state === 'connected') {
      const m = this.w.flight.meter;
      m.unverified = true;
      this.w.account = { ...usage.accountInfo(raw), at: this.w.flight.clock(), allowed: false };
      m.notify();
      throw Error('Codex 구독 한도를 읽지 못했습니다. 연결과 CLI 버전을 확인한 후 다시 시도하세요.');
    }
    const result = usage.update(this.w, raw, data, record ? this.id : null);
    this.owner ??= this.w.flight.meter.owner;
    return result;
  }
  async open(resume, wakePrompt) {
    const w = this.w,
      f = w.flight;
    try {
      await this.rpc.init();
      await this.measure();
      if (this.probe) {
        this.kill();
        return;
      }
      const id = resume ? w.journal.data.session : null;
      const opts = {
        cwd: w.cwd,
        modelProvider: 'openai',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandbox: 'workspace-write',
      };
      this.assertDirect();
      const r = await this.rpc.request(
        resume ? 'thread/resume' : 'thread/start',
        resume ? { ...opts, threadId: id, excludeTurns: true } : opts,
        45000
      );
      this.assertDirect();
      this.id = verifyThread(r, w.cwd, id);
      w.journal.set({ session: this.id });
      w.seen = true;
      w.phase = 'ready';
      w.coach.started();
      this.event('SessionStart');
      this.out(
        'Codex · ChatGPT ' +
          w.account.plan +
          '  /  ' +
          r.model +
          '  /  ' +
          (resume ? '최근 대화 연결' : '새 대화') +
          '\n' +
          '프로젝트 안에서 작업합니다. 추가 권한은 한 번씩 직접 확인합니다.\n'
      );
      if (wakePrompt) await this.submit(wakePrompt, true);
    } catch (err) {
      if (this.live) this.rpc.close(err.message);
      throw err;
    }
  }
  async submit(message, waking = false) {
    const w = this.w,
      f = w.flight;
    w.routing?.assertDirect();
    const prompt = text(message, 32000);
    const current = () =>
      this.live && !w.closing && this.id === w.journal.data.session && (waking || w.isCurrent());
    check(
      this.id && current() && prompt && !this.busy && w.phase === 'ready',
      '연결 상태와 입력 내용을 확인하세요.'
    );
    if (!waking && f.armed && f.status !== 'armed') f.cancel('직접 요청 · 기존 자동 진행 해제');
    this.sending = true;
    w.phase = 'checking';
    w.update();
    try {
      const u = await this.measure();
      check(current() && !this.interrupted, '세션 전환 또는 중단으로 요청을 보내지 않았습니다.');
      this.assertDirect();
      check(
        !f.meter.limited && !u.limited,
        'Codex 사용 한도에 도달했습니다. 초기화 후 다시 확인하세요.'
      );
      if (!u.allowed || (!waking && !f.armed && f.view().level !== 'normal')) {
        const warning = u.allowed ? f.view().why : '구독 사용 가능 여부를 확인하지 못했습니다.';
        check(
          !waking &&
            !f.armed &&
            w.codexConfirm?.(
              warning,
              '계정 설정에 따라 추가 크레딧이 사용될 수 있습니다. 이 요청 한 건만 보낼까요?',
              '한 번 전송'
            ),
          '구독 사용 가능 여부를 확인하세요.'
        );
        // The modal may have held the event loop while the active workspace
        // changed. Permission to cover the cost is scoped to this owner.
        check(current() && !this.interrupted, '세션 전환 또는 중단으로 요청을 보내지 않았습니다.');
        this.assertDirect();
        const latest = await this.measure(false);
        check(!f.meter.limited && !latest.limited, 'Codex 사용 한도에 도달했습니다.');
      }
      check(current() && !this.interrupted, '세션 전환 또는 중단으로 요청을 보내지 않았습니다.');
      this.assertDirect();
      if (waking) {
        check(
          f.status === 'waking' &&
            f.armed &&
            f.grant.id === this.id &&
            !f.eligibility() &&
            f.willFit('short'),
          '자동 복귀 조건이 달라졌습니다.'
        );
      } else if (f.armed) check(['normal', 'short'].includes(f.view().level), f.view().why);
      w.phase = 'busy';
      const extra = this.event('UserPromptSubmit')?.hookSpecificOutput?.additionalContext;
      if (waking) {
        check(f.grant?.probe && !w.problem, '복귀가 취소되었습니다.');
        check(f.reserveTurn('short'), '복귀 한도가 부족하거나 호출 기록 저장에 실패했습니다.');
      }
      this.out('\n❯ ' + prompt + '\n');
      await this.sendTurn(prompt + (extra ? '\n\n' + extra : ''), false);
    } catch (err) {
      if (this.live) {
        f.cancel('전송 중단 · 구독과 연결을 확인하세요.');
        if (this.turn) this.rpc.close(err.message);
        else w.phase = 'ready';
      }
      throw err;
    } finally {
      this.interrupted = false;
      this.sending = false;
      if (this.live) w.update();
    }
  }
  async sendTurn(prompt, chain) {
    check(this.live && !this.turn && !this.w.closing);
    const t = (this.turn = {
      chain,
      items: new Map(),
      streamed: new Set(),
      done: new Set(),
      halt: false,
      background: false,
    });
    this.w.phase = 'busy';
    this.w.update();
    this.assertDirect();
    const res = await this.rpc.request(
      'turn/start',
      { threadId: this.id, input: [{ type: 'text', text: prompt, text_elements: [] }] },
      45000,
      (result) => {
        // Bind before later messages in this same pipe chunk are dispatched.
        if (this.turn === t) t.id ??= result?.turn?.id;
      }
    );
    if (!this.live || this.turn !== t) return;
    check(res.turn?.id && (!t.id || t.id === res.turn.id), 'Codex 턴 식별자가 일치하지 않습니다.');
    t.id = res.turn.id;
    if (t.interrupt) this.interrupt();
  }
  async complete(turn) {
    const t = this.turn,
      w = this.w,
      f = w.flight;
    if (!t || t.finished) return;
    t.finished = true;
    this.finishPermission(this.permission);
    try {
      const err = turn.error?.codexErrorInfo;
      const limited =
        t.limited ||
        [
          'usageLimitExceeded',
          'rateLimitExceeded',
          'apiKeySpendLimitExceeded',
          'projectSpendLimitExceeded',
          'organizationSpendLimitExceeded',
        ].includes(err);
      if (turn.status !== 'completed' || t.interrupt || limited || turn.error) {
        this.turn = null;
        w.phase = 'ready';
        const stopped = turn.status === 'interrupted' || t.interrupt;
        this.event(stopped ? 'Interrupt' : 'StopFailure', { limited });
        this.out(
          '\n' +
            (limited
              ? 'Codex 한도 도달'
              : stopped
                ? '요청 중단'
                : 'Codex 작업 실패 · CLI와 계정 상태를 확인하세요.') +
            '\n'
        );
        return;
      }
      w.phase = 'checking';
      w.update();
      try {
        const u = await this.measure();
        if (f.grant?.probe) f.grant.refreshed = !!u.verified && !f.meter.unverified;
      } catch (err) {
        if (!this.live) return;
        f.cancel('구독 재확인 실패 · 자동 진행 해제');
        this.out('\n' + err.message + '\n');
      }
      if (!this.live) return;
      this.turn = null;
      w.phase = 'ready';
      // Stop before Flight debits an automatic follow-up if the route expired.
      if (f.armed) this.assertDirect();
      const background = t.background || !!t.items.size;
      const next = this.event('Stop', {
        chain: t.chain,
        halt: t.halt || t.interrupt,
        idle: !background,
        background,
      });
      this.out('\n');
      if (next?.decision === 'block' && f.armed) {
        this.out('↳ 오토파일럿 · ' + f.note + '\n');
        w.experience.start();
        await this.sendTurn(next.reason, true);
      }
    } catch (err) {
      if (this.live) this.rpc.close(err.message);
    }
  }
  // The workspace can surface a one-use ticket, never a command or diff.
  get pendingPermissionId() {
    return this.permission?.deferred ? this.permission.nonce : null;
  }
  get pendingPermissionUntil() {
    return this.pendingPermissionId ? this.permission.at + permissionTimeout : null;
  }
  answer({ id, method }, allow = false) {
    if (!this.live) return;
    try {
      if (allow && !this.canReview()) allow = false;
      this.rpc.write(
        supported.includes(method)
          ? { id, result: { decision: allow ? 'accept' : 'decline' } }
          : { id, error: { code: -32601, message: 'Unsupported request' } }
      );
      this.out(allow ? '\n이번 요청만 허용했습니다.\n' : '\n권한 요청을 거절했습니다.\n');
    } catch {
      this.rpc.close('권한 응답을 보낼 수 없어 연결을 종료했습니다.');
    }
  }
  clearPermission(request) {
    if (!request || this.permission !== request) return;
    clearTimeout(request.timer);
    this.permission = null;
    if (!this.live) return;
    if (this.w.phase === 'approval' && this.turn === request.turn) {
      this.w.phase = 'busy';
      this.w.update();
    }
    return true;
  }
  finishPermission(request, allow = false) {
    if (this.clearPermission(request)) this.answer(request, allow);
  }
  reviewPending(nonce) {
    const req = this.permission,
      w = this.w;
    if (!req || req.nonce !== nonce || req.reviewing || !this.live || !w.isForeground()) return false;
    const { turn, p, item, method, detail } = req;
    const valid = () => {
      const age = w.flight.clock() - req.at;
      return (
        this.live &&
        this.canReview() &&
        this.permission === req &&
        !w.closing &&
        w.phase === 'approval' &&
        w.isForeground() &&
        age >= 0 &&
        age < permissionTimeout &&
        this.turn === turn &&
        !turn.interrupt &&
        !turn.finished &&
        turn.id === p.turnId &&
        this.id === p.threadId &&
        this.id === w.journal.data.session &&
        turn.items.get(p.itemId) === item &&
        decision(method, p, item) === detail
      );
    };
    if (!valid()) {
      this.finishPermission(req);
      return false;
    }
    req.reviewing = true;
    let allow = false;
    try {
      allow = w.codexConfirm?.('Codex에 이번 작업을 허용할까요?', detail, '한 번 허용') === true;
    } finally {
      // The native dialog may outlive the item, foreground slot, or deadline.
      const approved = allow && valid();
      if (approved && w.routing) void this.confirmPermission(req, valid);
      else this.finishPermission(req, approved);
    }
    return true;
  }
  async confirmPermission(req, valid) {
    // Keep the one-use ticket and its original timeout while rechecking the
    // account. Never promote a delayed result to a replacement request.
    let allow = false;
    try {
      const u = await this.measure(false, valid);
      allow = !u.limited && !this.w.flight.meter.limited && valid();
    } catch {
      // A failed or mismatched identity read can only decline.
    }
    this.finishPermission(req, allow);
  }
  requestPermission(method, p, id) {
    const t = this.turn,
      w = this.w;
    if (!this.probe && this.id) w.flight.cancel('추가 권한 또는 사용자 응답 요청 · 직접 확인하세요.');
    if (this.permission?.id === id) return;
    if (
      !t?.id ||
      t.finished ||
      t.interrupt ||
      w.closing ||
      !this.canReview() ||
      this.permission ||
      p.threadId !== this.id ||
      p.turnId !== t.id
    )
      return this.answer({ method, id });
    const item = t.items.get(p.itemId);
    const detail = decision(method, p, item);
    if (!detail) {
      this.event('PermissionRequest');
      return this.answer({ method, id });
    }
    const req = (this.permission = {
      method,
      id,
      turn: t,
      p,
      item,
      detail,
      at: w.flight.clock(),
      nonce: randomUUID(),
      deferred: !w.isForeground(),
    });
    req.timer = setTimeout(() => this.finishPermission(req), permissionTimeout);
    req.timer.unref();
    w.phase = 'approval';
    this.event('PermissionRequest');
    if (!req.deferred) {
      if (this.reviewPending(req.nonce) || this.permission !== req) return;
      req.deferred = true;
      w.update();
    }
    this.out('\n권한 확인 대기 · 이 세션에서 2분 안에 직접 검토하세요.\n');
  }
  notify({ method, params: p = {}, id }) {
    if (!this.live) return;
    const t = this.turn,
      w = this.w,
      f = w.flight;
    if (id != null) return this.requestPermission(method, p, id);
    if (
      method === 'account/updated' &&
      this.readStarted &&
      p.reason === 'workspaceRoutingReady' &&
      p.authMode === 'chatgpt'
    ) {
      // Same-owner routing discovery can finish while account/read is pending.
      // Verify its plan against the first full read before opening a thread.
      if (!this.owner && this.routingPlan == null) this.routingPlan = p.planType;
      if (p.planType == null || p.planType === (this.owner ? w.account?.plan : this.routingPlan))
        return;
    }
    if (
      (method === 'account/updated' && this.readStarted) ||
      (method === 'account/rateLimits/updated' && this.owner && !usage.matchesPlan(p, w.account?.plan))
    ) {
      w.account = { state: 'changed' };
      f.meter.unverified = true;
      f.meter.notify();
      this.rpc.close(authFailure);
      return;
    }
    if (method === 'account/rateLimits/updated' && this.id) {
      if (usage.partial(f.meter, p, f.clock())) f.cancel('Codex 한도 신호 · 직접 확인하세요.');
      return;
    }
    if (!t || !this.id || p.threadId !== this.id || t.finished) return;
    if (method === 'serverRequest/resolved') {
      if (this.permission?.id === p.requestId && (!p.turnId || p.turnId === t.id))
        this.clearPermission(this.permission);
      return;
    }
    if (method === 'turn/started') {
      check(p.turn?.id && (!t.id || p.turn.id === t.id));
      t.id = p.turn.id;
      return;
    }
    if (!t.id || t.id !== (p.turnId || p.turn?.id)) return;
    if (method === 'turn/completed') {
      if (p.turn?.id === t.id) return void this.complete(p.turn);
      return;
    }
    if (method === 'error') {
      if (!p.willRetry) f.cancel('Codex 작업 오류');
      if (['usageLimitExceeded', 'rateLimitExceeded'].includes(p.error?.codexErrorInfo))
        t.limited = true;
      return;
    }
    const x = p.item;
    if (
      this.permission &&
      x?.id === this.permission.item.id &&
      (method === 'item/started' || method === 'item/completed')
    )
      this.finishPermission(this.permission);
    if (method === 'item/started' && x?.id) {
      if (t.done.has(x.id)) return;
      t.items.set(x.id, x);
      if (x.type === 'commandExecution') this.out('\n$ ' + x.command + '\n');
      if (x.type === 'collabAgentToolCall' || x.type === 'subAgentActivity') {
        t.background = true;
        this.event('SubagentStart');
      }
      return;
    }
    if (method === 'item/agentMessage/delta' || method === 'item/commandExecution/outputDelta') {
      if (typeof p.delta === 'string' && !t.done.has(p.itemId)) {
        t.streamed.add(p.itemId);
        this.out(p.delta);
      }
      return;
    }
    if (method !== 'item/completed' || !x?.id || t.done.has(x.id)) return;
    t.done.add(x.id);
    t.items.delete(x.id);
    if (x.type === 'agentMessage') {
      if (!t.streamed.has(x.id)) this.out(x.text);
      this.out('\n');
      if (/\bWEAVE_(DONE|HOLD)\b/.test(x.text)) t.halt = true;
      return;
    }
    if (x.type === 'plan') {
      this.out('\n' + x.text + '\n');
      return;
    }
    if (x.type === 'contextCompaction') {
      this.event('PostCompact');
      return;
    }
    let tool;
    if (x.type === 'commandExecution') {
      tool = 'PowerShell';
      if (!t.streamed.has(x.id)) this.out(x.aggregatedOutput);
      this.out('\n↳ ' + x.status + (Number.isInteger(x.exitCode) ? ' · ' + x.exitCode : '') + '\n');
    } else if (x.type === 'fileChange') {
      tool = 'Edit';
      this.out('\n편집 · ' + x.changes.map((c) => c.path).join(', ') + '\n');
    } else if (x.type === 'webSearch') tool = 'WebSearch';
    else if (
      ['mcpToolCall', 'dynamicToolCall', 'imageGeneration', 'collabAgentToolCall'].includes(x.type)
    ) {
      tool = x.type === 'collabAgentToolCall' ? 'Agent' : '';
      this.out('\n' + x.type + ' · ' + (x.tool || x.status || '') + '\n');
    } else return;
    const fail =
      (x.status && x.status !== 'completed') ||
      x.success === false ||
      (x.exitCode != null && x.exitCode !== 0);
    this.event(fail ? 'PostToolUseFailure' : 'PostToolUse', { tool });
  }
  interrupt() {
    if (!this.live) return;
    const t = this.turn;
    this.w.flight.cancel('사용자 중단');
    if (this.sending) this.interrupted = true;
    if (!t) return;
    t.interrupt = true;
    this.finishPermission(this.permission);
    if (t.id && !t.finished && !t.sent) {
      t.sent = true;
      this.rpc.request('turn/interrupt', { threadId: this.id, turnId: t.id }).catch(() => {
        if (this.live && this.turn === t && !t.finished)
          this.rpc.close('작업 중단을 확인할 수 없어 연결을 종료했습니다.');
      });
    }
  }
  resize() {}
  write(s) {
    if (s === '\x1b' || s === '\x03') this.interrupt();
  }
  kill() {
    this.rpc.close();
  }
  exit(reason) {
    this.clearPermission(this.permission);
    const w = this.w;
    if (this.probe) {
      if (w.probe === this) {
        w.probe = null;
        if (reason) w.problem = reason;
        w.update();
      }
      return;
    }
    if (w.pty !== this) return;
    w.pty = null;
    w.phase = 'idle';
    w.closing = true;
    w.seen = false;
    w.generation++;
    if (w.disposed) return;
    w.coach.end();
    w.experience.clear();
    if (reason) w.problem = reason;
    try {
      w.flight.exited();
    } catch {
      w.problem = w.flight.note;
    }
    w.record(reason ? 'Exited' : 'Closed');
  }
}
function start(w, resume, wakePrompt, probe = false) {
  check(
    !w.probe && !w.pty && w.provider === 'codex' && (!resume || uuid(w.journal.data.session)),
    '연결 상태를 확인하세요.'
  );
  if (!probe) {
    try {
      w.routing?.assertDirect();
    } catch (err) {
      if (wakePrompt) return w.flight.cancel('개인 프로젝트 확인 필요 · 자동 복귀 취소');
      throw err;
    }
  }
  if (!wakePrompt) w.flight.cancel('수동 연결');
  w.problem = '';
  w.closing = false;
  const driver = new CodexSession(w, probe);
  if (probe) w.probe = driver;
  else {
    w.pty = driver;
    w.phase = 'started';
    w.seen = false;
    w.stopped = false;
    w.observerMuted = false;
    w.flight.enabled = true;
    w.flight.startOptions = {};
    w.experience.clear();
    w.record('Started');
  }
  w.update();
  const promise = driver.open(resume, wakePrompt);
  if (wakePrompt) {
    promise.catch(() => {});
    return;
  }
  return promise;
}
module.exports = { start, verifyThread, decision, clean };
