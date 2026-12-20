// A read-only projection of the owning director's newest-first history.
// Position defines adjacency. Clocks can move backwards and revisions restart.
(function (root, build) {
  if (typeof module === 'object') module.exports = build(require('./decision-trace.js'));
  else root.WeaveDecisionPath = build(root.WeaveDecisionTrace);
})(globalThis, function (T) {
  'use strict';
  const sameRun = (a, b) => !!a && a.id === b?.id && a.time === b.time;
  const sameGoal = (a, b) => typeof a === 'string' && !!a.trim() && a === b;

  // A gap breaks traversal even if a later goal has the same wording.
  function build(s, director = s.director) {
    const current = T.capture(s, director?.decision, director);
    const history = director?.history?.slice(0, 80) || [];
    let live = current ? 'linked' : 'missing';
    const rows = history.map((row, i) => {
      const observation = T.restore(row.trace);
      const adjacent = i ? history[i - 1].goal : s.goal;
      const neighbor = i ? history[i - 1].trace : current;
      const matches =
        sameGoal(row.goal, adjacent) &&
        (!observation || !neighbor || observation.goalEpoch === neighbor.goalEpoch);
      if (!matches) live = 'goal';
      else if (live === 'linked' && !observation) live = 'missing';
      return {
        at: row.at,
        actor: row.actor === 'user' ? 'user' : 'director',
        observation,
        next: !i ? 'latest' : matches ? 'linked' : 'goal',
        live,
      };
    });
    const retained =
      Array.isArray(s.checks) && s.checks.length <= 8
        ? Array.from(s.checks, (x) => T.restoreCheck(x))
        : [];
    const checks = retained.every(Boolean) ? retained : [];
    return { rows, current, checks };
  }

  function changes(a, b) {
    if (!b) return [];
    const fields = [];
    const before = new Map(a.criteria.map((c) => [c.id, c]));
    if (before.size !== b.criteria.length || b.criteria.some((c) => !before.has(c.id)))
      fields.push('criteriaSet');
    else if (b.criteria.some((c) => before.get(c.id).status !== c.status)) fields.push('criteria');
    else if (b.criteria.some((c) => before.get(c.id).seq !== c.seq)) fields.push('criteriaEdit');
    if (a.check && b.check && !sameRun(a.check, b.check)) fields.push('anotherRun');
    else if (a.check?.status !== b.check?.status) fields.push('check');
    if (a.tasks !== b.tasks || a.waiting !== b.waiting) fields.push('tasks');
    for (const field of ['permission', 'phase', 'quota', 'level'])
      if (a[field] !== b[field]) fields.push(field);
    if (a.action !== b.action || a.target !== b.target) fields.push('decision');
    if (a.grant?.limit !== b.grant?.limit || a.grant?.used !== b.grant?.used) fields.push('grant');
    return fields;
  }

  function review(series, index) {
    const { rows, checks } = series;
    if (!Number.isInteger(index) || !rows[index]) return null;
    const row = rows[index];
    const then = row.observation;
    const next = row.next === 'linked' ? rows[index - 1].observation : null;
    const current = row.live === 'linked' ? series.current : null;
    const links = [];
    if (then && current) {
      // An expired or ambiguous reference never falls back to the latest run.
      const retained = checks.filter((x) => x.id === then.check?.id);
      if (retained.length === 1 && sameRun(then.check, retained[0]))
        links.push({ kind: 'check', ref: then.check.id, status: retained[0].status });
      current.criteria.forEach((c, i) => {
        const prior = then.criteria.find((p) => p.id === c.id);
        if (prior && (prior.status !== c.status || prior.seq !== c.seq))
          links.push({ kind: 'criterion', ref: c.id, number: i + 1, status: c.status });
      });
    }
    return {
      then,
      next: then && next,
      current,
      nextState: !then || (row.next === 'linked' && !next) ? 'missing' : row.next,
      liveState: row.live,
      toNext: then ? changes(then, next) : [],
      toCurrent: then ? changes(then, current) : [],
      links,
    };
  }

  // Count consecutive observations of one condition, never executions or incidents.
  function recurring({ current, rows }) {
    if (!current) return null;
    const tests = [];
    if (current.permission) tests.push(['permission', (x) => x.permission]);
    for (const c of current.criteria) {
      if (c.status === 'blocked' || c.status === 'stale')
        tests.push([
          c.status,
          (x) => x.criteria.some((p) => p.id === c.id && p.seq === c.seq && p.status === c.status),
        ]);
    }
    const run = current.check;
    if (['failed', 'error'].includes(run?.status))
      tests.push(['check', (x) => sameRun(run, x.check) && x.check.status === run.status]);
    if (['limited', 'wait'].includes(current.quota))
      tests.push(['quota', (x) => x.quota === current.quota]);
    for (const [kind, test] of tests) {
      let count = 0;
      for (const row of rows) {
        if (row.live !== 'linked' || !test(row.observation)) break;
        count++;
      }
      if (count >= 2) return { kind, count };
    }
    return null;
  }
  return { build, review, recurring };
});
