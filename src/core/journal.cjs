'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { RecordPair } = require('./record-pair.cjs');
const { LearningStore } = require('./learning-store.cjs');
const { hasCredential } = require('./clearance.cjs');
const { check, uuid } = require('./policy.cjs'),
  { TOOLS, EVENTS } = require('./hook.cjs');
const C = require('./criteria.js');
const O = require('./oversight.js');
const maxBytes = 2 * 1024 * 1024;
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
  goalEpoch: 0,
  events: [],
  tasks: [],
  criteria: [],
  learning: require('./adapt.js').empty(),
  ...O.initial(),
});
function checkInputs(data, before) {
  const warning = '인증 정보로 보이는 내용을 제외한 뒤 다시 저장하세요.';
  check(typeof data.goal === 'string' && data.goal.length <= 300 && !data.goal.includes('\0'));
  check(Number.isSafeInteger(data.read) && data.read >= 0 && data.read <= data.seq);
  check(['claude', 'codex'].includes(data.provider));
  if (data.goal !== before.goal) check(!hasCredential(data.goal), warning);
  if (data.tasks !== before.tasks)
    for (const t of data.tasks) check(!hasCredential(t.title) && !hasCredential(t.reason), warning);
  if (data.criteria !== before.criteria)
    for (const c of data.criteria) check(!hasCredential(c.title) && !hasCredential(c.note), warning);
}
function cleanNote(s) {
  return hasCredential(s) ? '인증 정보가 포함될 수 있어 내용을 생략했습니다.' : s.slice(0, 800);
}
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
    message: e.kind === 'Note' && typeof e.message === 'string' ? cleanNote(e.message) : '',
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
function restore(d, project) {
  check(d && typeof d === 'object' && !Array.isArray(d));
  check(d.project === undefined || d.project === project);
  check(d.format === undefined || (d.format === 1 && d.project === project));
  check(Number.isSafeInteger(d.seq) && d.seq >= 0 && d.seq < Number.MAX_SAFE_INTEGER);
  const read = d.read ?? 0;
  check(Number.isSafeInteger(read) && read >= 0 && read <= d.seq);
  check(d.provider === undefined || ['claude', 'codex'].includes(d.provider));
  check(typeof d.goal === 'string' && d.goal.length <= 300 && !d.goal.includes('\0'));
  check(d.goalEpoch === undefined || (Number.isSafeInteger(d.goalEpoch) && d.goalEpoch >= 0));
  check(Array.isArray(d.events) && d.events.length <= 300);
  const events = [];
  let through = 0;
  for (const e of d.events) {
    const row = cleanEvent(e);
    check(row && Number.isSafeInteger(e.seq) && e.seq > through && e.seq <= d.seq);
    check(Number.isSafeInteger(e.time) && e.time >= 0 && e.time <= 8640000000000000);
    check(e.provider === undefined || ['claude', 'codex'].includes(e.provider));
    through = e.seq;
    events.push({ ...row, seq: e.seq, time: e.time });
  }
  const tasks = require('./worklist.js').restore(d.tasks);
  check(tasks.every((task) => task.seq <= d.seq));
  return {
    seq: d.seq,
    read,
    session: uuid(d.session) ? d.session : null,
    provider: d.provider === 'codex' ? 'codex' : 'claude',
    alternate: {
      session: uuid(d.alternate?.session) ? d.alternate.session : null,
      learning: require('./adapt.js').restore(d.alternate?.learning),
    },
    goal: d.goal,
    goalEpoch: d.goalEpoch ?? 0,
    tasks,
    criteria: C.restore(d.criteria, d.seq),
    learning: require('./adapt.js').restore(d.learning),
    ...O.restore(d),
    events,
  };
}
class Journal {
  #learning;
  #data;
  constructor(base, cwd, ws) {
    this.id = crypto.createHash('sha256').update(cwd).digest('hex');
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    this.file = path.join(base, this.id + '.json');
    this.pair = new RecordPair(this.file, maxBytes);
    try {
      const bytes = this.pair.read();
      const raw = bytes && JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (typeof ws?.routing?.same === 'function') this.#learning = new LearningStore(ws, raw);
      this.data = bytes ? restore(raw, this.id) : initial();
    } catch {
      throw Error('기록과 복구 사본을 확인할 수 없습니다. 원본 보존을 위해 열기를 중단했습니다.');
    }
  }
  get data() {
    return this.#data;
  }
  // Validation and criteria recovery also replace data after a failed write.
  set data(value) {
    this.#data = this.#learning?.project(value) || value;
  }
  get learningReason() {
    return this.#learning?.current().reason || '';
  }
  get uncertain() {
    return !!this.pair.uncertain;
  }
  get recovered() {
    return this.pair.recovered;
  }
  setCriteria(criteria, patch = {}, action) {
    const recheck =
      action === 'stale' ? C.summary(this.data).verified - C.summary({ criteria }).verified : 0;
    this.set({ ...next(this.data, { kind: 'Criterion', action, recheck }), ...patch, criteria });
  }
  set(patch) {
    const keys = Object.keys(patch);
    check(keys.every((key) => Object.hasOwn(this.data, key)));
    const data = { ...this.data, ...patch };
    checkInputs(data, this.data);
    // Goals are shared across providers. Even a change back to the same wording
    // must break links in a director that was not active during the change.
    if (data.goal !== this.data.goal) {
      if (data.goalEpoch === this.data.goalEpoch) data.goalEpoch = crypto.randomInt(1, 2 ** 46);
      check(Number.isSafeInteger(data.goalEpoch) && data.goalEpoch > 0);
    } else check(data.goalEpoch === this.data.goalEpoch);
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
    check(Number.isSafeInteger(data.seq) && data.seq >= 0 && data.seq < Number.MAX_SAFE_INTEGER);
    const { wire, commit } = this.#learning?.prepare(data) || { wire: data };
    const bytes = Buffer.from(JSON.stringify({ format: 1, project: this.id, ...wire }));
    try {
      const reuse = keys.length === 1 && keys[0] === 'read' && data.read === this.data.read;
      this.pair.write(bytes, { reuse });
    } catch {
      throw Error('프로젝트 기록을 저장하지 못했습니다. 저장 공간과 폴더 권한을 확인하세요.');
    }
    this.data = data;
    commit?.();
  }
  add(event, learning) {
    const data = next(this.data, { ...event, provider: this.data.provider });
    this.set(learning ? { ...data, learning } : data);
  }
  clear() {
    this.#learning?.clear();
    this.pair.clear();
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
