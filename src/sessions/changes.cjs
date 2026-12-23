'use strict';
// What a session changed, taken from its own record. Every edit leaves its
// patch there, so this needs no version control and reads the same for any.
// Edits made by shell commands leave no patch and are not here.
// Which of its documents it put before the person is taken from there as well:
// the shell line that opened one, once that call came back.
const fs = require('node:fs');
const path = require('node:path');
const { slice, lineStart } = require('./tail.cjs');

const step = 4 * 1024 * 1024;
const KEY = Buffer.from('"structuredPatch":');

const lines = (text) => (text ? text.replace(/\n$/, '').split('\n').length : 0);
const fold = (file) => path.win32.normalize(file).toLowerCase();
// What a person reads as it is: plain text and Markdown.
const pages = /\.(?:md|markdown|txt)$/i;

// Every call of a tool has this. The two shells are told apart behind it, in one pass.
const CALL = Buffer.from('"name":"');
const SHELL = /^(?:Bash|PowerShell)"/;
const NAMED = /\.(?:md|markdown|txt)\b/i;
// A row or a line longer than this does other things than open a document.
const WIDE = 256 * 1024;
const LONG = 16000;
// How far a call's answer is looked for behind it.
const FAR = 32 * 1024 * 1024;
// Programs that put a file before a person. A tool of one's own says `open <file>`.
const OPENERS = /^(?:code|code-insiders|cursor|subl|notepad|notepad\+\+|start|open|xdg-open|explorer|ii|invoke-item|start-process|saps)$/i;

