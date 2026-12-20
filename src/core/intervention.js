// A bounded projection of receipts in one owner-bound director. Never learn
// from an action label, a model recommendation, a debit, or a manual turn.
(function (root, build) {
  if (typeof module === 'object') module.exports = build();
  else root.WeaveIntervention = build();
})(globalThis, function () {
  'use strict';
  const age = 30 * 86400000;
  const ratings = Object.freeze({
    helpful: '도움 됨',
    timing: '너무 이른 개입',
    direction: '방향 재검토',
    intensity: '과한 개입',
    none: '평가 취소',
  });
  const outcomes = Object.freeze({
    accepted: '그대로 사용',
    rework: '다시 손봄',
    none: '결과 취소',
  });
  const summaries = {
    baseline: '기존 규칙 유지',
    inspect: '변경 없이 한 가지 확인 후 인계',
    single: '한 단위만 진행하고 인계',
    hold: '자동 요청 전에 직접 확인',
  };
  const number = (n) => Number.isSafeInteger(n) && n >= 0;
  const identity = (n) => number(n) && n > 0;
  const validRating = (r) => typeof r === 'string' && Object.hasOwn(ratings, r);
  const validOutcome = (r) => typeof r === 'string' && Object.hasOwn(outcomes, r);
  function effect(raw) {
    if (!raw || raw.v !== 1) return null;
    const { id, grant, at, era, goalEpoch, slot, style, tools, errors, used } = raw;
    if (
      !identity(id) ||
      !identity(grant) ||
      !identity(at) ||
      at > 8640000000000000 ||
      !number(era) ||
      !number(goalEpoch) ||
      !['first', 'follow'].includes(slot) ||
      !['advance', 'single', 'inspect'].includes(style) ||
      !identity(tools) ||
      !number(errors) ||
      errors > tools ||
      (used !== undefined && (!identity(used) || used > 10))
    )
      return null;
    const observed = { v: 1, id, grant, at, era, goalEpoch, slot, style, tools, errors };
    if (used !== undefined) observed.used = used;
    return observed;
  }

  function extension(row) {
    const out = {};
    if (row.effect !== undefined) {
      const observed = effect(row.effect);
      if (
        !observed ||
        row.actor !== 'pilot' ||
        observed.at > row.at ||
        (row.trace && observed.goalEpoch !== (row.trace.goalEpoch ?? 0))
      )
        return null;
      out.effect = observed;
    }
    if (row.rating !== undefined) {
      const r = row.rating;
      if (row.actor !== 'user' || !identity(r?.id) || !validRating(r.value)) return null;
      out.rating = { id: r.id, value: r.value };
    }
    if (row.followup !== undefined) {
      const f = row.followup;
      if (row.actor !== 'user' || !identity(f?.id) || !validOutcome(f.value)) return null;
      out.followup = { id: f.id, value: f.value };
    }
    if (row.override !== undefined) {
      if (row.actor !== 'user' || typeof row.override !== 'boolean') return null;
      out.override = row.override;
    }
    if (row.cut !== undefined) {
      if (row.actor !== 'user' || row.cut !== true) return null;
      out.cut = true;
    }
    if (Object.keys(out).length > 1) return null;
    // A decision can reserve the next turn while carrying the preceding
    // turn's evidence. A reservation is never evidence of delivery.
    if (row.point !== undefined) {
      const { kind, span, grant, slot, era, used } = row.point || {};
      const bound = row.trace?.grant;
      const prev = out.effect;
      if (
        row.actor !== 'pilot' ||
        !['wait', 'dispatch', 'advice', 'send'].includes(kind) ||
        !identity(span) ||
        !identity(grant) ||
        !['first', 'follow'].includes(slot) ||
        !number(era) ||
        !identity(bound?.limit) ||
        bound.limit > 10 ||
        !number(used) ||
        used > bound.limit ||
        used !== bound.used ||
        (kind === 'wait') !== (used === 0) ||
        (prev &&
          (kind !== 'send' ||
            slot !== 'follow' ||
            grant !== prev.grant ||
            era !== prev.era ||
            (prev.used !== undefined && used !== prev.used + 1)))
      )
        return null;
      out.point = { kind, span, grant, slot, era, used };
    }
    if (row.adjustment !== undefined) {
      if (!['inspect', 'single', 'hold'].includes(row.adjustment)) return null;
      out.adjustment = row.adjustment;
    }
    return out;
  }

  // A grant can have separate evidence for a tool error and for rework.
  // Neither vote may conceal a stricter observation from another turn.
  const styleRank = { advance: 0, single: 1, inspect: 2 };
  function plan(rows, slot) {
    const groups = new Map();
    for (const x of rows) {
      if (x.slot !== slot) continue;
      const group = groups.get(x.grant) || { tool: x };
      const prior = group.tool;
      if (x.errors && (!prior.errors || (x.errors === x.tools && prior.errors < prior.tools)))
        group.tool = x;
      if (x.outcome === 'accepted') group.accepted ??= x;
      if (
        x.outcome === 'rework' &&
        (!group.rework || styleRank[x.style] > styleRank[group.rework.style])
      )
        group.rework = x;
      groups.set(x.grant, group);
    }
    const grants = [...groups.values()].slice(0, 4);
    const recent = grants.map((g) => g.tool);
    const adverse = recent.filter((x) => x.errors);
    const results = grants.map((g) => g.rework || g.accepted);
    const rework = results.filter((x) => x?.outcome === 'rework');
    const accepted = results.filter((x) => x?.outcome === 'accepted');
    const usedAsIs = results.length >= 2 && results.slice(0, 2).every((x) => x?.outcome === 'accepted');
    const repeatedRework = rework.length >= 2 && !usedAsIs;
    const result = (policy, reason, evidence = recent) => ({
      policy,
      summary: summaries[policy],
      reason,
      count: recent.length,
      adverse: adverse.length,
      rework: rework.length,
      accepted: accepted.length,
      ids: evidence.map((x) => x.id),
    });
    const priority = { timing: 0, direction: 1, intensity: 2, helpful: 3 };
    const feedback = rows
      .filter((x) => x.slot === slot && x.rating !== 'none' && recent.some((v) => v.grant === x.grant))
      .sort((a, b) => priority[a.rating] - priority[b.rating] || a.order - b.order)[0];
    // A helpful rating never turns a prior veto into permission. Existing
    // execution gates and repeated negative observations always take priority.
    if (feedback?.rating === 'timing')
      return result('hold', '사용자가 이 시점의 개입을 이르다고 평가했습니다.', [feedback]);
    const newest = recent[0];
    const recovered = recent.length >= 2 && recent.slice(0, 2).every((x) => !x.errors);
    if (!recovered && adverse.filter((x) => x.style === 'inspect').length >= 2)
      return result(
        'hold',
        '최근 서로 다른 위임 두 건 이상에서 확인 범위를 좁힌 뒤에도 도구 오류가 있었습니다.',
        adverse
      );
    const inspected = rework.filter((x) => x.style === 'inspect');
    if (repeatedRework && inspected.length >= 2)
      return result(
        'hold',
        '서로 다른 위임 두 건 이상에서 확인 요청 뒤에도 결과를 다시 손봤습니다.',
        inspected
      );
    const repeated = !recovered && adverse.length >= 2;
    if (feedback?.rating === 'direction')
      return result('inspect', '사용자가 진행 방향을 다시 검토해 달라고 평가했습니다.', [feedback]);
    if (
      repeated &&
      (adverse.filter((x) => x.tools === x.errors).length >= 2 ||
        adverse.some((x) => x.style !== 'advance') ||
        newest?.style === 'inspect')
    )
      return result(
        'inspect',
        '별도 위임에서 도구 오류가 반복돼 다음 요청을 원인 확인으로 좁힙니다.',
        adverse
      );
    if (repeatedRework && rework.some((x) => x.style !== 'advance'))
      return result(
        'inspect',
        '여러 위임에서 결과를 다시 손봤고, 범위를 좁힌 요청도 포함돼 한 가지만 확인합니다.',
        rework
      );
    if (feedback?.rating === 'intensity')
      return result('single', '사용자가 개입이 과하다고 평가했습니다.', [feedback]);
    if (repeated)
      return result('single', '여러 위임에서 도구 오류가 섞여 한 단계 뒤에 멈춥니다.', adverse);
    if (repeatedRework)
      return result('single', '서로 다른 위임 두 건 이상에서 결과를 다시 손봤습니다.', rework);
    if (usedAsIs)
      return result(
        'baseline',
        '최근 두 위임에서 결과를 그대로 사용했다고 기록했습니다. 완료 여부는 따로 확인하세요.',
        accepted.slice(0, 2)
      );
    if (rework.length)
      return result('baseline', '결과를 다시 손본 위임이 한 건이라 기존 규칙을 유지합니다.', rework);
    if (recovered)
      return result(
        'baseline',
        '최근 두 위임에서 도구 오류가 관측되지 않았습니다. 작업 완료는 별도로 확인하세요.'
      );
    return result(
      'baseline',
      recent.length
        ? '반복된 오류를 판단할 근거가 부족합니다.'
        : '현재 목표에서 관측한 자동 턴이 없습니다.'
    );
  }

  function profile(history, s, paused, now) {
    const mode = ['auto', 'observe'].includes(s.learning?.mode) ? s.learning.mode : 'off';
    const samples = [],
      ratingsById = new Map(),
      outcomesById = new Map(),
      seen = new Set(),
      duplicates = new Set();
    if (mode !== 'off' && s.goal?.trim() && s.provider === 'claude' && identity(now)) {
      for (let i = 0; i < history.length && i < 80; i++) {
        const row = history[i];
        if (
          row.cut ||
          row.goal !== s.goal ||
          (row.trace && (row.trace.goalEpoch ?? 0) !== (s.goalEpoch ?? 0))
        )
          break;
        const receipt = extension(row);
        if (!receipt || !identity(row.at) || row.at > now) continue;
        const { rating, followup, effect: x, point } = receipt;
        if (point && point.era !== (s.learning.era ?? 0)) break;
        if (rating && !ratingsById.has(rating.id))
          ratingsById.set(rating.id, { rating: rating.value, order: i });
        if (followup && !outcomesById.has(followup.id)) outcomesById.set(followup.id, followup.value);
        if (!x) continue;
        if (x.era !== (s.learning.era ?? 0) || x.goalEpoch !== (s.goalEpoch ?? 0)) break;
        if (seen.has(x.id)) duplicates.add(x.id);
        seen.add(x.id);
        if (x.at > now || now - x.at >= age) continue;
        samples.push({
          ...x,
          position: i,
          outcome: outcomesById.get(x.id) || 'none',
          rating: 'none',
          ...ratingsById.get(x.id),
        });
      }
    }
    const rows = samples.filter((x) => !duplicates.has(x.id)).slice(0, 12);
    return {
      mode,
      paused,
      enabled: mode === 'auto' && !paused,
      first: plan(rows, 'first'),
      follow: plan(rows, 'follow'),
      samples: rows.map(
        ({ id, grant, at, slot, style, tools, errors, used, rating, outcome, position }) => ({
          id,
          grant,
          at,
          slot,
          style,
          tools,
          errors,
          ...(used !== undefined ? { used } : {}),
          rating,
          outcome,
          position,
          ...(position === 79 ? { readOnly: true } : {}),
        })
      ),
    };
  }

  // A receipt can fall outside either window while the dialog is open or
  // when we append the grant itself. Never relax what the user approved.
  function constrain(current, consent) {
    if (!consent?.enabled) return current;
    const rank = { baseline: 0, single: 1, inspect: 2, hold: 3 };
    const result = { ...current, enabled: true };
    for (const slot of ['first', 'follow']) {
      const bound = consent[slot];
      const live = current[slot];
      if (rank[bound.policy] > rank[live.policy])
        result[slot] = {
          ...live,
          policy: bound.policy,
          summary: bound.summary,
          ids: [],
          reason: '승인 당시의 제한을 이번 위임이 끝날 때까지 유지합니다. ' + bound.reason,
        };
    }
    return result;
  }

  // An older advisory veto may mask the projected action. A timing hold
  // must still prevent a new paid assessment, even before that action exists.
  function holdReason(profile, slot, level) {
    if (!profile?.enabled || level < 3) return '';
    const { policy, reason } = profile[slot];
    return policy === 'hold' || (policy === 'inspect' && level === 3) ? reason : '';
  }

  function apply(d, profile, slot, level) {
    if (
      !profile.enabled ||
      level < 3 ||
      !['start', 'resume', 'continue', 'investigate'].includes(d.action)
    )
      return d;
    const selection = profile[slot];
    let { policy } = selection;
    if (policy === 'baseline') return d;
    if (policy === 'inspect' && level === 3) policy = 'hold';
    if (d.action === 'investigate' && policy === 'single') return d;
    const hold = policy === 'hold';
    const inspect = policy === 'inspect' && slot === 'follow';
    return {
      ...d,
      adjustment: policy,
      action: hold ? 'ask' : inspect ? 'investigate' : d.action,
      auto: hold ? false : d.auto,
      consensus: hold || d.consensus,
      label: hold ? '개입 전 확인' : inspect ? '한 가지 확인' : d.label,
      reason: selection.reason,
      next: summaries[policy],
      evidence: [summaries[policy] + ' · ' + selection.reason, ...d.evidence].slice(0, 8),
    };
  }
  return {
    ratings,
    outcomes,
    validRating,
    validOutcome,
    effect,
    extension,
    profile,
    constrain,
    holdReason,
    apply,
  };
});
