'use strict';
// Turns the rows of one record into the lane a person reads: their own words,
// replies, reports, questions, decisions and folded tool work. Pure: rows in,
// items out. A row of an unexpected shape is counted and never stops the rest.
const { speech, queued, plain } = require('./speech.cjs');
const { call, outcome, resultText, line, cut } = require('./tools.cjs');

const ASK = 'AskUserQuestion';
const AGENT = new Set(['Agent', 'Task']);
const STOP = 'TaskStop';
// What a TaskStop result's words start with: the same object its structured side holds.
const STOP_TOLD = '{"message":"Successfully stopped task: ';
// Written for Claude Code itself. Known here so an unknown kind stands out.
const QUIET = new Set([
  'mode', 'atis-latch', 'tools-used', 'session-owner', 'last-prompt', 'file-history-snapshot',
  'file-history-delta', 'summary', 'progress', 'pr-link',
  'agent-setting', 'agent-color', 'dev-mods', 'frame-link', 'artifact-comment-monitor', 'artifact-autoreact-ledger',
  'declined-call', // repeats the refused tool result
]);
const QUIET_SYSTEM = new Set(['stop_hook_summary', 'bridge_status', 'file_snapshot', 'scheduled_task_fire']);
const ms = (row) => {
  const t = Date.parse(row?.timestamp);
  return Number.isFinite(t) ? t : 0;
};

// A mainline text long and structured enough to be a report to a person.
function report(text) {
  if (text.length < 400) return null;
  const lines = text.slice(0, 20000).replace(/^(```|~~~)[\s\S]*?^\1/gm, '').split('\n');
  const marks = lines.filter((l) => /^\s*(?:[-*+] |\d+[.)] |#{1,6} |\|.*\||\*\*[^*]+\*\*)/.test(l)).length;
  if (marks < 3) return null;
  const heads = lines.map((l) => l.match(/^#{1,4}\s+(.+)/)?.[1]).filter(Boolean).map((h) => line(h.replace(/[*`]/g, ''), 40));
  const first = lines.find((l) => l.trim()) || '';
  const title = first.replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)])\s+/, '').replace(/[*`]/g, '');
  return { title: line(title.match(/^.{12,}?[.!?。](?=\s|$)/)?.[0] || title, 80), heads: heads.slice(0, 6) };
}

// The first words of a reply as one line: no table, code or marks of writing.
function gist(text) {
  const parts = text.split(/\n\s*\n|\n(?=\s*(?:\||```))/).filter((p) => p.trim() && !/^\s*(?:\||```|~~~|[-*_]{3,}\s*$)/.test(p));
  // A heading alone names the reply. What it says comes after it.
  const said = parts.find((p) => !/^#{1,6}\s[^\n]*$/.test(p.trim())) || parts[0] || text;
  return line(said.replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)])\s+/gm, '').replace(/[*`]/g, ''), 200);
}

function limitKind(row, text) {
  // Not a fault to try again after: the model would not answer these words.
  if (/safeguards? flagged|usage policy/i.test(text)) return 'guard';
  const e = row.error || row.apiError?.type || row.apiError || '';
  if (/rate_limit|usage_limit/.test(e)) return 'limit';
  if (/authentication|login|credential/.test(e + ' ' + (row.apiError?.code || ''))) return 'login';
  return 'api';
}

class Lane {
  // An agent's own record is all one side chain. Read by itself it is the lane.
  constructor({ side = false } = {}) {
    this.within = side;
    this.items = [];
    this.rev = 0;
    this.meta = { lastAt: 0 };
    this.calls = new Map(); // tool_use id -> item
    this.early = new Map(); // call-started without its tool_use row yet
    this.replies = new Map(); // message id -> what it already produced
    this.serving = new Set(); // server tools the current reply waits for
    this.side = new Map(); // background shells, agents and monitors
    this.stops = new Map(); // TaskStop call id -> the task its input names
    this.children = new Map(); // parent uuid -> first item index after it
    this.turn = { at: 0, tools: 0, known: false };
    this.unread = 0;
    this.unknown = {};
  }

