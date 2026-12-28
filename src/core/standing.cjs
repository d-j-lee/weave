'use strict';
// What waits for the person, for as long as it waits: since when, and whether
// Ctrl+0 went past it. What is over is forgotten, so that the same thing counts
// as new when it comes up again.
const key = (row) => row.id + ' ' + (row.signal || '');
class Standing {
  constructor(clock = Date.now) {
    this.clock = clock;
    this.known = new Map();
    this.open = new Set();
  }
  // rows: all that wait now, the first of each project before its others. A
  // request that comes first for a while leaves those behind it their time.
  // open: the ids of the open projects. A record tells when a turn stopped, but
  // not when a decision came up. That is known only of a project open before.
  // Gives the first row of each.
  keep(rows, open = []) {
    const { known: had, open: before } = this;
    this.open = new Set(open);
    this.known = new Map();
    const once = new Map();
    for (const row of rows) {
      // Later records of a project do not make it wait anew. Among many of them
      // the one of a request can be gone. It is the same request then.
      let one = had.get(key(row));
      const asked = row.asked || one?.asked;
      const what = [row.kind, row.until, asked, row.project ? '' : row.since].join();
      if (one?.what !== what)
        one = {
          what,
          asked,
          since: row.since || (before.has(row.project) ? this.clock() : 0),
          passed: false,
        };
      this.known.set(key(row), one);
      if (!once.has(row.id)) once.set(row.id, { ...row, since: one.since });
    }
    return [...once.values()];
  }
  // The first of these that was not passed. After the last one it begins again.
  next(rows) {
    let row = rows.find((r) => !this.known.get(key(r))?.passed);
    if (!row) {
      for (const one of this.known.values()) one.passed = false;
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
    const one = row && this.known.get(key(row));
    if (one) one.passed = passed;
  }
}
module.exports = { Standing };
