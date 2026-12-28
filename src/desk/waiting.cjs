'use strict';
// What waits for the person, across every session on this PC and not only the
// open tabs. Blocked sessions come first, then finished turns nobody has seen.
// Within each, the one that has waited longest. The session on screen is left
// out: the person is already there.
const ended = new Set(['done', 'stopped', 'halt']);

// tabs: [{ key, sid, name, now, unseen }], rows: live rows or null,
// asks: { sid: [open prompt] }, hint(sid, since) -> what a board says to decide,
// nameOf(row) -> what to call a session without a tab
function waiting({ tabs, front, rows, asks = {}, nameOf = (row) => row.name, hint = () => '', reach = false }) {
  const blocked = [];
  const finished = [];
  const has = new Map(tabs.map((t) => [t.sid, t]));
  const once = new Set();
  for (const row of rows || []) {
    // Two programs can hold one conversation. It waits once.
    if (row.status !== 'waiting' || once.has(row.sid)) continue;
    once.add(row.sid);
    const tab = has.get(row.sid);
    if (tab && tab.key === front) continue;
    blocked.push({ sid: row.sid, key: tab?.key || '', name: tab?.name || nameOf(row) || '', kind: 'wait', why: row.waitingFor || '', since: row.statusAt || 0, text: gist(asks[row.sid]?.at(-1)), elsewhere: row.kind === 'terminal' && !reach });
  }
  for (const tab of tabs) {
    if (tab.key === front || !tab.unseen || !ended.has(tab.now?.state)) continue;
    const since = tab.now.since || tab.now.lastAt || 0;
    // A board written after the turn ended knows what there is to decide.
    // Without one the session's own closing words say what it came to.
    const told = tab.now.state === 'done' && tab.told?.at >= (tab.said?.at || 0) ? tab.told.text : '';
    finished.push({ sid: tab.sid, key: tab.key, name: tab.name, kind: tab.now.state, why: tab.now.why || '', since, text: hint(tab.sid, since) || told, elsewhere: false });
  }
  const first = (a, b) => a.since - b.since || a.sid.localeCompare(b.sid);
  // A session that stopped on a limit or an error is stuck, not finished.
  finished.sort((a, b) => (b.kind === 'halt') - (a.kind === 'halt') || first(a, b));
  return [...blocked.sort(first), ...finished];
}
function gist(ask) {
  if (!ask) return '';
  const text = ask.kind === 'question' ? ask.questions?.[0]?.question : [ask.tool, ask.target].filter(Boolean).join(' ');
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}

module.exports = { waiting };
