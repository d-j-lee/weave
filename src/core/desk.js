// Pure, local projections. A row can navigate to a source, never authorize an action.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('./criteria.js'),
      require('./oversight.js'),
      require('./worklist.js')
    );
  else root.WeaveDesk = build(root.WeaveCriteria, root.WeaveChecks, root.WeaveWork);
})(globalThis, (criteria, checks, work) => {
  'use strict';
  // The public signal owns the decision and destination. Enrich it only in
  // the owning view, where original evidence and local progress are available.
  function queue(s, run, analysis) {
    const signals = work.signals(s, run);
    const rows = work.queue([{ id: 'local', signals }]);
    const r = run?.archived || run?.applied ? null : run;
    const check = s.checks?.[0];
    const test = () => ({
      id: 'test',
      origin: check.runId ? '변경안 비교' : '로컬 테스트',
      title: checks.summary(check),
      detail: checks.scope(s, check) || '검증 범위와 종료 상태를 확인하세요.',
    });
    const terminal = !signals.includes('approval') && analysis?.code === 'risk';
    const clue = () => ({
      id: 'terminal',
      level: 'risk',
      origin: '터미널 단서',
      title: analysis.title,
      detail: analysis.values
        ? '기대 ' +
          analysis.values.expected +
          ' · 실제 ' +
          analysis.values.received +
          ' · 원문에서 대조하세요.'
        : '출력에서 관찰한 단서입니다. 실제 검증 결과와 대조하세요.',
      target: analysis.target != null ? 'evidence' : 'term',
    });
    const entries = rows.map(({ id, level, title, detail, target }) => {
      const row = { id, signal: id, level, title, detail, target, origin: '핵심 세션' };
      if (id === 'approval')
        return {
          ...row,
          title: '권한 요청을 직접 확인하세요',
          detail: s.pendingPermission
            ? '권한 검토에서 요청 범위와 남은 시간을 확인하세요.'
            : '실행 대상과 요청 범위를 터미널에서 확인합니다.',
        };
      if (id === 'failed')
        return { ...row, id: 'environment', origin: '실행 환경', title: '세션 연결 점검' };
      if (id === 'assignment')
        return {
          ...row,
          origin: 'Claude 지휘',
          title: '구현 배정 승인 대기',
          detail:
            r.names.length +
            '개 파일 · ' +
            r.nodes.plan.data.assignments.length +
            '개 구현 세션 · 전송 전 확인',
        };
      if (target === 'flight')
        return {
          ...row,
          id: id === 'quota' || id === 'wake' ? 'usage' : id,
          origin: '세션 오토파일럿',
          detail: id === 'quota' ? s.flight.view.why || detail : detail,
        };
      if (target === 'director') return { ...row, origin: '프로젝트 오토파일럿' };
      if (target === 'validation') return { ...row, ...test() };
      // A local excerpt is a direct link into this turn, not a second failure.
      if (id === 'tool' && terminal && analysis.target != null) return { ...row, ...clue() };
      if (id === 'reviewFailed') return { ...row, origin: '보조 에이전트' };
      if (id === 'human') return { ...row, origin: 'AI 브리핑' };
      if (target === 'board')
        return {
          ...row,
          id: 'review',
          origin: r.team ? '멀티 세션 협업' : '위임 검토',
          detail: 'v' + r.round + ' · ' + (r.repairHeld || checks.gate(s, r) || detail),
        };
      if (target === 'criteria') {
        const gap = criteria.summary(s);
        return {
          ...row,
          id: 'criteria',
          origin: '완료 기준',
          title: gap.blocked
            ? '막힌 기준 ' + gap.blocked + '건'
            : '근거 재확인 ' + gap.stale + '건',
          detail: gap.text,
        };
      }
      return row;
    });
    if (terminal && !signals.includes('tool')) entries.push(clue());
    if (check?.status === 'running')
      entries.push({ ...test(), level: 'info', target: 'validation' });
    if (r?.status === 'running' && !r.awaiting)
      entries.push({
        id: 'running',
        level: 'info',
        origin: r.team ? '멀티 세션 협업' : '위임 검토',
        title: 'v' + r.round + ' 진행 중',
        detail: progress(r).text,
        target: 'board',
      });
    // Keep time-sensitive permissions and assignments ahead of local details.
    const rank = (e) => {
      if (e.id === 'approval') return 0;
      if (e.id === 'account' || e.id === 'environment') return 1;
      if (e.id === 'assignment') return 2;
      if (e.target === 'flight') return e.level === 'info' ? 8 : 3;
      if (e.target === 'director' && e.level === 'risk') return 3;
      if (e.id === 'test') return 4;
      if (e.id === 'terminal' || e.id === 'tool') return 5;
      if (e.id === 'review' || e.id === 'reviewFailed') return 6;
      if (e.id === 'running') return 9;
      return 7;
    };
    return entries.sort((a, b) => rank(a) - rank(b));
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
