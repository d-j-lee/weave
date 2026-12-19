// User decisions only. Output, tool success, or the contents of a file cannot confirm a criterion.
(function (root, build) {
  if (typeof module === 'object') module.exports = build(require('./oversight.js'));
  else root.WeaveCriteria = build(root.WeaveChecks);
})(globalThis, function (O) {
  'use strict';
  const limit = 8;
  const labels = { pending: '미확인', blocked: '막힘', verified: '확인', stale: '재확인' };
  const actions = {
    add: '완료 기준 추가',
    edit: '완료 기준 수정',
    remove: '완료 기준 삭제',
    verified: '기준 확인 기록',
    blocked: '막힌 기준 기록',
    pending: '기준 다시 열기',
    stale: '기존 근거 재확인 필요',
  };
  const reasons = {
    edit: '편집 도구 사용',
    command: '명령 실행 후 변경 범위 미확인',
    patch: '패치 적용 또는 되돌리기',
    goal: '작업 목표 변경',
    test: '연결한 테스트 또는 코드 변경',
    file: '연결한 파일 또는 Git 기준 변경',
    unavailable: '연결한 파일을 대조할 수 없음',
    blind: 'Hooks 없이 세션 시작',
  };
  function ensure(ok, message = '완료 기준 기록을 확인하세요.') {
    if (!ok) throw Error(message);
  }
  function clean(value, n) {
    ensure(
      typeof value === 'string' &&
        value.length <= n &&
        !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value),
      '입력 길이와 제어 문자를 확인하세요.'
    );
    return value.trim().replace(/\s+/g, ' ');
  }
  function restore(rows = [], seq = Number.MAX_SAFE_INTEGER) {
    ensure(Array.isArray(rows) && rows.length <= limit);
    const ids = new Set(),
      names = new Set();
    return rows.map((c) => {
      ensure(c && typeof c.id === 'string' && /^[a-z0-9-]{1,50}$/.test(c.id) && !ids.has(c.id));
      const title = clean(c.title, 140),
        note = clean(c.note, 320);
      ensure(title && !names.has(title), '서로 다른 완료 기준을 입력하세요.');
      names.add(title);
      ids.add(c.id);
      ensure(typeof c.status === 'string' && Object.hasOwn(labels, c.status));
      ensure(c.status === 'pending' || note, '확인 근거나 막힌 이유를 적어 주세요.');
      ensure(
        Number.isSafeInteger(c.at) &&
          c.at >= 0 &&
          Number.isSafeInteger(c.seq) &&
          c.seq >= 0 &&
          c.seq <= seq
      );
      const out = { id: c.id, title, status: c.status, note, at: c.at, seq: c.seq };
      if (c.status === 'stale') {
        ensure(typeof c.reason === 'string' && Object.hasOwn(reasons, c.reason));
        out.reason = c.reason;
      }
      if (c.proof !== undefined) {
        const p = c.proof;
        ensure(
          ['verified', 'stale'].includes(c.status) &&
            !c.source &&
            p &&
            typeof p.id === 'string' &&
            /^[a-z0-9-]{1,64}$/.test(p.id) &&
            Number.isSafeInteger(p.time) &&
            p.time > 0 &&
            Number.isInteger(p.total) &&
            p.total > 0 &&
            p.total <= 500 &&
            O.digest(p.revision)
        );
        out.proof = {
          id: p.id,
          revision: p.revision,
          names: O.files(p.names),
          time: p.time,
          total: p.total,
        };
      }
      if (c.source !== undefined) {
        const f = c.source;
        ensure(
          ['verified', 'stale'].includes(c.status) &&
            f &&
            typeof f.name === 'string' &&
            f.name.length <= 200 &&
            f.name &&
            typeof f.revision === 'string' &&
            /^[a-f0-9]{64}$/.test(f.revision)
        );
        out.source = { name: f.name, revision: f.revision };
      }
      return out;
    });
  }
  function modify(s, cmd, createId, source, now = Date.now()) {
    const rows = restore(s.criteria, s.seq);
    ensure(
      cmd && cmd.seq === s.seq && cmd.goal === s.goal,
      '작업 상태가 바뀌었습니다. 최신 근거를 확인하고 다시 시도하세요.'
    );
    const { op, id } = cmd;
    const i = rows.findIndex((c) => c.id === id);
    const base = { at: now, seq: s.seq + 1, status: 'pending', note: '' };
    if (op === 'add') {
      ensure(rows.length < limit, '완료 기준은 최대 8개입니다.');
      rows.push({ ...base, id: createId(), title: cmd.title });
    } else {
      ensure(i >= 0, '이미 변경된 기준입니다.');
      const title = rows[i].title;
      if (op === 'remove') rows.splice(i, 1);
      else if (op === 'edit') rows[i] = { ...base, id, title: cmd.title };
      else {
        ensure(['pending', 'blocked', 'verified'].includes(op));
        const next = { ...base, id, title, status: op, note: cmd.note };
        if (op === 'verified' && cmd.source != null) {
          ensure(
            source && source.name === cmd.source.name && source.revision === cmd.source.revision,
            '파일 기준이 바뀌었습니다. 다시 대조한 뒤 확인하세요.'
          );
          next.source = source;
        }
        if (op === 'verified' && cmd.proof != null) {
          ensure(!cmd.source && source?.id === cmd.proof, '검증 근거가 일치하지 않습니다.');
          next.proof = source;
        }
        rows[i] = next;
      }
    }
    return restore(rows, s.seq + 1);
  }
  function reasonFor(e) {
    if (!['PostToolUse', 'PostToolUseFailure'].includes(e.kind)) return '';
    if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(e.tool)) return 'edit';
    if (['Bash', 'PowerShell', ''].includes(e.tool || '')) return 'command';
    return '';
  }
  // The reason is retained independently of the journal's 300-event window.
  function invalidate(rows, reason) {
    let changed = false;
    const result = rows.map((c) => {
      if (c.status !== 'verified') return c;
      const why = typeof reason === 'function' ? reason(c) : reason;
      if (!why) return c;
      ensure(Object.hasOwn(reasons, why));
      changed = true;
      return { ...c, status: 'stale', reason: why };
    });
    return changed ? result : rows;
  }
  function summary(s) {
    const rows = s?.criteria || [],
      count = { pending: 0, blocked: 0, verified: 0, stale: 0 };
    for (const c of rows) count[c.status]++;
    const total = rows.length;
    const first = ['blocked', 'stale', 'pending']
      .map((k) => rows.find((c) => c.status === k))
      .find(Boolean);
    const complete = total > 0 && count.verified === total;
    const hold = count.blocked
      ? '막힌 기준이 있습니다.'
      : count.stale
        ? '이전 근거를 다시 확인하세요.'
        : complete
          ? '등록한 기준을 모두 확인했습니다.'
          : '';
    const text = [
      count.verified + '/' + total + ' 확인',
      ...['blocked', 'stale', 'pending']
        .filter((k) => count[k])
        .map((k) => labels[k] + ' ' + count[k]),
    ].join(' · ');
    return { ...count, first, total, complete, hold, text };
  }
  // For a local handoff, or an explicit user-selected excerpt. Evidence notes and paths stay local.
  function outline(s) {
    const a = summary(s);
    if (!a.total) return '';
    return [
      '완료 기준 · ' + a.text,
      ...s.criteria.map(
        (c) =>
          '[' + labels[c.status] + '] ' + c.title + (c.reason ? ' (' + reasons[c.reason] + ')' : '')
      ),
    ].join('\n');
  }
  return {
    labels,
    actions,
    reasons,
    limit,
    restore,
    modify,
    reasonFor,
    invalidate,
    summary,
    outline,
  };
});
