'use strict';
// What waits for the person, for as long as it waits: since when, and whether
// Ctrl+0 went past it. What is over is forgotten, so that the same thing counts
// as new when it comes up again.
class Standing {
  constructor(clock = Date.now) {
    this.clock = clock;
    this.rows = new Map();
    this.open = new Set();
  }
  // rows: all that wait now. open: the ids of the open projects. A record tells
  // when a turn stopped, but not when a decision came up. That is known only of
  // a project that was open before.
  keep(rows, open = []) {
    const { rows: had, open: known } = this;
    this.open = new Set(open);
    this.rows = new Map();
    return rows.map((row) => {
      // Later records of a project do not make it wait anew.
      const what = [row.kind, row.signal, row.until, row.project ? '' : row.since].join();
      let one = had.get(row.id);
      if (one?.what !== what)
        one = {
          what,
          since: row.since || (known.has(row.project) ? this.clock() : 0),
          passed: false,
        };
      this.rows.set(row.id, one);
      return { ...row, since: one.since };
    });
  }
  // The first of these that was not passed. After the last one it begins again.
  next(rows) {
    let row = rows.find((r) => !this.rows.get(r.id)?.passed);
    if (!row) {
      for (const one of this.rows.values()) one.passed = false;
      [row] = rows;
    }
    this.pass(row, true);
    return row;
  }
  // The person did not get there after all, so it is still the next one.
  missed(row) {
    this.pass(row, false);
  }
  pass(row, passed) {
    const one = this.rows.get(row?.id);
    if (one) one.passed = passed;
  }
}
module.exports = { Standing };
