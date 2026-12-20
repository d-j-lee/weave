'use strict';
const { createHmac, randomBytes } = require('node:crypto');
const R = require('./runway.js');

const limitErrors = new Set([
  'usageLimitExceeded',
  'rateLimitExceeded',
  'apiKeySpendLimitExceeded',
  'projectSpendLimitExceeded',
  'organizationSpendLimitExceeded',
]);
const limitError = (code) => limitErrors.has(code);
const readTimeout = 10000;
const secret = randomBytes(32);
const firstSignals = new WeakMap();
const observedAccounts = new WeakMap();
const sessionTag = (value) => createHmac('sha256', secret).update(value).digest('hex');
// Notifications can identify a different account on exactly the same plan.
// They are never a way to establish ownership of a shared meter.
function matchesAccount(meter, data, source) {
  if (data?.accountId == null) return true;
  if (!identifier(data.accountId)) return false;
  const tag = sessionTag(data.accountId);
  if (meter.owner) return observedAccounts.get(meter) === tag;
  if (!source) return false;
  // A notification can be in the same pipe packet as our first reply. It is
  // a constraint on that reply, never a substitute for a full account read.
  if (!firstSignals.has(source)) firstSignals.set(source, tag);
  return firstSignals.get(source) === tag;
}
// Exact app-server PlanType values only. A future tier must be classified
// before a thread can receive a project or an approved delegation.
const personal = new Set(['free', 'go', 'plus', 'pro', 'prolite', 'promax']);
const identifier = (s) =>
  typeof s === 'string' && s.length > 0 && s.length <= 512 && !/[\s\x00-\x1f\x7f-\x9f]/.test(s);
function accountInfo(raw) {
  const a = raw?.account;
  if (!a) return { state: 'login' };
  if (
    a.type !== 'chatgpt' ||
    (raw.requiresOpenaiAuth !== undefined && raw.requiresOpenaiAuth !== true) ||
    !personal.has(a.planType) ||
    (raw.userId == null
      ? !identifier(a.email) || !/^[^@]+@[^@]+$/.test(a.email)
      : !identifier(raw.userId)) ||
    (a.workspaceName != null && typeof a.workspaceName !== 'string')
  )
    return { state: 'unsupported' };
  return { state: 'connected', plan: a.planType };
}
// Never persist or publish identifiers. A restart clears all shared account observations.
function fingerprint(raw, limits) {
  if (accountInfo(raw).state !== 'connected') return null;
  if (limits?.accountId != null && !identifier(limits.accountId)) return null;
  if (!matchesPlan(limits, raw.account.planType)) return null;
  const user = raw.userId == null ? ['email', raw.account.email] : ['user', raw.userId];
  return createHmac('sha256', secret)
    .update(JSON.stringify([user, raw.account.workspaceName, raw.account.planType, limits?.accountId]))
    .digest('hex');
}
function bucket(data) {
  const map = data?.rateLimitsByLimitId;
  const b = map && Object.keys(map).length ? map.codex : data?.rateLimits;
  return b && (!b.limitId || b.limitId === 'codex') ? b : null;
}
// The account and usage endpoints can straddle a workspace switch. The
// snapshot's optional PlanType must agree whenever it is supplied.
function matchesPlan(data, plan) {
  const observed = bucket(data)?.planType;
  return observed == null || (personal.has(observed) && observed === plan);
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
  if (meter.owner && !matchesAccount(meter, data)) {
    meter.unverified = true;
    meter.notify();
    return true;
  }
  const u = usage(data, now);
  if (u.limited) {
    meter.rateLimit(now);
    return true;
  }
  if (meter.owner && !meter.unverified) meter.sample(u.rates, now, { partial: true });
  return false;
}
function update(w, raw, data, session, meter = w.flight.meter, observedAt, source) {
  const received = w.flight.clock();
  // A second project may have dispatched after this read began. Never let
  // the older response settle that project's pending debit.
  const now = observedAt ?? received;
  if (!Number.isSafeInteger(now) || received < now || received - now >= readTimeout) {
    meter.unverified = true;
    meter.notify();
    throw Error('Codex 사용량 확인 기한이 지났습니다. 다시 확인하세요.');
  }
  const account = accountInfo(raw);
  w.account = { ...account, at: now };
  if (account.state !== 'connected') {
    meter.unverified = true;
    meter.notify();
    throw Error(
      account.state === 'login'
        ? 'PowerShell에서 codex login을 실행하고 ChatGPT로 로그인하세요.'
        : '개인 ChatGPT 계정만 사용할 수 있습니다. 로그인 방식과 개인 요금제를 확인하세요.'
    );
  }
  const owner = fingerprint(raw, data);
  const firstSignal = firstSignals.get(source);
  firstSignals.delete(source);
  if (
    !owner ||
    (meter.owner && owner !== meter.owner) ||
    (firstSignal && (data?.accountId == null || firstSignal !== sessionTag(data.accountId)))
  ) {
    w.account = { state: 'changed' };
    meter.unverified = true;
    meter.notify();
    throw Error('Codex 계정이나 작업 공간이 바뀌었습니다. Weave를 다시 시작하세요.');
  }
  meter.owner = owner;
  if (data?.accountId != null) observedAccounts.set(meter, sessionTag(data.accountId));
  const u = usage(data, now);
  w.account.allowed = u.allowed;
  // An explicit null secondary on a full read is a single window. Never shed a
  // still-current constraint that has already been observed during this process.
  meter.single = u.single && !(meter.windows.seven_day?.reset > now);
  meter.unverified = !u.verified || u.limited || (u.single && !meter.single);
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
module.exports = {
  usage,
  accountInfo,
  update,
  partial,
  blocked,
  bucket,
  matchesPlan,
  matchesAccount,
  limitError,
  readTimeout,
};
