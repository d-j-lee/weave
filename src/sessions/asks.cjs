'use strict';
// Prompts that are open right now. A question is not in the record until it is
// answered, so sessions started here leave a copy when one opens. The copy is
// removed as soon as the prompt is gone.
const fs = require('node:fs');
const path = require('node:path');
const { isSid } = require('./paths.cjs');
const { asked } = require('./lane.cjs');
const { call } = require('./tools.cjs');

const most = 400000;

// What a card shows is what would be allowed, so nothing may be left out.
const SHOWN = {
  Bash: ['command', 'description'],
  PowerShell: ['command', 'description'],
  Write: ['file_path', 'content'],
  Edit: ['file_path', 'old_string', 'new_string'],
};
const text = (v) => (typeof v === 'string' ? v : JSON.stringify(v));

function describe(o) {
  const input = o.tool_input && typeof o.tool_input === 'object' ? o.tool_input : {};
  if (o.tool_name === 'AskUserQuestion') return { kind: 'question', questions: asked(input.questions) };
  const raw = String(o.tool_name || '');
  const { name, server, target, detail, path: file } = call(raw, input);
  const shown = SHOWN[raw];
  const whole = shown && shown.every((k) => typeof input[k] === 'string' || k === 'description');
  const rest = whole ? Object.entries(input).filter(([k, v]) => !shown.includes(k) && v !== false && v !== null) : [];
  return {
    kind: 'permission',
    tool: name,
    server: server || '',
    target,
    detail,
    file: whole ? String(input.file_path || '') : file || '',
    cwd: String(o.cwd || ''),
    ...(whole && raw === 'Edit' ? { edit: { before: input.old_string, after: input.new_string } } : { body: whole ? input.command ?? input.content : JSON.stringify(input, null, 2) }),
    rest: rest.map(([k, v]) => [k, text(v)]),
    by: o.agent_id ? String(o.agent_type || '하위 작업') : '',
  };
}

class Asks {
  constructor(dir) {
    this.dir = dir;
    this.open = new Map(); // file name -> { sid, at, ... }
    this.free = new Map(); // sid -> since when it has not been waiting
  }
  // Reads new copies and drops those whose session no longer waits.
  sweep(rows, now = Date.now()) {
    if (!this.dir) return this.open;
    let names;
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return this.open;
    }
    for (const name of names) {
      const file = path.join(this.dir, name);
      let ask = this.open.get(name);
      if (!ask) {
        try {
          const { size, mtimeMs } = fs.statSync(file);
          // The file stands empty for a moment before its words arrive. That
          // fails to parse and is read again. Only one too large is given up.
          const o = size <= most ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
          if (o && !isSid(o.session_id)) throw new Error('foreign');
          ask = o ? { id: name, sid: o.session_id, at: mtimeMs, ...describe(o) } : { id: name, sid: '', at: mtimeMs };
          this.open.set(name, ask);
        } catch {
          // Still being written, or not ours. An old one is of no use.
          this.#drop(name, file, now, 10000);
          continue;
        }
      }
      if (!rows) continue;
      // Prompts can stand in line, with a moment of work between them. Only a
      // session that stays without one is done with its copies.
      const row = rows.find((r) => r.sid === ask.sid);
      if (row?.status === 'waiting') this.free.delete(ask.sid);
      else if (!this.free.has(ask.sid)) this.free.set(ask.sid, now);
      else if (now - Math.max(this.free.get(ask.sid), ask.at) > (row ? 2500 : 20000)) this.#drop(name, file, now, 0);
    }
    for (const name of this.open.keys()) if (!names.includes(name)) this.open.delete(name);
    return this.open;
  }
  #drop(name, file, now, age) {
    try {
      if (age && now - fs.statSync(file).mtimeMs < age) return;
      fs.rmSync(file, { force: true });
    } catch {
      return;
    }
    this.open.delete(name);
  }
  // Every open prompt by session, oldest first.
  all() {
    const all = {};
    for (const a of [...this.open.values()].filter((a) => a.kind).sort((a, b) => a.at - b.at)) (all[a.sid] ??= []).push(a);
    return all;
  }
}

module.exports = { Asks };
