'use strict';
const { Meter } = require('./meter.cjs');
const { check } = require('./policy.cjs');
const changed = '계정이 달라졌습니다. 진행 중인 작업을 종료하고 계정을 다시 확인하세요.';

// A config directory can host different logins over time. Reuse observations
// only for the same profile AND the same verified account. Keep the comparison
// objects in the host, never in a view, journal, or a serialized grant.
class ProfileMeters {
  #profiles = new Map();
  #open = new Set();
  watch(ws) {
    if (this.#open.has(ws)) return;
    this.#open.add(ws);
    const route = ws.routing;
    ws.releaseProfile = () => {
      this.#open.delete(ws);
      route.observed = undefined;
    };
    route.observed = (account, revoked) => {
      if (ws.disposed) return;
      const affected = revoked ? [ws] : [];
      // A transport error or a mismatched project path tells us nothing about
      // another project's login. A signed-out profile is shared evidence.
      if (
        account.kind !== 'unknown' ||
        ['signedOut', 'credentials', 'unmatched', 'organization'].includes(account.reason)
      ) {
        const id = route.meterKey();
        for (const peer of this.#open) {
          if (peer === ws || peer.disposed || peer.routing.meterKey() !== id) continue;
          if (peer.routing.observePeer(account)) affected.push(peer);
        }
      }
      // Every affected grant must already be invalid when cancellation
      // releases a shared reservation or publishes the first view update.
      for (const project of affected) project.holdClaude();
      for (const project of affected) project.update();
      // A return to the old meter cannot rebind a revoked terminal.
      if (ws.provider === 'claude' && ws.pty) check(!ws.inputBlocked, changed);
    };
  }
  get(route) {
    const id = route.meterKey();
    const manual = route.settings.scope === 'unset';
    if (!manual && route.actor.kind === 'unknown') return new Meter();
    const entries = this.#profiles.get(id) || [];
    const entry = entries.find(({ actor }) =>
      manual ? actor === null : actor && route.same(actor, route.actor)
    );
    if (entry) return entry.meter;
    const meter = new Meter();
    entries.push({ actor: manual ? null : route.actor, meter });
    this.#profiles.set(id, entries);
    return meter;
  }
  async refresh(ws, { reset = false, initial = false } = {}) {
    const route = ws.routing;
    check(!ws.disposed, '닫힌 프로젝트입니다.');
    this.watch(ws);
    const account = await route.refresh();
    check(!ws.disposed, '닫힌 프로젝트입니다.');
    check(route.actor === account, changed);
    const meter = this.get(route);
    if (!reset && meter === ws.meters.claude) return;
    try {
      // A live PTY may still report the old account. Do not connect its output
      // to the new pool or accept new grants until the old activity has ended.
      check(!ws.active, changed);
      // A status recheck can temporarily lose the login. Keep only the
      // owner-guarded resume target so the original account can return.
      ws.replaceClaudeMeter(meter, !initial, !reset && route.settings.scope !== 'unset');
    } catch (err) {
      route.reset(route.settings);
      ws.holdClaude();
      throw err;
    }
  }
}
module.exports = { ProfileMeters };