  push(rows) {
    for (const { off, row } of rows) {
      this.off = off;
      this.nth = 0;
      try {
        this.#row(row);
      } catch {
        this.unread++;
      }
    }
    return this;
  }

  #add(kind, at, fields) {
    const item = { id: this.off + ':' + this.nth++, kind, at, rev: ++this.rev, ...fields };
    this.items.push(item);
    return item;
  }
  #touch(item, fields) {
    Object.assign(item, fields, { rev: ++this.rev });
  }

  #row(row) {
    if (!row || typeof row !== 'object' || (row.isSidechain && !this.within)) return;
    const at = ms(row);
    if (at > this.meta.lastAt) this.meta.lastAt = at;
    if (row.cwd) this.meta.cwd = row.cwd;
    switch (row.type) {
      case 'user':
        return this.#user(row, at);
      case 'assistant':
        return this.#assistant(row, at);
      case 'system':
        return this.#system(row, at);
      case 'attachment':
        return this.#spoken(queued(row), row, at);
      case 'call-started':
        if (!this.calls.has(row.toolUseId)) this.early.set(row.toolUseId, { at, ...call(row.name, row.input) });
        return;
      case 'custom-title':
        this.meta.name = row.customTitle;
        return;
      case 'agent-name':
        this.meta.name = row.agentName;
        return;
      case 'ai-title':
        this.meta.title = row.aiTitle;
        return;
      case 'permission-mode':
        this.meta.mode = row.permissionMode;
        return;
      case 'cost-state':
        this.meta.cost = row.totalCostUSD;
        return;
      case 'continued-in':
        this.meta.continuedIn = row.continuedInSessionId;
        return;
      // Words waiting for Claude to pause. They arrive again as an attachment
      // or a new turn once they were read.
      case 'queue-operation':
        return this.#queue(row, at);
      default:
        if (!QUIET.has(row.type) && !String(row.type).startsWith('api-request'))
          this.unknown[row.type] = (this.unknown[row.type] || 0) + 1;
    }
  }

  #queue(row, at) {
    const text = typeof row.content === 'string' ? row.content.trim() : '';
    const queue = this.meta.queue || [];
    // Removals often name nothing. Notices keep their place in the line, unseen,
    // so that the right entry goes.
    const hidden = !text || /^<(?:task-notification|agent-message)|^Another Claude session/.test(text);
    if (row.operation === 'enqueue') this.meta.queue = [...queue, { at, text, ...(hidden ? { hidden } : {}) }];
    else if (row.operation === 'popAll') this.meta.queue = [];
    else if (text) this.#read(text);
    else this.meta.queue = queue.slice(1);
  }
  #read(text) {
    const at = (this.meta.queue || []).findIndex((q) => q.text === text);
    if (at >= 0) this.meta.queue = this.meta.queue.toSpliced(at, 1);
  }

  #user(row, at) {
    if (row.permissionMode) this.meta.mode = row.permissionMode;
    const blocks = Array.isArray(row.message?.content) ? row.message.content : [];
    const results = blocks.filter((b) => b?.type === 'tool_result');
    for (const block of results) this.#result(row, block, at);
    if (!results.length) this.#spoken(speech(row), row, at);
  }

  #spoken(said, row, at) {
    if (!said) return;
    const { who, ...rest } = said;
    if (who === 'me' || who === 'start') {
      this.#read(rest.text);
      this.meta.lastSaid = { at, text: rest.text.slice(0, 20000) };
      const twin = this.items.findLast((i) => i.kind === 'me' && i.text === rest.text && Math.abs(i.at - at) < 120000);
      // Queued text is written again when it opens a turn. Saying the same
      // thing twice on purpose stays twice.
      if (twin && (twin.via === 'inserted') !== (rest.via === 'inserted') && ['inserted', 'queued'].includes(rest.via)) return;
      if (rest.via === 'command' && this.#command(rest.text, at)) return;
      const opens = rest.via !== 'inserted' && rest.via !== 'command' && rest.via !== 'shell';
      if (rest.via !== 'inserted') this.#rewound(row);
      this.#add('me', at, { ...rest, ...(who === 'start' ? { via: 'start' } : {}) });
      if (opens) this.#open(at);
    } else if (who === 'stop') {
      this.#settle('stopped');
      this.#add('mark', at, { mark: 'stop', tool: rest.tool });
      this.turn.over = true;
    } else if (who === 'output') this.#output(rest.text, at);
    else if (who === 'notice') this.#notice(rest, at);
    else if (who === 'summary') {
      const boundary = this.items.findLast((i) => i.mark === 'compact');
      if (boundary) this.#touch(boundary, { text: rest.text });
      else this.#add('mark', at, { mark: 'compact', text: rest.text });
    } else if (who === 'agent') this.#heard(rest, at);
    else this.#add(who, at, rest);
  }

  #open(at) {
    this.turn = { at, tools: 0, known: true };
    this.early.clear();
    this.meta.lastAsk = at;
  }
  // Calls that can no longer finish must not look like running work.
  // What runs in the background outlives the turn. Its own report or a stop ends it.
  #settle(state) {
    for (const item of this.calls.values()) if (item.state === 'run' && !item.background) this.#touch(item, { state });
    this.early.clear();
  }
  // The session is gone, and everything it still had running with it.
  gone() {
    for (const side of this.side.values()) if (side.state === 'run') side.state = 'lost';
    for (const item of this.calls.values()) if (item.state === 'run') this.#touch(item, { state: 'lost' });
  }

  // A retry or rewind leaves earlier rows in the file but out of the model's
  // sight. Only a person's row can do that. Parallel tools branch all the time.
  #rewound(row) {
    const from = this.children.get(row.parentUuid);
    if (from !== undefined)
      for (const item of this.items.slice(from)) if (!item.dropped && item.via !== 'inserted') this.#touch(item, { dropped: true });
    this.#child(row);
  }
  #child(row) {
    if (row.parentUuid && !this.children.has(row.parentUuid)) this.children.set(row.parentUuid, this.items.length);
  }

  #assistant(row, at) {
    const m = row.message || {};
    if (m.model === '<synthetic>' || row.isApiErrorMessage) {
      const text = plain((m.content || []).map((b) => b?.text || '').join('\n'));
      if (!row.isApiErrorMessage && /^No response requested/.test(text)) return;
      this.#settle('stopped');
      this.#add('mark', at, { mark: 'halt', why: limitKind(row, text), text: line(text, 300) });
      this.turn.over = true;
      return;
    }
    this.#child(row);
    if (m.model && m.model !== this.meta.model) {
      if (this.meta.model && !this.meta.modelAsked) this.#add('mark', at, { mark: 'model', text: m.model });
      this.meta.model = m.model;
    }
    this.meta.modelAsked = false;
    if (row.perTurnEffort || row.effort) this.meta.effort = row.perTurnEffort || row.effort;
    this.#usage(m.usage);

    if (m.id && !this.replies.has(m.id)) {
      this.#wake(at);
      // Their results come inside the reply that asked. Once the next one
      // begins, a request without a result never got anywhere.
      for (const item of this.serving) if (item.state === 'run') this.#touch(item, { state: 'stopped', dropped: true });
      this.serving.clear();
    }
    const reply = this.replies.get(m.id) || { says: [] };
    if (m.id) this.replies.set(m.id, reply);
    for (const b of m.content || []) {
      if (b?.type === 'text' && b.text?.trim()) {
        const r = report(b.text);
        const say = this.#add('say', at, { text: b.text, ...(r ? { report: r } : {}) });
        if (reply.ask) say.keep = true;
        reply.says.push(say);
      } else if (b?.type === 'thinking') this.#think(row, b, at);
      else if (b?.type === 'tool_use') this.#call(b, at, reply);
      else if (b?.type === 'server_tool_use') {
        const item = this.#add(b.name === 'advisor' ? 'advisor' : 'tool', at, { state: 'run', ...call(b.name, b.input) });
        this.calls.set(b.id, item);
        this.serving.add(item);
      } else if (b?.type === 'advisor_tool_result' || b?.tool_use_id) {
        const item = this.calls.get(b.tool_use_id);
        const failed = /error/.test(b.content?.type || '');
        if (item) this.#touch(item, { state: failed ? 'failed' : 'ok', end: at, ...(failed ? { result: b.content.error_code || '' } : {}) });
      }
    }
    if (m.stop_reason === 'end_turn' && !reply.ended) {
      reply.ended = true;
      this.#settle('lost');
      this.turn.over = true;
      reply.end = this.#add('mark', at, {
        mark: 'end',
        tools: this.turn.tools,
        ...(this.turn.known ? { ms: Math.max(0, at - this.turn.at) } : { partial: true }),
      });
      this.lastEnd = reply.end;
    }
    if (reply.ended) {
      // The closing text can be written after the row that ended the turn.
      const last = reply.says.at(-1);
      if (last && !last.closes) this.#touch(last, { closes: true });
      // What it came to, for a place that shows many sessions at once.
      if (last) this.meta.told = { at: last.at, text: last.report?.title || gist(last.text) };
      if (reply.end && this.items.at(-1) !== reply.end) {
        this.items.splice(this.items.indexOf(reply.end), 1);
        this.items.push(reply.end);
        this.#touch(reply.end, { at });
      }
    }
  }

  #usage(usage) {
    if (!usage) return;
    // The outer numbers add up every pass when a server tool ran in between.
    const u = usage.iterations?.findLast?.((i) => i?.type === 'message') || usage;
    const n = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    if (n) this.meta.context = n;
  }

  #think(row, b, at) {
    const took = row.thinkingDurationMs || b.thinkingDurationMs || 0;
    const last = this.items.at(-1);
    const text = (b.thinking || '').trim();
    // Said to the person while it works: what it found and does next. The
    // terminal shows these, so they are not its private thinking.
    if (text && row.thinkingDisplay === 'updates') {
      this.#add('update', at, { text });
      this.meta.doing = { at, text: line(text, 300) };
      return;
    }
    if (last?.kind === 'think') this.#touch(last, { ms: last.ms + took, text: [last.text, text].filter(Boolean).join('\n\n') });
    else this.#add('think', at, { ms: took, text });
  }

  #call(b, at, reply) {
    const seen = this.calls.get(b.id);
    if (seen) return;
    this.early.delete(b.id);
    this.turn.tools++;
    let item;
    if (b.name === ASK) {
      item = this.#add('ask', at, { state: 'run', questions: asked(b.input?.questions) });
      reply.ask = true;
      for (const say of reply.says) this.#touch(say, { keep: true });
    } else if (AGENT.has(b.name))
      item = this.#add('agent', at, {
        state: 'run',
        call: b.id,
        title: line(b.input?.description, 90),
        type: b.input?.subagent_type || '',
        name: b.input?.name || '',
        model: b.input?.model || '',
        prompt: String(b.input?.prompt || '').slice(0, 12000),
      });
    else item = this.#add('tool', at, { state: 'run', ...call(b.name, b.input) });
    this.calls.set(b.id, item);
    if (b.name === STOP) this.stops.set(b.id, named(b.input?.task_id) || named(b.input?.shell_id));
  }

  #result(row, block, at) {
    const id = block.tool_use_id;
    const item = this.calls.get(id);
    this.early.delete(id);
    const r = row.toolUseResult;
    if (!item) {
      // The question scrolled out of the window but the answer is a decision.
      if (r?.answers) this.#add('ask', at, { state: 'ok', orphan: true, ...answered(asked(r.questions), r), end: at });
      return;
    }
    if (item.kind === 'ask') {
      const o = outcome(row, block);
      return this.#touch(item, r?.answers ? { state: 'ok', end: at, ...answered(item.questions, r) } : { state: o.state, end: at, result: o.result });
    }
    if (item.kind === 'agent') {
      if (r?.status === 'async_launched' || r?.isAsync || /^Async agent launched/.test(String(block.content?.[0]?.text || block.content || ''))) {
        this.#touch(item, { background: true, agent: r?.agentId || '' });
        this.#started(r?.agentId || id, 'agent', item, at);
        return;
      }
      const o = outcome(row, block);
      return this.#touch(item, { state: o.state, end: at, ...(o.state === 'ok' ? {} : { result: o.result }) });
    }
    const o = outcome(row, block, item);
    this.#touch(item, { ...o, end: at });
    const task = r?.backgroundTaskId || (item.name === 'Monitor' ? r?.taskId : '');
    if (task && o.state === 'ok') {
      this.#touch(item, { state: 'run', background: true, result: '' });
      this.#started(task, item.name === 'Monitor' ? 'monitor' : 'shell', item, at);
    }
    if (this.stops.has(id)) {
      const task = this.stops.get(id) || stopped(r, block);
      this.stops.delete(id);
      if (o.state === 'ok' && task) this.#stop(task, at);
    }
    if (o.state === 'denied' && o.by === 'user') {
      this.#settle('stopped');
      this.turn.over = true;
    }
  }

  #started(id, kind, item, at) {
    this.side.set(id, { id, kind, item: item.id, title: item.title || item.target || item.name, at, state: 'run' });
  }
  // No report followed what TaskStop ended in the cloud records measured
  // (Windows unconfirmed), so the stop ends it.
  #stop(task, at) {
    const side = this.side.get(task);
    if (side?.state !== 'run') return;
    side.state = 'stopped';
    side.end = at;
    const item = this.items.find((i) => i.id === side.item);
    if (item) this.#touch(item, { state: 'stopped', end: at });
  }

  #notice(n, at) {
    const side = this.side.get(n.task);
    const ended = /^(?:completed|failed|killed|stopped|expired|error)/.test(n.status);
    // A report that comes after the stop all the same changes nothing.
    if (side && ended && side.state !== 'stopped') {
      side.state = /^completed/.test(n.status) ? 'ok' : 'failed';
      side.end = at;
      const item = this.items.find((i) => i.id === side.item);
      if (item) this.#touch(item, { state: side.state, end: at, ...(n.result && !item.answer ? { answer: cut(n.result, 20000) } : {}) });
    }
    this.#wake(at);
    this.#add('notice', at, { text: line(n.text, 200), status: n.status, side: side?.kind || '' });
  }

  // A report from an agent this session started belongs to that agent's row.
  #heard({ from, text }, at) {
    const side = this.side.get(from);
    const item = side && this.items.find((i) => i.id === side.item);
    if (!item) return this.#add('peer', at, { from, text });
    side.state = 'ok';
    side.end = at;
    this.#touch(item, { state: 'ok', end: at, answer: cut(text, 20000) });
    this.#wake(at);
  }
  // A finished turn goes on by itself: a report arrived, a limit reset, a
  // command or a refusal with a reason was answered.
  #wake(at) {
    if (this.turn.over) this.turn = { at, tools: 0, known: true, woken: true };
  }

  #command(text, at) {
    if (!/^\/compact\b/.test(text)) return false;
    const boundary = this.items.findLast((i) => i.mark === 'compact');
    if (!boundary || boundary.auto || Math.abs(boundary.at - at) > 900000) return false;
    const said = text.replace(/^\/compact\s*/, '');
    if (said) this.#touch(boundary, { said });
    return true;
  }

  #output(text, at) {
    if (!text) return;
    if (/^Set (?:model|effort)/i.test(text)) {
      this.meta.modelAsked = true;
      this.#add('mark', at, { mark: 'model', text: line(text, 160) });
    } else this.#add('output', at, { text: text.slice(0, 6000) });
  }

  #system(row, at) {
    const kind = row.subtype;
    if (kind === 'compact_boundary') {
      const c = row.compactMetadata || {};
      this.#settle('stopped');
      this.#add('mark', at, { mark: 'compact', auto: c.trigger === 'auto', before: c.preTokens || 0 });
      // The size after compaction is only known from the next reply.
      this.meta.context = 0;
      if (c.trigger !== 'auto') this.turn.over = true;
    } else if (kind === 'turn_duration') {
      if (this.lastEnd && row.durationMs) this.#touch(this.lastEnd, { ms: row.durationMs, partial: undefined });
    } else if (kind === 'away_summary') {
      const text = String(row.content || '').replace(/\s*\((?:disable|turn off)[^)]*recap[^)]*\)\s*$/i, '');
      this.meta.away = { at, text };
      this.#add('mark', at, { mark: 'away', text });
    } else if (kind === 'local_command') {
      const c = row.commandRun;
      if (c?.command === 'rename' && c.args) this.#add('mark', at, { mark: 'name', text: line(c.args, 120) });
      else if (typeof row.content === 'string') this.#spoken(speech({ message: { content: row.content } }), row, at);
    } else if (kind === 'informational' || kind === 'api_error') {
      const text = plain(String(row.content || row.error?.message || ''));
      if (/limit/i.test(text) && !/reset|continuing/i.test(text)) this.#add('mark', at, { mark: 'halt', why: 'limit', text: line(text, 300) });
      else if (text) this.#add('mark', at, { mark: 'info', text: line(text, 300) });
    } else if (!QUIET_SYSTEM.has(kind)) this.unknown['system:' + kind] = (this.unknown['system:' + kind] || 0) + 1;
  }

  // Everything that changed after `rev`, oldest change first.
  since(rev) {
    return this.items.filter((i) => i.rev > rev).sort((a, b) => a.rev - b.rev);
  }
}

