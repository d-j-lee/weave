// Shared deterministic projection. Never pass a workspace or an event payload to other renderers.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('./lens.js'),
      require('./criteria.js'),
      require('./oversight.js'),
      require('./mission.js'),
      require('./runway.js')
    );
  else
    root.WeaveWork = build(
      root.WeaveLens,
      root.WeaveCriteria,
      root.WeaveChecks,
      root.WeaveMission,
      root.WeaveRunway
    );
})(globalThis, function (lens, C, O, M, R) {
  'use strict';
  const limit = 5;
  // Before provider switching existed the journal stored only Claude events.
  const belongs = (e, s) => !e.nested && (e.provider ?? 'claude') === (s.provider ?? 'claude');
  function unreadReview(s) {
    const review = (s.events || []).findLast(
      (e) => (e.kind === 'ReviewDone' || e.kind === 'ReviewFailed') && belongs(e, s)
    );
    return review?.seq > s.read ? review : null;
  }
  // The owner resolves the actual journal row. Peers only see the tool signal.
  function turnFailure(s) {
    if (!s.active) return null;
    const since = s.coach?.since || 1;
    const events = (s.events || []).filter((e) => e.seq >= since && belongs(e, s));
    if (!lens.signal(events).failures) return null;
    return events.findLast((e) => e.kind === 'PostToolUseFailure' || e.kind === 'StopFailure');
  }
  // A limit or an error ended the last turn, or the session itself. Codex goes
  // back to its prompt then. Its record still says how the turn ended.
  const halted = (s) =>
    s.phase === 'failed' ||
    !!s.broken ||
    (s.phase === 'ready' && turnFailure(s)?.kind === 'StopFailure');
  // The sidebar needs one primary status. The cross-project inbox can show
  // several independent decisions. Derive their shared facts once per entry.
  function facts(s, now) {
    const f = s.flight;
    const wake = f?.armed && ['cooldown', 'parking', 'parked', 'waking'].includes(f.status);
    return {
      pilot: pilot(s, now),
      approval: !s.inputBlocked && s.active && s.phase === 'approval',
      failed: !!s.problem || s.phase === 'failed',
      stopped: !wake && halted(s),
      wake,
      hold: R.cooldownHold(f),
      confirming: f?.armed && f.confirming === true,
      quota: f?.enabled && ['limited', 'wait'].includes(f.view?.level),
      tool: !!turnFailure(s),
      issue: O.attention(s),
      checking: s.checks?.[0]?.status === 'running',
      gap: C.summary(s),
      review: unreadReview(s),
    };
  }
  // A project grant may be waiting without any terminal, or already attached to
  // a session. Send only timing, counters and a bounded stage to peer windows.
  const timestamp = (n) => (Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000 ? n : 0);
  function pilot(s, now) {
    const d = s.director;
    if (!d?.armed && !d?.busy) return null;
    const f = s.flight;
    let stage = 'watch';
    if (d.busy) stage = 'assessing';
    else if (f?.armed && f.confirming === true) stage = 'confirming';
    else if (f?.armed) stage = f.status === 'armed' ? 'input' : 'running';
    else if (d.waiting) {
      // An exhausted project can outlast the grant even with a full subscription.
      // Only the owning project's forecast may include the readings and charges.
      const cap = M.capacity(s, d, now);
      if (cap.beyond) stage = 'expiry';
      else if (!cap.left) stage = 'quota';
      else if (cap.missing || f?.view?.level === 'unknown') stage = 'measurement';
      else if (cap.constrained) stage = 'quota';
      else stage = 'waiting';
    }
    const handback = d.armed && ['edit', 'failure'].includes(d.handback) && d.handback;
    const returning = handback && !!d.handbackCue;
    return {
      stage: returning ? 'returning' : stage,
      left: count(d.left, 10),
      until: timestamp(d.until),
      ...(handback ? { handback, ...(returning ? { returning } : {}) } : {}),
    };
  }
  function guidance(id, codex) {
    return id === 'approval' && codex
      ? '해당 세션에서 권한 검토를 눌러 요청 범위와 남은 시간을 확인하세요.'
      : catalog[id][2];
  }
  const pilotLabels = {
    assessing: '판단 중',
    watch: '변화 관찰',
    waiting: '조건 대기',
    quota: '한도 대기',
    expiry: '한도 대기 · 위임 만료 예상',
    measurement: '사용률 대기',
    input: '직접 요청 대기',
    confirming: '요청 출력 확인 중',
    running: '턴 진행',
    returning: '이번 턴 뒤 인계',
  };
  const pilotLabel = (stage) => (Object.hasOwn(pilotLabels, stage) ? pilotLabels[stage] : '');
  // Navigation and status must point to the same actionable concern across the
  // rail, return sheet, command palette, Alt+7 and Alt+8. Localize short labels
  // only here. The owner always validates the live signal again on navigation.
  function primary(s, run, f, ids = signalIds(s, run, f)) {
    const result = (rank, label, target, detail) => ({ rank, label, target, detail });
    const id = ids[0];
    if (id) {
      const [level, title, , target] = catalog[id];
      const label =
        {
          approval: '권한 확인',
          wake: s.flight?.status === 'waking' ? '재개 확인' : '초기화 대기',
          testError: f.issue,
          stale: '기준 변경',
          blocked: '적용 차단',
          proposal: '변경안 검토',
          decision: '변경안 판단',
          criteria: '기준 막힘',
          reviewFailed: '검토 오류',
          human: '판단 요청',
        }[id] || title;
      const rank = id === 'approval' ? 0 : level === 'risk' || id === 'assignment' ? 1 : 2;
      return result(rank, label, target, guidance(id, s.provider === 'codex'));
    }
    if (f.checking) return result(4, '검증 중', 'validation', '검증 진행 상황을 확인하세요.');
    if (f.pilot)
      return result(
        4,
        '개입 · ' + pilotLabel(f.pilot.stage),
        'director',
        f.pilot.returning
          ? '자동 후속 없음 · 이번 턴이 끝나면 출력과 변경 파일을 대조하세요.'
          : '프로젝트의 개입 상태와 남은 승인 횟수를 확인하세요.'
      );
    const { review } = f;
    if (run?.archived || run?.applied) run = null;
    if (
      s.helpers?.some((h) => h.status === 'running') ||
      run?.status === 'running' ||
      s.coach?.status === 'working'
    )
      return result(
        4,
        '분석 중',
        run?.status === 'running' ? 'board' : 'monitor',
        '진행 중인 분석을 확인할 수 있습니다.'
      );
    if (s.active && s.phase === 'busy')
      return result(4, '작업 중', 'monitor', '최근 출력을 확인할 수 있습니다.');
    if (s.active && (!s.seen || s.observerMuted))
      return result(4, '터미널 연결', 'term', 'Hooks가 연결되지 않아 작업 단계를 알 수 없습니다.');
    if (review)
      return result(
        3,
        review.kind === 'ReviewDone' ? '검토 도착' : '검토 오류',
        'review',
        '마지막 독립 검토 기록을 확인하세요.'
      );
    if (s.tasks?.some((t) => !t.waiting))
      return result(3, '이어 할 일', 'tasks', '남겨 둔 다음 행동을 확인하세요.');
    if (s.tasks?.length) return result(5, '응답 대기', 'tasks', '대기 조건과 후속 업무를 확인하세요.');
    return s.active
      ? result(5, '입력 대기', 'term', '핵심 세션에서 계속하세요.')
      : result(6, '세션 대기', 'term', '세션을 시작하거나 기존 작업을 이어가세요.');
  }
  // Order is shared by all inboxes. Only the keys leave the owning project.
  // Details are fixed guidance, never an exception, prompt, filename or excerpt.
  const catalog = {
    approval: ['risk', '권한 확인', '터미널에서 요청 내용과 대상 경로를 확인하세요.', 'term'],
    account: [
      'risk',
      '계정 재확인',
      '입력이 보류됐습니다. 해당 세션에서 계정 안내를 확인하세요.',
      'term',
    ],
    stopped: [
      'risk',
      '세션 멈춤',
      '한도나 오류로 멈췄습니다. 마지막 출력에서 원인을 확인하세요.',
      'term',
    ],
    wakeMissed: [
      'risk',
      '자동 복귀 멈춤',
      '예약한 자동 복귀를 하지 못했습니다. 까닭을 확인하고 세션을 직접 이어 가세요.',
      'flight',
    ],
    failed: ['risk', '세션 점검', '세션 연결과 마지막 오류를 확인하세요.', 'term'],
    flightError: [
      'risk',
      '진행 지점 오류',
      '자동 진행을 다시 켜기 전에 저장 상태를 점검하세요.',
      'flight',
    ],
    directorExpiry: [
      'risk',
      '한도 대기 중 만료 예상',
      '현재 추정으로는 위임 기한 안에 추가 요청을 보낼 수 없습니다. 한도 근거를 확인하세요.',
      'director',
    ],
    directorMeter: [
      'risk',
      '사용률 확인',
      '오토파일럿이 최신 사용률을 기다립니다. 보호 세션과 측정 상태를 확인하세요.',
      'director',
    ],
    directorLimit: [
      'risk',
      '개입 한도 대기',
      '추가 요청 없이 대기 중입니다. 프로젝트 호출 한도와 구독 여유를 확인하세요.',
      'director',
    ],
    quota: ['risk', '한도 주의', '구독 잔여량과 다음 요청에 필요한 여유를 확인하세요.', 'flight'],
    delegateFailure: ['risk', '위임 중단', '중단된 단계와 원인을 확인하세요.', 'board'],
    validation: ['risk', '테스트 실패', '실패한 테스트와 검증한 코드 범위를 대조하세요.', 'validation'],
    testError: ['risk', '검증 미완료', '검증 기록에서 누락이나 실행 오류를 확인하세요.', 'validation'],
    tool: ['risk', '실패 단서', '최근 턴의 마지막 실패 기록을 열어 후속 결과와 대조하세요.', 'monitor'],
    reviewFailed: ['risk', '독립 검토 오류', '최근 검토가 중단된 이유를 확인하세요.', 'review'],
    assignment: ['ask', '배정 확인', 'Claude가 제안한 담당 파일과 검토 기준을 확인하세요.', 'board'],
    stale: ['ask', '원본 변경 감지', '검토한 시점과 현재 원본의 차이를 확인하세요.', 'board'],
    blocked: ['ask', '변경안 적용 차단', '검토 근거와 적용 조건을 대조하세요.', 'board'],
    decision: ['ask', '변경안 판단 요청', '종합 의견과 남은 쟁점을 검토하세요.', 'board'],
    comparison: ['ask', '비교 검증 필요', '같은 테스트로 원본과 변경안을 비교하세요.', 'board'],
    testStale: ['ask', '검증 갱신', '최근 테스트 이후 달라진 코드 범위를 확인하세요.', 'validation'],
    criteria: ['ask', '완료 기준 막힘', '막힌 기준과 해결에 필요한 조건을 확인하세요.', 'criteria'],
    criteriaStale: [
      'ask',
      '근거 재확인',
      '완료 기준의 근거가 현재 코드에도 유효한지 확인하세요.',
      'criteria',
    ],
    director: ['ask', '오토파일럿 확인', '프로젝트에서 제안과 판단 근거를 확인하세요.', 'director'],
    human: ['ask', '브리핑 판단 요청', '직접 판단이 필요한 사항과 제안을 검토하세요.', 'monitor'],
    wakeHeld: ['info', '복귀 보류 · 협업 보호분', R.cooldownHints.wakeHeld, 'flight'],
    wakeChanged: ['info', '복귀 보류 · 조건 변경', R.cooldownHints.wakeChanged, 'flight'],
    wakeReview: ['info', '자동 복귀 해제', R.cooldownHints.wakeReview, 'flight'],
    confirming: [
      'info',
      pilotLabels.confirming,
      '로컬 훅의 요청 출력을 확인하고 있습니다. 모델의 수신과 실행은 세션에서 확인하세요.',
      'flight',
    ],
    wake: [
      'info',
      '자동 복귀 확인',
      '구독 초기화 시점과 같은 대화의 재개 상태를 확인하세요.',
      'flight',
    ],
    proposal: ['info', '변경안 최종 검토', '원본과 변경안을 대조해 적용 여부를 결정하세요.', 'board'],
  };
  // Severity and the need for a decision are independent. What goes no further
  // until a person does something is theirs, also a delegated run that was cut
  // off or blocked. A failed tool call alone is evidence to inspect.
  const lanes = Object.freeze({ decide: '내 차례', check: '문제 점검', watch: '진행·대기' });
  const decisions = new Set([
    'approval',
    'account',
    'stopped',
    'wakeMissed',
    'delegateFailure',
    'assignment',
    'stale',
    'blocked',
    'decision',
    'comparison',
    'proposal',
    'criteria',
    'director',
    'human',
    'wakeReview',
  ]);
  function lane(row) {
    // A row of waits() has a kind. All of them are the person's.
    if (row.kind) return 'decide';
    const id = row.signal || row.id;
    if (decisions.has(id)) return 'decide';
    if (['wake', 'confirming', 'running', 'test'].includes(id)) return 'watch';
    return 'check';
  }
  const order = Object.keys(catalog);
  function signalIds(s, run, f) {
    const hits = new Set();
    if (s.inputBlocked) hits.add('account');
    if (f.approval) hits.add('approval');
    if (f.stopped) hits.add('stopped');
    else if (f.failed) hits.add('failed');
    if (s.missed) hits.add('wakeMissed');
    if (s.flight?.status === 'error') hits.add('flightError');
    // A scheduled wait already has a recovery path. An actual limit takes priority.
    if (f.pilot?.stage === 'expiry') hits.add('directorExpiry');
    else if (f.pilot?.stage === 'measurement') hits.add('directorMeter');
    else if (f.pilot?.stage === 'quota') hits.add('directorLimit');
    else if (f.quota && (!f.wake || s.flight.view.level === 'limited')) hits.add('quota');
    else if (f.wake) hits.add(f.hold || 'wake');
    if (s.flight?.wakeReview) hits.add('wakeReview');
    if (f.confirming) hits.add('confirming');
    if (f.tool) hits.add('tool');
    if (f.issue) {
      const status = s.checks[0].status;
      if (status === 'failed') hits.add('validation');
      else if (status === 'stale') hits.add('testStale');
      else if (['error', 'incomplete', 'interrupted'].includes(status)) hits.add('testError');
    }
    const { review, gap } = f;
    if (review?.kind === 'ReviewFailed') hits.add('reviewFailed');
    if (gap.blocked) hits.add('criteria');
    else if (gap.stale) hits.add('criteriaStale');
    if (s.director?.needsReview && !f.approval && !f.failed && !f.stopped) hits.add('director');
    if (s.coach?.result?.decision === 'human') hits.add('human');
    // Only the next actionable step for a given proposal belongs in the queue.
    if (run && !run.archived && !run.applied) {
      if (run.status === 'failed') hits.add('delegateFailure');
      else if (run.status === 'running' && run.team && run.awaiting) hits.add('assignment');
      else if (run.status === 'ready') {
        if (run.stale) hits.add('stale');
        else if (run.verdict === 'block' || !run.patchOK) hits.add('blocked');
        else if (run.verdict !== 'clear') hits.add('decision');
        else if (!f.checking) hits.add(O.gate(s, run) ? 'comparison' : 'proposal');
      }
    }
    return order.filter((id) => hits.has(id));
  }
  function queue(items) {
    // A changing project name, delta or arrival order of signals must not reorder
    // ties. Keep the project list's stable order within each category.
    const projects = new Map();
    const deadlines = new Map();
    const codex = new Set();
    for (const item of items) {
      if (
        typeof item?.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) ||
        !Array.isArray(item.signals)
      )
        continue;
      if (!projects.has(item.id)) {
        projects.set(item.id, new Set());
        if (item.provider === 'codex') codex.add(item.id);
        if (
          item.provider === 'codex' &&
          item.active &&
          item.pulse?.phase === 'approval' &&
          timestamp(item.permissionUntil)
        )
          deadlines.set(item.id, item.permissionUntil);
      }
      const ids = projects.get(item.id);
      for (const id of item.signals)
        if (typeof id === 'string' && Object.hasOwn(catalog, id)) ids.add(id);
    }
    const rows = [];
    for (const id of order) {
      const [level, title, , target] = catalog[id];
      // Timed Codex requests expire even when the project is hidden. Untimed
      // Claude requests retain their original order, as do equal deadlines.
      const peers =
        id === 'approval' && deadlines.size
          ? [...projects].sort(
              ([a], [b]) => (deadlines.get(a) ?? Infinity) - (deadlines.get(b) ?? Infinity)
            )
          : projects;
      for (const [projectId, ids] of peers)
        if (ids.has(id))
          rows.push({
            projectId,
            id,
            level,
            title,
            detail: guidance(id, codex.has(projectId)),
            target,
          });
    }
    return rows;
  }
  // Two folders can have one name. Every list tells them apart the same way.
  function names(items) {
    const plain = (p) => String(p.name).toLowerCase();
    const twice = (p) => items.some((other) => other !== p && plain(other) === plain(p));
    return new Map(
      items.map((p) => [p.id, twice(p) ? '[' + p.id.slice(0, 6) + '] ' + p.name : p.name])
    );
  }
  // What waits for the person, one row for each project: an answer, something
  // that is stuck, a decision, or a turn that ended while they were away. What
  // goes on by itself waits for nobody. The rail puts them in their order,
  // together with the sessions that run beside the projects.
  const asks = { approval: 'ask', account: 'stuck', stopped: 'stuck', wakeMissed: 'stuck' };
  const kind = (signal) => asks[signal] || 'decide';
  function waits(items, all) {
    const called = names(items);
    return items.flatMap((item) => {
      const { id, pulse: at = {} } = item;
      const row = { id: 'p:' + id, project: id, name: called.get(id) };
      const last = timestamp(at.lastAt);
      const rows = order
        .filter((key) => item.signals?.includes(key) && lane({ id: key }) === 'decide')
        .map((signal) => ({
          ...row,
          kind: kind(signal),
          signal,
          text: catalog[signal][1],
          // The record ends with these. Since when the others wait it does not say.
          since: ['approval', 'stopped'].includes(signal) ? last : 0,
          ...(signal === 'approval' && item.asked ? { asked: item.asked } : {}),
          ...(signal === 'approval' && timestamp(item.permissionUntil)
            ? { until: item.permissionUntil }
            : {}),
        }));
      // all: also what stands behind the first one, for who keeps their time.
      if (rows.length) return all ? rows : rows.slice(0, 1);
      const ended = item.active && at.phase === 'ready' && item.delta > 0 && at.turns > 0;
      const alone = item.pilot || !['off', ...inactiveFlight].includes(at.flight);
      return ended && !alone ? { ...row, kind: 'done', text: '턴이 끝났습니다', since: last } : [];
    });
  }
  const asked = (s) => s.events?.findLast((e) => e.kind === 'PermissionRequest' && belongs(e, s))?.seq;
  function entry(id, s, run, away, now) {
    const f = facts(s, now);
    const ids = signalIds(s, run, f);
    const activity = pulse(s, run, away, f.hold);
    return {
      id,
      name: s.name,
      ...(s.provider === 'codex' ? { provider: 'codex' } : {}),
      ...(['work', 'personal', 'unset'].includes(s.routing?.scope) ? { scope: s.routing.scope } : {}),
      ...(['company', 'personal', 'unknown'].includes(s.routing?.kind)
        ? { actor: s.routing.kind }
        : {}),
      ...primary(s, run, f, ids),
      // The number of its record tells one request from the next.
      ...(f.approval && asked(s) ? { asked: count(asked(s), Number.MAX_SAFE_INTEGER) } : {}),
      ...(f.approval && s.provider === 'codex' && timestamp(s.pendingPermissionUntil)
        ? { permissionUntil: s.pendingPermissionUntil }
        : {}),
      ...(f.pilot ? { pilot: f.pilot } : {}),
      ...(ids.length ? { signals: ids } : {}),
      pulse: activity,
      count: s.tasks?.length || 0,
      active: !!s.active,
      briefing: s.coach?.status === 'working' || !!s.director?.busy,
      delta: Number.isSafeInteger(away) ? Math.max(0, s.seq - Math.max(away, s.read || 0)) : 0,
      reserved:
        count(s.remaining, 5) +
        count(s.coach?.remaining, 3) +
        Number(!!s.coach?.investigation) +
        // The unused allowance stays on the receipt when no follow-up can run.
        (f.pilot?.returning
          ? 0
          : Math.max(activity.remaining, s.director?.armed ? f.pilot.left : 0) + activity.wakesLeft),
    };
  }
  const editTools = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
  const phases = ['idle', 'started', 'checking', 'ready', 'busy', 'approval', 'failed', 'ending'];
  const runningFlight = ['armed', 'active', 'cooldown', 'parking', 'parked', 'waking'];
  const inactiveFlight = ['hold', 'saved', 'error'];
  const count = (n, max) => (Number.isSafeInteger(n) && n >= 0 && n <= max ? n : 0);
  function delegation(run) {
    if (run?.status !== 'running' || run.archived || run.applied || run.reference)
      return { team: 'none', workers: 0 };
    if (run.team && run.awaiting) return { team: 'assignment', workers: 0 };
    let workers = 0;
    for (const key of ['plan', 'build', 'audit', 'verify', 'decide']) {
      const task = run.nodes?.[key];
      if (task?.state !== 'running') continue;
      // During fan-out, build is a container for workers, not another invocation.
      if (key === 'build' && run.team && Array.isArray(task.sessions))
        workers += task.sessions.filter((x) => x.state === 'running').length;
      else workers++;
    }
    return { team: run.team ? 'team' : 'solo', workers };
  }
  // Peers receive counters and fixed enums only. Check the journal's coverage
  // before filtering nested and other-provider events, which also consume seqs.
  function pulse(s, run, away, hold) {
    const through = count(s.seq, Number.MAX_SAFE_INTEGER);
    const since = Math.max(count(s.read, through), count(away, through));
    const seen = new Set();
    const stats = { turns: 0, edits: 0, failures: 0, reviews: 0 };
    let last = 0,
      lastAt = null,
      retained = 0;
    for (const e of s.events || []) {
      const seq = count(e?.seq, through);
      if (!seq || seen.has(seq)) continue;
      seen.add(seq);
      if (seq > since) retained++;
      if (!belongs(e, s)) continue;
      if (seq > last) {
        last = seq;
        lastAt = count(e.time, 8640000000000000) || null;
      }
      if (seq > since) contribute(stats, e);
    }
    const f = s.flight;
    const armed = f?.armed === true && runningFlight.includes(f.status);
    const flight = armed
      ? hold || (f.confirming === true ? 'confirming' : f.status)
      : inactiveFlight.includes(f?.status)
        ? f.status
        : 'off';
    return {
      phase: s.inputBlocked
        ? 'held'
        : phases.includes(s.phase) && (s.active || s.phase !== 'approval')
          ? s.phase
          : 'unknown',
      lastAt,
      ...stats,
      partial: retained < through - since,
      helpers: (s.helpers || []).filter((h) => h.status === 'running').length,
      ...delegation(run),
      flight,
      remaining: armed ? count(f.remaining, 12) : 0,
      wakesLeft: armed ? count(f.wakesLeft, 3) : 0,
      checking: s.checks?.[0]?.status === 'running',
      ...(['parking', 'parked', 'cooldown'].includes(flight) && timestamp(f.wakeAt)
        ? { wakeAt: f.wakeAt }
        : {}),
    };
  }
  function contribute(types, e) {
    if (e.kind === 'PostToolUse' && editTools.includes(e.tool)) types.edits++;
    if (['PostToolUseFailure', 'StopFailure', 'ReviewFailed'].includes(e.kind)) types.failures++;
    if (e.kind === 'Stop') types.turns++;
    if (e.kind === 'ReviewDone') types.reviews++;
  }
  function summarize(rows, count) {
    const types = { edits: 0, failures: 0, turns: 0, reviews: 0 };
    for (const e of rows) {
      if (e.nested) continue;
      contribute(types, e);
    }
    return { count, partial: rows.length < count, ...types };
  }
  function changes(s, since) {
    return summarize(
      s.events.filter((e) => e.seq > since),
      Math.max(0, s.seq - since)
    );
  }

  // Historical signals only. A permission request has no recorded decision, and a finished
  // check has no verdict in its event. Neither can be reconstructed from today's state.
  const milestones = {
    Started: ['터미널 시작', '세션 연결 확인', 'term'],
    SessionStart: ['세션 연결', '대화 시작', 'term'],
    UserPromptSubmit: ['요청 전달', '새 턴 시작', 'monitor'],
    PermissionRequest: ['권한 요청', '현재 요청 상태 확인', 'term', 'warn'],
    PermissionDenied: ['동작 거부', '자동 모드가 막은 동작 확인', 'term', 'warn'],
    Interrupt: ['작업 중단', '마지막 응답 확인', 'term', 'warn'],
    SubagentStart: ['하위 에이전트 시작', '병렬 작업', 'monitor'],
    SubagentStop: ['하위 에이전트 종료', '결과 확인', 'monitor'],
    PreCompact: ['대화 압축 시작', '맥락 정리', 'monitor'],
    PostCompact: ['대화 압축 완료', '목표와 진행 지점 대조', 'monitor'],
    Stop: ['턴 종료', '마지막 응답 확인', 'monitor'],
    StopFailure: ['턴 오류', '중단 원인 확인', 'term', 'danger'],
    SessionEnd: ['세션 종료', '마지막 기록 확인', 'term'],
    Closed: ['직접 종료', '다음 작업 확인', 'term'],
    Exited: ['프로세스 종료', '마지막 출력 확인', 'term', 'warn'],
    CheckStarted: ['복사본 검증 시작', '검증 범위 확인', 'validation'],
    CheckFinished: ['복사본 검증 종료', '실제 판정 확인', 'validation'],
    CheckChanged: ['검증 범위 변경', '기존 결과 재확인', 'validation', 'warn'],
    CheckReviewed: ['검증 결과 확인 표시', '최근 검증 기록', 'validation'],
    ReviewStarted: ['보조 작업 시작', '독립 세션', 'review'],
    ReviewDone: ['보조 작업 완료', '검토 결과 확인', 'review', 'good'],
    ReviewFailed: ['보조 작업 오류', '오류 원인 확인', 'review', 'danger'],
    ReviewCancelled: ['보조 작업 취소', '진행 내역 확인', 'review', 'warn'],
    Armed: ['편집 후 검토 예약', '예약 상태 확인', 'monitor'],
    Disarmed: ['검토 예약 해제', '남은 예약 확인', 'monitor'],
    Limits: ['자동화 설정 변경', '호출 한도와 적용 조건 확인', 'monitor', 'warn'],
    Restored: ['원본 복구', '변경 내용 재확인', 'board', 'warn'],
    Note: ['판단 기록 추가', '기록에서 내용 확인', 'log'],
  };
  function milestone(e) {
    if (e.kind === 'Criterion') {
      const label =
        typeof e.action === 'string' && Object.hasOwn(C.actions, e.action)
          ? C.actions[e.action]
          : '완료 기준 변경';
      const warn = ['blocked', 'stale'].includes(e.action);
      return [label, '완료 조건과 근거 확인', 'criteria', warn ? 'warn' : 'neutral'];
    }
    if (e.kind === 'PostToolUse' || e.kind === 'PostToolUseFailure') {
      const label = editTools.includes(e.tool)
        ? '파일 편집'
        : ['Bash', 'PowerShell'].includes(e.tool)
          ? '명령 실행'
          : ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'].includes(e.tool)
            ? '자료 탐색'
            : '도구 실행';
      if (e.kind === 'PostToolUseFailure')
        return [label + ' 실패', '실패 출력과 후속 결과 대조', 'monitor', 'danger'];
      if (e.recheck > 0) return [label, '완료 기준 재확인 필요', 'criteria', 'warn'];
      return [label, editTools.includes(e.tool) ? '변경 범위 확인' : '실행 내역 확인', 'monitor'];
    }
    return typeof e.kind === 'string' && Object.hasOwn(milestones, e.kind) ? milestones[e.kind] : null;
  }
  function digest(s, since, through = s.seq) {
    const end = Number.isSafeInteger(through) ? Math.max(0, Math.min(s.seq, through)) : 0;
    const start = Number.isSafeInteger(since) ? Math.max(0, since) : end;
    const rows = s.events.filter((e) => Number.isSafeInteger(e.seq) && e.seq > start && e.seq <= end);
    const groups = [];
    for (const e of rows) {
      if (e.nested) continue;
      const kind = milestone(e);
      if (!kind) continue;
      const [label, hint, target, tone = 'neutral'] = kind;
      const detail = (e.provider === 'codex' ? 'Codex · ' : '') + hint;
      const prev = groups.at(-1);
      if (prev?.label === label && prev.detail === detail && prev.seq + 1 === e.seq) prev.size++;
      else groups.push({ label, detail, target, tone, size: 1 });
      const group = groups.at(-1);
      group.seq = e.seq;
      group.at =
        Number.isSafeInteger(e.time) && e.time > 0 && e.time <= 8640000000000000 ? e.time : null;
    }
    // Preserve context and one of each kind of alert even during a long burst of errors.
    const priority = { danger: 3, warn: 2, good: 1, neutral: 0 };
    const pinned = new Set([
      groups.at(-1),
      groups.findLast((g) => g.tone === 'warn'),
      groups.findLast((g) => g.tone === 'danger'),
    ]);
    const rank = (g) => (pinned.has(g) ? 4 : priority[g.tone]);
    const steps = groups
      .sort((a, b) => rank(b) - rank(a) || b.seq - a.seq)
      .slice(0, 7)
      .sort((a, b) => a.seq - b.seq)
      .map(({ size, label, ...step }) => ({
        ...step,
        label: size > 1 ? label + ' ' + size + '회' : label,
      }));
    return {
      ...summarize(rows, Math.max(0, end - start)),
      steps,
      omitted: groups.length - steps.length,
    };
  }

  // An item has no executable form. Finishing it is a local acknowledgement only.
  function field(v, max) {
    if (
      typeof v !== 'string' ||
      v.length > max ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(v)
    )
      throw Error('입력 길이 또는 제어 문자를 확인하세요.');
    return v.trim().replace(/\s+/g, ' ');
  }
  function clean(t) {
    const title = field(t.title, 140);
    if (
      !title ||
      !/^[a-z0-9-]{1,50}$/.test(t.id) ||
      typeof t.id !== 'string' ||
      typeof t.waiting !== 'boolean' ||
      !Number.isSafeInteger(t.seq) ||
      t.seq < 0 ||
      !Number.isSafeInteger(t.at) ||
      t.at < 0
    )
      throw Error('업무 기록을 확인하세요.');
    return {
      id: t.id,
      title,
      reason: field(t.reason, 280),
      waiting: t.waiting,
      seq: t.seq,
      at: t.at,
    };
  }
  function restore(rows = []) {
    if (!Array.isArray(rows) || rows.length > 24 || new Set(rows.map((i) => i.id)).size !== rows.length)
      throw Error('업무 기록을 확인하세요.');
    return rows.map(clean);
  }
  function modify(s, command, createId, now = Date.now()) {
    const tasks = restore(s.tasks);
    const { op, id } = command;
    const i = tasks.findIndex((t) => t.id === id);
    if (op === 'add') {
      if (tasks.length >= 24) throw Error('업무를 완료하거나 정리한 뒤 추가하세요. 최대 24건입니다.');
      tasks.unshift(clean({ ...command, id: createId(), seq: s.seq, at: now }));
    } else {
      if (i < 0) throw Error('이미 변경된 항목입니다. 목록을 다시 확인하세요.');
      const [item] = tasks.splice(i, 1);
      if (op === 'edit') tasks.splice(i, 0, clean({ ...command, id, seq: s.seq, at: now }));
      else if (op === 'first') tasks.unshift({ ...item, waiting: false });
      else if (op === 'done') return { tasks, message: '업무 완료 · ' + item.title };
      else if (op !== 'remove') throw Error('알 수 없는 업무 동작입니다.');
    }
    return { tasks };
  }
  return {
    attention: (s, run, now) => primary(s, run, facts(s, now)),
    signals: (s, run, now) => signalIds(s, run, facts(s, now)),
    unreadReview,
    turnFailure,
    queue,
    lane,
    lanes,
    waits,
    kind,
    names,
    entry,
    pulse: (s, run, away) => pulse(s, run, away, R.cooldownHold(s.flight)),
    pilotLabel,
    limit,
    changes,
    digest,
    modify,
    restore,
  };
});