// The simple commands of a shell line, each as its words. Enough of the two
// shells' quoting to find a path. A line stranger than that finds nothing.
function commands(line, posix) {
  const out = [[]];
  let word = null;
  const end = () => {
    if (word !== null) out.at(-1).push(word);
    word = null;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'" || c === '"') {
      let to = i + 1;
      while (to < line.length && line[to] !== c) to += c === '"' && posix && line[to] === '\\' ? 2 : 1;
      if (to >= line.length) return [];
      const inner = line.slice(i + 1, to);
      word = (word ?? '') + (c === '"' && posix ? inner.replace(/\\(["\\$`])/g, '$1') : inner);
      i = to;
    } else if (posix && c === '\\' && i + 1 < line.length) word = (word ?? '') + line[++i];
    else if (c === ' ' || c === '\t') end();
    else if (c === '\n' || c === '\r' || c === ';' || c === '|' || c === '&') {
      end();
      if (out.at(-1).length) out.push([]);
    } else word = (word ?? '') + c;
  }
  end();
  return out.filter((words) => words.length);
}
// The documents a shell line opens for the person, as the line names them.
function opens(line, posix) {
  const out = [];
  const rooted = (p) => /^(?:[a-zA-Z]:|[\\/~])/.test(p);
  // Where the line itself went before it opened something.
  let dir = '';
  for (const words of commands(line, posix)) {
    if (/^(?:cd|chdir|pushd|sl|set-location)$/i.test(words[0])) {
      const to = words.slice(1).find((w) => !/^[-/]\w$/.test(w));
      if (to) dir = rooted(to) || !dir ? to : dir + '/' + to;
      continue;
    }
    // `open` right behind the program or its script: `view.py open plan.md`
    const own = words.indexOf('open');
    const from = OPENERS.test(path.win32.basename(words[0]).replace(/\.(?:exe|cmd|bat)$/i, '')) ? 1 : own === 1 || (own > 1 && /\.\w{1,4}$/.test(words[own - 1])) ? own + 1 : 0;
    if (!from || /^(?:echo|printf)$/i.test(words[0])) continue;
    for (const w of words.slice(from)) {
      // What follows is where the output goes, not what is opened.
      if (/^\d*[<>]/.test(w)) break;
      // `code -g plan.md:12` points at a line of it.
      const file = w.replace(/(\.\w+):\d+(?::\d+)?$/, '$1');
      if (pages.test(file) && !/[*?$`]/.test(file)) out.push(dir && !rooted(file) ? dir.replace(/[\\/]+$/, '') + '/' + file : file);
    }
  }
  return out;
}
// A path as a shell line has it -> as the record names files: whole, or the end of one.
function place(word, cwd) {
  const p = word.replace(/^\/([a-zA-Z])\//, '$1:/');
  if (/^[a-zA-Z]:[\\/]/.test(p)) return { full: fold(p) };
  if (/^[\\/~]/.test(p) || p.includes(':')) return null;
  const from = typeof cwd === 'string' && /^[a-zA-Z]:[\\/]/.test(cwd) ? fold(path.win32.resolve(cwd, p)) : '';
  return { full: from, tail: '\\' + fold(p).replace(/^(?:\.{1,2}\\)+/, '') };
}
// The calls of one row that ask for a document to be opened: [{ id, at, paths }]
function asks(bytes) {
  let row;
  try {
    row = JSON.parse(bytes.toString('utf8'));
  } catch {
    return [];
  }
  if (row?.type !== 'assistant' || !Array.isArray(row.message?.content)) return [];
  const out = [];
  for (const b of row.message.content) {
    if (b?.type !== 'tool_use' || (b.name !== 'Bash' && b.name !== 'PowerShell') || typeof b.id !== 'string' || !/^[\w-]{1,128}$/.test(b.id)) continue;
    const line = b.input?.command;
    if (typeof line !== 'string' || line.length > LONG) continue;
    const paths = opens(line, b.name === 'Bash').map((w) => place(w, row.cwd)).filter(Boolean);
    if (paths.length) out.push({ id: b.id, at: Date.parse(row.timestamp) || 0, paths });
  }
  return out;
}
// The row is the answer to that call, and the call did not fail.
function answered(bytes, id) {
  try {
    const row = JSON.parse(bytes.toString('utf8'));
    const got = row?.type === 'user' && Array.isArray(row.message?.content) && row.message.content.find((b) => b?.type === 'tool_result' && b.tool_use_id === id);
    return !!got && got.is_error !== true;
  } catch {
    return false;
  }
}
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
    // shows: documents put before the person · asked: calls for that not yet answered
    Object.assign(this, { file, by, offset: 0, list: [], shows: [], asked: new Map() });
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
      if (size < this.offset) Object.assign(this, { offset: 0, list: [], shows: [], asked: new Map() });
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
        // Shell lines are many and few of them name a document.
        for (let hit = buffer.indexOf(CALL); hit >= 0 && hit < end; ) {
          if (!SHELL.test(buffer.latin1Slice(hit + CALL.length, hit + CALL.length + 11))) {
            hit = buffer.indexOf(CALL, hit + CALL.length);
            continue;
          }
          const from = buffer.lastIndexOf(0x0a, hit) + 1;
          const nl = buffer.indexOf(0x0a, hit);
          if (nl - from < WIDE && NAMED.test(buffer.latin1Slice(from, nl))) for (const a of asks(buffer.subarray(from, nl))) this.asked.set(a.id, { ...a, off: this.offset + from });
          hit = buffer.indexOf(CALL, nl);
        }
        for (const [id, a] of this.asked) {
          // An answer comes after its call.
          const hit = buffer.indexOf('"tool_use_id":"' + id + '"', Math.max(0, a.off - this.offset));
          if (hit < 0 || hit >= end) {
            if (this.offset + end - a.off > FAR) this.asked.delete(id);
            continue;
          }
          this.asked.delete(id);
          if (answered(buffer.subarray(buffer.lastIndexOf(0x0a, hit) + 1, buffer.indexOf(0x0a, hit)), id)) this.shows.push({ at: a.at, paths: a.paths });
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
  // One row per file, the one changed last on top. `shown` is when the session
  // last put that document before the person.
  files() {
    const out = new Map();
    for (const e of this.#all())
      for (const c of e.list) {
        const key = fold(c.file);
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
    const docs = [...out].filter(([, f]) => pages.test(f.file));
    for (const e of this.#all())
      for (const s of e.shows)
        for (const p of s.paths) {
          // Named whole, or from a folder the record does not tell: then only one may end so.
          let f = p.full && out.get(p.full);
          if (!f && p.tail) {
            const ends = docs.filter(([key]) => key.endsWith(p.tail));
            if (ends.length === 1) f = ends[0][1];
          }
          if (f && pages.test(f.file)) f.shown = Math.max(f.shown || 0, s.at);
        }
    return [...out.values()].map((f) => ({ ...f, by: [...f.by] })).sort((a, b) => b.at - a.at);
  }
  #of(name) {
    const key = fold(name);
    return this.#all().flatMap((e) => e.list.filter((c) => fold(c.file) === key).map((c) => ({ ...c, by: e.by, from: e.file })));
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

module.exports = { Changes, Edits, change, agents, pages, opens };
