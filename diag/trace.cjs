'use strict';
// Diagnostic only (never merged): trace hook mailbox file operations in every
// Node process. One line per event: epochMs pid role op result file.
const fs = require('node:fs');
const path = require('node:path');
const LOG = process.env.HOOKTRACE_FILE;
if (LOG) {
  const o = {};
  for (const k of ['readFileSync', 'unlinkSync', 'renameSync', 'writeFileSync', 'existsSync', 'appendFileSync'])
    o[k] = fs[k];
  const t0 = Date.now();
  const role = (process.argv[1] || '').endsWith('hook.cjs') ? 'hook' : 'host';
  const inbox = (f) => typeof f === 'string' && path.basename(path.dirname(f)) === 'inbox';
  const log = (op, f, res) => {
    try {
      o.appendFileSync(LOG, `${Date.now()} ${process.pid} ${role} ${op} ${res} ${path.basename(f)}\n`);
    } catch {}
  };
  const mail = (f) => /\.(reply|open|sent)(\.tmp)?$/.test(f);
  const wrap = (name, okLog) => {
    const fn = o[name];
    fs[name] = function (f, ...rest) {
      if (!inbox(f)) return fn.call(this, f, ...rest);
      try {
        const r = fn.call(this, f, ...rest);
        if (okLog(f)) log(name, f, 'ok');
        return r;
      } catch (e) {
        log(name, f, e.code || 'ERR');
        throw e;
      }
    };
  };
  wrap('readFileSync', mail);
  wrap('writeFileSync', mail);
  wrap('unlinkSync', () => true);
  wrap('renameSync', () => true);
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
  if (role === 'hook')
    process.on('exit', (code) => log('exit', path.join('inbox', 'hook'), `code${code}:${Date.now() - t0}ms:out${process.stdout.bytesWritten ?? '?'}`));
}
