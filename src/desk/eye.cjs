'use strict';
// The reader beside a session. It runs only for sessions where the person
// turned it on, writes one board for each, and wakes when the board would be
// read: a turn ended, a question is open, a long turn has moved on. Each board
// is asked for afresh with the material at hand, so its cost does not grow with
// the session.
const { args, take, result, MODELS } = require('./board.cjs');

const asked = new Set(['person', 'wish', 'on']); // Wakes that come from the person.
const theirs = new Set(['done', 'stopped', 'halt', 'wait']);
const settle = 8000; // An answer this quick means nobody needed a board.
const asking = 20000; // A question the person is answering right now needs none either.
const gap = 60000;
const long = 300000;
const guard = 85; // Percent of the five-hour limit from which it rests.
const tries = 3;
const keep = 80;
const most = 5; // Dollars a day over all sessions, for boards nobody asked for.
const typical = 0.2; // What a board costs when none was measured yet.

const day = (at) => new Date(at).toDateString();

class Eye {
  // ask(args, input, signal) -> { code, out }, material(sid, about) -> dossier
  // or null, open(sid) -> the session has a tab, name(sid) -> what it is called
  constructor({ ask, material, store, emit, open = () => true, name = () => '', clock = Date.now }) {
    Object.assign(this, { ask, material, store, emit, open, name, clock });
    this.all = new Map();
    this.states = new Map(); // sid -> { state, since, lastAt }
    this.used = 0;
    this.running = null;
    const saved = store.read() || {};
    this.cap = Number.isFinite(saved.cap) && saved.cap >= 0 ? saved.cap : most;
    for (const [sid, r] of Object.entries(saved)) if (r && typeof r === 'object') this.all.set(sid, { ...this.#blank(), ...r, busy: false, due: 0, fails: 0 });
  }
  #blank() {
    return { on: false, model: 'opus', effort: 'medium', wish: '', board: null, at: 0, until: 0, end: 0, looked: 0, cost: { day: '', usd: 0, n: 0, cut: 0, total: 0 }, last: 0, error: '', rest: '', busy: false, due: 0, why: '', fails: 0 };
  }
  #of(sid) {
    if (!this.all.has(sid)) this.all.set(sid, this.#blank());
    return this.all.get(sid);
  }
  view(sid) {
    const r = this.all.get(sid) || this.#blank();
    const today = r.cost.day === day(this.clock());
    return { on: r.on, model: r.model, wish: r.wish, board: r.board, at: r.at, busy: r.busy, error: r.error, rest: r.on ? r.rest : '', soon: r.on && !!r.due, cost: { usd: today ? r.cost.usd : 0, n: today ? r.cost.n : 0, cut: today ? r.cost.cut || 0 : 0, last: r.last, all: this.#spent(), cap: this.cap } };
  }
  // Today, over all sessions. One that was cut short never said its price.
  #spent() {
    const today = day(this.clock());
    let usd = 0;
    for (const r of this.all.values()) if (r.cost.day === today) usd += r.cost.usd + (r.cost.cut || 0) * (r.last || typical);
    return usd;
  }
  show(sid) {
    this.emit({ type: 'eye', sid, ...this.view(sid) });
  }
  #save() {
    const rows = [...this.all].filter(([, r]) => r.on || r.board || r.wish).sort((a, b) => b[1].on - a[1].on || b[1].at - a[1].at).slice(0, keep);
    this.store.write({ cap: this.cap, ...Object.fromEntries(rows.map(([sid, { on, model, effort, wish, board, at, until, end, cost, last }]) => [sid, { on, model, effort, wish, board, at, until, end, cost, last }])) });
  }
  turn(sid, on) {
    const r = this.#of(sid);
    r.on = on === true;
    r.error = r.rest = '';
    r.fails = 0;
    r.due = 0;
    if (r.on && !this.#current(sid, r)) this.#wake(r, 0, 'on');
    if (!r.on && this.running?.sid === sid) this.running.stop.abort();
    this.#save();
    this.show(sid);
  }
  set(sid, { model, wish, cap }) {
    const r = this.#of(sid);
    // Zero is no limit. It counts for every session, so each one is told.
    if (Number.isFinite(cap) && cap >= 0) {
      this.cap = cap;
      for (const [other, o] of this.all) {
        if (o.rest === 'cap') o.rest = '';
        if (other !== sid && o.on) this.show(other);
      }
    }
    if (Object.hasOwn(MODELS, model)) r.model = model;
    if (typeof wish === 'string' && wish.trim() !== r.wish) {
      r.wish = wish.replace(/\s+/g, ' ').trim().slice(0, 300);
      if (r.on) this.#wake(r, 0, 'wish');
    }
    this.#save();
    this.show(sid);
  }
  // The person asked. Neither the gap nor the limit guard applies.
  now(sid) {
    const r = this.#of(sid);
    if (!r.on) return;
    r.error = r.rest = '';
    r.fails = 0;
    this.#wake(r, 0, 'person');
    this.show(sid);
    this.tick();
  }
  #wake(r, wait, why) {
    r.due = this.clock() + wait;
    r.why = why;
  }
  // Nothing happened since the board was written.
  #current(sid, r) {
    const s = this.states.get(sid);
    return !!r.board && !!s && s.lastAt <= r.at;
  }
  hear(message) {
    if (message.type === 'usage') {
      const used = (l) => (l && l.resets > this.clock() ? l.used : 0);
      // The week matters only when it is nearly gone.
      this.used = Math.max(used(message.five), used(message.week) >= 95 ? 100 : 0);
    }
    if (message.type !== 'state' || !message.now) return;
    const { sid, now } = message;
    const had = this.states.get(sid);
    const same = had?.state === now.state;
    this.states.set(sid, { state: now.state, since: same ? had.since : this.clock(), lastAt: now.lastAt || message.meta?.lastAt || 0 });
    const r = this.all.get(sid);
    if (!r?.on || same) return;
    // The person or the session went on, so a board for that moment is no use.
    // What the person asked for stands.
    if (r.due && asked.has(r.why)) return this.show(sid);
    r.due = 0;
    if (theirs.has(now.state) && !this.#current(sid, r)) this.#wake(r, now.state === 'wait' ? asking : settle, now.state);
    this.show(sid);
  }
  tick() {
    const at = this.clock();
    if (this.running) return;
    const ready = [];
    for (const [sid, r] of this.all) {
      if (r.busy || !r.on || !this.open(sid)) continue;
      const s = this.states.get(sid);
      const last = Math.max(r.at, r.looked);
      if (!r.due && s?.state === 'work' && at - Math.max(s.since, last) > long && s.lastAt > last) this.#wake(r, 0, 'long');
      if (!r.due || r.due > at) continue;
      const own = asked.has(r.why);
      if (!own && at - last < gap) continue;
      if (!own && r.fails >= tries) {
        this.#rest(sid, r, 'fail');
        continue;
      }
      if (!own && this.used >= guard) {
        this.#rest(sid, r, 'limit');
        continue;
      }
      if (!own && this.cap && this.#spent() >= this.cap) {
        this.#rest(sid, r, 'cap');
        continue;
      }
      ready.push([own ? 0 : 1, r.due, sid, r]);
    }
    ready.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (ready.length) void this.#run(ready[0][2], ready[0][3]);
  }
  #rest(sid, r, why) {
    r.due = 0;
    if (r.rest === why) return;
    r.rest = why;
    this.show(sid);
  }
  async #run(sid, r) {
    const stop = new AbortController();
    this.running = { sid, stop };
    const { why } = r;
    r.busy = true;
    r.due = 0;
    r.why = '';
    r.rest = '';
    this.show(sid);
    let cost = 0;
    let sent = false;
    // The board is about the moment it was read, not the moment it arrived.
    const at = this.clock();
    try {
      const m = await this.material(sid, { since: r.board ? r.until : 0, seen: r.board ? r.end || r.until : 0, seenAt: r.at, wish: r.wish, board: r.board, name: this.name(sid), at });
      // Turned off while the material was being read: it does not leave.
      if (stop.signal.aborted || !r.on) return;
      if (!m) throw new Error('아직 읽을 대화가 없습니다.');
      // Nothing new to read, so nothing to pay for.
      r.looked = at;
      if (!m.fresh && r.board && !['person', 'wish'].includes(why)) return;
      sent = true;
      const { code, out } = await this.ask(args(r.model, r.effort), m.text, stop.signal);
      if (stop.signal.aborted) return;
      const got = result(code, out);
      cost = got.cost;
      const board = take(got.raw, m.refs);
      if (!board) throw new Error('곁눈이 빈 판을 냈습니다. 지난 판을 그대로 둡니다.');
      Object.assign(r, { board, at, until: m.until, end: m.end, error: '', fails: 0 });
    } catch (error) {
      cost = cost || error.cost || 0;
      if (!stop.signal.aborted) {
        r.error = error.message;
        r.fails++;
      }
    } finally {
      const cut = sent && !cost && stop.signal.aborted;
      if (cost || cut) {
        const today = day(this.clock());
        const had = r.cost.day === today ? r.cost : { usd: 0, n: 0, cut: 0, total: r.cost.total };
        r.cost = { day: today, usd: had.usd + cost, n: had.n + (cost ? 1 : 0), cut: (had.cut || 0) + (cut ? 1 : 0), total: (had.total || 0) + cost };
        r.last = cost || r.last;
      }
      r.busy = false;
      this.running = null;
      this.#save();
      this.show(sid);
    }
  }
  // The first thing the person would have to decide, if the board is about this
  // very moment.
  hint(sid, since) {
    const r = this.all.get(sid);
    if (!r?.board || !(r.at >= since)) return '';
    const first = r.board.best.find((b) => b.k === 'choose') || r.board.best[0];
    return first ? { choose: '고를 것', caution: '주의', care: '챙길 것' }[first.k] + ': ' + first.t : '';
  }
  dispose() {
    this.running?.stop.abort();
  }
}

module.exports = { Eye };