const named = (id) => (typeof id === 'string' ? id : '');
// The task a TaskStop result names: its structured side, or the same object as
// its words, which is all an agent's record keeps.
function stopped(r, block) {
  if (named(r?.task_id)) return r.task_id;
  const text = resultText(block).trim();
  if (!text.startsWith(STOP_TOLD)) return '';
  try {
    return named(JSON.parse(text)?.task_id);
  } catch {
    return '';
  }
}

function asked(questions) {
  return (Array.isArray(questions) ? questions : []).slice(0, 8).map((q) => ({
    question: String(q?.question || ''),
    header: String(q?.header || ''),
    many: q?.multiSelect === true,
    options: (Array.isArray(q?.options) ? q.options : []).map((o) => ({
      label: String(o?.label || ''),
      about: String(o?.description || ''),
      ...(o?.preview ? { preview: String(o.preview).slice(0, 4000) } : {}),
    })),
  }));
}
// Keep the options as they were asked and only add what the person chose.
function answered(questions, r) {
  const list = questions.length ? questions : asked(r.questions);
  return {
    questions: list.map((q) => {
      const key = Object.keys(r.answers).find((k) => k.trim() === q.question.trim());
      const answer = key === undefined ? '' : String(r.answers[key] ?? '');
      const labels = q.options.map((o) => o.label);
      const picked = labels.includes(answer) ? [answer] : q.many ? answer.split(', ').filter((a) => labels.includes(a)) : [];
      const own = picked.length && picked.join(', ') === answer ? '' : answer;
      const note = r.annotations?.[key]?.notes;
      return { ...q, picked, ...(own ? { own } : {}), ...(note ? { note: String(note) } : {}) };
    }),
  };
}

module.exports = { Lane, report, asked };
