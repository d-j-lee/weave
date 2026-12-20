// Session-local cursors only. No prompts, decisions, logins or approval tokens
// are retained here. A receipt never advances the project's journal or grants.
(function (root, factory) {
  if (typeof module === 'object') module.exports = factory();
  else root.WeaveReturn = factory();
})(globalThis, () => {
  'use strict';
  const valid = (n) => Number.isSafeInteger(n) && n > 0;
  // Recreating a Director, invalidating its store, or changing the login
  // invalidates comparisons, even if both stores happen to have the same size.
  const scope = (s) =>
    JSON.stringify([
      s.cwd,
      s.provider,
      s.routing?.epoch,
      s.routing?.scope,
      s.routing?.kind,
      s.director?.stream,
    ]);
  function register() {
    const points = new WeakMap();
    function current(owner, s) {
      const point = points.get(owner);
      if (!point) return null;
      if (point.scope === scope(s) && valid(s.director?.stream)) return point;
      points.delete(owner);
      return null;
    }
    function leave(owner, s, revision) {
      const p = current(owner, s);
      if (!valid(revision) || !valid(s.director?.stream) || revision < s.director.stream) {
        points.delete(owner);
        return;
      }
      if (p) p.away = true;
      else points.set(owner, { scope: scope(s), from: revision, away: true });
    }
    function back(owner, s, revision) {
      const p = current(owner, s);
      if (!p?.away) return;
      if (!valid(revision) || revision <= p.from) points.delete(owner);
      else {
        p.away = false;
        p.until = revision;
      }
    }
    function observe(owner, s, revision) {
      // A decision can also arrive while a journal-only sheet is open.
      if (!current(owner, s) && valid(revision) && revision < s.director?.revision) {
        leave(owner, s, revision);
        back(owner, s, s.director.revision);
      }
    }
    function changes(owner, s) {
      const p = current(owner, s);
      const d = s.director;
      // IPC may carry the end marker before the visible state catches up.
      if (!p || p.away || !valid(d.revision) || d.revision < p.until) return null;
      const count = d.revision - p.from;
      if (count <= 0) return null;
      return {
        scope: p.scope,
        through: d.revision,
        count,
        partial: count > d.history.length,
        latest: d.history[0],
      };
    }
    function acknowledge(owner, s, receipt) {
      const p = current(owner, s);
      if (
        !p ||
        !receipt ||
        p.scope !== receipt.scope ||
        !valid(receipt.through) ||
        receipt.through > s.director.revision ||
        receipt.through <= p.from
      )
        return;
      if (!p.away && receipt.through === s.director.revision && receipt.through >= p.until)
        points.delete(owner);
      else p.from = receipt.through;
    }
    return { leave, back, changes, observe, acknowledge };
  }
  return { register, scope };
});
