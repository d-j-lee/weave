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
  function project(data = {}, reserve = 15, now = Date.now(), learned) {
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
        x.reset <= now ? 'elapsed' : now - x.at >= 10 * minute || x.at > now ? 'stale' : 'fresh';
      const pending = data.pending?.[i] || 0;
      return { label, status, ...x, pending, left: Math.max(0, 100 - x.used - pending) };
    });
    const cost = (kind, i) =>
      Math.max(
        costs[kind][i],
        kind === 'normal' && valid(learned?.[i]) ? learned[i] : 0,
        kind === 'normal' || kind === 'short' ? data.peak?.[i] || 0 : 0
      );
    const press = rows.filter(
      (x, i) => x.left !== undefined && x.left <= reserve + cost('short', i)
    );
    const held = press.filter((x) => x.reset > now);
    const wake = held.length ? Math.max(...held.map((x) => x.reset)) : 0;
    const normalAt = Math.max(
      0,
      ...rows
        .filter((x, i) => x.reset > now && x.left <= reserve + cost('normal', i))
        .map((x) => x.reset)
    );
    const incomplete = data.unverified || rows.some((x) => x.status !== 'fresh');
    const actions = Object.keys(costs).map((k) => {
      const estimate = active.map((_, i) => cost(k, i));
      const ok =
        !held.length &&
        !data.limited &&
        !incomplete &&
        rows.every((x, i) => x.left > reserve + estimate[i]);
      return { kind: k, ok, estimate };
    });
    const level = data.limited
      ? 'limited'
      : held.length
        ? 'wait'
        : incomplete
          ? 'unknown'
          : actions[0].ok
            ? 'normal'
            : 'short';
    const why = {
      limited: (data.provider === 'codex' ? 'Codex' : 'Claude Code') + ' 한도에 도달했습니다.',
      wait: held.map((x) => x.label).join(' · ') + ' 한도가 부족해 자동 호출을 보류합니다.',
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
      actions,
      ...(data.unverified ? { unverified: true } : {}),
    };
  }
  function decision(
    view,
    config,
    { failed = false, handled = false, blocked = false, remaining, progress = true } = {}
  ) {
    if (blocked || !remaining || !progress)
      return {
        kind: 'hold',
        text: blocked
          ? '사람의 판단이 필요합니다.'
          : !remaining
            ? '위임한 횟수를 모두 사용했습니다.'
            : '새 작업 근거가 없어 반복을 중지했습니다.',
      };
    if (failed && (!config.fallback || handled))
      return { kind: 'hold', text: '도구 실패 · 대처 지시가 없거나 이미 한 번 사용했습니다.' };
    if (!['normal', 'short'].includes(view.level)) return { kind: 'wait', text: view.why };
    const kind = failed ? 'short' : view.level;
    return {
      kind,
      text: [
        '사용자가 승인한 방향에 따라 다음 한 단위만 수행하세요.',
        config.direction,
        failed ? '직전 도구 실패에 대한 지시 · ' + config.fallback : '',
        kind === 'short'
          ? (failed ? '도구 실패에 대처하는 마지막 검증입니다. ' : '제한된 잔여량입니다. ') +
            '변경과 추가 위임 없이 가장 중요한 사실 한 가지만 확인하고 인계하세요.'
          : '새 위임을 만들지 말고 검증 가능한 작은 단위로 진행하세요.',
        '완료한 일, 근거, 남은 위험과 다음 한 단계를 기록하세요. 이미 달성했거나 판단이 필요하면 작업을 추가하지 마세요.',
      ]
        .filter(Boolean)
        .join(' '),
    };
  }
  // Native reservations and the estimates in the launch sheet use the same strict margin.
  function fitsDelegation(view, count) {
    const a = view?.actions?.find((x) => x.kind === 'delegate');
    return !!(
      Number.isSafeInteger(count) &&
      count > 0 &&
      a?.ok &&
      view.rows.length > 0 &&
      view.rows.length === a.estimate.length &&
      view.rows.every(
        (r, i) => r.status === 'fresh' && r.left > view.reserve + a.estimate[i] * count
      )
    );
  }
  return { keys, costs, normalize, project, decision, defaults, options, fitsDelegation };
});
