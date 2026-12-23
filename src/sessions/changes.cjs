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
const ANSWER = Buffer.from('"tool_use_id":"');
const NAMED = /\.(?:md|markdown|txt)\b/i;
// A record is what a program wrote, and it can say anything. Each of these keeps
// the work and the memory for it small whatever a row holds.
const WIDE = 256 * 1024; // a row that calls a shell
const LONG = 16000; // a line that opens a document
const NAME = 1024; // a path, and the folder a line went to
const PATHS = 8; // documents one call puts before the person
const PENDING = 64; // calls that wait for their answer
const SHOWS = 2000; // documents remembered as shown
const FAR = 32 * 1024 * 1024; // how far behind a call its answer is looked for
// Programs that put a file before a person.
const OPENERS = /^(?:code|code-insiders|cursor|subl|notepad|notepad\+\+|start|open|xdg-open|explorer|ii|invoke-item|start-process|saps)$/i;
// A tool of one's own says `open` right behind its script: `python view.py open plan.md`.
const SCRIPT = /\.(?:py|js|cjs|mjs|ts|ps1|sh|rb|pl|exe|cmd|bat)$/i;

// A text handed to a command with `<<` runs to a line that is its mark alone.
// It is no command, wherever the `<<` stands: a message for a commit is often
// given so inside quotes. `<<<` and a shift in a sum are not such a text.
function bare(line) {
  if (!line.includes('<<')) return line;
  const rows = line.split('\n');
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    out.push(rows[i]);
    for (const m of rows[i].matchAll(/(?<![<\w])<<-?[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/g)) {
      const mark = m[1] || m[2] || m[3];
      for (i++; i < rows.length && rows[i].trim() !== mark; ) i++;
    }
  }
  return out.join('\n');
}
// The simple commands of a shell line, each as its words. Enough of the two
// shells' quoting to find a path. A text given to a command and a comment are
// not commands. A line stranger than that finds nothing.
function commands(text, posix) {
  const line = posix ? bare(text) : text;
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
    } else if (!posix && ((c === '@' && (line[i + 1] === "'" || line[i + 1] === '"')) || (c === '<' && line[i + 1] === '#'))) {
      // A text between @' and '@, and a comment between <# and #>.
      const to = line.indexOf(c === '@' ? '\n' + line[i + 1] + '@' : '#>', i + 2);
      if (to < 0) return [];
      if (c === '@') word ??= '';
      i = to + (c === '@' ? 2 : 1);
    } else if (c === '#' && word === null) {
      const to = line.indexOf('\n', i);
      i = (to < 0 ? line.length : to) - 1;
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
const rooted = (p) => /^(?:[a-zA-Z]:|[\\/~])/.test(p);
function trimmed(p) {
  let n = p.length;
  while (n > 1 && (p[n - 1] === '/' || p[n - 1] === '\\')) n--;
  return p.slice(0, n);
}
// The documents a shell line opens for the person, as the line names them.
function opens(line, posix) {
  const out = [];
  // Where the line itself went before it opened something, and where it came
  // from. `null`: somewhere nobody can name from the line, so only a whole path counts.
  let dir = '';
  const back = [];
  for (const all of commands(line, posix)) {
    // `NAME=value` in front of a command is not the command.
    let skip = 0;
    while (skip < all.length - 1 && /^\w+=/.test(all[skip])) skip++;
    const words = skip ? all.slice(skip) : all;
    if (/^(?:cd|chdir|pushd|sl|set-location)$/i.test(words[0])) {
      const to = words.slice(1).find((w) => !/^[-/]\w$/.test(w));
      if (/^pushd$/i.test(words[0]) && back.push(dir) > PENDING) return out;
      // Home, the folder before, or a name no folder has.
      if (!to || to === '-' || to.length > NAME) dir = null;
      else if (rooted(to)) dir = trimmed(to);
      else if (dir !== null) dir = trimmed(dir ? dir + '/' + to : to);
      if (dir?.length > NAME) dir = null;
      continue;
    }
    if (/^popd$/i.test(words[0])) {
      dir = back.length ? back.pop() : null;
      continue;
    }
    if (/^(?:echo|printf)$/i.test(words[0])) continue;
    // A tool of one's own: its script, or a program named by its path, and `open` right behind.
    const own = words.findIndex((w, i) => i > 0 && w === 'open' && (SCRIPT.test(words[i - 1]) || (i === 1 && /[\\/]/.test(words[0]))));
    const from = OPENERS.test(path.win32.basename(words[0]).replace(/\.(?:exe|cmd|bat)$/i, '')) ? 1 : own + 1;
    if (!from) continue;
    for (let i = from; i < words.length; i++) {
      // What follows is where the output goes, not what is opened.
      if (/^\d*[<>]/.test(words[i])) break;
      if (words[i].length > NAME) continue;
      // `code -g plan.md:12` points at a line of it.
      const file = words[i].replace(/(\.\w+):\d+(?::\d+)?$/, '$1');
      if (!pages.test(file) || /[*?$`]/.test(file)) continue;
      if (rooted(file)) out.push(file);
      else if (dir !== null) out.push(dir ? dir + '/' + file : file);
      if (out.length >= PATHS) return out;
    }
  }
  return out;
}
// A path as a shell line has it -> as the record names files: whole, or the end
// of one. A bare name stands for a file only in the folder the call was made in:
// from anywhere else it could be any file of that name.
function place(word, cwd) {
  const p = word.replace(/^\/([a-zA-Z])\//, '$1:/');
  if (/^[a-zA-Z]:[\\/]/.test(p)) return { full: fold(p), tail: '' };
  if (/^[\\/~]/.test(p) || p.includes(':')) return null;
  const full = typeof cwd === 'string' && cwd.length <= NAME && /^[a-zA-Z]:[\\/]/.test(cwd) ? fold(path.win32.resolve(cwd, p)) : '';
  const rest = fold(p).replace(/^(?:\.{1,2}\\)+/, '');
  const tail = rest.includes('\\') ? '\\' + rest : '';
  return full || tail ? { full, tail } : null;
}
// The calls of one row that ask for a document to be opened: [{ id, at, paths }]
function asks(bytes) {
  try {
    const row = JSON.parse(bytes.toString('utf8'));
    if (row?.type !== 'assistant' || !Array.isArray(row.message?.content)) return [];
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) || 0 : 0;
    const out = [];
    for (const b of row.message.content) {
      if (b?.type !== 'tool_use' || (b.name !== 'Bash' && b.name !== 'PowerShell') || typeof b.id !== 'string' || !/^[\w-]{1,128}$/.test(b.id)) continue;
      const line = b.input?.command;
      if (typeof line !== 'string' || line.length > LONG) continue;
      const paths = opens(line, b.name === 'Bash').map((w) => place(w, row.cwd)).filter(Boolean);
      // A row holds one call, or the few made side by side.
      if (paths.length && out.push({ id: b.id, at, paths }) >= PENDING) break;
    }
    return out;
  } catch {
    // A row in a shape not known here asks for nothing.
    return [];
  }
}
// The answers one row holds: [{ id, ok }]. A call that failed or was stopped showed nothing.
function answers(bytes) {
  try {
    const row = JSON.parse(bytes.toString('utf8'));
    if (row?.type !== 'user' || !Array.isArray(row.message?.content)) return [];
    const stopped = row.toolUseResult?.interrupted === true;
    return row.message.content.filter((b) => b?.type === 'tool_result' && typeof b.tool_use_id === 'string').map((b) => ({ id: b.tool_use_id, ok: b.is_error !== true && !stopped }));
  } catch {
    return [];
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
  // shows: documents put before the person, by how they were named -> { full, tail, at }
  // asked: calls for that which wait for their answer, by the call's id
  // Only a session's own record is read for these. Its agents do not speak to the person.
  constructor(file, by = '') {
    Object.assign(this, { file, by, offset: 0, list: [], shows: new Map(), asked: new Map() });
  }
  #show(p, at) {
    const key = p.full + '\n' + p.tail;
    // The last time counts, and the newest stay when there are too many.
    this.shows.delete(key);
    this.shows.set(key, { ...p, at });
    if (this.shows.size > SHOWS) this.shows.delete(this.shows.keys().next().value);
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
      if (size < this.offset) Object.assign(this, { offset: 0, list: [], shows: new Map(), asked: new Map() });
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
        if (!this.by) this.#shown(buffer, end);
        this.offset += end;
        if (performance.now() > until && this.offset < size) return false;
      }
      return true;
    } finally {
      fs.closeSync(fd);
    }
  }
  // Shell lines are many and few of them name a document. One that does waits
  // for its answer, which comes after it. Calls and answers are taken in the
  // order of their rows, and answers are looked for only while a call waits.
  #shown(buffer, end) {
    const within = (hit) => hit >= 0 && hit < end;
    // Once no answer is left in this stretch, none is looked for again: every
    // byte is passed once, however many calls wait.
    let dry = false;
    const seek = (from) => {
      if (dry) return -1;
      const hit = buffer.indexOf(ANSWER, from);
      dry = !within(hit);
      return hit;
    };
    let call = buffer.indexOf(CALL);
    let answer = this.asked.size ? seek(0) : -1;
    while (within(call) || within(answer)) {
      if (within(call) && (!within(answer) || call < answer)) {
        if (!SHELL.test(buffer.latin1Slice(call + CALL.length, Math.min(end, call + CALL.length + 11)))) {
          call = buffer.indexOf(CALL, call + CALL.length);
          continue;
        }
        const from = buffer.lastIndexOf(0x0a, call) + 1;
        const nl = buffer.indexOf(0x0a, call);
        if (nl - from < WIDE && NAMED.test(buffer.latin1Slice(from, nl)))
          for (const a of asks(buffer.subarray(from, nl))) {
            this.asked.set(a.id, { ...a, off: this.offset + from });
            if (this.asked.size > PENDING) this.asked.delete(this.asked.keys().next().value);
          }
        if (this.asked.size && !within(answer)) answer = seek(nl);
        call = buffer.indexOf(CALL, nl);
        continue;
      }
      const id = buffer.latin1Slice(answer + ANSWER.length, Math.min(end, answer + ANSWER.length + 129)).split('"')[0];
      if (!this.asked.has(id)) {
        answer = seek(answer + ANSWER.length);
        continue;
      }
      // Each row is read once, for every answer it holds.
      const nl = buffer.indexOf(0x0a, answer);
      for (const got of answers(buffer.subarray(buffer.lastIndexOf(0x0a, answer) + 1, nl))) {
        const a = this.asked.get(got.id);
        if (!a) continue;
        this.asked.delete(got.id);
        if (got.ok) for (const p of a.paths) this.#show(p, a.at);
      }
      // A row that does not read as an answer leaves the call unanswered.
      this.asked.delete(id);
      answer = this.asked.size ? seek(nl) : -1;
    }
    for (const [id, a] of this.asked) if (this.offset + end - a.off > FAR) this.asked.delete(id);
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
    // Named whole, or from a folder the record does not tell: then only one document may end so.
    const named = new Map(); // a document's own name -> the documents called so
    for (const [key, f] of out) {
      if (!pages.test(f.file)) continue;
      const name = key.slice(key.lastIndexOf('\\') + 1);
      named.get(name)?.push(key) ?? named.set(name, [key]);
    }
    for (const s of this.main.shows.values()) {
      let f = s.full && out.get(s.full);
      if (!f && s.tail) {
        const ends = (named.get(s.tail.slice(s.tail.lastIndexOf('\\') + 1)) || []).filter((key) => key.endsWith(s.tail));
        if (ends.length === 1) f = out.get(ends[0]);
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
