'use strict';
// Sessions running on this PC, from the one small file each of them keeps.
// No process is started. A failed read is `null` (unknown), never "none".
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isSid } = require('./paths.cjs');

// A row being rewritten can be unreadable for a moment. It still stands.
const last = new Map();

function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function fresh(file) {
  try {
    return Date.now() - fs.statSync(file).mtimeMs < 5000;
  } catch {
    return false;
  }
}

function read(dir, { alive = running, booted = Date.now() - os.uptime() * 1000 } = {}) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    return error.code === 'ENOENT' ? [] : null;
  }
  const out = [];
  for (const name of names) {
    if (!/^\d{1,10}\.json$/.test(name)) continue;
    const file = path.join(dir, name);
    let o;
    try {
      o = JSON.parse(fs.readFileSync(file, 'utf8'));
      last.set(file, o);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      o = last.get(file);
      // Never seen whole: something is starting, and we cannot say what.
      if (!o && fresh(file)) return null;
      if (!o) continue;
    }
    const pid = Number(name.slice(0, -5));
    if (o?.pid !== pid || !isSid(o.sessionId) || o.entrypoint === 'sdk-cli') continue;
    // A file left behind by a crash or a reboot can name a reused pid.
    if (!(o.startedAt > booted - 60000) || !alive(pid)) continue;
    out.push({
      pid,
      // With its pid, the one process this can be. Windows uses numbers again.
      born: /^\d{15,20}$/.test(o.procStart) ? o.procStart : '',
      sid: o.sessionId,
      // What `claude attach` takes. It outlives /clear, the session id does not.
      job: /^[0-9a-f]{8}$/.test(o.jobId) ? o.jobId : '',
      kind: o.kind === 'interactive' ? 'terminal' : 'background',
      // False while no window shows a background session. An attached window
      // that wandered off to the session list counts as not showing it.
      watched: o.unwatched !== true,
      cwd: typeof o.cwd === 'string' ? o.cwd : '',
      name: typeof o.name === 'string' ? o.name : '',
      named: o.nameSource === 'user',
      status: ['busy', 'idle', 'waiting'].includes(o.status) ? o.status : '',
      statusAt: Number(o.statusUpdatedAt) || 0,
      waitingFor: o.status === 'waiting' && typeof o.waitingFor === 'string' ? o.waitingFor : '',
      promptedAt: Number(o.promptedAt) || 0,
      startedAt: Number(o.startedAt) || 0,
    });
  }
  return out;
}

module.exports = { read };
