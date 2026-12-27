'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { check } = require('./policy.cjs');
const { hasCredential } = require('./clearance.cjs');
const { accountEpoch } = require('./codex-usage.cjs');
const codex = require('./codex-owner.cjs');
const claude = require('./claude-owner.cjs');
const work = require('./worklist.js');
const { offer, touchLink, exact } = require('./touch-link.cjs');

const expired = '프로젝트나 연결 상태가 바뀌었습니다. 터치 덱을 다시 열어 확인하세요.';
const interrupted = '연결이 끊겼습니다. 관제탑과 새 코드로 다시 연결하세요.';
const unsafe = /[\\/\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const localName = (s) =>
  typeof s === 'string' && !!s.trim() && s.isWellFormed() && !unsafe.test(s) &&
  !/CT1\.[1-9]\d{0,4}\.[\w-]{43}/.test(s);
const label = (s) => localName(s) && s.length <= 64 && !hasCredential(s);
const priority = (s) => s.id === 'approval' ? -1 : ['decide', 'check', 'watch'].indexOf(work.lane(s));
function count(n) {
  check(Number.isSafeInteger(n) && n >= 0);
  return Math.min(9999, n);
}

// Keep the live binding here. A folder name, a slot ID or a login display
// name alone cannot identify the work the owner selected.
function binding(slot) {
  const w = slot.ws;
  const r = w?.routing;
  if (
    slot.closed || slot.recovering || !r || r.broken || r.busy || r.nested ||
    r.settings.scope !== 'personal' || w.disposed || w.inputBlocked ||
    // Both drivers keep closing set after exit to reject late terminal input.
    (w.closing && (w.pty || w.probe || w.phase !== 'idle')) ||
    !['claude', 'codex'].includes(w.provider)
  ) return;
  const session = w.journal.data.session;
  const pending = w.provider === 'claude' && w.pty && !w.seen && w.pending;
  const id = pending || session;
  // A cold personal project can be inspected without starting either CLI.
  // A running service or a retained conversation needs its own account proof.
  const local = !w.pty && !id;
  const isCodex = w.provider === 'codex';
  const meter = isCodex && w.meters?.codex;
  if (
    !local || w.batch.active || w.coach?.busy || w.coach?.arm || w.director?.active ||
    w.flight?.armed || w.auto?.armed || w.probe ||
    (w.helpers && [...w.helpers.values()].some((h) => h.status === 'running'))
  ) {
    if (isCodex) {
      if (!meter?.owner || meter.unverified || !codex.verified(w) ||
          (w.pty?.id && w.pty.id !== session)) return;
    } else if (!r.privateClaude || r.actor.kind !== 'personal' ||
               (pending && w.resuming && pending !== session)) return;
  }
  return {
    local,
    fields: [
      w, slot.window, slot.epoch, r.settings, r.folder, w.provider, w.pty, w.closing, id,
      ...(isCodex ? [meter?.owner, accountEpoch(meter)] : [r.epoch, r.actor.kind]),
    ],
  };
}

// Never forward entry(), a journal, a prompt or the queue itself. Only the
// fields constructed below may leave this host. Evidence stays in memory.
function project(row) {
  const { slot, ref, label } = row;
  const w = slot.ws;
  const entry = w.entry(slot.id, slot.away);
  const provider = w.provider;
  const data = w.journal.data;
  const run = w.batch.run;
  let phase = entry.pulse.phase;
  let signals = work.queue([entry]);
  let until = null;
  if (provider === 'codex' && phase === 'approval') {
    const deadline = w.pty?.attentionDeadline();
    if (Number.isSafeInteger(deadline) && deadline > Date.now()) until = deadline;
    else {
      // The request timer may not have fired yet after a stalled event loop.
      phase = 'unknown';
      signals = signals.filter((s) => s.id !== 'approval');
    }
  }
  // queue has one row per signal. Stable sorting preserves its order inside
  // each lane. A live approval can only occur once, in the first position.
  signals.sort((a, b) => priority(a) - priority(b));
  const visible = signals.slice(0, 3);
  const first = visible[0];
  const signal = first?.id || null;
  const activity = first?.target || entry.target;
  const status = {
    ref, label, provider, phase, activity, signal, lane: first ? work.lane(first) : 'watch',
    until, more: Math.max(0, signals.length - 1),
    secondary: visible.slice(1).map((s) => s.id),
    tasks: count(entry.count),
    workers: count(entry.pulse.helpers + entry.pulse.workers),
    reserved: count(entry.reserved),
  };
  // A second failure, permission or review can have exactly the same title.
  // An unrelated increment of the unread counter must not invalidate a tap.
  const shows = (id) => visible.some((s) => s.id === id);
  const targets = (view) => activity === view || visible.some((s) => s.target === view);
  const event = (kind) =>
    data.events?.findLast((e) => !e.nested && (e.provider ?? 'claude') === provider && e.kind === kind)?.seq;
  const evidence = JSON.stringify([
    status,
    signal === 'approval' && (until ? w.pty.permission.nonce : event('PermissionRequest')),
    shows('tool') && work.turnFailure({
      events: data.events, provider, active: entry.active, coach: w.coach,
    })?.seq,
    shows('failed') && event('StopFailure'),
    targets('review') && work.unreadReview(data)?.seq,
    targets('board') && [run?.id, run?.round],
    targets('director') && [w.director.stream, w.director.revision],
    targets('validation') && [data.checks?.[0]?.id, data.checks?.[0]?.status],
    targets('criteria') && data.criteria?.map((c) => [c.id, c.seq, c.at, c.status]),
    targets('tasks') && data.tasks?.map((t) => [t.id, t.seq, t.at, t.waiting]),
    shows('human') && w.coach.result?.time,
    targets('flight') && [entry.pulse.flight, entry.pulse.wakeAt],
  ]);
  if (row.evidence !== evidence) {
    row.evidence = evidence;
    row.rev = randomUUID();
  }
  return { ...status, rev: row.rev, changes: count(entry.delta) };
}

function createTouchDeck({ projects, busy, navigate, changed }) {
  const choices = new WeakMap();
  let current, notice = '';
  // A folder or an owner proof may change while an offer or a poll is in flight.
  // Re-read both at the boundary, never on every terminal update. A fresh
  // Claude ID has no proof until its first hook. Check any retained journal.
  function bound({ ws: w }) {
    try {
      w.routing.assertDirectProject();
      const id = w.journal.data.session;
      if (id) (w.provider === 'codex' ? codex : claude).checkResume(w, id);
      else if (w.provider === 'claude' && w.pty && !w.seen && w.pending)
        return !claude.issue(w, true);
      return true;
    } catch {
      return false;
    }
  }
  function choice(slot, verify = false) {
    const scope = binding(slot);
    if (!scope || (verify && !bound(slot))) {
      choices.delete(slot);
      return;
    }
    const kept = choices.get(slot);
    if (kept && scope.fields.every((v, i) => v === kept.fields[i])) return kept;
    const item = { id: randomUUID(), slot, ...scope };
    choices.set(slot, item);
    return item;
  }
  function summary() {
    return {
      state: !current ? 'off' : current.linked ? 'linked' : 'connecting',
      count: current?.rows.length || 0, notice,
    };
  }
  function status() {
    const candidates = [];
    const open = current ? [] : projects();
    const names = open.map(({ id, ws }) => ({ id, name: path.basename(ws.cwd) }));
    for (const [i, slot] of open.entries()) {
      const candidate = choice(slot, true);
      if (!candidate) continue;
      const { name } = names[i];
      candidates.push({
        id: candidate.id, provider: slot.ws.provider, local: candidate.local,
        title: localName(name) ? work.projectTitle(names[i], names) : '',
        name: label(name) ? name.trim() : '',
      });
    }
    return { ...summary(), candidates };
  }
  function stop(reason = '', leave = false) {
    const session = current;
    if (!session) return;
    current = undefined;
    clearTimeout(session.timer);
    notice = reason;
    session.link?.stop(leave);
    changed();
  }
  function same(row, open, verify) {
    return open.includes(row.slot) && choice(row.slot, verify) === row.choice;
  }
  function observe(verify = false) {
    if (!current) return;
    try {
      const open = projects();
      const rows = current.rows.filter((row) => same(row, open, verify));
      if (rows.length === current.rows.length) return;
      if (!current.linked || !rows.length) return stop(expired);
      current.rows = rows;
      notice = '상태가 바뀐 프로젝트를 연결에서 제외했습니다.';
      changed();
    } catch {
      stop(expired);
    }
  }
  function execute(session, command) {
    const { id, ref, rev, view, expires } = command;
    check(!session.seen.has(id) && session.seen.size < 100000);
    session.seen.add(id);
    const row = session.rows.find((r) => r.ref === ref);
    if (!row || row.rev !== rev) return 'stale';
    const p = project(row);
    if (p.rev !== rev || expires <= Date.now() || (p.until && expires > p.until)) return 'stale';
    if (busy(row.slot) || (p.until && row.slot.ws.pty.permission.reviewing)) return 'busy';
    if (view === 'attention') navigate(row.slot, p.activity, p.signal, expires);
    else navigate(row.slot, view, null, expires);
    return 'requested';
  }
  async function poll(session) {
    try {
      let ack;
      do {
        observe(true);
        if (current !== session) return;
        const list = session.rows.map(project);
        const command = await session.link.sync(list, ack);
        observe(!!command || !session.linked);
        if (current !== session) return;
        if (!session.linked) {
          session.linked = true;
          changed();
        }
        ack = command ? { id: command.id, result: execute(session, command) } : null;
      } while (ack && current === session);
      if (current === session) session.timer = setTimeout(() => poll(session), 1000);
    } catch {
      if (current === session) stop(interrupted);
    }
  }
  async function handle(arg, confirm) {
    if (exact(arg, ['op'])) {
      if (arg.op === 'disconnect') stop('', true);
      else check(arg.op === 'status');
      return status();
    }
    check(!current && exact(arg, ['op', 'projects', 'code']) && arg.op === 'connect', expired);
    const code = offer(arg.code);
    const picks = arg.projects;
    check(Array.isArray(picks) && picks.length > 0 && picks.length <= work.limit);
    const available = projects().map((slot) => choice(slot, true));
    const ids = new Set();
    const labels = new Set();
    const rows = Array.from(picks, (p) => {
      check(exact(p, ['id', 'label']) && typeof p.id === 'string' && !ids.has(p.id));
      ids.add(p.id);
      check(label(p.label) && !p.label.includes(code.secret),
        '작업명은 인증 정보·코드·경로·제어 문자를 빼고 1~64자로 적어 주세요.');
      const key = work.labelKey(p.label);
      check(!labels.has(key), '선택한 프로젝트마다 서로 다른 작업명을 적어 주세요.');
      labels.add(key);
      const item = available.find((item) => item?.id === p.id);
      check(item, expired);
      return { slot: item.slot, choice: item, label: p.label.trim(), ref: randomUUID() };
    });
    const detail = [
      '이 PC의 관제탑(127.0.0.1:' + code.port + ')에서 다음 작업을 표시하고 해당 화면을 열 수 있습니다.',
      ...rows.map(({ slot: { ws }, label, choice }) =>
        '「' + label + '」 · ' + (ws.provider === 'codex' ? 'Codex' : 'Claude') +
        (choice.local ? ' · 세션 없음' : '') + '\n' + ws.cwd),
      work.touchDisclosure + ' 위 경로와 대화는 보내지 않습니다.',
      '입력·승인·실행은 직접 합니다. 작업명에 민감한 내용이 없는지 확인하세요. ‘보기 설정 → 터치 덱’에서 해제하거나 화면을 잠그면 연결이 끝납니다.',
    ].join('\n\n');
    const session = current = { rows, seen: new Set() };
    notice = '';
    changed();
    const valid = (verify = false) =>
      current === session && rows.every((row) => same(row, projects(), verify));
    try {
      const yes = await confirm('터치 덱에 개인 프로젝트를 연결할까요?', detail, '연결', valid);
      if (yes !== true) {
        if (current === session) stop();
        return summary();
      }
      check(valid(true), expired);
      session.link = touchLink(code.port, () => {
        if (current === session) stop(interrupted);
      });
      await session.link.pair(code.secret);
      await poll(session);
      check(current === session && session.linked, interrupted);
      return summary();
    } catch {
      if (current === session) stop(interrupted);
      throw Error(interrupted);
    }
  }
  return { status, summary, handle, stop, observe };
}

module.exports = { createTouchDeck };
