'use strict';
// The whole conversation in the person's own steps: what they asked, decided
// and were told, from the first row on. The lane only holds the end of a long
// record. This reads all of it once in slices, then only what was added.
// `text` is one line for the list on screen. `full` and `end` are for a reader:
// more of the words, and what the session last said before the person went on.
const fs = require('node:fs');
const { slice, lineStart } = require('./tail.cjs');
const { speech, queued } = require('./speech.cjs');
const { report } = require('./lane.cjs');
const { line, ends } = require('./tools.cjs');

const step = 4 * 1024 * 1024;
const has = (buffer, text) => buffer.includes(text);
const wanted = (b) => {
  if (has(b, '"type":"assistant"')) return has(b, '"type":"text"');
  if (has(b, '"type":"user"')) return !has(b, '"tool_result"') || has(b, '"answers":');
  return has(b, '"queued_command"') || has(b, '"compact_boundary"') || has(b, '"away_summary"');
};

class Outline {
  constructor(file) {
    this.file = file;
    this.clear();
  }
  clear() {
    this.offset = 0;
    this.items = [];
    this.asked = null; // the person's step that is being worked on
    this.summary = null; // what Claude Code wrote when it last compacted
    this.done = false;
  }
  // Reads for about `budget` ms, so one huge record cannot hold up the others.
  // Returns true when it has reached the current end.
  advance(budget = 60) {
    const until = performance.now() + budget;
    const fd = fs.openSync(this.file, 'r');
    try {
      const { size, ino } = fs.fstatSync(fd);
      if (size < this.offset || (this.ino !== undefined && this.ino !== ino)) this.clear();
      this.ino = ino;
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
        for (let at = 0; at < end; ) {
          const nl = buffer.indexOf(0x0a, at);
          const row = buffer.subarray(at, nl);
          if (row.length > 2 && wanted(row)) this.#take(row, this.offset + at);
          at = nl + 1;
        }
        this.offset += end;
        if (performance.now() > until && this.offset < size) return false;
      }
      this.done = true;
      return true;
    } finally {
      fs.closeSync(fd);
    }
  }
  #take(bytes, off) {
    let row;
    try {
      row = JSON.parse(bytes.toString('utf8'));
    } catch {
      return;
    }
    const at = Date.parse(row.timestamp) || 0;
    const add = (kind, text, more) => this.items.push({ off, at, kind, text: line(text, 200), ...more });
    if (row.isSidechain) return;
    if (row.type === 'user' || row.type === 'attachment') {
      const answers = row.toolUseResult?.answers;
      if (answers && typeof answers === 'object') {
        add('ask', Object.values(answers).join(' / '), { about: line(Object.keys(answers)[0], 120), full: Object.entries(answers).map(([q, a]) => ends(q, 160) + ' -> ' + ends(a, 300)).join(' | ') });
        this.asked = this.items.at(-1);
        return;
      }
      const said = row.type === 'user' ? speech(row) : queued(row);
      if (said?.who === 'summary') this.summary = { off, at, text: said.text.slice(0, 60000) };
      if (said?.who === 'me') {
        const twin = this.items.findLast((i) => i.kind === 'me' && Math.abs(i.at - at) < 120000 && i.said === said.text.slice(0, 400));
        if (twin && (twin.via === 'inserted') !== (said.via === 'inserted') && ['inserted', 'queued'].includes(said.via)) return;
        const own = (said.parts || [{ text: said.text }]).map((p) => (p.pasted ? '[붙인 글] ' + p.text.slice(0, 80) : p.text)).join(' ');
        const all = (said.parts || [{ text: said.text }]).map((p) => (p.pasted ? '[붙인 글] ' + ends(p.text, 240) : p.text)).join(' ');
        add('me', own || '[이미지]', { via: said.via, said: said.text.slice(0, 400), full: ends(all, 1200) || '[이미지]' });
        if (said.via !== 'command') this.asked = this.items.at(-1);
      } else if (said?.who === 'stop') add('stop', '');
    } else if (row.type === 'assistant') {
      const text = row.message?.content?.find?.((b) => b?.type === 'text')?.text || '';
      if (!text.trim() || row.isApiErrorMessage) return;
      const r = report(text);
      const words = { off, at, text: ends(text, 700) };
      // The last words can be a short answer to a notice. The last long ones stay with them.
      if (this.asked) Object.assign(this.asked, { end: words }, (r || text.length > 300) && { report: words });
      if (r) add('report', r.title, { full: words.text });
    } else if (row.subtype === 'compact_boundary') add('compact', row.compactMetadata?.trigger || '');
    else if (row.subtype === 'away_summary') add('away', row.content);
  }
}

module.exports = { Outline };
