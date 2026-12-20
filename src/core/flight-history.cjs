'use strict';
const { profileBinding, binding, sameOwner, forgetOwners } = require('./record-scope.cjs');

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
// Bound checkpoint files never share a name with legacy, provider-only files.
// Personal Codex does not change when a project switches Claude profiles.
function previousScope(ws) {
  if (!ws.routing) return null;
  if (ws.provider !== 'codex') return profileBinding(ws);
  return profileBinding({
    provider: 'codex',
    journal: ws.journal,
    routing: { folder: ws.routing.folder, settings: { scope: ws.routing.settings?.scope } },
  });
}
function scope(ws) {
  return ws.routing ? binding(ws, previousScope(ws)) : null;
}
function location(ws) {
  const legacy = ws.journal.file + (ws.provider === 'codex' ? '.codex.flight' : '.flight');
  const previous = previousScope(ws);
  const key = previous && binding(ws, previous);
  const fileFor = (k) => (k ? legacy + '.' + k.slice(0, 32) + '.enc' : legacy);
  return {
    scope: key,
    legacy,
    previous: previous === key ? null : fileFor(previous),
    file: fileFor(key),
  };
}
function accountMatches(ws, key) {
  const route = ws.routing;
  if (!key) return true;
  if (!route || route.broken) return false;
  if (ws.provider === 'codex') return route.settings?.scope === 'personal' && sameOwner(ws, key);
  if (typeof route.same !== 'function') return true;
  return route.privateClaude && route.settings.scope !== 'unset' && sameOwner(ws, key);
}
function forget(ws) {
  const fs = require('node:fs'),
    path = require('node:path'),
    dir = path.dirname(ws.journal.file),
    prefix = path.basename(ws.journal.file) + '.';
  // Project erasure includes the other provider, inactive scopes and interrupted writes.
  let failed = false;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    names = [];
  }
  for (const name of names) {
    if (
      !name.startsWith(prefix) ||
      !/^(?:codex\.)?flight(?:\.[0-9a-f]{32}\.enc)?(?:\.(?:[0-9a-f]{16}\.)?tmp)?$/.test(
        name.slice(prefix.length)
      )
    )
      continue;
    try {
      fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      failed = true;
    }
  }
  if (failed) throw Error('일부 세션 진행 지점을 지우지 못했습니다. 파일 권한을 확인하세요.');
  forgetOwners(ws);
}
module.exports = { restore, append, scope, location, accountMatches, forget };
