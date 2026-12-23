'use strict';
// Which items stand on their own and which fold into one line.
(function (root, make) {
  const api = make(typeof module === 'object' ? require('./words.js') : root.Words);
  if (typeof module === 'object') module.exports = api;
  else root.Group = api;
})(this, function (W) {
  const FOLDS = new Set(['tool', 'think', 'notice', 'update']);
  // Its own row already shows that background work finished.
  const folds = (i) => FOLDS.has(i.kind) && i.state !== 'denied' && !i.dropped && !(i.kind === 'notice' && i.status !== 'completed');
  const quiet = (i) => i.kind === 'think' && i.ms < 10000;

  // Items in reading order. Late rows carry earlier times, so time decides and
  // the place in the record breaks ties.
  const last = (i) => (i.mark === 'end' ? 1 : 0);
  const order = (a, b) => a.at - b.at || last(a) - last(b) || parseInt(a.id, 10) - parseInt(b.id, 10) || a.seq - b.seq;

  // What the session says while it works leads the work that follows it.
  function blocks(items) {
    const out = [];
    let run = null;
    let last = 0;
    const close = () => {
      if (run?.lead) {
        if (run.items.every((i) => i === run.lead || quiet(i))) out.push({ kind: 'update', key: run.key, item: run.lead, items: run.items });
        else out.push(run);
      } else if (run && !run.items.every(quiet)) {
        // One plain call needs no fold.
        const plain = run.items.filter((i) => !quiet(i));
        if (plain.length === 1 && plain[0].kind !== 'think') out.push({ kind: plain[0].kind, key: run.key, item: plain[0], items: run.items });
        else out.push(run);
      }
      run = null;
    };
    for (const i of items) {
      if (i.at && (!last || !W.sameDay(last, i.at))) {
        close();
        out.push({ kind: 'day', key: 'day' + new Date(i.at).toDateString(), item: { at: i.at, rev: 0 }, items: [] });
      }
      if (i.at) last = i.at;
      // Refusals are decisions. They never hide inside a fold.
      if (folds(i)) {
        if (i.kind === 'update') {
          close();
          run = { kind: 'run', key: 'run' + i.id, item: i, lead: i, items: [i] };
          continue;
        }
        run ??= { kind: 'run', key: 'run' + i.id, item: i, items: [] };
        run.items.push(i);
        continue;
      }
      close();
      out.push({ kind: i.kind, key: i.id, item: i, items: [i] });
    }
    close();
    return out;
  }

  // The short form: what the person said and what came back. All between them
  // is one line. Questions, the person's own refusals and stops are never between.
  const BETWEEN = new Set(['run', 'update', 'notice', 'output', 'note', 'agent', 'advisor']);
  const between = ({ kind, item: i }) =>
    BETWEEN.has(kind) || (kind === 'tool' && !(i.state === 'denied' && i.by === 'user')) || (kind === 'say' && !i.report && !i.closes && !i.keep) || (kind === 'mark' && ['model', 'name', 'info'].includes(i.mark));
  const speaks = (b) => b.kind === 'update' || b.kind === 'say' || !!b.lead;
  const story = 5;
  // Every block stays in the list, so nothing opened is lost. `tucked` ones are
  // out of sight. Work going on now (`live`) still tells its last steps.
  function gather(list, { live = false, opened = new Set() } = {}) {
    const out = [];
    let row = [];
    const close = (last) => {
      if (!row.length) return;
      const key = 'work' + row[0].key;
      const open = opened.has(key);
      const now = live && last;
      const told = new Set(now ? row.filter(speaks).slice(-story) : []);
      out.push({ kind: 'work', key, item: row[0].item, items: row.flatMap((b) => b.items), open, live: now });
      for (const b of row) out.push({ ...b, inner: true, tucked: !open && !told.has(b), told: !open && told.has(b) });
      row = [];
    };
    for (const b of list) {
      if (between(b)) {
        row.push(b);
        continue;
      }
      close(false);
      out.push(b);
    }
    close(true);
    return out;
  }

  return { blocks, order, quiet, gather };
});
