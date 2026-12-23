'use strict';
// What a session is doing at this moment and whose move it is. The record
// decides working and finished. The running list only adds what a record cannot
// say: a prompt waiting for a person, or a process that is gone.
//
//   work    a turn is running
//   wait    a permission, question or menu is open: the person's move
//   side    the turn ended but background work will wake it
//   done    the turn ended: the person's move
//   stopped the person interrupted
//   halt    a limit, login or API error stopped it
//   closed  no process
//   unknown nothing readable yet
const DOING = new Set(['tool', 'agent', 'advisor', 'say', 'think', 'update', 'me', 'ask', 'note']);

function pending(lane) {
  const from = lane.turn.at;
  const open = [...lane.calls.values()].filter((i) => i.state === 'run' && !i.background && i.at >= from);
  for (const e of lane.early.values()) if (e.at >= from) open.push({ kind: 'tool', ...e, state: 'run' });
  return open.sort((a, b) => a.at - b.at);
}

function now(lane, live) {
  const { turn, meta, items } = lane;
  const side = [...lane.side.values()].filter((s) => s.state === 'run' && live !== null);
  const open = pending(lane);
  const trail = [];
  for (let i = items.length - 1; i >= 0 && trail.length < 4; i--) {
    const item = items[i];
    if (item.at < turn.at && trail.length) break;
    if (DOING.has(item.kind) && !item.dropped && !(item.kind === 'think' && item.ms < 1000 && !item.text)) trail.unshift(item.id);
  }
  const last = items.findLast((i) => !i.dropped && (i.kind !== 'mark' || !['away', 'model', 'name', 'info'].includes(i.mark)) && i.kind !== 'notice');
  const base = {
    since: turn.at,
    tools: turn.tools,
    partial: !turn.known,
    lastAt: meta.lastAt,
    trail,
    open: open.slice(-3).map((i) => ({ name: i.name || (i.kind === 'ask' ? '질문' : i.type || 'Agent'), target: i.title || i.target || '', at: i.at })),
    side: side.map(({ id, kind, title, at }) => ({ id, kind, title, at })),
  };
  if (live === null) return { ...base, state: 'closed', side: [] };
  if (live?.status === 'waiting') return { ...base, state: 'wait', waiting: live.waitingFor || '', since: live.statusAt || meta.lastAt };
  if (last?.mark === 'halt') return { ...base, state: 'halt', why: last.why, text: last.text };
  if (last?.mark === 'stop') return { ...base, state: 'stopped' };
  // A running list row says busy before the first row of a turn is on disk.
  // Its idle can lag behind a long tool, so it never ends a turn by itself.
  // A turn from before this process started died with the one before it.
  const reborn = live?.startedAt > meta.lastAt && live.status !== 'busy';
  const over = turn.over || reborn || (!turn.known && last?.mark === 'end');
  if (!over && turn.known) return { ...base, state: 'work' };
  if (live?.status === 'busy' && live.statusAt > meta.lastAt) return { ...base, state: 'work', since: live.statusAt, tools: 0 };
  if (!last) return { ...base, state: live ? (live.status === 'busy' ? 'work' : 'done') : 'unknown' };
  if (!over) return { ...base, state: 'work' };
  if (side.length) return { ...base, state: 'side' };
  return { ...base, state: 'done', since: lane.lastEnd?.at || meta.lastAt };
}

module.exports = { now, pending };
