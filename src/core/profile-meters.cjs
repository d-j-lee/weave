'use strict';
const { Meter } = require('./meter.cjs');
const { check } = require('./policy.cjs');

// A config directory can host different logins over time. Reuse observations
// only for the same profile AND the same verified account. Keep the comparison
// objects in the host, never in a view, journal, or a serialized grant.
class ProfileMeters {
  #profiles = new Map();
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
    await route.refresh();
    check(!ws.disposed, '닫힌 프로젝트입니다.');
    const meter = this.get(route);
    if (!reset && meter === ws.meters.claude) return;
    try {
      // A live PTY may still report the old account. Do not connect its output
      // to the new pool or accept new grants until the old activity has ended.
      check(!ws.active, '계정이 달라졌습니다. 진행 중인 작업을 종료하고 계정을 다시 확인하세요.');
      // A status recheck can temporarily lose the login. Keep only the
      // owner-guarded resume target so the original account can return.
      ws.replaceClaudeMeter(meter, !initial, !reset && route.settings.scope !== 'unset');
    } catch (err) {
      route.reset(route.settings);
      ws.flight.cancel('계정 변경 · 자동 진행을 해제했습니다.');
      throw err;
    }
  }
}
module.exports = { ProfileMeters };
