'use strict';
// One local app-server per approved run. Each assignment and blind review gets a
// separate ephemeral thread. The renderer never sees protocol IDs or credentials.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CodexRPC } = require('./codex-rpc.cjs');
const { check, uuid } = require('./policy.cjs');
const { budget } = require('./oversight.js');
const usage = require('./codex-usage.cjs');
const { fitsDelegation } = require('./runway.js');
const { holdDelegation } = require('./meter.cjs');
const disabled = [
  'apps',
  'plugins',
  'hooks',
  'multi_agent',
  'multi_agent_v2',
  'unified_exec',
  'shell_tool',
  'memories',
  'code_mode',
  'image_generation',
  'shell_snapshot',
];
const flags = [
  '--strict-config',
  ...disabled.flatMap((k) => ['--disable', k]),
  '-c',
  'web_search="disabled"',
  '-c',
  'mcp_servers={}',
  '-c',
  'project_doc_max_bytes=0',
  '-c',
  'approval_policy="never"',
  '-c',
  'sandbox_mode="read-only"',
];
const scopeError = 'Codex 협업 세션의 도구 제한 또는 읽기 전용 설정을 확인하지 못했습니다.';
function verifyConfig(c) {
  check(
    c?.model_provider === 'openai' &&
      c.web_search === 'disabled' &&
      c.project_doc_max_bytes === 0 &&
      c.sandbox_mode === 'read-only' &&
      c.approval_policy === 'never' &&
      c.mcp_servers &&
      Object.keys(c.mcp_servers).length === 0 &&
      disabled.every((k) => c.features?.[k] === false),
    scopeError
  );
}
function verifyWorker(r, cwd) {
  const t = r?.thread;
  const matches = (p) => typeof p === 'string' && path.isAbsolute(p) && !path.relative(p, cwd);
  check(
    uuid(t?.id) &&
      t.ephemeral === true &&
      matches(t.cwd) &&
      matches(r.cwd) &&
      t.modelProvider === 'openai' &&
      r.modelProvider === 'openai' &&
      r.sandbox?.type === 'readOnly' &&
      r.sandbox.networkAccess === false &&
      r.approvalPolicy === 'never' &&
      r.approvalsReviewer === 'user' &&
      ['idle', 'notLoaded'].includes(t.status?.type) &&
      Array.isArray(r.instructionSources) &&
      !r.instructionSources.length,
    scopeError
  );
  return t.id;
}
function capacity(ws, provider, count = 1, hold, now = ws.flight.clock()) {
  const m = ws.meters[provider];
  const v = m.view(ws.flight.config.reserve, now, undefined, hold);
  const a = v.actions.find((x) => x.kind === 'delegate');
  const label = provider === 'claude' ? 'Claude Code' : 'Codex';
  const fits = (n) => fitsDelegation(v, n);
  check(
    fits(count),
    label +
      ' · ' +
      (v.rows.some((row) => row.held > 0) && v.rows.every((row) => row.status === 'fresh')
        ? '다른 협업이 검토와 종합에 쓸 여유를 확보했습니다. 작업이 끝나면 사용량을 다시 확인하세요.'
        : v.level === 'unknown' && provider === 'claude'
          ? '한도 보호를 켠 Claude 세션에서 최근 사용량을 먼저 확인하세요.'
          : a?.ok
            ? `이번 단계부터 종합 판단까지 필요한 ${count}회분의 구독 여유가 부족합니다.`
            : v.why)
  );
  return fits;
}
function projectCapacity(w, calls) {
  const left = budget(w.journal.data).left;
  check(
    left >= calls,
    `프로젝트 자동 호출 잔여량 ${left}회 · Claude 종합 판단까지 최소 ${calls}회 필요합니다.`
  );
}
function eligible(w) {
  check(
    !w.disposed && w.provider === 'claude' && w.bin.codex && w.bin.claude && w.cap.batch,
    'Claude Code의 제한 모드와 ChatGPT로 로그인한 Codex가 필요합니다.'
  );
  check(
    !w.flight.armed &&
      !w.director?.active &&
      !w.coach.arm &&
      !w.coach.busy &&
      !w.auto.armed &&
      !w.validation.busy &&
      ![...w.helpers.values()].some((h) => h.status === 'running'),
    '예약과 기존 보조 작업을 마친 후 협업을 시작하세요.'
  );
  check(!w.pty || w.phase === 'ready', '핵심 대화가 입력 대기 상태인지 확인하세요.');
  check(!w.problem, '핵심 세션의 오류를 먼저 확인하세요.');
}
class Team {
  constructor(ws, signal, revision, checkSource) {
    this.ws = ws;
    this.signal = signal;
    this.revision = revision;
    this.checkSource = checkSource;
    this.remainingCodex = 0;
    this.ids = new Set();
    this.active = new Map();
    // Stop Claude without marking the whole Flow as user-cancelled. The Flow
    // still needs to record a failed run with the actual disconnect reason.
    this.coordinator = new AbortController();
    this.accountEpoch = usage.accountEpoch(ws.meters.codex);
    this.checkSharedLimit = () => {
      const { claude, codex } = this.ws.meters;
      if (this.accountEpoch !== usage.accountEpoch(codex)) {
        this.ws.account = { state: 'changed' };
        return this.fail('Codex 계정이 바뀌어 협업을 중지했습니다.');
      }
      if (!this.checked) return;
      if (codex.limited) this.fail('Codex 구독 사용 제한으로 협업을 중지했습니다.');
      else if (claude.limited) this.fail('Claude Code 구독 사용 제한으로 협업을 중지했습니다.');
      else if (codex.unverified)
        this.fail('Codex 계정 또는 구독 한도를 확인할 수 없어 협업을 중지했습니다.');
    };
    this.cancel = () => this.close();
    signal.addEventListener('abort', this.cancel, { once: true });
  }
  live() {
    this.signal.throwIfAborted();
    check(this.accountEpoch === usage.accountEpoch(this.ws.meters.codex), 'Codex 계정이 바뀌었습니다.');
    this.ws.routing?.assert(this.authority);
    check(
      !this.closed && !this.ws.disposed && !this.rpc?.closed,
      this.error || '협업 연결이 종료되었습니다.'
    );
  }
  async start() {
    this.live();
    this.cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-team-'));
    this.rpc = new CodexRPC(
      this.ws.bin.codex,
      (m) => this.notify(m),
      (reason) => this.disconnected(reason),
      this.ws.childFactory,
      { cwd: this.cwd, flags }
    );
    // A peer can observe logout during initialization, before our first read.
    this.ws.meters.codex.listeners.add(this.checkSharedLimit);
    await this.rpc.init();
    verifyConfig(
      (await this.rpc.request('config/read', { cwd: this.cwd, includeLayers: false })).config
    );
    await this.read();
  }
  // Full reads are serialized. Both delegated turns may then be in flight at once.
  async read() {
    const job = async () => {
      this.live();
      const checkRead = usage.beginRead(this.ws);
      // Latch inside the RPC parser. A login change can follow the first
      // account reply in the same chunk, before this await resumes.
      const raw = await this.rpc.request('account/read', { refreshToken: false }, 20000, (reply) => {
        this.pendingPlan = usage.accountInfo(reply).plan;
      });
      this.live();
      checkRead(raw);
      if (this.routingPlan != null && this.routingPlan !== this.pendingPlan) {
        this.invalidateAccount('Codex 구독 정보가 달라져 협업을 중지했습니다.');
        throw Error(this.error);
      }
      const observedAt = this.ws.flight.clock();
      const data = await this.rpc.request('account/rateLimits/read', {}, usage.readTimeout);
      this.live();
      checkRead();
      const w = this.ws,
        m = w.meters.codex;
      try {
        usage.update(w, raw, data, { meter: m, observedAt, source: this });
        checkRead();
        this.checked = true;
      } finally {
        this.pendingPlan = undefined;
        w.update();
      }
      check(!m.limited && !m.unverified, 'Codex 구독 한도 또는 사용 가능 여부를 확인하세요.');
    };
    this.reading = (this.reading || Promise.resolve()).then(job);
    await this.reading;
  }
  async verify() {
    this.live();
    const snap = await this.checkSource();
    if (this.ws.routing) {
      try {
        await this.ws.routing.verify(this.authority);
      } catch (error) {
        this.fail(error.message);
        this.ws.update();
        throw error;
      }
    }
    this.live();
    eligible(this.ws);
    check(
      snap.revision === this.revision,
      '위임한 파일이나 Git 기준이 달라져 다음 요청을 중지했습니다.'
    );
  }
  // Perform checks and the reservation synchronously immediately before dispatch.
  reserve(provider, projectCalls = 1) {
    const w = this.ws;
    this.live();
    eligible(w);
    const now = w.flight.clock();
    // Source and account checks await I/O. Another project may have used shared
    // quota since round() ran. Count only unsent workers plus the Claude decision.
    if (provider === 'codex') {
      capacity(w, 'codex', this.remainingCodex, this.hold, now);
      projectCalls = this.remainingCodex + 1;
    }
    capacity(w, 'claude', 1, this.hold, now);
    projectCapacity(w, projectCalls);
    check(w.consume('turn', provider), '프로젝트 호출 기록을 저장할 수 없습니다.');
    w.meters[provider].take('delegate', w.flight.config.reserve, now, undefined, this.hold);
    if (provider === 'codex') this.remainingCodex--;
    w.update();
  }
  async plan(maxBuilders = 2) {
    await this.start();
    this.live();
    // Ordinary reservation changes are rechecked at dispatch. Explicit stops
    // also apply to other projects currently using these same subscriptions.
    this.ws.meters.claude.listeners.add(this.checkSharedLimit);
    this.checkSharedLimit();
    await this.verify();
    const fits = capacity(this.ws, 'codex', 3);
    capacity(this.ws, 'claude', 2);
    this.maxBuilders = maxBuilders === 2 && budget(this.ws.journal.data).left >= 6 && fits(4) ? 2 : 1;
    this.reserve('claude', 5);
  }
  async round(plan) {
    // Never hold capacity while a human is deciding. A repair pass has a new budget.
    this.hold?.release();
    this.hold = null;
    await this.read();
    await this.verify();
    const n = plan.assignments.length + 2;
    const now = this.ws.flight.clock();
    projectCapacity(this.ws, n + 1);
    capacity(this.ws, 'claude', 1, undefined, now);
    capacity(this.ws, 'codex', n, undefined, now);
    const hold = holdDelegation(
      this.ws.meters,
      { claude: 1, codex: n },
      this.ws.flight.config.reserve,
      now
    );
    // Meter broadcasts are synchronous. A stop during the acquisition
    // callback can precede the assignment to this.hold.
    try {
      this.live();
    } catch (error) {
      hold.release();
      throw error;
    }
    this.hold = hold;
    this.remainingCodex = n;
  }
  async decide() {
    await this.read();
    await this.verify();
    this.reserve('claude');
  }
  async work(input, outputSchema, dispatched) {
    this.live();
    const r = await this.rpc.request(
      'thread/start',
      {
        cwd: this.cwd,
        ephemeral: true,
        modelProvider: 'openai',
        sandbox: 'read-only',
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
      },
      30000
    );
    const id = verifyWorker(r, this.cwd);
    check(!this.ids.has(id) && this.ids.size < 8, 'Codex가 별도 작업 세션을 만들지 못했습니다.');
    this.ids.add(id);
    await this.read();
    await this.verify();
    this.reserve('codex');
    dispatched();
    this.live();
    const t = {};
    const answer = new Promise((resolve, reject) => {
      t.resolve = resolve;
      t.reject = reject;
      t.timer = setTimeout(() => this.fail('Codex 협업 응답 시간이 초과되었습니다.'), 180000);
      this.active.set(id, t);
    });
    const begin = this.rpc.request(
      'turn/start',
      {
        threadId: id,
        input: [{ type: 'text', text: input, text_elements: [] }],
        outputSchema,
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      },
      30000,
      (result) => this.bind(t, result?.turn?.id)
    );
    const [, data] = await Promise.all([begin, answer]);
    this.live();
    return { data };
  }
  bind(t, id) {
    if (typeof id !== 'string' || !id || (t.id && t.id !== id))
      return this.fail('Codex 턴 식별자가 다릅니다.');
    t.id = id;
  }
  notify({ id, method, params: p = {} }) {
    if (this.closed) return;
    if (id != null) {
      this.rpc.write({
        id,
        error: { code: -32601, message: 'No tools or approvals in collaboration workers' },
      });
      return this.fail('Codex 협업 세션이 추가 권한을 요청해 중지했습니다.');
    }
    const plan = this.pendingPlan || this.ws.account?.plan;
    if (method === 'account/updated') {
      // A routing hint can precede the first account reply. It may constrain
      // the expected plan, but cannot establish the identity on its own.
      const firstRead = !this.checked && this.pendingPlan == null;
      if (firstRead) this.routingPlan ??= p.planType;
      if (
        usage.routingHint(this.ws.meters.codex, p, this, !this.reading && !this.checked) &&
        (p.planType == null || p.planType === (firstRead ? this.routingPlan : plan))
      )
        return;
      return this.invalidateAccount('계정이 바뀌어 협업을 멈췄습니다.');
    }
    if (method === 'account/rateLimits/updated') {
      if (
        ((this.checked || this.pendingPlan) && !usage.matchesPlan(p, plan)) ||
        !usage.matchesAccount(this.ws.meters.codex, p, this)
      )
        return this.invalidateAccount('Codex 구독 정보가 달라져 협업을 중지했습니다.');
      if (usage.partial(this.ws.meters.codex, p, this.ws.flight.clock()))
        this.fail('Codex 구독 사용 제한으로 협업을 중지했습니다.');
      return;
    }
    const t = this.active.get(p.threadId);
    if (!t) return;
    if (method === 'turn/started') return this.bind(t, p.turn?.id);
    if (!t.id || t.id !== (p.turnId || p.turn?.id)) return;
    if (method === 'error') {
      // The server can schedule retries even after reporting a subscription stop.
      this.checkLimit(p.error);
      if (p.willRetry) return;
      return this.fail('Codex 협업 단계에서 오류가 발생했습니다.');
    }
    if (method === 'item/started' || method === 'item/completed') {
      const item = p.item;
      if (
        !['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction'].includes(item?.type)
      )
        return this.fail('허용하지 않은 Codex 도구 사용을 감지했습니다.');
      if (method === 'item/completed' && item.type === 'agentMessage' && item.phase !== 'commentary') {
        if (t.answer !== undefined || typeof item.text !== 'string' || item.text.length > 300000)
          return this.fail('Codex 최종 응답이 중복되거나 크기 제한을 초과했습니다.');
        t.answer = item.text;
      }
      return;
    }
    if (method !== 'turn/completed') return;
    if (p.turn.status !== 'completed' || p.turn.error) {
      this.checkLimit(p.turn.error);
      return this.fail('Codex 세션이 정상 종료되지 않았습니다.');
    }
    let data;
    try {
      data = JSON.parse(t.answer);
    } catch {
      return this.fail('Codex의 구조화 응답을 해석하지 못했습니다.');
    }
    clearTimeout(t.timer);
    this.active.delete(p.threadId);
    t.resolve(data);
  }
  invalidateAccount(reason) {
    this.error ||= reason;
    usage.invalidateAccount(this.ws.meters.codex, this.ws);
    this.ws.update();
    this.fail(reason);
  }
  checkLimit(err) {
    if (usage.limitError(err?.codexErrorInfo)) this.ws.meters.codex.rateLimit(this.ws.flight.clock());
  }
  fail(reason) {
    this.error ||= reason;
    this.close();
  }
  disconnected(reason) {
    this.error ||= reason || '협업 연결이 종료되었습니다.';
    this.close();
    for (const t of this.active.values()) {
      clearTimeout(t.timer);
      t.reject(Error(this.error));
    }
    this.active.clear();
    this.onDisconnect?.(this.error);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.signal.removeEventListener('abort', this.cancel);
    this.ws.meters.claude?.listeners.delete(this.checkSharedLimit);
    this.ws.meters.codex.listeners.delete(this.checkSharedLimit);
    this.hold?.release();
    this.hold = null;
    this.coordinator.abort();
    if (this.rpc && !this.rpc.closed) {
      for (const [threadId, t] of this.active)
        if (t.id)
          try {
            this.rpc.write({
              id: 'cancel-' + threadId,
              method: 'turn/interrupt',
              params: { threadId, turnId: t.id },
            });
          } catch {}
      this.rpc.close(this.error);
    }
    if (this.cwd)
      fs.rm(this.cwd, { force: true, recursive: true, maxRetries: 4, retryDelay: 150 }, () => {});
  }
}
module.exports = { Team, eligible, capacity, verifyWorker, verifyConfig };
