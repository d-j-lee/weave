'use strict';

// A mirror is a second copy of *one* committed revision. A previous revision
// could resurrect an erased task, a different login or an already spent call.
// The digest detects accidental damage, not an attacker with write access.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { check } = require('./policy.cjs');
const { replaceSync } = require('./replace.cjs');
const changed = '저장된 기록이 바뀌었습니다. 프로젝트를 다시 열어 확인하세요.';

function directory(file) {
  const dir = fs.lstatSync(path.dirname(file), { throwIfNoEntry: false });
  if (dir) check(dir.isDirectory());
  return !!dir;
}
function regular(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st) check(st.isFile() && st.nlink === 1);
  return st;
}
function read(file, max) {
  const st = regular(file);
  if (!st) return null;
  if (st.size > max) return Buffer.alloc(0);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const after = fs.fstatSync(fd);
    check(after.isFile() && after.nlink === 1 && after.dev === st.dev && after.ino === st.ino);
    check(after.size === st.size);
    const bytes = Buffer.alloc(st.size);
    let n = 0;
    while (n < bytes.length) {
      const count = fs.readSync(fd, bytes, n, bytes.length - n);
      check(count > 0);
      n += count;
    }
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}
function remove(file) {
  try {
    fs.unlinkSync(file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
function stage(...entries) {
  const handles = [];
  let failure;
  try {
    // Submit all writes before waiting for storage. Each file still needs
    // its own successful sync and close before the first rename on Windows.
    for (const [file, bytes] of entries) {
      const tmp = file + '.tmp';
      // The singleton lock and Recents' cipher queue serialize writers.
      if (regular(tmp)) remove(tmp);
      const fd = fs.openSync(tmp, 'wx', 0o600);
      handles.push(fd);
      fs.writeFileSync(fd, bytes);
    }
    for (const fd of handles) fs.fsyncSync(fd);
  } catch (err) {
    failure = err;
  } finally {
    for (const fd of handles) {
      try {
        fs.closeSync(fd);
      } catch (err) {
        failure ??= err;
      }
    }
  }
  if (failure) throw failure;
}
class RecordPair {
  constructor(file, max) {
    this.file = file;
    this.mirror = file + '.mirror';
    this.head = file + '.head';
    this.max = max;
    const absolute = path.resolve(file);
    this.scope = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
    this.recovered = false;
  }
  digest(bytes) {
    return createHash('sha256').update(this.scope).update('\0').update(bytes).digest('hex');
  }
  read() {
    this.repair = this.previous = this.stamp = null;
    this.recovered = false;
    if (!directory(this.file)) return null;
    const main = read(this.file, this.max);
    if (!main) return null; // A removed primary is never an invitation to restore it.
    const head = read(this.head, 64);
    const mirror = read(this.mirror, this.max);
    if (!head) {
      // Single-file versions predate the integrity record. Retain them until
      // their owner has validated and saved the next project change.
      check(!mirror && main.length > 0);
      this.stamp = this.digest(main);
      this.legacy = true;
      this.previous = main;
      return main;
    }
    this.legacy = false;
    const stamp = head.toString('utf8');
    check(/^[a-f0-9]{64}$/.test(stamp));
    this.stamp = stamp;
    if (main.length && this.digest(main) === stamp) {
      if (!main.equals(mirror || Buffer.alloc(0))) this.repair = main;
      this.previous = main;
      return main;
    }
    check(mirror?.length && this.digest(mirror) === stamp);
    this.recovered = true;
    this.previous = mirror;
    return mirror;
  }
  write(bytes, { reuse = false } = {}) {
    check(!this.uncertain, changed);
    check(Buffer.isBuffer(bytes) && bytes.length && bytes.length <= this.max);
    const { file, mirror, head } = this;
    check(directory(file));
    const exists = !!regular(file);
    const seal = read(head, 64);
    regular(mirror);
    if (!exists) {
      check(!this.stamp, changed);
      // An externally removed primary invalidates the entire generation.
      if (seal) remove(head);
      remove(mirror);
    } else {
      check(this.stamp, changed);
      if (this.legacy) {
        check(!seal && this.digest(read(file, this.max)) === this.stamp, changed);
      } else check(seal?.toString('utf8') === this.stamp, changed);
    }
    const stamp = this.digest(bytes);
    // A repeated acknowledgement can reuse a complete commit. The seal
    // alone says nothing about damage to either copy since the last open.
    if (
      reuse &&
      exists &&
      !this.legacy &&
      !this.repair &&
      !this.recovered &&
      stamp === this.stamp &&
      read(file, this.max)?.equals(bytes) &&
      read(mirror, this.max)?.equals(bytes) &&
      [file, head, mirror].every((name) => !regular(name + '.tmp'))
    ) {
      this.previous = bytes;
      return;
    }
    let installed = false,
      committed = false;
    try {
      // Repair an incomplete previous mirror before replacing the only good
      // primary. A recovered primary is replaced only by a real user write.
      if (this.repair && exists) {
        stage([mirror, this.repair]);
        replaceSync(mirror + '.tmp', mirror);
        this.repair = null;
      }
      stage([file, bytes], [head, stamp], [mirror, bytes]);
      // Before the head rename an interrupted update can still read the old
      // mirror. After it, only the new primary or its identical copy qualifies.
      replaceSync(file + '.tmp', file);
      installed = true;
      replaceSync(head + '.tmp', head);
      committed = true;
      replaceSync(mirror + '.tmp', mirror);
      this.previous = bytes;
      this.stamp = stamp;
      this.legacy = false;
    } catch (err) {
      // A synchronous write error is not an acknowledged change. The old
      // mirror remains intact until the last rename. Roll the head back first
      // so a second interruption can still use the previous committed bytes.
      if (installed) {
        // A second I/O failure can leave the new or old generation on disk.
        // Do not let this writer assume either one until the next open.
        this.uncertain = true;
        if (this.previous) {
          if (committed && !this.legacy) {
            stage([head, this.stamp]);
            replaceSync(head + '.tmp', head);
          }
          stage([file, this.previous]);
          replaceSync(file + '.tmp', file);
        } else remove(file);
        if (committed && (!this.previous || this.legacy)) remove(head);
        this.uncertain = false;
      }
      throw err;
    } finally {
      for (const name of [file, head, mirror]) {
        try {
          if (regular(name + '.tmp')) remove(name + '.tmp');
        } catch {}
      }
    }
  }
  clear() {
    const { file, mirror, head } = this;
    if (directory(file))
      for (const name of [file + '.tmp', mirror + '.tmp', head + '.tmp', mirror, file, head])
        remove(name);
    this.stamp = null;
    this.uncertain = false;
    this.recovered = false;
    this.repair = this.previous = null;
  }
}
module.exports = { RecordPair };
