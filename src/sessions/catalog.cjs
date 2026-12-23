'use strict';
// Every session with a record on this PC, newest first. Only the two ends of a
// file are read, and only again when the file changed.
const fs = require('node:fs');
const path = require('node:path');
const { isSid } = require('./paths.cjs');
const { slice, lineStart } = require('./tail.cjs');
const { speech, queued, parts } = require('./speech.cjs');
const { line } = require('./tools.cjs');

const headBytes = 96 * 1024;
const tailBytes = 384 * 1024;

function rows(buffer) {
  const out = [];
  for (const text of buffer.toString('utf8').split('\n')) {
    if (!text || text.startsWith('{"type":"api-request')) continue;
    try {
      out.push(JSON.parse(text));
    } catch {
      // The cut line at either end.
    }
  }
  return out;
}

// Their own words first. Pasted text only stands in when there is nothing else.
function own(text) {
  const list = parts(text);
  return (list.find((p) => !p.pasted) || list[0])?.text || '';
}

function peek(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = rows(slice(fd, 0, Math.min(size, headBytes)));
    const from = size > headBytes ? lineStart(fd, Math.max(headBytes, size - tailBytes), size) : size;
    return { head, tail: from < size ? rows(slice(fd, from, size)) : [] };
  } finally {
    fs.closeSync(fd);
  }
}

function describe(file, size) {
  const { head, tail } = peek(file, size);
  const all = head.concat(tail);
  const out = { cwd: '', start: '', name: '', title: '', first: '', last: '', lastAt: 0, startedAt: 0, entry: '', next: '' };
  for (const row of all) {
    if (row.cwd) {
      out.cwd = row.cwd;
      out.start ||= row.cwd;
    }
    if (row.entrypoint) out.entry = row.entrypoint;
    if (row.type === 'custom-title' && row.customTitle) out.name = row.customTitle;
    else if (row.type === 'agent-name' && row.agentName) out.name = row.agentName;
    else if (row.type === 'ai-title' && row.aiTitle) out.title = row.aiTitle;
    else if (row.type === 'continued-in') out.next = row.continuedInSessionId || '';
    const at = Date.parse(row.timestamp) || 0;
    if (at) out.startedAt ||= at;
    if (at > out.lastAt) out.lastAt = at;
  }
  const said = (list) => list.map((r) => (r.type === 'user' ? speech(r) : r.type === 'attachment' ? queued(r) : null)).filter((s) => s?.who === 'me' && s.via !== 'command' && s.via !== 'shell');
  // The first request must come from the head. A recent one is not the first.
  out.first = line(own(said(head)[0]?.text || ''), 120);
  // Large tool rows can push every request out of the end that was read. The
  // record keeps the latest prompt on its own row for that.
  const latest = said(tail.length ? tail : head).at(-1);
  const kept = all.findLast((r) => r.type === 'last-prompt')?.lastPrompt || '';
  out.last = line(own(latest?.text || kept), 160);
  return out;
}

class Catalog {
  constructor(projects) {
    this.projects = projects;
    this.cache = new Map();
    this.files = new Map();
  }
  // Newest first. `null` when the folder cannot be read.
  list(limit = 120) {
    let buckets;
    try {
      buckets = fs.readdirSync(this.projects, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch (error) {
      return error.code === 'ENOENT' ? [] : null;
    }
    const found = [];
    for (const bucket of buckets) {
      const dir = path.join(this.projects, bucket.name);
      let names;
      try {
        names = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith('.jsonl') || !isSid(name.slice(0, -6))) continue;
        const file = path.join(dir, name);
        try {
          const { size, mtimeMs } = fs.statSync(file);
          found.push({ sid: name.slice(0, -6), file, size, mtime: mtimeMs });
        } catch {
          // Removed while listing.
        }
      }
    }
    found.sort((a, b) => b.mtime - a.mtime);
    this.files = new Map(found.map((f) => [f.sid, f.file]));
    const out = [];
    for (const f of found) {
      if (out.length >= limit) break;
      let entry = this.cache.get(f.sid);
      if (!entry || entry.size !== f.size || entry.mtime !== f.mtime) {
        try {
          entry = { size: f.size, mtime: f.mtime, about: describe(f.file, f.size) };
        } catch {
          continue;
        }
        this.cache.set(f.sid, entry);
      }
      const { entry: entrypoint, ...about } = entry.about;
      // One-shot runs are not conversations a person returns to.
      if (entrypoint === 'sdk-cli' || !(about.first || about.name)) continue;
      out.push({ sid: f.sid, size: f.size, ...about });
    }
    return out;
  }
  file(sid) {
    if (!isSid(sid)) return null;
    if (!this.files.has(sid)) this.list(0);
    return this.files.get(sid) || null;
  }
}

module.exports = { Catalog };
