'use strict';
const { createHmac, randomBytes } = require('node:crypto');
const R = require('./runway.js');

const secret = randomBytes(32);
const plans = new Set(
  'free go plus pro prolite promax team business enterprise ent26 edu edu_plus edu_pro sci sci_plus self_serve_business_prolite self_serve_business_usage_based enterprise_cbp_automation enterprise_cbp_usage_based'.split(
    ' '
  )
);
function accountInfo(raw) {
  const a = raw?.account;
  if (!a) return { state: 'login' };
  if (a.type !== 'chatgpt' || raw.requiresOpenaiAuth === false) return { state: 'unsupported' };
  return { state: 'connected', plan: plans.has(a.planType) ? a.planType : 'ChatGPT' };
}
// Never persist or publish identifiers. A restart clears all shared account observations.
function fingerprint(raw, limits) {
  const user = raw?.userId || raw?.account?.email;
  if (!user) return null;
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([user, raw.account.workspaceName, raw.account.planType, limits?.accountId])
    )
    .digest('hex');
}
function bucket(data) {
  const map = data?.rateLimitsByLimitId;
  const b = map && Object.keys(map).length ? map.codex : data?.rateLimits;
  return b && (!b.limitId || b.limitId === 'codex') ? b : null;
}
function blocked(b) {
  return !!(
    b &&
    (b.rateLimitReachedType ||
      b.spendControlReached === true ||
      b.individualLimit?.remainingPercent <= 0 ||
      [b.primary, b.secondary].some((x) => x?.usedPercent >= 100))
  );
}
function usage(data, now) {
  const b = bucket(data);
  const rates = {};
  if (b)
    for (const [i, x] of [b.primary, b.secondary].entries()) {
      if (x)
        rates[R.keys[i]] = {
          used_percentage: x.usedPercent,
          resets_at: x.resetsAt,
          minutes: x.windowDurationMins,
        };
    }
  const windows = R.normalize(rates, now, 'codex');
  const limited = data?.ordinaryUsageAllowed === false || blocked(b);
  // Absent ordinaryUsageAllowed on older CLIs is different from an affirmative recovery signal.
  const single = !!windows.five_hour && b?.secondary === null;
  const verified =
    !!b && data.ordinaryUsageAllowed === true && (single || R.keys.every((k) => windows[k]));
  return {
    rates,
    windows,
    limited,
    verified,
    single,
    allowed: data?.ordinaryUsageAllowed === true && !!b,
  };
}
function partial(meter, data, now) {
  const u = usage(data, now);
  if (u.limited) {
    meter.rateLimit(now);
    return true;
  }
  if (meter.owner && !meter.unverified) meter.sample(u.rates, now, { partial: true });
  return false;
}
function update(w, raw, data, session, meter = w.flight.meter) {
  const now = w.flight.clock();
  const account = accountInfo(raw);
  w.account = { ...account, at: now };
  if (account.state !== 'connected') {
    meter.unverified = true;
    meter.notify();
    throw Error(
      account.state === 'login'
        ? 'PowerShell에서 codex login을 실행하고 ChatGPT로 로그인하세요.'
        : 'ChatGPT 로그인 전용입니다. codex login으로 인증 방식을 확인하세요.'
    );
  }
  const owner = fingerprint(raw, data);
  if (meter.owner && owner !== meter.owner) {
    w.account = { state: 'changed' };
    meter.unverified = true;
    meter.notify();
    throw Error('Codex 계정이나 작업 공간이 바뀌었습니다. Weave를 다시 시작하세요.');
  }
  if (owner) meter.owner = owner;
  const u = usage(data, now);
  w.account.allowed = u.allowed;
  // An explicit null secondary on a full read is a single window. Never shed a
  // still-current constraint that has already been observed during this process.
  meter.single = u.single && !(meter.windows.seven_day?.reset > now);
  meter.unverified = !owner || !u.verified || u.limited || (u.single && !meter.single);
  if (u.limited) meter.rateLimit(now);
  // Keep conservative reservations across partial or delayed responses. An older reading
  // can never satisfy an automatic continuation gate by itself.
  meter.sample(u.rates, now);
  if (
    !meter.keys.every(
      (k) =>
        u.windows[k] &&
        meter.windows[k]?.at === now &&
        meter.windows[k].used === u.windows[k].used &&
        meter.windows[k].minutes === u.windows[k].minutes
    )
  )
    meter.unverified = true;
  if (u.limited && meter === w.flight.meter)
    w.flight.cancel('Codex 구독 사용 제한 · 자동 진행을 중지했습니다.');
  if (session) w.experience.read({ session, rates: u.rates }, now);
  meter.notify();
  return u;
}
module.exports = { usage, accountInfo, update, partial, blocked, bucket };
