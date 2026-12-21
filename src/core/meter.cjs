// Only usage observations and estimates cross this module's boundary. The browser
// runs the same accounting against its own in-memory fixture, without host access.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(require('./runway.js'), require('./policy.cjs').check);
  else
    root.WeaveMeter = build(root.WeaveRunway, (ok, message = '잘못된 요청입니다.') => {
      if (!ok) throw Error(message);
    });
})(globalThis, function (R, check) {
  'use strict';
  // Even the cheapest such calls together cover 100% of the newly observed period.
  const deferredLimit = Math.ceil(100 / Math.min(...Object.values(R.costs).flat()));
  // A drop must repeat at least this much later, within this much of the period end.
  const confirmGap = 60000;
  const holdLifetime = 10 * 60000;
  const invalidHold = '협업 한도 보호 시간이 지났거나 배정이 바뀌었습니다. 다시 확인하세요.';
  // A hold belongs to the two meter instances, not a project name, account label or UI ID.
  // Neither a held call nor a release is a provider observation or a dispatch.
  function holdDelegation(meters, counts, reserve, now = Date.now()) {
    check(Number.isSafeInteger(now) && Number.isInteger(reserve) && reserve >= 5 && reserve <= 50);
    const entries = ['claude', 'codex'].map((provider) => {
      const m = meters[provider],
        calls = counts[provider];
      check(m instanceof Meter && m.provider === provider && Number.isSafeInteger(calls) && calls > 0);
      m.expire(now);
      return [m, { calls, reserve, start: now, until: now + holdLifetime }];
    });
    // Check and publish all claims synchronously before invoking any observer.
    for (const [m, item] of entries)
      check(
        R.fitsDelegation(m.view(reserve, now), item.calls),
        (m.provider === 'claude' ? 'Claude Code' : 'Codex') +
          ' · 구현부터 종합 판단까지 필요한 구독 여유가 부족합니다.'
      );
    const hold = Object.freeze({
      release() {
        clearTimeout(timer);
        const changed = entries.filter(([m]) => m.holds.delete(hold));
        for (const [m] of changed) m.notify();
      },
    });
    const timer = setTimeout(hold.release, holdLifetime);
    timer.unref?.();
    for (const [m, item] of entries) m.holds.set(hold, item);
    try {
      for (const [m] of entries) m.notify();
      return hold;
    } catch (error) {
      hold.release();
      throw error;
    }
  }
  // One conservative pool per app instance. No account credentials or private billing endpoints.
  class Meter {
    constructor(provider = 'claude') {
      this.provider = provider;
      this.windows = {};
      this.peak = [0, 0];
      this.pending = [0, 0];
      this.holds = new Map();
      this.covered = [0, 0];
      // Receipt timestamps may precede a charge even when the mailbox drains later.
      // Never keep a prompt, project identifier or account identity in these queues.
      this.unmatched = [[], []];
      this.lastDebitAt = 0;
      this.deferred = [[], []];
      this.lastProbeAt = 0;
      this.limited = false;
      this.listeners = new Set();
      this.waking = null;
      this.spent = 0;
      // A lower Codex reading in a live period waits here until a later full read
      // repeats it. Only then does it replace the higher baseline.
      this.lowered = {};
      // The highest usage observed in each live period. After an accepted drop,
      // a rise back to this level is not new usage and pays off no booking.
      this.ceiling = [0, 0];
    }
    get keys() {
      return this.single ? R.keys.slice(0, 1) : R.keys;
    }
    notify() {
      for (const fn of this.listeners) fn();
    }
    defer(i, at, amount) {
      const records = this.deferred[i];
      records.push({ at, amount });
      if (records.length > deferredLimit) {
        records.sort((a, b) => a.at - b.at);
        records.shift();
      }
    }
    book(i, at, amount) {
      const entries = this.unmatched[i];
      this.pending[i] += amount;
      const last = entries.at(-1);
      if (last?.at === at) last.amount += amount;
      else {
        entries.push({ at, amount });
        if (last?.at > at) entries.sort((a, b) => a.at - b.at);
      }
      // Extremely long or noisy periods retain a conservative, bounded queue.
      // Coalesce at the later time so an older reading can never release too much.
      if (entries.length > deferredLimit) {
        entries[1].amount += entries[0].amount;
        entries.shift();
      }
    }
    reconcile(i, at, delta, provisional) {
      const entries = this.unmatched[i];
      // Attribute an increase just once, to the oldest estimates that existed
      // when this reading was made. Extra usage cannot prepay a newer request.
      let n = 0;
      while (n < entries.length && entries[n].at <= at && delta > 0) {
        const item = entries[n];
        const matched = Math.min(item.amount, delta);
        this.covered[i] += matched;
        item.amount -= matched;
        delta -= matched;
        if (!item.amount) n++;
      }
      if (n) entries.splice(0, n);
      if (!provisional) {
        this.pending[i] = Math.max(0, this.pending[i] - this.covered[i]);
        this.covered[i] = 0;
      }
    }
    // Claude must start the approved prompt to get a fresh status line. Booking
    // it never fabricates a reading. Codex can measure first and uses take().
    reserveProbe(now = Date.now()) {
      check(this.provider === 'claude' && Number.isSafeInteger(now) && now >= this.lastDebitAt);
      this.spent++;
      this.lastDebitAt = this.lastProbeAt = now;
      for (const [i, k] of R.keys.entries()) {
        const estimate = R.costs.short[i];
        if (this.windows[k]?.reset > now) this.book(i, now, Math.max(estimate, this.peak[i]));
        else this.defer(i, now, estimate);
      }
      this.notify();
    }
    sample(raw, now = Date.now(), { partial = false } = {}) {
      const clean = R.normalize(raw, now, this.provider);
      const beforeProbe = now < this.lastProbeAt;
      const full = this.provider === 'codex' && !partial && !beforeProbe;
      // A drop within a live period is trusted only when a later full read repeats
      // the same value for the same period. Usage can fall after a server
      // correction; one reading alone may be stale or mixed up.
      // Two reads close together can repeat one lagging snapshot. The period end
      // can move by a few seconds between reads of the same period.
      const repeats = (k) => {
        const seen = this.lowered[k],
          item = clean[k];
        return (
          full &&
          !!seen &&
          !!item &&
          now - seen.at >= confirmGap &&
          seen.used === item.used &&
          Math.abs(seen.reset - item.reset) <= confirmGap &&
          seen.minutes === item.minutes
        );
      };
      // Decide once, before candidates or windows change.
      const confirmed = Object.fromEntries(R.keys.map((k) => [k, repeats(k)]));
      const lower = (item, old) =>
        !!item &&
        !!old &&
        now >= old.at &&
        old.reset > now &&
        old.minutes === item.minutes &&
        item.used < old.used;
      const rejected = (item, old, k) =>
        !item ||
        (old &&
          (now < old.at ||
            (old.reset > now &&
              (old.minutes !== item.minutes || (item.used < old.used && !confirmed[k])))));
      // Check the complete read before notifying peers or reconciling either period.
      // A duration change alone is not evidence of a reset in the active period.
      if (this.provider === 'codex' && !partial) {
        if (this.keys.some((k) => rejected(clean[k], this.windows[k], k))) this.unverified = true;
        if (full)
          for (const k of R.keys) {
            const item = clean[k],
              seen = this.lowered[k];
            if (!lower(item, this.windows[k]) || confirmed[k]) delete this.lowered[k];
            // The same value again keeps the time it was first seen.
            else if (
              !seen ||
              seen.used !== item.used ||
              seen.minutes !== item.minutes ||
              Math.abs(seen.reset - item.reset) > confirmGap
            )
              this.lowered[k] = { used: item.used, reset: item.reset, minutes: item.minutes, at: now };
          }
      }
      let changed = false;
      for (const [i, k] of R.keys.entries()) {
        const item = clean[k],
          old = this.windows[k];
        if (rejected(item, old, k)) continue;
        // Sparse or pre-probe notifications can tighten a known period, never replace it.
        if (partial || beforeProbe) {
          if (!old || item.minutes !== old.minutes || item.reset !== old.reset || item.used <= old.used)
            continue;
          item.at = old.at;
        }
        // Do not let an out-of-order status redraw replenish the same period.
        if (old && old.reset > now) {
          item.reset = Math.max(old.reset, item.reset);
          const delta = item.used - Math.max(old.used, this.ceiling[i]);
          this.peak[i] = Math.max(this.peak[i], Math.ceil(delta * 10) / 10);
          if (!beforeProbe) this.reconcile(i, now, delta, partial || this.unverified);
          this.ceiling[i] = Math.max(this.ceiling[i], old.used, item.used);
        } else {
          this.unmatched[i].length = 0;
          this.pending[i] = 0;
          this.covered[i] = 0;
          this.peak[i] = 0;
          this.ceiling[i] = item.used;
        }
        if (this.deferred[i].length && !beforeProbe && !partial && !this.unverified) {
          // The first reading gives a baseline, not proof of payment for a probe
          // or a reservation made before the secondary window was reported.
          const minutes = item.minutes ?? [300, 10080][i];
          const since = item.reset - (minutes + 5) * 60000; // Same tolerance as normalize.
          for (const call of this.deferred[i]) if (call.at >= since) this.book(i, call.at, call.amount);
          this.deferred[i].length = 0;
        }
        this.windows[k] = item;
        changed = true;
      }
      if (
        !partial &&
        !beforeProbe &&
        this.limited &&
        !this.unverified &&
        this.keys.every((k) => this.windows[k]?.at === now && this.windows[k].used < 100) &&
        now >= this.retryAfter
      )
        this.limited = false;
      if (changed) this.notify();
      return changed;
    }
    rateLimit(now = Date.now()) {
      this.limited = true;
      const blocked = Object.values(this.windows).filter((x) => x.used >= 95 && x.reset > now);
      this.retryAfter = blocked.length ? Math.max(...blocked.map((x) => x.reset)) : now + 10 * 60000;
      this.notify();
    }
    expire(now) {
      // A suspended computer may run a request callback before the timeout callback.
      for (const [hold, item] of this.holds) if (now >= item.until) hold.release();
    }
    view(reserve, now = Date.now(), learned, hold) {
      this.expire(now);
      if (hold !== undefined) {
        const item = this.holds.get(hold);
        check(item && now >= item.start, invalidHold);
      }
      if (!this.holds.size) return R.project(this, reserve, now, learned);
      const held = [0, 0];
      let holdReserve = 0;
      for (const [owner, item] of this.holds) {
        holdReserve = Math.max(holdReserve, item.reserve);
        if (owner === hold) continue;
        for (const [i, cost] of R.costs.delegate.entries())
          held[i] += R.delegationCost(item.calls, cost, Math.max(R.costs.short[i], this.peak[i]));
      }
      return R.project({ ...this, held, holdReserve }, reserve, now, learned);
    }
    take(kind, reserve, now = Date.now(), learned, hold) {
      check(
        Number.isSafeInteger(now) && now >= this.lastDebitAt,
        '구독 사용량의 시각을 다시 확인하세요.'
      );
      const v = this.view(reserve, now, learned, hold);
      const choice = v.actions.find((a) => a.kind === kind);
      check(
        choice?.ok,
        v.level === 'normal' || v.level === 'short'
          ? '이 작업은 안전 여유를 넘을 수 있습니다. 구독 한도를 확인하세요.'
          : v.why
      );
      if (hold !== undefined) {
        const item = this.holds.get(hold);
        check(kind === 'delegate' && R.fitsDelegation(v, item.calls), invalidHold);
        item.calls--;
        if (!item.calls) this.holds.delete(hold);
      }
      this.spent++;
      this.lastDebitAt = now;
      choice.estimate.forEach((x, i) => this.book(i, now, x));
      if (this.provider === 'codex' && this.single) {
        const prediction = kind === 'normal' && Number.isFinite(learned?.[1]) ? learned[1] : 0;
        this.defer(1, now, Math.max(R.costs[kind][1], prediction));
      }
      this.notify();
    }
  }
  return { Meter, holdDelegation };
});
