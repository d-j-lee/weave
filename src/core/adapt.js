// Same deterministic projection in Electron, renderer and the offline rehearsal.
// No free-form fields or executable policies in the learning store.
(function (root, build) {
  if (typeof module === 'object') module.exports = build(require('./runway.js'));
  else root.WeaveAdapt = build(root.WeaveRunway);
})(globalThis, (R) => {
  'use strict';
  const keys = ['cost', 'check', 'flow', 'role', 'view'];
  const roles = { review: '코드 검토', test: '테스트 설계', map: '구조 탐색' };
  const base = R.costs.normal,
    limit = 12,
    age = 30 * 86400000;
  const validMode = (m) => ['auto', 'observe', 'off'].includes(m);
  const empty = () => ({
    v: 1,
    revision: 0,
    era: 0,
    mode: 'auto',
    muted: [],
    rows: Object.fromEntries(keys.map((k) => [k, []])),
  });
  // The encrypted decisions outlive a reset of the journal samples. A clock
  // or revision can repeat after recovery or a round trip to another login.
  function newEra(previous) {
    const [high, low] = crypto.getRandomValues(new Uint32Array(2));
    const era = (high & 0xffff) * 2 ** 32 + low + 1;
    return era === previous ? era + 1 : era;
  }
  function reset(m) {
    return { ...empty(), mode: m.mode, revision: m.revision + 1, era: newEra(m.era) };
  }
  const has = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);
  const guard = (ok) => {
    if (!ok) throw Error('학습 설정 또는 관측값을 확인하세요.');
  };
  const idOK = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(s);
  function clean(k, { id, t, a, b, pair }) {
    guard(keys.includes(k) && idOK(id) && Number.isSafeInteger(t) && t > 0);
    if (k === 'cost') {
      guard([a, b].every((x) => Number.isFinite(x) && x >= 0 && x <= 100) && a + b > 0);
      return { id, t, a: Math.round(a * 100) / 100, b: Math.round(b * 100) / 100 };
    }
    guard(a === 0 || a === 1);
    if (k === 'flow') {
      if (pair !== undefined) guard(typeof pair === 'string' && /^[RES]{2}$/.test(pair));
      const row = { id, t, a, ...(pair ? { pair } : {}) };
      if (b == null) return row;
      guard(
        a === 1 &&
          typeof b === 'string' &&
          /^(Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit)-(look|direct)-[01]$/.test(b)
      );
      return { ...row, b };
    }
    if (k === 'role') {
      guard(has(roles, b));
      return { id, t, a, b };
    }
    return { id, t, a };
  }
  function restore(src, now = Date.now()) {
    if (src == null) return empty();
    const out = empty();
    try {
      guard(
        src.v === 1 &&
          (src.era === undefined || (Number.isSafeInteger(src.era) && src.era >= 0)) &&
          validMode(src.mode) &&
          Number.isSafeInteger(src.revision) &&
          src.revision >= 0 &&
          src.revision < 1e12 &&
          Array.isArray(src.muted) &&
          src.muted.length <= keys.length
      );
      out.mode = src.mode;
      out.era = src.era ?? 0;
      out.revision = src.revision;
      out.muted = keys.filter((k) => src.muted.includes(k));
      for (const k of keys) {
        const rows = src.rows[k];
        guard(Array.isArray(rows) && rows.length <= limit);
        const seen = new Set();
        for (const row of rows) {
          const x = clean(k, row);
          guard(!seen.has(x.id));
          seen.add(x.id);
          if (x.t <= now && now - x.t < age) out.rows[k].push(x);
        }
      }
      return out;
    } catch {
      // Re-enabling after a damaged journal must not revive pre-reset decisions.
      return { ...empty(), mode: 'off', era: newEra(src.era) };
    }
  }
  function record(memory, key, id, a, b, now = Date.now(), pair) {
    const m = memory || empty();
    if (m.mode === 'off') return m;
    const x = clean(key, { id, t: now, a, b, pair });
    const old = m.rows[key].find((r) => r.id === id);
    // Toggling a view or rating one report many times is one observation.
    if (old && old.a === x.a && old.b === x.b && old.pair === x.pair && now - old.t < age) return m;
    const data = restore(m, now);
    if (data.mode === 'off') return data;
    data.rows[key] = [...data.rows[key].filter((r) => r.id !== id), x].slice(-limit);
    data.revision++;
    return data;
  }
  function testResult(m, row, now = Date.now()) {
    if (
      !row?.result ||
      !['failed', 'passed', 'incomplete'].includes(row.status) ||
      !idOK(row.target)
    )
      return m;
    return record(m, 'check', row.target, Number(row.status !== 'passed'), undefined, now);
  }
  function edit(m, cmd, state, now = Date.now()) {
    guard(cmd && typeof cmd === 'object');
    const data = restore(m, now);
    if (cmd.op === 'view') {
      const last = state.events?.findLast(
        (e) => !e.nested && ['Started', 'SessionStart', 'UserPromptSubmit'].includes(e.kind)
      );
      if (!state.active || !last || cmd.seq !== last.seq) return m;
      guard(typeof cmd.compact === 'boolean');
      return record(m, 'view', String(last.seq), Number(cmd.compact), undefined, now);
    }
    if (cmd.op === 'rate') {
      const item = state.helpers?.find((h) => h.id === cmd.id && h.status === 'done');
      guard(item && typeof cmd.helpful === 'boolean');
      return record(m, 'role', item.id, Number(cmd.helpful), item.role, now);
    }
    guard(cmd.revision === data.revision);
    if (cmd.op === 'mode') {
      guard(validMode(cmd.mode));
      data.mode = cmd.mode;
    } else if (cmd.op === 'switch') {
      guard(keys.includes(cmd.key) && typeof cmd.enabled === 'boolean');
      data.muted = data.muted.filter((k) => k !== cmd.key);
      if (!cmd.enabled) data.muted.push(cmd.key);
    } else if (cmd.op === 'reset') return reset(data);
    else guard(false);
    data.revision++;
    return data;
  }
  const mean = (v) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0);
  const q75 = (v) => v.slice().sort((a, b) => a - b)[Math.ceil(v.length * 0.75) - 1];
  // Walk forward one turn at a time. Each prediction uses only earlier samples.
  function forecast(v, floor) {
    const ahead = [];
    for (let i = 3; i < v.length; i++) {
      const guess = Math.max(floor, Math.ceil(q75(v.slice(Math.max(i - 6, 0), i))));
      ahead.push({
        actual: v[i],
        guess,
        original: Math.abs(v[i] - floor),
        error: Math.abs(v[i] - guess),
      });
    }
    const recent = ahead.slice(-6);
    const old = mean(recent.map((p) => p.original)),
      next = mean(recent.map((p) => p.error));
    const candidate = v.length ? Math.max(floor, Math.ceil(q75(v.slice(-6)))) : floor;
    const accepted =
      recent.length >= 2 &&
      next < old &&
      v.slice(-4).filter((n) => n > floor).length >= 3 &&
      candidate > floor;
    return { floor, candidate, accepted, value: accepted ? candidate : floor, old, next, ahead };
  }
  function dominant(rows) {
    const last = rows.slice(-6);
    return (
      last.length >= 4 &&
      mean(last.map((x) => x.a)) >= 2 / 3 &&
      last.slice(-2).some((x) => x.a === 1)
    );
  }
  // Compare like tool names. A later success says nothing about command identity or goal completion.
  function recovery(rows) {
    const groups = new Map();
    for (const { b } of rows) {
      if (!b) continue;
      const [tool, kind, result] = b.split('-');
      if (!groups.has(tool)) groups.set(tool, { tool, direct: [], look: [] });
      groups.get(tool)[kind].push(Number(result));
    }
    const ranked = [...groups.values()].map((s) => ({
      ...s,
      total: s.look.length + s.direct.length,
      proven:
        s.look.length >= 3 &&
        s.direct.length >= 3 &&
        mean(s.look) - mean(s.direct) >= 0.33 &&
        s.look.slice(-2).some(Boolean),
    }));
    return ranked.sort((a, b) => Number(b.proven) - Number(a.proven) || b.total - a.total)[0];
  }
  // Pick one lead using the earlier turns. The latest three are never used to select it.
  function discover(rows) {
    const usable = rows.filter((x) => x.pair);
    if (usable.length < 9) return null;
    const early = usable.slice(0, -3),
      late = usable.slice(-3);
    const leads = [];
    for (const pair of new Set(early.map((r) => r.pair))) {
      const same = early.filter((x) => x.pair === pair),
        other = early.filter((x) => x.pair !== pair);
      if (same.length < 3 || other.length < 3) continue;
      const hits = same.filter((x) => x.a).length,
        contrast = other.filter((x) => x.a).length;
      const gap = hits / same.length - contrast / other.length;
      if (hits / same.length >= 2 / 3 && gap >= 0.5)
        leads.push({ pair, hits, size: same.length, contrast, others: other.length, gap });
    }
    const best = leads.sort((a, b) => b.gap - a.gap || b.size - a.size)[0];
    if (!best) return null;
    const seen = late.filter((row) => row.pair === best.pair);
    if (seen.length < 2 || !seen.every((x) => x.a)) return null;
    const labels = { R: '탐색', E: '편집', S: '셸 실행' };
    return {
      ...best,
      name: [...best.pair].map((c) => labels[c]).join(' → '),
      confirmed: seen.length,
    };
  }
  function profile(memory, now = Date.now()) {
    const m = restore(memory, now);
    const { rows } = m;
    const estimates = base.map((floor, i) =>
      forecast(
        rows.cost.map((x) => (i ? x.b : x.a)),
        floor
      )
    );
    const winners = Object.keys(roles)
      .map((role) => {
        const votes = rows.role.filter((x) => x.b === role).slice(-6);
        const yes = votes.filter((x) => x.a).length;
        return {
          role,
          yes,
          count: votes.length,
          score: (yes + 1) / (votes.length + 2),
          pass: dominant(votes),
        };
      })
      .filter((x) => x.pass)
      .sort((a, b) => b.score - a.score || b.count - a.count);
    const winner = winners[0]?.score === winners[1]?.score ? null : winners[0];
    const comparison = recovery(rows.flow),
      pattern = discover(rows.flow);
    const qualified = {
      cost: estimates.some((x) => x.accepted),
      role: !!winner && winner.role !== 'review',
      check: !!dominant(rows.check),
      flow: !!dominant(rows.flow) || !!pattern,
      view: !!dominant(rows.view),
    };
    const applied = Object.fromEntries(
      keys.map((k) => [k, m.mode === 'auto' && !m.muted.includes(k) && qualified[k]])
    );
    const fallback =
      applied.flow && comparison?.proven
        ? comparison.tool +
          ' 실패 시 같은 도구를 다시 실행하기 전에 허용된 범위에서 입력과 대상 상태를 읽어 확인하세요.'
        : '';
    const guide = [
      applied.check ? '변경 전에 실패를 재현하고 변경 후 같은 조건에서 결과를 대조하세요.' : '',
      applied.flow
        ? pattern
          ? pattern.name + ' 순서가 나오면 다음 도구 호출 전에 입력과 실행 대상을 다시 확인하세요.'
          : '도구를 쓰기 전에 대상과 전제 조건을 확인하고 실패한 호출을 그대로 반복하지 마세요.'
        : '',
    ]
      .filter(Boolean)
      .join(' ');
    return {
      m,
      rows,
      estimates,
      qualified,
      applied,
      guide,
      winner,
      fallback,
      comparison,
      pattern,
      samples: keys.reduce((s, k) => s + rows[k].length, 0),
      active: keys.filter((k) => applied[k]).length,
      normal: applied.cost ? estimates.map((x) => x.value) : [...base],
      role: applied.role ? winner.role : 'review',
    };
  }
  function recommendTest(state, targets, now = Date.now()) {
    const p = profile(state.learning, now);
    if (!p.applied.check) return null;
    const bad = new Set(p.rows.check.filter((x) => x.a).map((x) => x.id));
    const groups = new Map();
    for (const item of state.checks || []) {
      if (
        !targets.includes(item.entry) ||
        !bad.has(item.target) ||
        !['failed', 'incomplete'].includes(item.status)
      )
        continue;
      if (!groups.has(item.entry)) groups.set(item.entry, new Set());
      groups.get(item.entry).add(item.target);
    }
    return (
      [...groups]
        .map(([entry, ids]) => ({ entry, count: ids.size }))
        .filter((x) => x.count >= 2)
        .sort((a, b) => b.count - a.count)[0] || null
    );
  }
  return {
    keys,
    roles,
    base,
    age,
    limit,
    empty,
    reset,
    restore,
    record,
    testResult,
    edit,
    profile,
    forecast,
    recommendTest,
  };
});
