'use strict';
// What a session changed, taken from its own record. Every edit leaves its
// patch there, so this needs no version control and reads the same for any.
// Edits made by shell commands leave no patch and are not here.
const fs = require('node:fs');
const path = require('node:path');
const { slice, lineStart } = require('./tail.cjs');

const step = 4 * 1024 * 1024;
const KEY = Buffer.from('"structuredPatch":');

const lines = (text) => (text ? text.replace(/\n$/, '').split('\n').length : 0);
// More of a new file than this is not kept for reading.
const KEPT = 200000;

// { at, file, add, del, made } and, when asked for, the hunks themselves.
// Only what an editing tool leaves counts: the result row of a tool call, with
// the file it wrote and the patch. The same words anywhere else in a row, in a
// message or in what another tool returned, are not a change. Rows of edits are
// small (the largest of 6,265 in one long record was 71 KB), so each is parsed.
function change(bytes, full) {
  let row;
  try {
    row = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  const r = row?.type === 'user' ? row.toolUseResult : null;
  if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.filePath !== 'string' || !r.filePath || !Array.isArray(r.structuredPatch)) return null;
  const out = { at: Date.parse(row.timestamp) || 0, file: r.filePath, add: 0, del: 0 };
  const hunks = r.structuredPatch.filter((h) => h && Array.isArray(h.lines)).map((h) => ({ ...h, lines: h.lines.filter((l) => typeof l === 'string') }));
  for (const h of hunks) for (const l of h.lines) l[0] === '+' ? out.add++ : l[0] === '-' && out.del++;
  // A new file has no patch, only its text.
  if (!hunks.length && r.type === 'create') {
    const made = typeof r.content === 'string' ? r.content : '';
    Object.assign(out, { made: true, add: lines(made), ...(full ? { text: made.slice(0, KEPT), ...(made.length > KEPT ? { cut: true } : {}) } : {}) });
  }
  if (full) out.hunks = hunks;
  return out;
}

// One record, read once from the start and then only what was added.
class Edits {
  constructor(file, by = '') {
    Object.assign(this, { file, by, offset: 0, list: [] });
  }
  advance(until) {
    let fd;
    try {
      fd = fs.openSync(this.file, 'r');
    } catch {
      // The record is gone or held. What was read stands, and there is no more of it now.
      return true;
    }
    try {
      const { size } = fs.fstatSync(fd);
      if (size < this.offset) Object.assign(this, { offset: 0, list: [] });
      while (this.offset < size) {
        let to = Math.min(size, this.offset + step);
        let buffer = slice(fd, this.offset, to);
        let end = buffer.lastIndexOf(0x0a) + 1;
        if (!end && to < size) {
          to = lineStart(fd, to, size);
          buffer = slice(fd, this.offset, to);
          end = buffer.lastIndexOf(0x0a) + 1;
        }
        if (!end) break;
        // Few rows are edits. Go from one to the next instead of row by row.
        for (let hit = buffer.indexOf(KEY); hit >= 0 && hit < end; ) {
          const from = buffer.lastIndexOf(0x0a, hit) + 1;
          const nl = buffer.indexOf(0x0a, hit);
          try {
            const c = change(buffer.subarray(from, nl));
            if (c) this.list.push({ ...c, off: this.offset + from });
          } catch {
            // A row in a shape not known here. The rest still counts.
          }
          hit = buffer.indexOf(KEY, nl);
        }
        this.offset += end;
        if (performance.now() > until && this.offset < size) return false;
      }
      return true;
    } finally {
      fs.closeSync(fd);
    }
  }
}

// A session and every agent it started.
class Changes {
  constructor(file) {
    this.main = new Edits(file);
    this.agents = new Map(); // file -> Edits
    this.dir = path.join(file.slice(0, -'.jsonl'.length), 'subagents');
  }
  // Works for about `budget` ms. -> true when everything has been read
  advance(budget = 80) {
    const until = performance.now() + budget;
    if (!this.main.advance(until)) return false;
    // Goes on where the last slice stopped, so that every round comes to an end.
    this.left ??= agents(this.dir);
    while (this.left.length) {
      const { file, meta } = this.left[0];
      const e = this.agents.get(file) || new Edits(file, meta.description || meta.agentType || '에이전트');
      this.agents.set(file, e);
      // A session can have hundreds, and most have nothing new. An agent that
      // ended can be sent on again, so only its size tells.
      if (size(file) !== e.offset && !e.advance(until)) return false;
      this.left.shift();
      if (this.left.length && performance.now() > until) return false;
    }
    this.left = null;
    return true;
  }
  #all() {
    return [this.main, ...this.agents.values()];
  }
  // One row per file, the one changed last on top.
  files() {
    const out = new Map();
    for (const e of this.#all())
      for (const c of e.list) {
        const key = path.win32.normalize(c.file).toLowerCase();
        const f = out.get(key) || { file: c.file, add: 0, del: 0, n: 0, at: 0, first: c.at, made: false, by: new Set() };
        f.add += c.add;
        f.del += c.del;
        f.n++;
        f.made ||= !!c.made;
        f.at = Math.max(f.at, c.at);
        f.first = Math.min(f.first, c.at);
        if (e.by) f.by.add(e.by);
        out.set(key, f);
      }
    return [...out.values()].map((f) => ({ ...f, by: [...f.by] })).sort((a, b) => b.at - a.at);
  }
  #of(name) {
    const key = path.win32.normalize(name).toLowerCase();
    return this.#all().flatMap((e) => e.list.filter((c) => path.win32.normalize(c.file).toLowerCase() === key).map((c) => ({ ...c, by: e.by, from: e.file })));
  }
  // One edit as its row has it. `null` when the record is gone or changed under it.
  #whole(from, off) {
    let fd;
    try {
      fd = fs.openSync(from, 'r');
      return change(slice(fd, off, lineStart(fd, off + 1, fs.fstatSync(fd).size)), true);
    } catch {
      return null;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  // Every edit of one file in the order they were made, with its patch.
  of(name, max = 200) {
    const list = this.#of(name).sort((a, b) => a.at - b.at);
    return {
      more: Math.max(0, list.length - max),
      edits: list.slice(-max).map(({ from, ...c }) => {
        const got = this.#whole(from, c.off);
        if (!got) return { ...c, hunks: null, off: 0 };
        return { ...c, hunks: got.hunks, ...(got.text ? { text: got.text } : {}), off: c.by ? 0 : c.off };
      }),
    };
  }
  // What a file said when it was first written here: { at, text, cut } or null.
  made(name) {
    const first = this.#of(name).filter((c) => c.made).sort((a, b) => a.at - b.at)[0];
    const got = first && this.#whole(first.from, first.off);
    return got?.text === undefined ? null : { at: first.at, text: got.text, cut: !!got.cut };
  }
}

const size = (file) => {
  try {
    return fs.statSync(file).size;
  } catch {
    return -1;
  }
};
const known = new Map(); // meta file -> what it said once it was complete
function agents(dir) {
  let names;
  try {
    names = fs.readdirSync(dir, { recursive: true });
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!/(?:^|[\\/])agent-[\w-]+\.jsonl$/.test(name)) continue;
    const file = path.join(dir, name);
    const at = file.replace(/\.jsonl$/, '.meta.json');
    let meta = known.get(at);
    if (!meta) {
      try {
        meta = JSON.parse(fs.readFileSync(at, 'utf8'));
        if (meta.finished === true) known.set(at, meta);
      } catch {
        meta = {};
      }
    }
    out.push({ file, meta });
  }
  return out;
}

module.exports = { Changes, Edits, change, agents };
