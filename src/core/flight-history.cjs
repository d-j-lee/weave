'use strict';

// Display evidence only. No decision in the scheduler may read this history.
const limit = 12;
const kinds = [
  'arm',
  'start',
  'warning',
  'normal',
  'short',
  'fallback',
  'cooldown',
  'parking',
  'parked',
  'probe',
  'resume',
  'resumeShort',
  'resumeFallback',
  'hold',
];
const reasons = [
  'external',
  'permission',
  'limit',
  'session',
  'activity',
  'eligibility',
  'noProgress',
  'exhausted',
  'failure',
  'signal',
  'quota',
  'freshness',
  'timing',
];
const count = (n, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const timestamp = (ms) => count(ms, 8640000000000000);
const exact = (obj, keys) =>
  obj !== null &&
  typeof obj === 'object' &&
  !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length &&
  keys.every((key) => Object.hasOwn(obj, key));
const fields = ['at', 'kind', 'level', 'left', 'steps', 'failures', 'reserve', 'wakeAt', 'rows'];
function valid(entry) {
  if (!exact(entry, entry?.kind === 'hold' ? [...fields, 'reason'] : fields)) return false;
  const { at, kind, level, left, steps, failures, reserve, wakeAt, rows } = entry;
  return (
    timestamp(at) &&
    timestamp(wakeAt) &&
    kinds.includes(kind) &&
    (kind !== 'hold' || reasons.includes(entry.reason)) &&
    ['normal', 'short', 'wait', 'limited', 'unknown'].includes(level) &&
    count(left, 12) &&
    count(steps) &&
    count(failures, steps) &&
    count(reserve, 50) &&
    reserve >= 5 &&
    Array.isArray(rows) &&
    [1, 2].includes(rows.length) &&
    rows.every(
      (r) =>
        exact(r, ['status', 'left', 'need', 'short']) &&
        ['fresh', 'elapsed', 'stale', 'unknown'].includes(r.status) &&
        (r.status === 'fresh'
          ? Number.isFinite(r.left) && r.left >= 0 && r.left <= 100
          : r.left === null) &&
        Number.isFinite(r.short) &&
        r.short > reserve &&
        Number.isFinite(r.need) &&
        r.need >= r.short &&
        r.need <= reserve + 100
    )
  );
}

// Missing or malformed optional evidence must not discard a usable older checkpoint.
function restore(history) {
  return Array.isArray(history) && history.length <= limit && history.every(valid) ? history : [];
}

function append(history, point, kind, view, reason) {
  const { time: at, left, steps, failures, wakeAt } = point;
  const { level, reserve, actions } = view;
  const normal = actions.find((a) => a.kind === 'normal').estimate;
  const short = actions.find((a) => a.kind === 'short').estimate;
  const rows = view.rows.map((r, i) => {
    const status = view.unverified ? 'unknown' : r.status;
    return {
      status,
      left: status === 'fresh' ? r.left : null,
      need: reserve + normal[i],
      short: reserve + short[i],
    };
  });
  const entry = { at, kind, level, left, steps, failures, reserve, wakeAt, rows };
  if (kind === 'hold') entry.reason = reason;
  if (!valid(entry)) return history;
  const last = history.at(-1);
  if (last?.kind === kind && last.left === left && last.level === level) return history;
  return [...history.slice(1 - limit), entry];
}
module.exports = { restore, append };
