'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { uuid } = require('./policy.cjs'),
  { TOOLS, EVENTS } = require('./hook.cjs');
const local = [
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
const initial = () => ({ seq: 0, read: 0, session: null, goal: '', events: [] });
function cleanEvent(e) {
  if (!e || ![...EVENTS, ...local].includes(e.kind)) return null;
  return {
    kind: e.kind,
    tool: TOOLS.includes(e.tool) ? e.tool : '',
    nested: e.nested === true,
    message: e.kind === 'Note' && typeof e.message === 'string' ? e.message.slice(0, 800) : '',
  };
}
function next(data, payload, now = Date.now()) {
  const e = cleanEvent(payload);
  if (!e) return data;
  const seq = data.seq + 1;
  return { ...data, seq, events: [...data.events.slice(-299), { ...e, seq, time: now }] };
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
        goal: d.goal.slice(0, 300),
        events: d.events
          .slice(-300)
          .filter(cleanEvent)
          .map((e) => ({ ...cleanEvent(e), seq: e.seq, time: e.time })),
      };
    }
  }
  set(patch) {
    const data = { ...this.data, ...patch };
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.data = data;
  }
  add(event) {
    this.set(next(this.data, event));
  }
  clear() {
    fs.rmSync(this.file, { force: true });
    this.data = initial();
  }
}
class OneReview {
  armed = false;
  changed = false;
  set(enabled) {
    this.armed = enabled;
    this.changed = false;
  }
  observe(e) {
    if (!this.armed || e.nested) return false;
    if (e.kind === 'PostToolUse' && ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(e.tool))
      this.changed = true;
    if (['SessionEnd', 'StopFailure', 'Closed', 'Exited'].includes(e.kind)) this.set(false);
    if (this.changed && e.kind === 'Stop') {
      this.set(false);
      return true;
    }
    return false;
  }
}
module.exports = { Journal, OneReview, next, initial, cleanEvent };
