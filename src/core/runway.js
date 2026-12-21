// Pure projection shared by the native scheduler and the offline rehearsal.
// Percentages are estimates per window, never currency, token counts or a promise.
(function (root, make) {
  if (typeof module === 'object') module.exports = make();
  else root.WeaveRunway = make();
})(globalThis, () => {
  'use strict';
  const minute = 60000,
    keys = ['five_hour', 'seven_day'],
    labels = ['5시간', '7일'];
  const costs = {
    normal: [8, 2],
    short: [3, 1],
    coach: [1, 0.25],
    review: [3, 1],
    delegate: [4, 1],
  };
  const valid = (n) => typeof n === 'number' && Number.isFinite(n);
  function normalize(input, now, provider) {
    const out = {};
    if (!Number.isSafeInteger(now) || now < 0) return out;
    for (const [i, k] of keys.entries()) {
      const v = input?.[k];
      if (
        !v ||
        !valid(v.used_percentage) ||
        v.used_percentage < 0 ||
        v.used_percentage > 100 ||
        !Number.isSafeInteger(v.resets_at)
      )
        continue;
      const end = v.resets_at * 1000;
      const minutes = provider === 'codex' ? v.minutes : [300, 10080][i];
      if (
        !Number.isSafeInteger(minutes) ||
        minutes < 1 ||
        minutes > 525600 ||
        end <= now ||
        end > now + (minutes + 5) * minute
      )
        continue;
      out[k] = {
        used: v.used_percentage,
        reset: end,
        at: now,
        ...(provider === 'codex' ? { minutes } : {}),
      };
    }
    return out;
  }
  function options(input) {
    const guide = (n) => {
      if (
        typeof n !== 'string' ||
        n.length > 600 ||
        /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(n)
      )
        throw Error('지시를 600자 이내로 입력하세요.');
      return n.replace(/\s+/g, ' ').trim();
    };
    if (
      !input ||
      !Number.isInteger(input.reserve) ||
      input.reserve < 5 ||
      input.reserve > 50 ||
      !Number.isInteger(input.max) ||
      input.max < 1 ||
      input.max > 12 ||
      typeof input.wake !== 'boolean'
    )
      throw Error('안전 여유 5~50%, 자동 진행 1~12회를 확인하세요.');
    const direction = guide(input.direction),
      fallback = guide(input.fallback);
    if (!direction) throw Error('다음 작업의 방향을 입력하세요.');
    const cycles = input.wake ? (input.cycles ?? 1) : 1,
      days = input.wake ? (input.days ?? 1) : 1;
    if (![1, 2, 3].includes(cycles) || ![1, 3, 7].includes(days))
      throw Error('허용한 자동 복귀 횟수와 기한을 확인하세요.');
    return {
      direction,
      fallback,
      reserve: input.reserve,
      max: input.max,
      wake: input.wake,
      cycles,
      days,
    };
  }
  const defaults = () => ({
    reserve: 15,
    max: 3,
    direction: '',
    fallback: '',
    wake: false,
    cycles: 1,
    days: 1,
  });
  // Decimal telemetry can turn strict equality into a tiny positive residue
  // (for example 100 - 68.8 - 0.2). Never use rounding noise to admit a turn.
  function margin(left, required) {
    const delta = left - required;
    return Math.abs(delta) < 1e-10 ? 0 : delta;
  }
  function quotaLevel(limited, held, incomplete, fullFits) {
    if (limited) return 'limited';
    if (held) return 'wait';
    if (incomplete) return 'unknown';
    return fullFits ? 'normal' : 'short';
  }
  function project(data = {}, reserve = 15, now = Date.now(), learned) {
    // A project with a lower safety setting cannot spend a running team's margin.
    const requestedReserve = reserve;
    if (data.holdReserve) reserve = Math.max(reserve, data.holdReserve);
    const active = data.single ? keys.slice(0, 1) : keys;
    const rows = active.map((k, i) => {
      const x = data.windows?.[k];
      const m = x?.minutes;
      const label = m
        ? m % 1440 === 0
          ? m / 1440 + '일'
          : m % 60 === 0
            ? m / 60 + '시간'
            : m + '분'
        : data.provider === 'codex'
          ? ['기본', '추가'][i]
          : labels[i];
      if (!x) return { label, status: 'unknown' };
      const status =
        x.reset <= now
          ? 'elapsed'
          : now - x.at >= 10 * minute || x.at > now || now < data.lastDebitAt
            ? 'stale'
            : 'fresh';
      const pending = data.pending?.[i] || 0;
      const held = data.held?.[i] || 0;
      return {
        label,
        status,
        ...x,
        pending,
        ...(held ? { held } : {}),
        left: Math.max(0, 100 - x.used - pending - held),
      };
    });
    const cost = (kind, i, forecast = learned) =>
      Math.max(
        costs[kind][i],
        kind === 'normal' && valid(forecast?.[i]) ? forecast[i] : 0,
        kind === 'normal' || kind === 'short' ? data.peak?.[i] || 0 : 0
      );
    const press = rows.filter(
      (x, i) => x.left !== undefined && margin(x.left, reserve + cost('short', i)) <= 0
    );
    const held = press.filter((x) => x.reset > now);
    const wake = held.length ? Math.max(...held.map((x) => x.reset)) : 0;
    const normalAt = Math.max(
      0,
      ...rows
        .filter((x, i) => x.reset > now && margin(x.left, reserve + cost('normal', i)) <= 0)
        .map((x) => x.reset)
    );
    const unverified = !!data.unverified || now < data.lastDebitAt;
    const incomplete = unverified || rows.some((x) => x.status !== 'fresh');
    const actions = Object.keys(costs).map((k) => {
      const estimate = active.map((_, i) => cost(k, i));
      const ok =
        !held.length &&
        !data.limited &&
        !incomplete &&
        rows.every((x, i) => margin(x.left, reserve + estimate[i]) > 0);
      const action = { kind: k, ok, estimate };
      if (k === 'normal' && learned) {
        // Only the historical adjustment is removed. Current peak and reservations stand.
        const baseline = active.map((_, i) => cost(k, i, null));
        if (estimate.some((x, i) => x !== baseline[i])) action.baseline = baseline;
      }
      return action;
    });
    const level = quotaLevel(data.limited, held.length, incomplete, actions[0].ok);
    const why = {
      limited: (data.provider === 'codex' ? 'Codex' : 'Claude Code') + ' 한도에 도달했습니다.',
      wait:
        held.map((x) => x.label).join(' · ') +
        (held.some((x) => x.held)
          ? ' · 협업 보호분을 빼면 여유가 부족합니다. 협업 후 다시 확인하세요.'
          : ' 한도가 부족해 자동 호출을 보류합니다.'),
      unknown: rows.some((x) => x.status === 'elapsed')
        ? '초기화 시각 경과 · 새 사용률을 확인하세요.'
        : data.provider === 'codex'
          ? '한도 구간과 구독 사용 가능 여부를 다시 확인하세요.'
          : '두 한도의 최근 관측값이 필요합니다.',
      normal: data.single
        ? '다음 작업과 안전 여유를 남길 수 있습니다.'
        : '두 한도에 다음 작업과 안전 여유를 남길 수 있습니다.',
      short: '큰 작업은 보류하고 한 가지 검증만 진행합니다.',
    }[level];
    return {
      rows,
      level,
      why,
      wake,
      normalAt,
      reserve,
      ...(data.holdReserve ? { holdReserve: data.holdReserve } : {}),
      ...(requestedReserve < reserve ? { requestedReserve } : {}),
      actions,
      ...(unverified ? { unverified: true } : {}),
    };
  }
  // Only the quota gate during the grace period. The host checks the grant,
  // account and live session separately before closing the terminal.
  function cooldownHold(f, view = f?.view) {
    if (f?.status !== 'cooldown') return '';
    if (!Array.isArray(view?.rows) || !view.rows.length) return 'wakeChanged';
    if (view.rows.some((r) => r?.held)) return 'wakeHeld';
    const candidate = f.intent?.reduced ? view.normalAt : view.wake;
    return view.unverified ||
      view.level === 'limited' ||
      !candidate ||
      candidate !== f.wakeAt ||
      view.rows.some((r) => r?.status !== 'fresh')
      ? 'wakeChanged'
      : '';
  }
  const cooldownHints = Object.freeze({
    wakeHeld: '협업 보호분이 남아 있으면 자동 복귀를 예약하지 않습니다. 협업 후 한도를 확인하세요.',
    wakeChanged: '기존 복귀 시각을 유지할 수 없습니다. 최신 사용률과 초기화 시각을 확인하세요.',
    wakeReview: '한도 조건이 달라져 자동 복귀를 해제했습니다. 계속 맡기려면 한도를 확인하고 다시 승인하세요.',
  });
  const holds = {
    blocked: '사람의 판단이 필요합니다.',
    approval: '위임한 횟수를 모두 사용했습니다.',
    progress: '새 작업 근거가 없어 반복을 중지했습니다.',
    failed: '도구 실패 · 대처 지시가 없거나 이미 한 번 사용했습니다.',
  };
  // The native reply and the read-only preview share all one-turn policy gates.
  function choose(
    level,
    fallback,
    { failed, handled, blocked, returning, remaining, progress = true }
  ) {
    if (blocked || returning) return 'blocked';
    if (!remaining) return 'approval';
    if (!progress) return 'progress';
    if (failed && (!fallback || handled)) return 'failed';
    if (level !== 'normal' && level !== 'short') return 'wait';
    return failed ? 'short' : level;
  }
  function decision(view, config, flags = {}) {
    const kind = choose(view.level, config.fallback, flags);
    if (holds[kind]) return { kind: 'hold', text: holds[kind] };
    if (kind === 'wait') return { kind, text: view.why };
    const { failed } = flags;
    return {
      kind,
      text: [
        '사용자가 승인한 방향에 따라 이어서 진행하세요.',
        config.direction,
        failed ? '직전 도구 실패에 대한 지시 · ' + config.fallback : '',
        kind === 'short'
          ? (failed ? '도구 실패에 대처하는 마지막 검증입니다. ' : '제한된 잔여량입니다. ') +
            '변경과 추가 위임 없이 가장 중요한 사실 한 가지만 확인하고 인계하세요.'
          : '새 위임을 만들지 말고 검증 가능한 작은 단위로 진행하세요.',
        '응답 끝에 완료한 일, 근거, 남은 위험과 다음 한 단계를 짧게 요약하세요. 이미 달성했거나 판단이 필요하면 작업을 추가하지 마세요.',
      ]
        .filter(Boolean)
        .join(' '),
    };
  }
  // A fixed snapshot, not a reservation. Assume future turns make progress, but
  // never credit a reset, a new measurement or the expiry of a project charge.
  function horizon(view, flags = {}) {
    const { remaining = 12, budget = 12, fallback = '', baseline = false } = flags;
    const cap = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);
    const approved = Math.min(12, cap(remaining));
    const available = cap(budget);
    const hasFallback = typeof fallback === 'string' && !!fallback.trim();
    const source = view?.rows || [];
    const regular = view?.actions?.find((a) => a.kind === 'normal');
    const full = (baseline && regular?.baseline) || regular?.estimate;
    const check = view?.actions?.find((a) => a.kind === 'short')?.estimate;
    const reserve = view?.reserve;
    const validCosts = (list) =>
      Array.isArray(list) &&
      list.length === source.length &&
      source.every((_, i) => valid(list[i]) && list[i] > 0);
    const priced =
      valid(reserve) &&
      reserve >= 5 &&
      reserve <= 50 &&
      source.length > 0 &&
      source.length <= keys.length &&
      validCosts(full) &&
      validCosts(check);
    const rows = source.map((r, i) => {
      const fresh =
        priced &&
        !view.unverified &&
        r.status === 'fresh' &&
        valid(r.used) &&
        r.used >= 0 &&
        r.used <= 100 &&
        valid(r.pending) &&
        r.pending >= 0 &&
        valid(r.held ?? 0) &&
        (r.held ?? 0) >= 0 &&
        r.left === Math.max(0, 100 - r.used - r.pending - (r.held ?? 0));
      const left = fresh ? r.left : null;
      return {
        label: r.label,
        status: r.status,
        left,
        after: left,
        normalMargin: fresh ? margin(left, reserve + full[i]) : null,
        shortMargin: fresh ? margin(left, reserve + check[i]) : null,
        normalBeforeShortMargin: null,
      };
    });
    const known =
      priced && ['normal', 'short', 'wait'].includes(view.level) && rows.every((r) => r.left !== null);
    let normal = 0,
      short = 0,
      stop;
    // Add debits in exactly the same order as Meter.take() for fractional windows.
    const pending = source.map((r) => r.pending || 0);
    function debit(cost) {
      rows.forEach((r, i) => {
        pending[i] += cost[i];
        r.after = 100 - source[i].used - pending[i] - (source[i].held ?? 0);
        r.normalMargin = margin(r.after, reserve + full[i]);
        r.shortMargin = margin(r.after, reserve + check[i]);
      });
    }
    while (true) {
      for (const r of rows) r.normalBeforeShortMargin = r.normalMargin;
      if (flags.finish || normal >= approved) {
        stop = 'approval';
        break;
      }
      if (flags.reduced) {
        stop = 'short';
        break;
      }
      if (normal >= available) {
        stop = 'budget';
        break;
      }
      const level = quotaLevel(
        view?.level === 'limited',
        known && rows.some((r) => r.shortMargin <= 0),
        !known,
        rows.every((r) => r.normalMargin > 0)
      );
      const kind = choose(level, hasFallback, {
        ...flags,
        remaining: approved - normal,
      });
      if (kind !== 'normal') {
        if (kind === 'short') {
          debit(check);
          short = 1;
        }
        stop = kind === 'wait' ? level : kind;
        break;
      }
      debit(full);
      normal++;
    }
    const limiting = [];
    rows.forEach((r, i) => {
      if (r.normalBeforeShortMargin !== null && r.normalBeforeShortMargin <= 0) limiting.push(i);
    });
    return { normal, short, total: normal + short, stop, rows, limiting };
  }
  // The last call must clear the short-turn guard, even after a large recent peak.
  // Apply that margin once per team, never as a debit for each call.
  function delegationCost(count, estimate, short) {
    return (count - 1) * estimate + Math.max(estimate, short);
  }
  // Native reservations and the estimates in the launch sheet use the same strict margin.
  function fitsDelegation(view, count) {
    const a = view?.actions?.find((x) => x.kind === 'delegate');
    const short = view?.actions?.find((x) => x.kind === 'short');
    return !!(
      Number.isSafeInteger(count) &&
      count > 0 &&
      a?.ok &&
      view.rows.length > 0 &&
      view.rows.length === a.estimate.length &&
      view.rows.every(
        (r, i) =>
          r.status === 'fresh' &&
          margin(r.left, view.reserve + delegationCost(count, a.estimate[i], short?.estimate?.[i])) > 0
      )
    );
  }
  return {
    keys,
    costs,
    normalize,
    project,
    cooldownHold,
    cooldownHints,
    decision,
    horizon,
    defaults,
    options,
    fitsDelegation,
    delegationCost,
  };
});
