// Read-only, owner-local relationships. Keys identify places in this snapshot,
// never a resource that another renderer can open or an authority to act.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('./criteria.js'),
      require('./oversight.js'),
      require('./mission.js')
    );
  else root.WeaveEvidence = build(root.WeaveCriteria, root.WeaveChecks, root.WeaveMission);
})(globalThis, (C, O, M) => {
  'use strict';
  // Only recorded attachments can carry the impact of a check back to a criterion.
  const relations = {
    requires: ['goal', 'criterion', '완료 기준'],
    records: ['criterion', 'proof', '연결한 테스트'],
    cites: ['criterion', 'file', '연결한 파일'],
    matches: ['proof', 'check', '당시 검증'],
    compares: ['proposal', 'check', '비교 검증'],
    considers: ['goal', 'decision', '진행 판단'],
    lists: ['goal', 'task', '프로젝트 할 일'],
    delegates: ['goal', 'proposal', '같은 프로젝트'],
    permission: ['decision', 'permission', '권한 확인'],
    interruption: ['decision', 'recovery', '중단 기록'],
    capacity: ['decision', 'quota', '호출 여유'],
    review: ['decision', 'proposal', '위임 검토'],
    verify: ['decision', 'check', '결과 확인'],
    revisit: ['decision', 'criterion', '기준 확인'],
    remaining: ['decision', 'task', '남은 업무'],
  };
  const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(id);
  const single = (rows, id) => validId(id) && rows.filter((row) => row.id === id).length === 1;
  function validEdge(byId, from, to, kind) {
    if (!Object.hasOwn(relations, kind)) return false;
    const [source, target] = relations[kind];
    return byId.get(from)?.kind === source && byId.get(to)?.kind === target;
  }

  function validProof(p) {
    return (
      validId(p.id) &&
      O.digest(p.revision) &&
      Number.isSafeInteger(p.time) &&
      p.time > 0 &&
      Number.isInteger(p.total) &&
      p.total > 0 &&
      p.total <= 500 &&
      Array.isArray(p.names) &&
      p.names.length > 0 &&
      p.names.length <= 8 &&
      p.names.every((name) => typeof name === 'string' && !!name) &&
      new Set(p.names).size === p.names.length
    );
  }

  // Validation.proof captures the candidate digest, even when the original
  // digest is different. A new run over the same bytes cannot stand in for it.
  function matches(proof, row) {
    return (
      ['passed', 'stale'].includes(row.status) &&
      proof.revision === row.target &&
      proof.time === row.time &&
      proof.total === row.result?.total &&
      O.supportsPass(row) &&
      Array.isArray(row.names) &&
      proof.names.length === row.names.length &&
      proof.names.every((name, i) => name === row.names[i])
    );
  }

  function verification(s, row, index) {
    const latest = index === 0;
    const label =
      (latest ? '최근 ' : '이전 ' + index + ' · ') + (row.runId ? '변경안 비교' : '작업 파일 검증');
    const detail = [
      latest ? O.scope(s, row) : '이전 실행 기록',
      row.reviewed === true && '검토 표시만 반영',
      latest && row.status === 'passed' && s.testMatch === 'target' && '완료 기준은 직접 확인',
    ];
    const tone = ['failed', 'error'].includes(row.status)
      ? 'risk'
      : row.status === 'passed'
        ? latest && s.testMatch === 'target'
          ? 'ok'
          : 'neutral'
        : row.status === 'running'
          ? 'neutral'
          : 'warn';
    return [
      label,
      O.summary(row),
      detail.filter(Boolean).join(' · ') || '선택한 파일의 사본 기준',
      tone,
    ];
  }

  function proposal(s, run, comparison) {
    if (run.status === 'failed') return ['위임 중단', '실패한 단계를 확인하세요.', 'risk'];
    if (run.status === 'cancelled') return ['취소', '위임이 중단됐습니다.', 'neutral'];
    if (run.status === 'running')
      return run.awaiting
        ? ['배정 확인', '담당 파일과 전송 범위를 검토하세요.', 'warn']
        : ['진행 중', '위임 결과를 기다립니다.', 'neutral'];
    if (run.stale) return ['원본 재확인', '현재 작업 파일과 검토본을 대조하세요.', 'risk'];
    if (run.applied) return ['적용 기록', '변경 후 작업 파일과 검증 결과를 대조하세요.', 'neutral'];
    if (run.verdict === 'block' || !run.patchOK)
      return ['적용 차단', '검토 의견과 패치 검사 결과를 확인하세요.', 'risk'];
    if (run.verdict !== 'clear') return ['판단 필요', '검토 의견을 대조하세요.', 'warn'];
    if (run.checkId && !comparison)
      return ['비교 재확인', '보관 기록에서 이 변경안의 비교를 확인할 수 없습니다.', 'warn'];
    const gate = O.gate(s, run);
    return gate
      ? ['비교 확인', gate, 'warn']
      : ['최종 검토', '적용 전 원본 대조와 별도 승인이 필요합니다.', 'neutral'];
  }

  function build(s, run, now = Date.now()) {
    const nodes = [],
      edges = [],
      byId = new Map();
    function add(id, kind, label, status, detail, tone, ref) {
      if (byId.has(id)) throw Error('근거 항목이 중복됐습니다.');
      const node = { id, kind, label, status, detail, tone };
      if (ref) node.ref = ref;
      byId.set(id, node);
      nodes.push(node);
      return id;
    }
    function link(from, to, kind) {
      if (!validEdge(byId, from, to, kind)) throw Error('근거를 연결할 수 없습니다.');
      edges.push({ from, to, kind, label: relations[kind][2] });
    }

    const criteria = s.criteria || [],
      checks = s.checks || [],
      tasks = s.tasks || [];
    const gap = C.summary(s);
    add(
      'goal',
      'goal',
      s.goal || '목표 미설정',
      gap.total ? gap.text : '완료 기준 미등록',
      '등록한 기준 중 직접 확인한 항목을 집계합니다.',
      'neutral'
    );
    const checkIds = checks.map((row, i) =>
      add(
        'check-' + (i + 1),
        'check',
        ...verification(s, row, i),
        single(checks, row.id) ? row.id : undefined
      )
    );
    // Deduplication keys stay inside this invocation. Never expose file names,
    // revisions, notes or the identity of the current account in the graph.
    const files = new Map(),
      proofs = new Map();
    const criterionIds = criteria.map((c, i) => {
      const verified = c.status === 'verified',
        stale = c.status === 'stale';
      const detail = stale
        ? c.reason === 'test'
          ? '테스트 또는 선택 파일 재확인'
          : Object.hasOwn(C.reasons, c.reason)
            ? C.reasons[c.reason]
            : '기존 근거를 다시 확인하세요.'
        : verified
          ? '사용자가 확인한 기준입니다.'
          : c.status === 'blocked'
            ? '막힌 이유를 기준에서 확인하세요.'
            : '직접 확인이 필요합니다.';
      const id = add(
        'criterion-' + (i + 1),
        'criterion',
        c.title,
        C.labels[c.status],
        detail,
        verified ? 'ok' : c.status === 'blocked' ? 'risk' : stale ? 'warn' : 'neutral',
        single(criteria, c.id) ? c.id : undefined
      );
      if (stale) byId.get(id).stale = true;
      link('goal', id, 'requires');
      if ((!verified && !stale) || (c.source && c.proof)) return id;
      if (c.source) {
        const { name, revision } = c.source;
        if (typeof name !== 'string' || !name || !O.digest(revision)) return id;
        const key = JSON.stringify([name, revision]);
        if (!files.has(key)) {
          const n = files.size + 1;
          files.set(
            key,
            add(
              'file-' + n,
              'file',
              '연결 파일 ' + n,
              '확인 당시',
              '파일과 Git 기준을 함께 기록했습니다.',
              'neutral'
            )
          );
        }
        link(id, files.get(key), 'cites');
      }
      if (c.proof && validProof(c.proof)) {
        const p = c.proof;
        const key = JSON.stringify([p.id, p.revision, p.names, p.total, p.time]);
        if (!proofs.has(key)) {
          const n = proofs.size + 1;
          const index = checks.findIndex((row) => row.id === p.id);
          const match = index >= 0 && single(checks, p.id) && matches(p, checks[index]);
          const record = add(
            'proof-' + n,
            'proof',
            '테스트 근거 ' + n,
            match ? '기록 일치' : index < 0 ? '보관 목록 밖' : '기록 불일치',
            '확인 당시 테스트 ' +
              p.total +
              '건 · 선택 파일 ' +
              p.names.length +
              '개' +
              (match ? '' : ' · 연결 요약만 표시'),
            match ? 'neutral' : 'warn'
          );
          proofs.set(key, record);
          if (match) link(record, checkIds[index], 'matches');
        }
        link(id, proofs.get(key), 'records');
      }
      return id;
    });
    if (tasks.length) {
      const waiting = tasks.filter((t) => t.waiting).length;
      add(
        'task',
        'task',
        '프로젝트 할 일',
        '남은 일 ' + tasks.length + '건',
        '응답 대기 ' + waiting + '건 · 현재 목표에 속하는지 확인하세요.',
        'neutral'
      );
      link('goal', 'task', 'lists');
    }
    const current =
      run && !run.archived && ['running', 'failed', 'ready', 'cancelled'].includes(run.status);
    if (current) {
      const index =
        single(checks, run.checkId) && validId(run.id)
          ? checks.findIndex((x) => x.id === run.checkId && x.runId === run.id)
          : -1;
      add(
        'proposal',
        'proposal',
        run.team ? '협업 변경안' : '위임 변경안',
        ...proposal(s, run, index >= 0)
      );
      link('goal', 'proposal', 'delegates');
      if (index >= 0) link('proposal', checkIds[index], 'compares');
    }

    const d = s.director,
      a = d?.decision;
    const permission = s.pendingPermission || s.phase === 'approval';
    const error = s.problem || s.phase === 'failed' || s.flight?.status === 'error';
    const first = criterionIds[criteria.indexOf(gap.first)];
    const forecast =
      (d?.armed && d.waiting) || (a?.target === 'limits' && !s.armed && !s.flight?.armed);
    const cap = forecast ? M.capacity(s, d, now) : null;
    const quota =
      cap?.constrained || (s.flight?.enabled && ['limited', 'wait'].includes(s.flight.view?.level));
    let target;
    if (permission || error || d?.interruption || quota || a || d?.needsReview) {
      // Project the current decision without private model advice. Historical
      // references are resolved separately against the same snapshot by DecisionPath.
      const [status, detail, tone] = error
        ? ['상태 점검', '세션 연결과 진행 기록을 확인하세요.', 'risk']
        : permission || d?.interruption || a?.consensus || d?.needsReview
          ? ['직접 확인', '개입이 필요한 항목을 검토하세요.', 'warn']
          : a?.action === 'complete' && gap.complete
            ? ['기준 확인', '등록한 기준을 모두 확인했습니다.', 'neutral']
            : ['현재 판단', '자동 진행 조건과 세션 상태를 확인하세요.', 'neutral'];
      add('decision', 'decision', '진행 판단', status, detail, tone);
      link('goal', 'decision', 'considers');
      if (permission) {
        const expired =
          Number.isSafeInteger(s.pendingPermissionUntil) &&
          s.pendingPermissionUntil > 0 &&
          s.pendingPermissionUntil <= now;
        add(
          'permission',
          'permission',
          '세션 권한',
          expired ? '요청 기한 경과' : '요청 대기',
          '터미널에서 작업과 대상 범위를 직접 확인하세요.',
          'risk'
        );
        link('decision', 'permission', 'permission');
      }
      if (d?.interruption) {
        add(
          'recovery',
          'recovery',
          '위임 중단',
          '결과 미확인',
          '이전 실행 권한은 해제됐습니다. 중단 당시 기록을 대조하세요.',
          'risk'
        );
        link('decision', 'recovery', 'interruption');
      }
      if (quota) {
        const status =
          cap?.limit === 0
            ? '자동 호출 꺼짐'
            : cap?.left === 0
              ? '프로젝트 한도 소진'
              : cap?.missing
                ? '사용량 재확인'
                : '구독 여유 확인';
        add(
          'quota',
          'quota',
          '자동 호출 한도',
          status,
          cap?.limit === 0
            ? '프로젝트의 자동 호출 상한이 0회입니다.'
            : cap?.left === 0
              ? '최근 24시간의 프로젝트 호출 상한에 도달했습니다.'
              : d?.armed && cap?.beyond
                ? '예상 재확인 시점이 위임 기한 이후입니다.'
                : '다음 요청 전 새 사용량과 호출 여유를 확인하세요.',
          'warn'
        );
        if (cap?.constrained) byId.get('quota').project = true;
        link('decision', 'quota', 'capacity');
        if (a?.target === 'limits' && !s.armed) target = 'quota';
      }
      // The same live target drives both the relationship and the initial selection.
      function point(id, kind) {
        link('decision', id, kind);
        target = id;
      }
      if (a?.target === 'board' && current && !run.applied && run.status !== 'cancelled')
        point('proposal', 'review');
      if (a?.target === 'checks' && O.attention(s)) point(checkIds[0], 'verify');
      if (a?.target === 'tasks' && tasks.length) point('task', 'remaining');
      if (a?.target === 'criteria' && first) point(first, 'revisit');
    }
    const focus =
      (permission && 'permission') ||
      (error && 'decision') ||
      (d?.interruption && 'recovery') ||
      target ||
      (a?.consensus && 'decision') ||
      (current && run.status === 'running' && run.awaiting && 'proposal') ||
      (O.hold(s) && checkIds[0]) ||
      (current && !run.applied && ['ready', 'failed'].includes(run.status) && 'proposal') ||
      ((gap.blocked || gap.stale) && first) ||
      (quota && 'quota') ||
      (d?.needsReview && 'decision') ||
      first ||
      checkIds[0] ||
      (tasks.length && 'task') ||
      'goal';
    return { nodes, edges, focus };
  }

  // Follow only known typed relations. In particular a proposal that references
  // a comparison is not evidence for the criteria that cite that comparison.
  function index(graph, reverse) {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const links = new Map();
    for (const e of graph.edges) {
      if (reverse && !['matches', 'records', 'cites'].includes(e.kind)) continue;
      if (!validEdge(byId, e.from, e.to, e.kind)) continue;
      const id = reverse ? e.to : e.from;
      if (!links.has(id)) links.set(id, []);
      links.get(id).push(e);
    }
    return links;
  }
  function impact(graph, id) {
    if (!graph.nodes.some((n) => n.id === id && ['file', 'proof', 'check'].includes(n.kind))) return [];
    const incoming = index(graph, true);
    const seen = new Set([id]);
    for (const to of seen) for (const e of incoming.get(to) || []) seen.add(e.from);
    return graph.nodes.filter((n) => n.kind === 'criterion' && seen.has(n.id));
  }

  function path(graph, from, to) {
    const outgoing = index(graph, false);
    const paths = new Map([[from, []]]);
    for (const [id, chain] of paths) {
      if (id === to) return chain;
      for (const e of outgoing.get(id) || []) if (!paths.has(e.to)) paths.set(e.to, [...chain, e]);
    }
    return [];
  }
  return { build, impact, path };
});
