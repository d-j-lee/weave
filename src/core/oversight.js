// Project limits, verification summaries and merge eligibility shared by main, UI and preview.
(function (root, build) {
  if (typeof module === 'object') module.exports = build();
  else root.WeaveChecks = build();
})(globalThis, function () {
  'use strict';
  const labels = {
    running: '검증 중',
    interrupted: '예기치 않은 중단',
    cancelled: '중단',
    error: '실행 오류',
    stale: '코드 변경',
    failed: '실패',
    passed: '통과',
    incomplete: '검증 불충분',
  };
  const limits = [0, 1, 3, 5, 10, 20, 50];
  const defaults = () => ({ strict: false, limit: 10, charges: [] });
  const initial = () => ({ policy: defaults(), checks: [] });
  const count = (x) => Number.isInteger(x) && x >= 0 && x <= 500;
  const digest = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
  const id = (x) => typeof x === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(x);
  // Copy checks run on the Node.js the user installed: 24 or any later release.
  // A record keeps the exact version; a comparison still needs one version on both sides.
  const nodeRelease = (x) => {
    const m = typeof x === 'string' && /^(\d{1,4})\.\d{1,6}\.\d{1,6}$/.exec(x);
    return !!m && Number(m[1]) >= 24;
  };
  function verify(ok) {
    if (!ok) throw Error('프로젝트 검증 기록과 자동 호출 한도를 확인하세요.');
  }
  function files(names) {
    verify(
      Array.isArray(names) &&
        names.length >= 1 &&
        names.length <= 8 &&
        new Set(names).size === names.length &&
        names.every(
          (n) =>
            typeof n === 'string' &&
            n.length <= 200 &&
            n &&
            !/[\x00-\x1f\x7f\\:\u202a-\u202e\u2066-\u2069]/.test(n) &&
            !n.split('/').some((x) => !x || x.startsWith('.'))
        )
    );
    return [...names];
  }
  function meta(m) {
    verify(
      m &&
        [0, 1].includes(m.code) &&
        count(m.total) &&
        m.total > 0 &&
        count(m.passed) &&
        count(m.failed) &&
        count(m.skipped) &&
        m.passed + m.failed + m.skipped === m.total &&
        nodeRelease(m.node) &&
        Number.isSafeInteger(m.elapsed) &&
        m.elapsed >= 0
    );
    return {
      total: m.total,
      passed: m.passed,
      failed: m.failed,
      skipped: m.skipped,
      code: m.code,
      node: m.node,
      elapsed: m.elapsed,
    };
  }
  // A stale record may retain a historical test attachment. Check the same
  // measurement contract without changing the record's current status.
  function supportsPass(x) {
    const { before, result, delta } = x;
    if (
      !result ||
      result.code !== 0 ||
      result.passed !== result.total ||
      result.failed ||
      result.skipped
    )
      return false;
    if (!x.runId) return !before && !delta && x.target === x.revision;
    return !!(
      before &&
      delta &&
      before.node === result.node &&
      before.total === result.total &&
      before.code === Number(before.failed > 0) &&
      before.skipped === 0 &&
      delta.fixed === before.failed &&
      delta.missing === 0 &&
      delta.added === 0 &&
      delta.regressed === 0
    );
  }
  function restore(d) {
    const { policy = defaults(), checks = [] } = d;
    verify(
      policy &&
        limits.includes(policy.limit) &&
        typeof policy.strict === 'boolean' &&
        Array.isArray(policy.charges) &&
        policy.charges.length <= 50
    );
    const charges = policy.charges.map((x) => {
      verify(
        x &&
          Number.isSafeInteger(x.time) &&
          x.time > 0 &&
          ['review', 'coach', 'follow', 'turn'].includes(x.kind)
      );
      const entry = { time: x.time, kind: x.kind };
      if (x.kind === 'turn' && ['claude', 'codex'].includes(x.team)) entry.team = x.team;
      return entry;
    });
    verify(Array.isArray(checks) && checks.length <= 8);
    return {
      policy: { strict: policy.strict, limit: policy.limit, charges },
      checks: checks.map((x) => {
        verify(
          x &&
            id(x.id) &&
            Number.isSafeInteger(x.time) &&
            x.time > 0 &&
            digest(x.revision) &&
            digest(x.target) &&
            typeof x.status === 'string' &&
            Object.hasOwn(labels, x.status)
        );
        const names = files(x.names);
        verify(names.includes(x.entry) && (!x.runId || id(x.runId)));
        const out = {
          id: x.id,
          time: x.time,
          names,
          entry: x.entry,
          revision: x.revision,
          target: x.target,
          runId: x.runId || '',
          status: x.status === 'running' ? 'interrupted' : x.status,
        };
        if (x.reviewed === true) out.reviewed = true;
        if (x.before) out.before = meta(x.before);
        if (x.result) out.result = meta(x.result);
        if (x.delta) {
          out.delta = {};
          for (const k of ['fixed', 'regressed', 'added', 'missing']) {
            verify(count(x.delta[k]));
            out.delta[k] = x.delta[k];
          }
        }
        if (out.status === 'passed') {
          const { result } = out;
          verify(result?.code === 0 && result.passed === result.total);
          // A green candidate alone cannot certify a comparison. Keep older
          // partial records readable, but require a new check before reuse.
          if (!supportsPass(out)) {
            out.status = 'incomplete';
            delete out.reviewed;
          }
        }
        return out;
      }),
    };
  }
  function budget(s, now = Date.now()) {
    const p = s.policy || defaults();
    const charges = p.charges.filter((x) => now - x.time < 86400000);
    return {
      limit: p.limit,
      charges,
      left: Math.max(0, p.limit - charges.length),
      strict: p.strict,
    };
  }
  function summary(x) {
    if (!x) return '테스트 미실행';
    const score = (m) => m.passed + '/' + m.total;
    return [
      labels[x.status],
      x.result ? (x.before ? score(x.before) + ' → ' : '') + score(x.result) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  function gate(s, r) {
    if (!r || r.applied || r.archived) return '';
    if (s.checks?.[0]?.status === 'running') return '검증이 끝날 때까지 기다리세요.';
    if (!r.checkId) return s.policy?.strict || r.reference ? '변경안 비교 검증이 필요합니다.' : '';
    const record = s.checks?.find((x) => x.id === r.checkId && x.runId === r.id);
    return record?.status === 'passed' ? '' : '비교 검증 통과 후 적용할 수 있습니다.';
  }
  // Scope is derived from a fresh snapshot. It is intentionally not persisted.
  function scope(s, x = s.checks?.[0]) {
    if (!x?.result || x.id !== s.checks?.[0]?.id) return '';
    if (x.status === 'stale') return '작업 파일 변경';
    if (s.testMatch === 'target') return x.runId ? '작업 파일과 변경안 일치' : '검증본과 일치';
    if (s.testMatch === 'original') return '현재 원본 · 변경안 미적용';
    return '작업 파일 대조 전';
  }
  function excerpt(s) {
    const x = s.checks?.[0];
    if (!x) return '';
    const d = x.delta;
    return [
      (x.runId ? '변경안 비교' : '작업 파일') + ' · ' + summary(x),
      scope(s, x),
      d
        ? '해소 ' +
          d.fixed +
          '건 · 회귀 ' +
          d.regressed +
          '건 · 누락 ' +
          d.missing +
          '건 · 추가 ' +
          d.added +
          '건'
        : '',
      x.result
        ? '선택한 파일 ' +
          x.names.length +
          '개 · 종료 코드 ' +
          x.result.code +
          ' · 제외 ' +
          x.result.skipped +
          '건'
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }
  function hold(s) {
    return s.checks?.[0]?.status === 'running' ? '테스트 검증 중' : attention(s);
  }
  function attention(s) {
    const x = s.checks?.[0];
    if (!x || x.reviewed) return '';
    return (
      {
        failed: '테스트 실패',
        incomplete: '검증 불충분',
        interrupted: '검증 복구',
        error: '검증 오류',
        stale: '검증 갱신',
      }[x.status] || ''
    );
  }
  return {
    labels,
    limits,
    nodeRelease,
    initial,
    restore,
    supportsPass,
    budget,
    summary,
    gate,
    attention,
    files,
    digest,
    scope,
    excerpt,
    hold,
  };
});
