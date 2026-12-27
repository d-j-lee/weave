'use strict';
// Watches the sessions a desk is showing and says what changed. Runs in a
// worker so that a large record never delays a keystroke.
const fs = require('node:fs');
const { places } = require('./paths.cjs');
const { Catalog } = require('./catalog.cjs');
const { Tail, before, after } = require('./tail.cjs');
const { Lane } = require('./lane.cjs');
const { Outline } = require('./outline.cjs');
const { now } = require('./now.cjs');
const live = require('./live.cjs');
const { Asks } = require('./asks.cjs');
const { dossier } = require('./dossier.cjs');
const { Changes, agents, pages } = require('./changes.cjs');
const path = require('node:path');

const batch = 400;

const pageLimit = 600 * 1024;
const room = Buffer.allocUnsafe(pageLimit + 1);
function decode(bytes) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    // As a stream: a last character cut in half, in a file caught while it is
    // written, is left out. Anything else that is not UTF-8 is an error.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
  } catch {
    // Not UTF-8.
  }
  // Older Korean files on Windows. A runtime without that table still shows the Latin part.
  try {
    return new TextDecoder('euc-kr').decode(bytes);
  } catch {
    return bytes.toString('latin1');
  }
}
// One document from this PC, as a name says it and as the disk has it.
//   { at, text, mark } · { same } nothing new since `have` · { big } · { away } not a place to read from
//   { busy } held by someone right now · `null` it is not there
function page(file, have) {
  // A share that does not answer, or a device or a stream behind a file name,
  // would hold up or mislead every session read here.
  const base = path.win32.basename(file);
  if (!path.win32.isAbsolute(file) || /^[\\/]{2}/.test(file) || file.indexOf(':', 2) >= 0 || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base) || /[. ]$/.test(base)) return { away: true };
  let fd;
  try {
    // A link is not followed, not even to look: it leads to a file no tool of this session changed, or to a share.
    if (fs.lstatSync(file).isSymbolicLink()) return { away: true };
    // The name it really has: a short name or a linked folder can stand for another kind of file.
    const real = fs.realpathSync.native(file);
    // Another kind of file behind this name is not a page, and it is not gone either.
    if (/^[\\/]{2}/.test(real) || !pages.test(real)) return { away: true };
    fd = fs.openSync(real, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    const mark = stat.mtimeMs + ':' + stat.size;
    if (mark === have) return { same: true };
    if (stat.size > pageLimit) return { big: stat.size };
    // From this one handle and no further than the limit, whatever it grows to meanwhile.
    let n = 0;
    for (let got; n < room.length && (got = fs.readSync(fd, room, n, room.length - n, n)) > 0; ) n += got;
    if (n > pageLimit) return { big: n };
    return { at: stat.mtimeMs, text: decode(room.subarray(0, n)), mark };
  } catch (error) {
    // Not there, or there as a folder: no page. Anything else is someone holding it right now.
    return ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code) ? null : { busy: true };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

class Watched {
  constructor(sid) {
    this.sid = sid;
    this.sent = { gen: 0, rev: 0, outline: 0, state: '' };
  }
  open(file) {
    this.file = file;
    this.tail = new Tail(file);
    this.lane = new Lane();
    this.outline = new Outline(file);
    this.gen = 0;
    this.size = -1;
  }
  read() {
    const { size } = fs.statSync(this.file);
    if (size === this.size) return;
    const got = this.tail.read();
    // Only now: a failed read is tried again.
    this.size = size;
    if (got.generation !== this.gen) {
      this.gen = got.generation;
      this.start = got.start;
      this.lane = new Lane();
    }
    this.bad = got.bad;
    this.lane.push(got.rows);
    this.fresh = false;
  }
}

// A page on its own can hold calls whose results are on the next one.
function closed(rows) {
  const { items } = new Lane().push(rows);
  for (const item of items) if (item.state === 'run') item.state = 'lost';
  return items;
}

class Service {
  constructor(emit, config = places(), read = live.read, usageFile = '', asksDir = '') {
    this.asks = new Asks(asksDir);
    this.asked = '';
    this.usageFile = usageFile;
    this.usageAt = 0;
    this.emit = emit;
    this.places = config;
    this.catalog = new Catalog(config.projects);
    this.readLive = () => read(config.running);
    this.watched = new Map();
    this.front = '';
    this.liveKey = '';
    this.missing = 0;
    this.grace = 4000;
  }
  // The sessions with a tab, and the one on screen.
  watch(sids, front) {
    for (const sid of sids) if (!this.watched.has(sid)) this.watched.set(sid, new Watched(sid));
    for (const sid of [...this.watched.keys()]) if (!sids.includes(sid)) this.watched.delete(sid);
    this.front = front;
    this.tick();
  }
  // A view that was rebuilt needs everything again.
  resend() {
    this.asked = '';
    for (const w of this.watched.values()) w.sent = { gen: 0, rev: 0, outline: 0, state: '' };
    this.tick();
  }
  list() {
    return this.catalog.list();
  }
  running() {
    return this.readLive();
  }
  older(sid, end) {
    const w = this.watched.get(sid);
    if (!w?.file || !(end > 0)) return { items: [], start: 0 };
    const page = before(w.file, end);
    return { items: closed(page.rows), start: page.start };
  }
  // One page of the past, from a line the outline points at.
  from(sid, start) {
    const w = this.watched.get(sid);
    if (!w?.file || !(start >= 0)) return { items: [], end: 0, more: false };
    const page = after(w.file, start, 2 * 1024 * 1024);
    return { items: closed(page.rows), end: page.end, more: page.end < page.size };
  }
  // What the session and its agents changed. Read a slice at a time: the first
  // look at a long record is asked for again until it says done.
  changes(sid, file) {
    const w = this.watched.get(sid);
    if (!w?.file) return { done: true, files: [], total: 0 };
    w.changes ??= new Changes(w.file);
    if (file !== undefined && (typeof file !== 'string' || !file || file.length > 1024)) return { more: 0, edits: [] };
    if (file) return w.changes.of(file);
    const done = w.changes.advance(80);
    const files = w.changes.files();
    return { done, files: files.slice(0, 1500).map((f) => (pages.test(f.file) ? { ...f, page: true } : f)), total: files.length };
  }
  // A document as it reads now. Only a file this session is known to have
  // changed with its editing tools is read, and only text. When the file is
  // gone, what the session first wrote stands in from the record.
  //   `null` not a document of this session · { wait } its changes are still being read
  //   { gone } · { kept, at, text, cut, mark } from the record · and what `page` says
  read(sid, file, have = '') {
    const w = this.watched.get(sid);
    if (!w?.file || typeof file !== 'string' || !file || file.length > 1024 || file.includes('\0')) return null;
    w.changes ??= new Changes(w.file);
    const done = w.changes.advance(60);
    const fold = (f) => path.win32.normalize(f).toLowerCase();
    const want = fold(file);
    const known = w.changes.files().find((f) => fold(f.file) === want);
    if (!known) return done ? null : { wait: true };
    if (!pages.test(known.file)) return null;
    const now = page(known.file, typeof have === 'string' ? have : '');
    if (now) return now;
    const made = w.changes.made(known.file);
    if (!made) return { gone: true };
    const mark = 'kept:' + made.at;
    return mark === have ? { same: true } : { ...made, kept: true, mark };
  }
  // The work of one agent, by the call that started it or by its own number.
  // `size` is what the asker already has.
  agent(sid, id, size = -1) {
    const w = this.watched.get(sid);
    if (!w?.file || typeof id !== 'string' || !id) return null;
    const found = agents(path.join(w.file.slice(0, -'.jsonl'.length), 'subagents')).find((a) => a.meta.toolUseId === id || path.basename(a.file) === 'agent-' + id + '.jsonl');
    if (!found) return null;
    const now = fs.statSync(found.file).size;
    if (now === size) return { size };
    const got = new Tail(found.file).read();
    const { items } = new Lane({ side: true }).push(got.rows);
    return { size: now, items, start: got.start, title: found.meta.description || '', type: found.meta.agentType || '', model: found.meta.model || '' };
  }
  // The material for one board. It reads what the desk already has open.
  dossier(sid, about) {
    const w = this.watched.get(sid);
    if (!w?.file) return null;
    w.read();
    while (!w.outline.advance(200));
    const rows = this.readLive();
    const row = rows === null ? undefined : rows.find((r) => r.sid === sid) || null;
    return dossier({ ...about, steps: w.outline.steps(), summary: w.outline.summary, items: w.lane.items, now: now(w.lane, row), cwd: w.lane.meta.cwd || '' });
  }
  tick() {
    const rows = this.readLive();
    const key = JSON.stringify(rows);
    if (key !== this.liveKey) {
      this.liveKey = key;
      this.emit({ type: 'live', rows });
    }
    this.#usage();
    this.#asks(rows);
    for (const w of this.watched.values()) {
      try {
        this.#update(w, rows);
      } catch (error) {
        const state = 'error ' + (error.code || error.message);
        if (w.sent.state !== state) this.emit({ type: 'unreadable', sid: w.sid, why: error.code || 'read' });
        w.sent.state = state;
      }
    }
    const front = this.watched.get(this.front);
    if (front?.outline && !front.fresh) front.fresh = front.outline.advance(60);
    if (front?.outline?.done || front?.outline?.items.length) this.#outline(front);
    // A session that worked long by itself has the person's last words far
    // behind the end that was read. Look for them while nothing else is due.
    if (front?.outline && !front.fresh) return;
    const far = [...this.watched.values()].find((w) => w.outline && !w.lane.meta.lastSaid && !w.outline.done);
    try {
      far?.outline.advance(40);
    } catch {
      // The record is being replaced. The next look reads it anew.
    }
  }
  #asks(rows) {
    this.asks.sweep(rows);
    const all = this.asks.all();
    const key = JSON.stringify(Object.entries(all).map(([sid, l]) => [sid, l.map((a) => a.id)]));
    if (key === this.asked) return;
    this.asked = key;
    this.emit({ type: 'asks', all });
  }
  // The status line input holds paths and names too. Only the limits leave here.
  #usage() {
    if (!this.usageFile) return;
    try {
      const { mtimeMs } = fs.statSync(this.usageFile);
      if (mtimeMs === this.usageAt) return;
      const limits = JSON.parse(fs.readFileSync(this.usageFile, 'utf8')).rate_limits;
      this.usageAt = mtimeMs;
      const one = (l) =>
        Number.isFinite(l?.used_percentage) ? { used: l.used_percentage, resets: (Number(l.resets_at) || 0) * 1000 } : null;
      const [five, week] = [one(limits?.five_hour), one(limits?.seven_day)];
      if (five || week) this.emit({ type: 'usage', at: mtimeMs, five, week });
    } catch {
      // Not written yet, or being replaced.
    }
  }
  #update(w, rows) {
    if (!w.file) {
      let file = this.catalog.files.get(w.sid);
      // A new session writes its record with the first request.
      if (!file && Date.now() - this.missing > 1000) {
        this.missing = Date.now();
        file = this.catalog.file(w.sid) || (this.catalog.list(0), this.catalog.files.get(w.sid));
      }
      if (file) w.open(file);
    }
    const row = rows === null ? undefined : rows.find((r) => r.sid === w.sid) || null;
    if (!w.file) {
      const state = 'empty ' + JSON.stringify(row);
      if (w.sent.state !== state) this.emit({ type: 'state', sid: w.sid, now: { state: row === null ? 'closed' : row ? 'done' : 'unknown', trail: [], open: [], side: [], tools: 0 }, meta: {} });
      w.sent.state = state;
      return;
    }
    w.read();
    const { lane, sent } = w;
    // A file being replaced hides a session for a moment. That is not its end.
    if (row !== null) w.gone = 0;
    else if (Date.now() - (w.gone ||= Date.now()) >= this.grace) lane.gone();
    const at = now(lane, row);
    const meta = lane.meta.lastSaid || !w.outline.done ? lane.meta : this.#behind(w);
    const state = JSON.stringify([at, meta, w.gen, lane.unread + w.bad, lane.unknown]);
    if (state !== sent.state) {
      sent.state = state;
      this.emit({ type: 'state', sid: w.sid, now: at, meta, unread: lane.unread + w.bad, unknown: lane.unknown });
    }
    if (w.sid !== this.front || (sent.gen === w.gen && sent.rev === lane.rev)) return;
    const reset = sent.gen !== w.gen;
    const items = reset ? lane.items : lane.since(sent.rev);
    sent.gen = w.gen;
    sent.rev = lane.rev;
    for (let i = 0; i < items.length || (reset && !i); i += batch)
      this.emit({ type: 'lane', sid: w.sid, gen: w.gen, reset: reset && !i, start: w.start, items: items.slice(i, i + batch) });
  }
  // What the outline knows of the time before the lane begins.
  #behind({ lane, outline }) {
    const said = outline.items.findLast((i) => i.kind === 'me' && i.via !== 'command');
    return said ? { ...lane.meta, lastAsk: lane.meta.lastAsk || said.at, lastSaid: { at: said.at, text: said.text } } : lane.meta;
  }
  #outline(w) {
    const { items, done } = w.outline;
    const key = items.length + (done ? 0.5 : 0);
    if (w.sent.outline === key) return;
    // Rows are only ever added, except when a record was replaced.
    const from = Math.floor(w.sent.outline);
    const reset = !w.sent.outline || from > items.length;
    w.sent.outline = key;
    // The screen draws one line of each. What is kept for a reader stays here.
    const rows = (reset ? items : items.slice(from)).map(({ full, end, report, local, dropped, ...row }) => row);
    this.emit({ type: 'outline', sid: w.sid, reset, done, items: rows });
  }
}

module.exports = { Service };
