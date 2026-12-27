'use strict';
// The whole conversation in the person's own steps: what they asked, decided
// and were told, from the first row on. The lane only holds the end of a long
// record. This reads all of it once in slices, then only what was added.
// `text` is one line for the list on screen. steps() is for a reader: more of the
// words, and what the session last said before the person went on.
const fs = require('node:fs');
const { slice, lineStart } = require('./tail.cjs');
const { speech, queued } = require('./speech.cjs');
const { report } = require('./lane.cjs');
const { line, ends, cut, refusal } = require('./tools.cjs');

const step = 4 * 1024 * 1024;
const has = (buffer, text) => buffer.includes(text);
const wanted = (b) => {
  if (has(b, '"type":"assistant"')) return has(b, '"type":"text"');
  if (has(b, '"type":"user"')) return !has(b, '"tool_result"') || has(b, '"answers":') || has(b, 'the user said:');
  return has(b, '"queued_command"') || has(b, '"compact_boundary"') || has(b, '"away_summary"');
};
// Commands that set or show something and are not answered. What follows one of
// them belongs to the request before it. One that is not listed gives itself away
// by what it prints. The words given to /compact say what has to be kept.
const LOCAL =
  /^\/(?:add-dir|agents|bashes|btw|bug|clear|color|compact|config|context|copy|cost|diff|doctor|effort|exit|export|fast|feedback|help|hooks|ide|keybindings|login|logout|mcp|memory|model|output-style|permissions|plugin|privacy-settings|quit|release-notes|reload-plugins|reload-skills|remote-control|rename|resume|rewind|sandbox|skills|stats|status|statusline|tasks|terminal-setup|theme|upgrade|usage|vim|voice)(?:\s|$)/;
const KEEP = /^\/compact\s+\S/;

class Outline {
  constructor(file) {
    this.file = file;
    this.clear();
  }
  clear() {
    this.offset = 0;
    this.items = [];
    this.refused = []; // words a person refused a tool with. The list on screen does not have them.
    this.asked = null; // the person's step that is being worked on
    this.earlier = null; // the one before it
    this.children = new Map(); // a row -> where it was first followed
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
        const note = (q) => row.toolUseResult.annotations?.[q]?.notes;
        add('ask', Object.values(answers).join(' / '), {
          about: line(Object.keys(answers)[0], 120),
          full: Object.entries(answers)
            .map(([q, a]) => ends(q, 160) + ' -> ' + ends(a, 300) + (note(q) ? ' (덧붙인 말: ' + ends(note(q), 400) + ')' : ''))
            .join(' | '),
        });
        this.#ask();
        return;
      }
      const why = row.type === 'user' ? refusal(row) : '';
      if (why) this.refused.push({ off, at, kind: 'me', via: 'refused', text: line(why, 90), full: ends(why, 1200) });
      const said = row.type === 'user' ? speech(row) : queued(row);
      if (said?.who === 'summary') this.summary = { off, at, text: cut(said.text, 60000) };
      if (said?.who === 'me') {
        const twin = this.items.findLast((i) => i.kind === 'me' && Math.abs(i.at - at) < 120000 && i.said === said.text.slice(0, 400));
        if (twin && (twin.via === 'inserted') !== (said.via === 'inserted') && ['inserted', 'queued'].includes(said.via)) return;
        const own = (said.parts || [{ text: said.text }]).map((p) => (p.pasted ? '[붙인 글] ' + p.text.slice(0, 80) : p.text)).join(' ');
        const all = (said.parts || [{ text: said.text }]).map((p) => (p.pasted ? '[붙인 글] ' + ends(p.text, 240) : p.text)).join(' ');
        const local = said.via === 'command' && LOCAL.test(said.text);
        if (said.via !== 'inserted') this.#rewound(row, off);
        add('me', own || '[이미지]', { via: said.via, said: said.text.slice(0, 400), full: ends(all, 1200) || '[이미지]', ...(local && !KEEP.test(said.text) ? { local } : {}) });
        if (!local) this.#ask();
      } else if (said?.who === 'output') this.#printed();
      else if (said?.who === 'stop') add('stop', '');
    } else if (row.type === 'assistant') {
      if (row.parentUuid && !this.children.has(row.parentUuid)) this.children.set(row.parentUuid, off);
      const text = row.message?.content?.find?.((b) => b?.type === 'text')?.text;
      // Claude Code writes its own faults and "No response requested." in the same shape.
      if (typeof text !== 'string' || !text.trim() || row.isApiErrorMessage || row.message.model === '<synthetic>') return;
      const r = report(text);
      const words = { off, at, raw: text };
      // The last words can be a short answer to a notice. The last long ones stay with them.
      if (this.asked) Object.assign(this.asked, { end: words }, (r || text.length > 300) && { report: words });
      if (r) add('report', r.title, { full: ends(text, 700) });
    } else if (row.subtype === 'compact_boundary') add('compact', row.compactMetadata?.trigger || '');
    else if (row.subtype === 'away_summary') add('away', row.content);
  }
  // Only the last words before the next request count, so only those are cleaned.
  #settle() {
    for (const key of ['end', 'report']) {
      const words = this.asked?.[key];
      if (words && words.raw !== undefined) {
        words.text = ends(words.raw, 700);
        delete words.raw;
      }
    }
  }
  #ask() {
    this.#settle();
    this.earlier = this.asked;
    this.asked = this.items.at(-1);
  }
  // A command that prints something was carried out by Claude Code itself, and what
  // follows answers the request before it. It has to be the last step: another
  // command can print while this one is being worked on. Words given to it stay.
  #printed() {
    const last = this.items.at(-1);
    if (last !== this.asked || last?.via !== 'command' || last.end) return;
    if (!/\s/.test(last.full)) last.local = true;
    this.asked = this.earlier;
  }
  // A person who went back and wrote again took the steps after that place back.
  #rewound(row, off) {
    if (!row.parentUuid) return;
    const from = this.children.get(row.parentUuid);
    if (from === undefined) return void this.children.set(row.parentUuid, off);
    for (const item of [...this.items, ...this.refused]) if (item.off >= from && item.via !== 'inserted') item.dropped = true;
  }
  // All of it for a reader, without what was taken back.
  steps() {
    this.#settle();
    return [...this.items, ...this.refused].filter((i) => !i.dropped).sort((a, b) => a.off - b.off);
  }
}

module.exports = { Outline };
