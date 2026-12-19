'use strict';
const R = require('./runway.js');
const { check } = require('./policy.cjs');
// One conservative pool per app instance. No account credentials or private billing endpoints.
class Meter {
  constructor(provider = 'claude') {
    this.provider = provider;
    this.windows = {};
    this.peak = [0, 0];
    this.pending = [0, 0];
    this.covered = [0, 0];
    this.limited = false;
    this.listeners = new Set();
    this.waking = null;
    this.spent = 0;
  }
  get keys() {
    return this.single ? R.keys.slice(0, 1) : R.keys;
  }
  notify() {
    for (const fn of this.listeners) fn();
  }
  sample(raw, now = Date.now(), { partial = false } = {}) {
    const clean = R.normalize(raw, now, this.provider);
    let changed = false;
    for (const [i, k] of R.keys.entries()) {
      const item = clean[k],
        old = this.windows[k];
      if (!item || (old && now < old.at)) continue;
      // Sparse notifications can tighten a known period, never refresh or replace it.
      if (partial) {
        if (!old || item.minutes !== old.minutes || item.reset !== old.reset || item.used <= old.used)
          continue;
        item.at = old.at;
      }
      // Do not let an out-of-order status redraw replenish the same period.
      if (old && old.reset > now && old.minutes === item.minutes) {
        if (item.used < old.used) continue;
        item.reset = Math.max(old.reset, item.reset);
        const delta = item.used - old.used;
        this.peak[i] = Math.max(this.peak[i], Math.ceil(delta * 10) / 10);
        // Only reconcile reservations on a verified read. Never credit a later
        // reservation with a usage increase that preceded it.
        if (partial || this.unverified)
          this.covered[i] = Math.min(this.pending[i], this.covered[i] + delta);
        else {
          this.pending[i] = Math.max(0, this.pending[i] - this.covered[i] - delta);
          this.covered[i] = 0;
        }
      } else {
        this.pending[i] = 0;
        this.covered[i] = 0;
        this.peak[i] = 0;
      }
      this.windows[k] = item;
      changed = true;
    }
    if (
      !partial &&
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
  view(reserve, now = Date.now(), learned) {
    return R.project(this, reserve, now, learned);
  }
  take(kind, reserve, now = Date.now(), learned) {
    const v = this.view(reserve, now, learned);
    const choice = v.actions.find((a) => a.kind === kind);
    check(
      choice?.ok,
      v.level === 'normal' || v.level === 'short'
        ? '이 작업은 안전 여유를 넘을 수 있습니다. 구독 한도를 확인하세요.'
        : v.why
    );
    this.spent++;
    choice.estimate.forEach((x, i) => (this.pending[i] += x));
    this.notify();
  }
}
module.exports = { Meter };
