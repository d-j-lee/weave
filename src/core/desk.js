// Pure, local projections. A row can navigate to a source, never authorize an action.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(require('./criteria.js'), require('./oversight.js'));
  else root.WeaveDesk = build(root.WeaveCriteria, root.WeaveChecks);
})(globalThis, (criteria, checks) => {
  'use strict';
  function queue(s, run, analysis, flight = s.flight) {
    const entries = [];
    const add = (id, level, origin, title, detail, target) =>
      entries.push({ id, level, origin, title, detail, target });
    const r = run?.archived ? null : run;
    const waiting = s.active && s.phase === 'approval';
    if (waiting)
      add(
        'approval',
        'risk',
        '핵심 세션',
        '권한 요청을 직접 확인하세요',
        '실행 대상과 요청 범위를 터미널에서 확인합니다.',
        'term'
      );
    if (s.problem || s.phase === 'failed')
      add(
        'environment',
        'risk',
        '실행 환경',
        '세션 연결 점검',
        '현재 오류와 연결 상태를 먼저 확인하세요.',
        'term'
      );
    if (r?.team && r.awaiting && r.status === 'running')
      add(
        'assignment',
        'ask',
        'Claude 지휘',
        '구현 배정 승인 대기',
        r.names.length +
          '개 파일 · ' +
          r.nodes.plan.data.assignments.length +
          '개 구현 세션 · 전송 전 확인',
        'board'
      );
    const f = flight;
    if (
      f?.enabled &&
      (['limited', 'wait'].includes(f.view?.level) ||
        (f.armed && ['hold', 'parked', 'error', 'waking'].includes(f.status)))
    )
      add(
        'usage',
        'ask',
        '오토파일럿',
        f.status === 'parked'
          ? '자동 복귀 예약 확인'
          : f.armed
            ? '자동 진행 상태 확인'
            : '구독 잔여량 확인',
        f.note || f.view?.why || '실행 상태와 잔여량을 확인하세요.',
        'flight'
      );
    const check = s.checks?.[0];
    if (check && checks.hold(s))
      add(
        'test',
        check.status === 'running' ? 'info' : 'risk',
        check.runId ? '변경안 비교' : '로컬 테스트',
        checks.summary(check),
        checks.scope(s, check) || '검증 범위와 종료 상태를 확인하세요.',
        'validation'
      );
    if (!waiting && analysis?.code === 'risk')
      add(
        'terminal',
        'risk',
        '터미널 단서',
        analysis.title,
        analysis.values
          ? '기대 ' +
              analysis.values.expected +
              ' · 실제 ' +
              analysis.values.received +
              ' · 원문에서 대조하세요.'
          : '출력에서 관찰한 단서입니다. 실제 검증 결과와 대조하세요.',
        analysis.target != null ? 'evidence' : 'term'
      );
    if (r && !r.applied && ['ready', 'failed'].includes(r.status)) {
      const gate = checks.gate(s, r);
      const title =
        r.status === 'failed'
          ? '위임 작업 중단'
          : r.stale
            ? '원본 변경 감지'
            : r.verdict === 'block' || !r.patchOK
              ? '변경안 적용 차단'
              : r.verdict === 'check'
                ? '직접 판단 필요'
                : gate
                  ? '비교 검증 필요'
                  : '변경안 최종 검토';
      const blocked = !!(r.stale || r.verdict !== 'clear' || !r.patchOK || gate);
      add(
        'review',
        blocked ? 'ask' : 'info',
        r.team ? '멀티 세션 협업' : '위임 검토',
        title,
        'v' + r.round + ' · ' + (r.repairHeld || gate || '검토 근거와 적용 조건을 대조하세요.'),
        'board'
      );
    }
    const gap = criteria.summary(s);
    if (gap.blocked || gap.stale)
      add(
        'criteria',
        'ask',
        '완료 기준',
        gap.blocked ? '막힌 기준 ' + gap.blocked + '건' : '근거 재확인 ' + gap.stale + '건',
        gap.text,
        'criteria'
      );
    if (r?.status === 'running' && !r.awaiting)
      add(
        'running',
        'info',
        r.team ? '멀티 세션 협업' : '위임 검토',
        'v' + r.round + ' 진행 중',
        progress(r).text,
        'board'
      );
    const rank = {
      approval: 0,
      environment: 1,
      assignment: 2,
      usage: 3,
      test: 4,
      terminal: 5,
      review: 6,
      criteria: 7,
      running: 8,
    };
    return entries.sort((a, b) => rank[a.id] - rank[b.id]);
  }
  function progress(run) {
    const nodes = run.nodes;
    const implemented = nodes.build.sessions ||
      nodes.plan.data?.assignments?.map((a) => ({ state: 'waiting', slot: a.slot })) || [
        nodes.build,
      ];
    const stages = [
      { label: '배정', nodes: [nodes.plan] },
      { label: '구현', nodes: implemented },
      { label: '검토', nodes: [nodes.audit, nodes.verify] },
      { label: '종합', nodes: [nodes.decide] },
    ].map((stage) => {
      const states = stage.nodes.map((n) => n.state);
      const done = states.filter((s) => s === 'done').length;
      return {
        label: stage.label,
        done,
        total: states.length,
        state: states.includes('failed')
          ? 'failed'
          : states.includes('cancelled')
            ? 'cancelled'
            : done === states.length
              ? 'done'
              : states.includes('running')
                ? 'running'
                : 'waiting',
      };
    });
    const live = stages.find((s) => s.state === 'running');
    return {
      stages,
      text: run.awaiting
        ? '배정 확인'
        : run.status === 'failed'
          ? '실행 오류'
          : run.status === 'cancelled'
            ? '중단됨'
            : run.status === 'ready'
              ? '검토 종료'
              : live
                ? live.label +
                  ' 중' +
                  (live.total > 1 ? ' · ' + live.done + '/' + live.total + ' 완료' : '')
                : '결과 확인 중',
    };
  }
  // Half-open coordinates refer to the shared original. Only a union of observed
  // hunks is needed. A moved edit, a split edit and a revert must all compare.
  function between(a, b) {
    if (
      !a?.revision ||
      a.revision !== b?.revision ||
      !Array.isArray(a.diffs) ||
      !Array.isArray(b.diffs)
    )
      return null;
    const files = new Map();
    for (const [side, round] of [a, b].entries()) {
      for (const f of round.diffs) {
        if (!f?.name) return null;
        const changes = files.get(f.name) || [];
        if (typeof f.name !== 'string' || !Array.isArray(f.changes)) return null;
        for (const h of f.changes) {
          if (
            !Number.isSafeInteger(h?.start) ||
            h.start < 0 ||
            !Array.isArray(h.old) ||
            !h.old.length ||
            !Array.isArray(h.replacement)
          )
            return null;
          if (
            !Number.isSafeInteger(h.start + h.old.length) ||
            !h.old.every((line) => typeof line === 'string') ||
            !h.replacement.every((line) => typeof line === 'string')
          )
            return null;
          changes.push({ ...h, side, end: h.start + h.old.length });
        }
        files.set(f.name, changes);
      }
    }
    const diffs = [];
    for (const [name, all] of files) {
      const groups = [];
      for (const h of all.sort((l, r) => l.start - r.start)) {
        let group = groups.at(-1);
        if (!group || group.end < h.start) {
          group = { start: h.start, end: h.end, old: [], edits: [[], []] };
          groups.push(group);
        }
        const own = group.edits[h.side];
        if (own.at(-1)?.end > h.start) return null;
        own.push(h);
        for (const [i, line] of h.old.entries()) {
          const offset = h.start - group.start + i;
          if (group.old[offset] !== undefined && group.old[offset] !== line) return null;
          group.old[offset] = line;
        }
        group.end = Math.max(group.end, h.end);
      }
      const offsets = [0, 0],
        blocks = [];
      for (const g of groups) {
        const pos = offsets.map((n) => g.start + n + 1);
        const [before, after] = g.edits.map((edits, i) => {
          let cursor = 0,
            lines = [];
          for (const h of edits) {
            const start = h.start - g.start;
            lines = lines.concat(g.old.slice(cursor, start), h.replacement);
            cursor = start + h.old.length;
            offsets[i] += h.replacement.length - h.old.length;
          }
          return lines.concat(g.old.slice(cursor));
        });
        let start = 0,
          lastA = before.length,
          lastB = after.length;
        while (start < lastA && start < lastB && before[start] === after[start]) start++;
        while (lastA > start && lastB > start && before[lastA - 1] === after[lastB - 1]) {
          lastA--;
          lastB--;
        }
        if (lastA !== start || lastB !== start)
          blocks.push({
            before: before.slice(start, lastA),
            after: after.slice(start, lastB),
            oldLine: pos[0] + start,
            newLine: pos[1] + start,
          });
      }
      if (blocks.length) diffs.push({ name, blocks });
    }
    return diffs;
  }
  // A pin can point only to the exact buffer contents that were pinned.
  function match(groups, source) {
    const same = (g) =>
      g.kind === source.kind &&
      g.lines.length === source.length &&
      g.lines.join('\n') === source.text;
    const list = groups.filter(same);
    return list.length === 1 ? list[0].id : null;
  }
  return { queue, progress, between, match };
});
