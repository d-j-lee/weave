'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { uuid } = require('./policy.cjs'),
  { TOOLS, EVENTS } = require('./hook.cjs');
const C = require('./criteria.js');
const O = require('./oversight.js');
const local = [
  'CheckStarted',
  'CheckFinished',
  'CheckChanged',
  'CheckReviewed',
  'Limits',
  'Restored',
  'Criterion',
  'Started',
  'Closed',
  'Exited',
  'ReviewStarted',
  'ReviewDone',
  'ReviewFailed',
  'ReviewCancelled',
  'Armed',
  'Disarmed',
  'Note',
];
const initial = () => ({
  seq: 0,
  read: 0,
  session: null,
  provider: 'claude',
  alternate: { session: null, learning: require('./adapt.js').empty() },
  goal: '',
  events: [],
  tasks: [],
  criteria: [],
  learning: require('./adapt.js').empty(),
  ...O.initial(),
});
function cleanEvent(e) {
  if (!e || ![...EVENTS, ...local].includes(e.kind)) return null;
  return {
    kind: e.kind,
    ...(e.provider === 'codex' ? { provider: 'codex' } : {}),
    ...(e.kind === 'Criterion' && typeof e.action === 'string' && Object.hasOwn(C.actions, e.action)
      ? { action: e.action }
      : {}),
    ...(Number.isInteger(e.recheck) && e.recheck > 0 && e.recheck <= C.limit
      ? { recheck: e.recheck }
      : {}),
    tool: TOOLS.includes(e.tool) ? e.tool : '',
    nested: e.nested === true,
    message: e.kind === 'Note' && typeof e.message === 'string' ? e.message.slice(0, 800) : '',
  };
}
function next(data, payload, now = Date.now()) {
  const e = cleanEvent(payload);
  if (!e) return data;
  const seq = data.seq + 1;
  const reason = C.reasonFor(e);
  const criteria = reason ? C.invalidate(data.criteria || [], reason) : data.criteria;
  if (data.criteria && criteria !== data.criteria) e.recheck = C.summary(data).verified;
  return { ...data, criteria, seq, events: [...data.events.slice(-299), { ...e, seq, time: now }] };
}
class Journal {
  constructor(base, cwd) {
    const id = crypto.createHash('sha256').update(cwd).digest('hex');
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    this.file = path.join(base, id + '.json');
    this.data = initial();
    if (fs.existsSync(this.file)) {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(d.events) || !Number.isSafeInteger(d.seq) || typeof d.goal !== 'string')
        throw Error('기록을 읽을 수 없습니다. 원본 보존을 위해 열기를 중단했습니다.');
      this.data = {
        seq: d.seq,
        read: Number.isSafeInteger(d.read) ? d.read : 0,
        session: uuid(d.session) ? d.session : null,
        provider: d.provider === 'codex' ? 'codex' : 'claude',
        alternate: {
          session: uuid(d.alternate?.session) ? d.alternate.session : null,
          learning: require('./adapt.js').restore(d.alternate?.learning),
        },
        goal: d.goal.slice(0, 300),
        tasks: require('./worklist.js').restore(d.tasks),
        criteria: C.restore(d.criteria, d.seq),
        learning: require('./adapt.js').restore(d.learning),
        ...O.restore(d),
        events: d.events
          .slice(-300)
          .filter(cleanEvent)
          .map((e) => ({ ...cleanEvent(e), seq: e.seq, time: e.time })),
      };
    }
  }
  setCriteria(criteria, patch = {}, action) {
    const recheck =
      action === 'stale' ? C.summary(this.data).verified - C.summary({ criteria }).verified : 0;
    this.set({ ...next(this.data, { kind: 'Criterion', action, recheck }), ...patch, criteria });
  }
  set(patch) {
    const data = { ...this.data, ...patch };
    // Remove expired observations on the next journal write, even with learning paused.
    const A = require('./adapt.js'),
      now = Date.now();
    if (data.learning && A.keys.some((k) => data.learning.rows[k].some((r) => now - r.t >= A.age)))
      data.learning = A.restore(data.learning, now);
    if (
      data.alternate?.learning &&
      A.keys.some((k) => data.alternate.learning.rows[k].some((r) => now - r.t >= A.age))
    )
      data.alternate = { ...data.alternate, learning: A.restore(data.alternate.learning, now) };
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.data = data;
  }
  add(event, learning) {
    const data = next(this.data, { ...event, provider: this.data.provider });
    this.set(learning ? { ...data, learning } : data);
  }
  clear() {
    fs.rmSync(this.file, { force: true });
    this.data = initial();
  }
}
class ReviewWindow {
  armed = false;
  changed = false;
  remaining = 0;
  expires = 0;
  set(enabled, count = 1, now = Date.now()) {
    if (![1, 3, 5].includes(count)) throw Error('허용되지 않은 검토 횟수입니다.');
    this.armed = enabled;
    this.remaining = enabled ? count : 0;
    this.expires = enabled ? now + 30 * 60 * 1000 : 0;
    this.changed = false;
  }
  expired(now = Date.now()) {
    return this.armed && now >= this.expires;
  }
  observe(e, now = Date.now()) {
    if (this.expired(now)) this.set(false);
    if (!this.armed || e.nested) return false;
    if (e.kind === 'PostToolUse' && ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(e.tool))
      this.changed = true;
    if (['SessionEnd', 'StopFailure', 'Closed', 'Exited'].includes(e.kind)) this.set(false);
    if (this.changed && e.kind === 'Stop') {
      this.changed = false;
      this.remaining--;
      if (!this.remaining) this.set(false);
      return true;
    }
    return false;
  }
}
module.exports = { Journal, ReviewWindow, next, initial, cleanEvent };
