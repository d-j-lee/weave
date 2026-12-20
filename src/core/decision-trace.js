// Historical observations only. No policy, authorization, prompt, or executable state.
(function (root, build) {
  if (typeof module === 'object')
    module.exports = build(
      require('./criteria.js'),
      require('./oversight.js'),
      require('./mission.js'),
      require('./clearance.cjs')
    );
  else
    root.WeaveDecisionTrace = build(
      root.WeaveCriteria,
      root.WeaveChecks,
      root.WeaveMission,
      root.WeaveClearance
    );
})(globalThis, function (C, O, M, clearance) {
  'use strict';
  const phases = ['idle', 'started', 'checking', 'ready', 'busy', 'approval', 'failed', 'ending'];
  const actions = ['start', 'resume', 'continue', 'investigate', 'ask', 'hold', 'wait', 'complete'];
  const targets = [
    '',
    'terminal',
    'board',
    'checks',
    'criteria',
    'tasks',
    'coach',
    'provider',
    'limits',
  ];
  const quotas = ['unknown', 'normal', 'short', 'wait', 'limited'];
  const object = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const count = (x, max) => Number.isSafeInteger(x) && x >= 0 && x <= max;
  const key = (labels, x) => typeof x === 'string' && Object.hasOwn(labels, x);
  const id = (x, pattern) =>
    typeof x === 'string' &&
    pattern.test(x) &&
    !/^[a-f0-9]{64}$/i.test(x) &&
    !clearance.hasCredential(x);

  function restoreCheck(x) {
    if (
      !object(x) ||
      !id(x.id, /^[a-zA-Z0-9-]{1,64}$/) ||
      !count(x.time, 8640000000000000) ||
      !x.time ||
      !key(O.labels, x.status)
    )
      return null;
    return { id: x.id, time: x.time, status: x.status };
  }

  // Validate both newly captured and stored rows. Never repair a partial row
  // into an apparent observation (such as zero tasks or no pending permission).
  function restore(raw) {
    if (!object(raw) || raw.v !== 1) return null;
    const { revision, phase, action, target, level, permission, tasks, waiting, quota } = raw;
    if (
      (raw.goalEpoch !== undefined && !count(raw.goalEpoch, Number.MAX_SAFE_INTEGER)) ||
      !Number.isSafeInteger(revision) ||
      revision <= 0 ||
      !phases.includes(phase) ||
      !actions.includes(action) ||
      !targets.includes(target) ||
      !count(level, 4) ||
      typeof permission !== 'boolean' ||
      (phase === 'approval' && !permission) ||
      !Array.isArray(raw.criteria) ||
      raw.criteria.length > C.limit ||
      !count(tasks, 24) ||
      !count(waiting, tasks) ||
      !quotas.includes(quota)
    )
      return null;

    const criteria = [];
    for (const c of raw.criteria) {
      if (
        !object(c) ||
        !id(c.id, /^[a-z0-9-]{1,50}$/) ||
        criteria.some((r) => r.id === c.id) ||
        !count(c.seq, Number.MAX_SAFE_INTEGER) ||
        !key(C.labels, c.status)
      )
        return null;
      criteria.push({ id: c.id, seq: c.seq, status: c.status });
    }
    const check = restoreCheck(raw.check);
    if (raw.check !== null && !check) return null;
    let grant = null;
    if (raw.grant !== null) {
      const g = raw.grant;
      if (!object(g) || !count(g.limit, 10) || !g.limit || !count(g.used, g.limit)) return null;
      grant = { used: g.used, limit: g.limit };
    }
    return {
      v: 1,
      ...(raw.goalEpoch !== undefined ? { goalEpoch: raw.goalEpoch } : {}),
      revision,
      phase,
      action,
      target,
      level,
      permission,
      criteria,
      tasks,
      waiting,
      check,
      quota,
      grant,
    };
  }

  function quotaAt(s, now) {
    const view = s.flight?.view;
    if (
      !['personal', 'work'].includes(s.routing?.scope) ||
      !quotas.includes(view?.level) ||
      !Array.isArray(view.rows) ||
      !view.rows.length ||
      view.rows.length > 2 ||
      !Number.isSafeInteger(now)
    )
      return 'unknown';
    // Use the same freshness and reset boundaries as the live briefing. The
    // project budget, estimates and per-window figures stay out of history.
    const rows = Array.from(view.rows);
    if (!rows.every(object)) return 'unknown';
    const flight = { view: { rows, level: view.level, unverified: view.unverified } };
    return M.capacity({ flight }, {}, now).missing ? 'unknown' : view.level;
  }

  // The renderer can pass its director snapshot as options. The host supplies
  // the revision being written, the same counters and its own clock.
  function capture(s, decision, options) {
    if (!object(s) || !object(decision) || !object(options)) return null;
    const { revision, level, armed, left, limit, now = Date.now() } = options;
    if (
      typeof armed !== 'boolean' ||
      (armed && (!count(limit, 10) || !limit || !count(left, limit))) ||
      (s.pendingPermission !== undefined && typeof s.pendingPermission !== 'boolean') ||
      !Array.isArray(s.checks) ||
      s.checks.length > 8 ||
      (s.checks.length && !object(s.checks[0])) ||
      !Array.isArray(s.tasks) ||
      s.tasks.length > 24
    )
      return null;
    let waiting = 0;
    for (const task of s.tasks) {
      if (typeof task?.waiting !== 'boolean') return null;
      if (task.waiting) waiting++;
    }
    return restore({
      v: 1,
      revision,
      goalEpoch: s.goalEpoch,
      phase: s.phase,
      action: decision.action,
      target: decision.target === undefined ? '' : decision.target,
      level,
      permission: s.pendingPermission === true || s.phase === 'approval',
      criteria: s.criteria,
      tasks: s.tasks.length,
      waiting,
      check: s.checks.length ? s.checks[0] : null,
      quota: quotaAt(s, now),
      grant: armed ? { used: limit - left, limit } : null,
    });
  }
  return { capture, restore, restoreCheck };
});
