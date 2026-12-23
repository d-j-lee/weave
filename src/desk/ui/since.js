'use strict';
// What came while the person was looking elsewhere: from the last moment this
// session was on their screen. Only counted from the record, no model is asked.
(function (root, make) {
  const api = make();
  if (typeof module === 'object') module.exports = api;
  else root.Since = api;
})(this, function () {
  const gap = 120000; // A glance at another window is not an absence.

  // steps: the outline, items: what the lane holds from `from` on,
  // seen: when it was last on screen, now: this moment
  function since({ steps, items, from = 0, seen, now }) {
    if (!seen || now - seen < gap) return null;
    // Words the person sent from another window are theirs, not news.
    const late = steps.filter((s) => s.at > seen);
    const reports = late.filter((s) => s.kind === 'report');
    const files = new Map();
    let failed = 0;
    let asks = 0;
    let agents = 0;
    let ends = 0;
    let first = null;
    for (const i of items) {
      if (!(i.at > seen)) continue;
      if (i.kind === 'say' || i.kind === 'update' || i.kind === 'tool' || i.kind === 'ask' || i.kind === 'agent') if (!first || i.at < first.at) first = i;
      if (i.kind === 'tool' && i.family === 'edit' && i.target && i.state !== 'failed' && i.state !== 'denied') files.set(i.target, (files.get(i.target) || 0) + 1);
      else if (i.kind === 'tool' && i.state === 'failed') failed++;
      else if (i.kind === 'ask' && i.state === 'run') asks++;
      else if (i.kind === 'agent' && i.state === 'ok') agents++;
      else if (i.kind === 'mark' && i.mark === 'end') ends++;
    }
    const step = late.find((s) => s.kind !== 'me');
    if (step && (!first || step.at < first.at)) first = step;
    if (!first) return null;
    return {
      away: now - seen,
      seen,
      first: { off: first.off ?? Number(String(first.id).split(':')[0]), at: first.at },
      reports: reports.map((r) => r.text),
      files: [...files.keys()],
      // The lane holds only the end of a long record.
      part: from > 0 && !items.some((i) => i.at <= seen),
      failed,
      asks,
      agents,
      ends,
    };
  }
  return { since, gap };
});
