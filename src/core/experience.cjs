'use strict';
// Observe real host events only. The renderer can rate reports and express UI preferences,
// but cannot manufacture tool results, usage samples, validation outcomes or directives.
const A = require('./adapt.js');
const R = require('./runway.js');
class Experience {
  constructor(ws) {
    this.w = ws;
    this.meter = ws.flight.meter;
    this.meter.collectors ??= new Set();
    this.meter.collectors.add(this);
    this.last = this.turn = null;
  }
  get now() {
    return this.w.flight.clock();
  }
  clear() {
    this.turn = null;
    this.last = null;
  }
  dispose() {
    this.clear();
    this.meter.collectors.delete(this);
  }
  command(cmd) {
    const w = this.w;
    const s = w.journal.data;
    if (w.journal.learningReason) {
      if (cmd?.op === 'view') return false;
      throw Error(w.journal.learningReason);
    }
    if (cmd?.era !== undefined && cmd.era !== s.learning.era)
      throw Error('학습 계정이 바뀌었습니다. 다시 확인하세요.');
    const learning = A.edit(
      s.learning,
      cmd,
      { active: !!w.pty, events: s.events, helpers: [...w.helpers.values()] },
      this.now
    );
    if (learning === s.learning) return false;
    w.journal.set({ learning });
    if (w.journal.learningReason) throw Error(w.journal.learningReason);
    if (['reset', 'mode', 'switch'].includes(cmd.op)) {
      if (cmd.op !== 'switch') this.clear();
      if (learning.mode === 'off') w.director.endComparison();
      w.director.cancel('프로젝트 학습 설정 변경', 'user');
      w.flight.cancel('프로젝트 학습 설정 변경 · 자동 진행 해제');
    }
    w.flight.signal();
    w.update();
    return true;
  }
  read(e, t) {
    const d = this.w.journal.data;
    if (!e.session || e.session !== d.session || !this.w.flight.enabled) return;
    // Invalidate on receipt, even if a late foreign reading is rejected by the shared meter.
    // This project need not opt into learning to interfere with attribution in its peers.
    for (const peer of this.meter.collectors)
      if (peer !== this) {
        if (peer.turn) peer.turn.mixed = true;
        peer.last = null;
      }
    if (d.learning.mode === 'off' || this.w.journal.learningReason) {
      this.clear();
      return;
    }
    const clean = R.normalize(e.rates, t, this.meter.provider);
    if (
      !R.keys.every(
        (k) =>
          clean[k] &&
          this.meter.windows[k]?.at === t &&
          this.meter.windows[k].used === clean[k].used &&
          this.meter.windows[k].reset === clean[k].reset
      )
    ) {
      this.last = null;
      if (this.turn) this.turn.mixed = true;
      return;
    }
    this.last = { t, era: d.learning.era, id: e.session, values: R.keys.map((k) => clean[k]) };
  }
  start() {
    const w = this.w,
      s = w.journal.data;
    const before = this.last;
    this.turn = {
      before: before?.era === s.learning.era ? before : null,
      era: s.learning.era,
      at: this.now,
      id: String(s.seq + 1),
      session: s.session,
      failed: false,
      tools: 0,
      pair: '',
      ignore: s.learning.mode === 'off' || !!w.journal.learningReason || w.flight.status === 'waking',
      mixed: !!this.turn,
      batch: this.meter.spent,
    };
    this.check();
  }
  check() {
    for (const peer of this.meter.collectors) {
      const other = peer.w;
      if (peer !== this && peer.turn) {
        peer.turn.mixed = true;
        this.turn.mixed = true;
      }
      if (
        other.coach.busy ||
        other.batch.active ||
        [...other.helpers.values()].some((h) => h.status === 'running')
      )
        this.turn.mixed = true;
    }
  }
  alert() {
    const x = this.turn,
      w = this.w;
    if (
      !x ||
      x.ignore ||
      x.era !== w.journal.data.learning.era ||
      x.failed ||
      x.tools !== 2 ||
      !x.pair ||
      w.problem ||
      w.phase !== 'busy' ||
      !w.pty
    )
      return null;
    const p = A.profile(w.journal.data.learning, this.now);
    return p.applied.flow && p.pattern?.pair === x.pair ? p.pattern : null;
  }
  observe(e) {
    const s = this.w.journal.data;
    if (e.nested) {
      if (this.turn) {
        this.turn.mixed = true;
        this.turn.closed = true;
        this.turn.pair = null;
      }
      return;
    }
    if (
      ['SessionStart', 'SessionEnd', 'StopFailure', 'Interrupt', 'PermissionRequest'].includes(
        e.kind
      )
    ) {
      this.clear();
      return;
    }
    if (e.kind === 'UserPromptSubmit') {
      // The inert launch prompt is not a task. The host starts this sample
      // only after the hook has actually output the approved context.
      if (this.w.flight.grant?.initial || e.directorNonce) {
        this.turn = null;
        return;
      }
      if (e.session && e.session !== s.session) {
        this.clear();
        return;
      }
      this.start();
      return;
    }
    const x = this.turn;
    if (!x) return;
    if (
      x.era !== s.learning.era ||
      s.session !== x.session ||
      (e.session && e.session !== x.session)
    ) {
      this.clear();
      return;
    }
    if (e.kind === 'SubagentStart') {
      x.mixed = true;
      x.pair = null;
      x.closed = true;
    }
    if (['PostToolUse', 'PostToolUseFailure'].includes(e.kind)) {
      const failed = e.kind === 'PostToolUseFailure';
      x.tools++;
      if (x.tools <= 2 && x.pair !== null) {
        const code = ['Read', 'Glob', 'Grep'].includes(e.tool)
          ? 'R'
          : ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(e.tool)
            ? 'E'
            : ['Bash', 'PowerShell'].includes(e.tool)
              ? 'S'
              : '';
        x.pair = code && !failed ? x.pair + code : null;
      }
      x.failed ||= failed;
      if (
        !x.first &&
        failed &&
        ['Bash', 'PowerShell', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(e.tool)
      ) {
        x.first = e.tool;
      } else if (x.first && !x.closed) {
        if (e.tool === x.first) {
          x.recovery = x.first + '-' + (x.look ? 'look' : 'direct') + '-' + Number(!failed);
          x.closed = true;
        } else if (['Read', 'Grep', 'Glob'].includes(e.tool) && !failed) x.look = true;
        else x.closed = true;
      }
    }
    if (e.kind !== 'Stop') return;
    this.check();
    this.turn = null;
    const now = this.now;
    if (x.ignore || e.background || s.learning.mode === 'off' || now < x.at || now - x.at > 3600000)
      return;
    let memory = s.learning;
    if (x.tools)
      memory = A.record(
        memory,
        'flow',
        x.id,
        Number(x.failed),
        x.recovery,
        now,
        x.tools >= 3 && x.pair?.length === 2 ? x.pair : undefined
      );
    const a = x.before,
      b = this.last;
    if (
      !x.mixed &&
      this.meter.spent === x.batch &&
      a &&
      b &&
      a.id === x.session &&
      b.id === x.session &&
      x.at >= a.t &&
      x.at - a.t < 600000 &&
      b.t > x.at &&
      b.t <= now &&
      now - b.t < 90000 &&
      b.values.every(
        (v, i) =>
          v.minutes === a.values[i].minutes &&
          v.reset === a.values[i].reset &&
          v.reset > now &&
          v.used >= a.values[i].used
      )
    ) {
      const delta = b.values.map((v, i) => Math.round(100 * (v.used - a.values[i].used)) / 100);
      if (delta[0] + delta[1] > 0) memory = A.record(memory, 'cost', x.id, ...delta, now);
    }
    return memory;
  }
}
module.exports = { Experience };
