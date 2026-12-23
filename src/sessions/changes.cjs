'use strict';
// What a session changed, taken from its own record. Every edit leaves its
// patch there, so this needs no version control and reads the same for any.
// Edits made by shell commands leave no patch and are not here.
const fs = require('node:fs');
const path = require('node:path');
const { slice, lineStart } = require('./tail.cjs');

const step = 4 * 1024 * 1024;
const KEY = Buffer.from('"structuredPatch":');

// The JSON array that begins at `from`. The rest of the row can hold the whole
// file as it was, which is not worth parsing just to count lines.
function array(text, from) {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '[') depth++;
    else if (c === ']' && !--depth) return JSON.parse(text.slice(from, i + 1));
  }
  return null;
}
const lines = (text) => (text ? text.replace(/\n$/, '').split('\n').length : 0);

// { at, file, add, del, made } and, when asked for, the hunks themselves
function change(bytes, full) {
  const text = bytes.toString('utf8');
  const file = text.match(/"filePath":("(?:[^"\\]|\\.)*")/)?.[1];
  const start = text.indexOf('"structuredPatch":');
  if (!file || start < 0) return null;
  const hunks = array(text, start + KEY.length);
  if (!hunks) return null;
  const at = Date.parse([...text.matchAll(/"timestamp":"([^"]{20,30})"/g)].at(-1)?.[1]) || 0;
  const out = { at, file: JSON.parse(file), add: 0, del: 0 };
  for (const h of hunks) for (const l of h.lines || []) l[0] === '+' ? out.add++ : l[0] === '-' && out.del++;
  // A new file has no patch, only its text.
  if (!hunks.length && /"type":"create"/.test(text)) {
    const made = JSON.parse(text).toolUseResult?.content || '';
    Object.assign(out, { made: true, add: lines(made), ...(full ? { text: made.slice(0, 200000) } : {}) });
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
    const fd = fs.openSync(this.file, 'r');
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
  // Every edit of one file in the order they were made, with its patch.
  of(name, max = 200) {
    const key = path.win32.normalize(name).toLowerCase();
    const list = this.#all().flatMap((e) => e.list.filter((c) => path.win32.normalize(c.file).toLowerCase() === key).map((c) => ({ ...c, by: e.by, from: e.file })));
    list.sort((a, b) => a.at - b.at);
    return {
      more: Math.max(0, list.length - max),
      edits: list.slice(-max).map(({ from, ...c }) => {
        const fd = fs.openSync(from, 'r');
        try {
          const row = slice(fd, c.off, lineStart(fd, c.off + 1, fs.fstatSync(fd).size));
          const { hunks, text } = change(row, true) || {};
          return { ...c, hunks: hunks || [], ...(text ? { text } : {}), off: c.by ? 0 : c.off };
        } catch {
          return { ...c, hunks: null, off: 0 };
        } finally {
          fs.closeSync(fd);
        }
      }),
    };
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
