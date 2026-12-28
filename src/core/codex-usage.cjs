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
const projects = new WeakMap();
const epochs = new WeakMap();
const accountEpoch = (meter) => epochs.get(meter);
const sessionTag = (value) => createHmac('sha256', secret).update(value).digest('hex');
// Track the account even while a workspace uses Claude or has no live RPC.
function watchAccount(w) {
  const meter = w.meters.codex;
  if (!projects.has(meter)) projects.set(meter, new Set());
  const peers = projects.get(meter);
  peers.add(w);
  return () => peers.delete(w);
}
// Keep the original owner pinned. A fresh quota reading in one project
// cannot vouch for the login in a peer or for a read already in flight.
function invalidateAccount(meter, w, state = { state: 'changed' }) {
  if (w) w.account = state;
  epochs.set(meter, Symbol());
  meter.unverified = true;
  // Revoke every identity before cancellation can publish a workspace update.
  const peers = [...(projects.get(meter) || [])];
  for (const ws of peers)
    if (ws !== w && ws.account?.state === 'connected') ws.account = { state: 'changed' };
  for (const ws of peers) ws.holdCodex();
  meter.notify();
}
function beginRead(w) {
  const meter = w.meters.codex;
  const epoch = accountEpoch(meter);
  return (raw) => {
    if (epoch !== accountEpoch(meter))
      throw Error('조회 중 Codex 계정 정보가 달라졌습니다. 다시 확인하세요.');
    if (raw === undefined) return;
    requirePersonal(meter, w, raw);
    // A changed user is conclusive even if the subsequent limits RPC fails.
    const known = observedAccounts.get(meter);
    if (known && fingerprint(raw) !== known.user) {
      invalidateAccount(meter, w);
      throw Error('Codex 계정이 바뀌어 구독 한도를 확인할 수 없습니다. Weave를 다시 시작하세요.');
    }
  };
}
// A matching, unlabelled initialization notice can constrain the first
// account read but never authorizes a request.
function routingHint(meter, data, source, initial) {
  return (
    data.authMode === 'chatgpt' &&
    (data.reason === 'workspaceRoutingReady' || (initial && data.reason == null)) &&
    matchesAccount(meter, data, source)
  );
}
// Notifications can identify a different account on exactly the same plan.
// They are never a way to establish ownership of a shared meter.
function matchesAccount(meter, data, source) {
  const known = observedAccounts.get(meter);
  const quotaPlan = bucket(data)?.planType;
  const plan = data?.planType ?? quotaPlan;
  if (quotaPlan != null && plan !== quotaPlan) return false;
  if (data?.accountId != null && !identifier(data.accountId)) return false;
  const id = data?.accountId == null ? null : sessionTag(data.accountId);
  if (meter.owner)
    return (!id || known?.id === id) && (plan == null || known?.plan === plan);
  if (!source) return !id;
  // A notification can be in the same pipe packet as our first reply. It is
  // a constraint on that reply, never a substitute for a full account read.
  const first = firstSignals.get(source) || {};
  if (id && first.id && first.id !== id) return false;
  if (plan != null && first.plan != null && first.plan !== plan) return false;
  firstSignals.set(source, { id: first.id ?? id, plan: first.plan ?? plan });
  return true;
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
function requirePersonal(meter, w, raw) {
  const account = accountInfo(raw);
  if (account.state === 'connected') return account;
  invalidateAccount(meter, w, { ...account, at: w.flight.clock() });
  throw Error(
    account.state === 'login'
      ? 'PowerShell에서 codex login을 실행하고 ChatGPT로 로그인하세요.'
      : '개인 ChatGPT 계정만 사용할 수 있습니다. 로그인 방식과 개인 요금제를 확인하세요.'
  );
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
  return (
    (observed == null || (personal.has(observed) && observed === plan)) &&
    (data?.planType == null || (personal.has(data.planType) && data.planType === plan))
  );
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
    invalidateAccount(meter);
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
function update(w, raw, data, { session, meter = w.flight.meter, observedAt, source, current } = {}) {
  const account = requirePersonal(meter, w, raw);
  // A failed read cannot attest the account/workspace pair. Do not treat
  // an absent quota response as a different login in another project.
  const missingId = observedAccounts.get(meter)?.id && data?.accountId == null;
  if (!data || (missingId && matchesAccount(meter, data))) {
    if (current && !current()) throw Error('Codex 요청이 만료되었습니다.');
    meter.unverified = true;
    w.account = null;
    if (data && usage(data, w.flight.clock()).limited) meter.rateLimit(w.flight.clock());
    else meter.notify();
    throw Error('Codex 구독 한도를 읽지 못했습니다. 연결과 CLI 버전을 확인한 후 다시 시도하세요.');
  }
  const owner = fingerprint(raw, data);
  const firstSignal = firstSignals.get(source);
  firstSignals.delete(source);
  if (
    !owner ||
    (meter.owner && owner !== meter.owner) ||
    (firstSignal?.plan != null && firstSignal.plan !== account.plan) ||
    (firstSignal?.id && (data?.accountId == null || firstSignal.id !== sessionTag(data.accountId)))
  ) {
    invalidateAccount(meter, w);
    throw Error('Codex 계정이나 작업 공간이 바뀌었습니다. Weave를 다시 시작하세요.');
  }
  // Even a withdrawn permission can reveal a different owner. Only a
  // still-current request may establish identity or settle pending usage.
  if (current && !current()) throw Error('Codex 요청이 만료되었습니다.');
  const received = w.flight.clock();
  const now = observedAt ?? received;
  if (!Number.isSafeInteger(now) || received < now || received - now >= readTimeout) {
    meter.unverified = true;
    meter.notify();
    throw Error('Codex 사용량 확인 기한이 지났습니다. 다시 확인하세요.');
  }
  w.account = { ...account, at: now };
  meter.owner = owner;
  if (!observedAccounts.has(meter))
    observedAccounts.set(meter, {
      id: data?.accountId == null ? null : sessionTag(data.accountId),
      user: fingerprint(raw),
      plan: account.plan,
    });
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
    w.flight.cancel('Codex 구독 사용 제한 · 자동 진행을 중지했습니다.', 'limit');
  if (session) w.experience.read({ session, rates: u.rates }, now);
  meter.notify();
  return u;
}
module.exports = {
  watchAccount,
  accountEpoch,
  beginRead,
  invalidateAccount,
  usage,
  accountInfo,
  update,
  partial,
  blocked,
  bucket,
  matchesPlan,
  matchesAccount,
  routingHint,
  limitError,
  readTimeout,
};
