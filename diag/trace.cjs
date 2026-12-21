'use strict';
// Diagnostic only (never merged): trace hook mailbox file operations in every
// Node process, plus slow host I/O and event-loop stalls.
// One line per event: epochMs pid role op result file.
const fs = require('node:fs');
const path = require('node:path');
const LOG = process.env.HOOKTRACE_FILE;
if (LOG) {
  const o = {};
  for (const k of ['readFileSync', 'unlinkSync', 'renameSync', 'writeFileSync', 'existsSync', 'appendFileSync', 'fsyncSync'])
    o[k] = fs[k];
  const t0 = Date.now();
  const role = (process.argv[1] || '').endsWith('hook.cjs') ? 'hook' : 'host';
  const inbox = (f) => typeof f === 'string' && path.basename(path.dirname(f)) === 'inbox';
  const log = (op, f, res) => {
    try {
      o.appendFileSync(LOG, `${Date.now()} ${process.pid} ${role} ${op} ${res} ${path.basename(String(f))}\n`);
    } catch {}
  };
  const mail = (f) => /\.(reply|open|sent)(\.tmp)?$/.test(f);
  const wrap = (name, okLog) => {
    const fn = o[name];
    fs[name] = function (f, ...rest) {
      const start = performance.now();
      try {
        const r = fn.call(this, f, ...rest);
        const took = performance.now() - start;
        if (inbox(f) && okLog(f)) log(name, f, 'ok');
        else if (!inbox(f) && role === 'host' && took > 40) log(name + '-slow', f, Math.round(took) + 'ms');
        return r;
      } catch (e) {
        if (inbox(f)) log(name, f, e.code || 'ERR');
        throw e;
      }
    };
  };
  wrap('readFileSync', mail);
  wrap('writeFileSync', mail);
  wrap('unlinkSync', () => true);
  wrap('renameSync', () => true);
  if (role === 'host') {
    const fsync = o.fsyncSync;
    fs.fsyncSync = function (fd) {
      const start = performance.now();
      const r = fsync.call(this, fd);
      const took = performance.now() - start;
      if (took > 40) log('fsync-slow', 'fd' + fd, Math.round(took) + 'ms');
      return r;
    };
    // Event-loop stall: a 50 ms timer that fires late.
    let last = performance.now();
    setInterval(() => {
      const now = performance.now();
      if (now - last > 250) log('stall', 'loop', Math.round(now - last - 50) + 'ms');
      last = now;
    }, 50).unref();
  }
  const seen = new Set();
  fs.existsSync = function (f) {
    const r = o.existsSync.call(this, f);
    if (inbox(f)) {
      if (r && f.endsWith('.reply') && !seen.has(f)) {
        seen.add(f);
        log('exists', f, 'ok');
      }
      if (!r && role === 'hook' && f.endsWith('relay.active')) log('exists', f, 'missing');
    }
    return r;
  };
  if (role === 'hook') {
    log('start', 'hook', 'argv' + process.argv.length);
    process.on('exit', (code) => log('exit', 'hook', `code${code}:${Date.now() - t0}ms:out${process.stdout.bytesWritten ?? '?'}`));
  }
}
