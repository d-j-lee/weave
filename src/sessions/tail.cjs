'use strict';
// Reads a growing JSONL record without ever loading it whole. Records reach
// hundreds of megabytes, so a view starts near the end and pages backwards.
const fs = require('node:fs');

const windowBytes = 4 * 1024 * 1024;
const stepBytes = 4 * 1024 * 1024;
const NL = 0x0a;
// Copies of past conversation kept for request replay. Parsing them would cost
// most of the time and none of them is ever shown.
const noise = Buffer.from('{"type":"api-request');

function parse(buffer, base, rows, bad) {
  let start = 0;
  for (;;) {
    const end = buffer.indexOf(NL, start);
    if (end < 0) return start;
    const skip = end - start > noise.length && buffer.compare(noise, 0, noise.length, start, start + noise.length) === 0;
    if (end > start && !skip) {
      try {
        rows.push({ off: base + start, row: JSON.parse(buffer.toString('utf8', start, end)) });
      } catch {
        bad.count++;
      }
    }
    start = end + 1;
  }
}

function slice(fd, from, to) {
  const buffer = Buffer.allocUnsafe(to - from);
  let done = 0;
  while (done < buffer.length) {
    const n = fs.readSync(fd, buffer, done, buffer.length - done, from + done);
    if (!n) break;
    done += n;
  }
  return done === buffer.length ? buffer : buffer.subarray(0, done);
}

// The first whole line at or after `from`.
function lineStart(fd, from, size) {
  if (from <= 0) return 0;
  let at = from - 1;
  while (at < size) {
    const part = slice(fd, at, Math.min(size, at + 65536));
    if (!part.length) return size;
    const nl = part.indexOf(NL);
    if (nl >= 0) return at + nl + 1;
    at += part.length;
  }
  return size;
}

class Tail {
  constructor(file, { window = windowBytes } = {}) {
    this.file = file;
    this.window = window;
    this.generation = 0;
    this.reset();
  }
  reset() {
    this.generation++;
    this.start = null;
    this.offset = 0;
    this.bad = { count: 0 };
  }
  // Rows added since the last call. A shorter or replaced file starts over with
  // a new generation, so a view can never mix two records.
  read() {
    const fd = fs.openSync(this.file, 'r');
    try {
      const stat = fs.fstatSync(fd);
      const { size } = stat;
      if (this.start !== null && (size < this.offset || stat.ino !== this.ino)) this.reset();
      this.ino = stat.ino;
      if (this.start === null) this.start = this.offset = lineStart(fd, size - this.window, size);
      const rows = [];
      while (this.offset < size) {
        const to = Math.min(size, this.offset + stepBytes);
        let buffer = slice(fd, this.offset, to);
        let used = parse(buffer, this.offset, rows, this.bad);
        // One line longer than a step: read on until it ends.
        if (!used && to < size) {
          const next = lineStart(fd, to, size);
          buffer = slice(fd, this.offset, next);
          used = parse(buffer, this.offset, rows, this.bad);
        }
        if (!used) break;
        this.offset += used;
      }
      return { generation: this.generation, rows, start: this.start, size, bad: this.bad.count };
    } finally {
      fs.closeSync(fd);
    }
  }
}

// One page of rows that ends where a view begins.
function before(file, end, bytes = windowBytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const rows = [];
    const bad = { count: 0 };
    let from = Math.max(0, end - bytes);
    let start = lineStart(fd, from, end);
    // A single line can exceed a page.
    while (start >= end && from > 0) {
      from = Math.max(0, from - bytes);
      start = lineStart(fd, from, end);
    }
    if (start < end) parse(slice(fd, start, end), start, rows, bad);
    return { rows, start: Math.min(start, end), bad: bad.count };
  } finally {
    fs.closeSync(fd);
  }
}

// The page of rows that starts at a known line.
function after(file, from, bytes = windowBytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const rows = [];
    const bad = { count: 0 };
    let to = Math.min(size, from + bytes);
    if (to < size) to = lineStart(fd, to, size);
    const used = from < to ? parse(slice(fd, from, to), from, rows, bad) : 0;
    return { rows, end: from + used, size, bad: bad.count };
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { Tail, before, after, slice, lineStart, windowBytes };
