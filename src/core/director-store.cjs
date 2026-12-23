'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const {
  profileBinding,
  binding,
  sameOwner,
  ownerFields,
  acceptOwner,
  protectedRecord,
} = require('./record-scope.cjs');
const { check } = require('./policy.cjs');
const { replaceSync } = require('./replace.cjs');
const { secure } = require('./session-owner.cjs');
const Trace = require('./decision-trace.js');
const I = require('./intervention.js');

// Decisions and bounded outcome counts never restore an execution grant, session,
// account identifier, terminal stream or provider response.
const limit = 80;
const maxBytes = 4 * 1024 * 1024;
const unavailable = '오토파일럿 기록의 업무 범위와 로컬 암호화를 확인하세요.';
const invalid = '오토파일럿 기록 형식을 확인하세요.';
function text(s, max) {
  check(
    typeof s === 'string' &&
      s.length <= max &&
      !/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(s),
    invalid
  );
  return s;
}
function decision(row) {
  check(row && typeof row === 'object', invalid);
  const { at, actor, choice, context, reason, impact, evidence, outcome, goal } = row;
  const extra = I.extension(row);
  check(extra, invalid);
  const trace = row.trace === undefined ? null : Trace.restore(row.trace);
  check(
    (row.trace === undefined || (trace && goal !== undefined)) &&
      Number.isSafeInteger(at) &&
      at >= 0 &&
      at <= 8640000000000000 &&
      ['user', 'pilot'].includes(actor) &&
      ['low', 'medium', 'high'].includes(impact) &&
      Array.isArray(evidence) &&
      evidence.length <= 8,
    invalid
  );
  return {
    at,
    actor,
    choice: text(choice, 900),
    context: text(context, 900),
    reason: text(reason, 900),
    impact,
    evidence: Array.from(evidence, (s) => text(s, 400)),
    outcome: text(outcome, 900),
    ...(goal === undefined ? {} : { goal: text(goal, 300) }),
    ...(trace ? { trace } : {}),
    ...extra,
  };
}
// Only the last confirmed accounting point, never a runnable grant. Rebuild
// the object field-by-field so stray session/account/command data cannot stick.
function checkpoint(data) {
  const { stage, at, used, limit } = data || {};
  check(
    ['waiting', 'advising', 'starting', 'attached', 'turn'].includes(stage) &&
      Number.isSafeInteger(at) &&
      at >= 0 &&
      at <= 8640000000000000 &&
      Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= 10 &&
      Number.isInteger(used) &&
      used >= 0 &&
      used <= limit,
    invalid
  );
  return { stage, at, used, limit };
}
function record(data) {
  check(data && typeof data === 'object', invalid);
  const { direction, level, history, revision, inflight, interruption, needsReview } = data;
  check(
    Number.isInteger(level) &&
      level >= 0 &&
      level <= 4 &&
      Number.isSafeInteger(revision) &&
      revision >= 0 &&
      Array.isArray(history) &&
      (data.paused === undefined || data.paused === true) &&
      (needsReview === undefined || typeof needsReview === 'boolean') &&
      (inflight === undefined || interruption === undefined),
    invalid
  );
  // Each reopened director gets a fresh revision seed. Only the newest entry
  // can be checked against this save. Never sort by revision or wall clock.
  const rows = Array.from(history.slice(0, limit), decision);
  const override = rows.find((row) => row.override !== undefined);
  if (override) check(override.override === !!data.paused, invalid);
  const latest = rows[0]?.trace;
  if (latest) check(latest.revision === revision && latest.level === level, invalid);
  return {
    direction: text(direction, 2400),
    level,
    history: rows,
    ...(data.paused ? { paused: true } : {}),
    revision,
    ...(needsReview ? { needsReview: true } : {}),
    ...(inflight !== undefined ? { inflight: checkpoint(inflight) } : {}),
    ...(interruption !== undefined ? { interruption: checkpoint(interruption) } : {}),
  };
}
class DirectorStore {
  constructor(ws, cipher) {
    this.ws = ws;
    this.cipher = cipher;
    const previous = profileBinding(ws);
    this.scope = binding(ws, previous);
    this.prefix = ws.journal.file + '.director.';
    this.file = this.prefix + this.scope.slice(0, 32) + '.enc';
    this.previous = previous === this.scope ? null : this.prefix + previous.slice(0, 32) + '.enc';
  }
  get accountHold() {
    try {
      return !sameOwner(this.ws, this.scope);
    } catch {
      return true;
    }
  }
  get available() {
    try {
      return (
        !this.blocked &&
        !this.ws.routing?.broken &&
        this.scope === binding(this.ws) &&
        !this.accountHold &&
        secure(this.cipher)
      );
    } catch {
      return false;
    }
  }
  load() {
    try {
      const stat = fs.lstatSync(this.file, { throwIfNoEntry: false });
      if (!stat) {
        this.legacy = !!this.previous && fs.existsSync(this.previous);
        this.inspected = true;
        return null;
      }
      check(
        this.available && stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= maxBytes
      );
      const bytes = fs.readFileSync(this.file);
      const raw = this.cipher.decryptString(bytes);
      check(!bytes.equals(Buffer.from(raw)), unavailable);
      const saved = JSON.parse(raw);
      check(saved.v === 1 && saved.scope === this.scope && saved.history.length <= limit);
      check(acceptOwner(this.ws, this.scope, saved.owner), unavailable);
      const restored = record(saved);
      this.inspected = true;
      return restored;
    } catch {
      // A failed restore must not turn the next edit into an implicit overwrite.
      this.blocked = true;
      throw Error('오토파일럿 기록을 복원하지 못했습니다. 기존 기록을 보존합니다.');
    }
  }
  save(data) {
    check(this.available, unavailable);
    if (!this.inspected && protectedRecord(this.ws)) this.load();
    const fields = ownerFields(this.ws, this.scope);
    const payload = JSON.stringify({ v: 1, scope: this.scope, ...fields, ...record(data) });
    const tmp = this.file + '.' + randomBytes(8).toString('hex') + '.tmp';
    let fd;
    try {
      const bytes = this.cipher.encryptString(payload);
      check(
        Buffer.isBuffer(bytes) &&
          bytes.length > 0 &&
          bytes.length <= maxBytes &&
          !bytes.equals(Buffer.from(payload)) &&
          this.cipher.decryptString(bytes) === payload
      );
      fd = fs.openSync(tmp, 'wx', 0o600);
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      check(this.available && acceptOwner(this.ws, this.scope, fields.owner), unavailable);
      replaceSync(tmp, this.file);
    } catch {
      if (typeof fd === 'number') {
        try {
          fs.closeSync(fd);
        } catch {}
      }
      if (fd !== undefined) {
        try {
          fs.rmSync(tmp, { force: true });
        } catch {}
      }
      throw Error('오토파일럿 기록을 저장하지 못했습니다. 기존 기록을 보존합니다.');
    }
  }
  forget() {
    // Project erasure covers inactive providers, old profiles and interrupted writes.
    const dir = path.dirname(this.prefix);
    const prefix = path.basename(this.prefix);
    let files = [],
      failed = false;
    try {
      files = fs.readdirSync(dir);
    } catch (e) {
      failed = e.code !== 'ENOENT';
    }
    for (const file of files) {
      if (
        !file.startsWith(prefix) ||
        !/^[0-9a-f]{32}\.enc(?:\.(?:[0-9a-f]{16}\.)?tmp)?$/.test(file.slice(prefix.length))
      )
        continue;
      try {
        fs.rmSync(path.join(dir, file), { force: true });
      } catch {
        failed = true;
      }
    }
    this.blocked = failed;
    check(!failed, '일부 오토파일럿 기록을 지우지 못했습니다. 파일 권한을 확인하세요.');
  }
}
module.exports = { DirectorStore, binding };
