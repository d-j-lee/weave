'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { check, uuid } = require('./policy.cjs');
const { replaceSync } = require('./replace.cjs');

function secure(cipher) {
  return (
    cipher?.isEncryptionAvailable() === true &&
    typeof cipher.encryptString === 'function' &&
    typeof cipher.decryptString === 'function' &&
    !(
      process.platform === 'linux' &&
      cipher.getSelectedStorageBackend &&
      ['basic_text', 'unknown'].includes(cipher.getSelectedStorageBackend())
    )
  );
}
// A new thread is allowed without OS storage, but then its proof dies with
// this workspace. Do not fall back to writing a clear token or owner ID.
function sessionOwner({ provider, required, file, verified, tag, unknown }) {
  const volatile = new WeakMap();
  function remember(w, session) {
    if (!required(w)) return true;
    const salt = randomBytes(16).toString('hex');
    const token = tag(w, session, salt);
    check(uuid(session) && token, unknown);
    const record = { v: 1, salt, token };
    const cipher = w.seal;
    if (secure(cipher)) {
      const value = JSON.stringify(record);
      const bytes = cipher.encryptString(value);
      check(
        Buffer.isBuffer(bytes) &&
          bytes.length > 0 &&
          bytes.length <= 16384 &&
          cipher.decryptString(bytes) === value,
        unknown
      );
      if (!bytes.equals(Buffer.from(value))) {
        const target = file(w);
        const tmp = target + '.' + randomBytes(8).toString('hex') + '.tmp';
        try {
          fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true });
          check(verified(w) && tag(w, session, salt) === token, unknown);
          replaceSync(tmp, target);
        } catch (err) {
          if (err.code !== 'EEXIST') {
            try {
              fs.rmSync(tmp, { force: true });
            } catch {}
          }
          throw Error(
            provider + ' 대화의 계정 확인 정보를 저장하지 못했습니다. 로컬 저장 공간을 확인하세요.'
          );
        }
        volatile.delete(w);
        return true;
      }
    }
    volatile.set(w, record);
    return false;
  }
  function checkResume(w, session) {
    if (!required(w)) return;
    try {
      check(uuid(session) && verified(w));
      let row = volatile.get(w);
      if (!row) {
        const target = file(w);
        const stat = fs.lstatSync(target);
        check(
          stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= 16384 && secure(w.seal)
        );
        const bytes = fs.readFileSync(target);
        const clear = w.seal.decryptString(bytes);
        check(!bytes.equals(Buffer.from(clear)));
        row = JSON.parse(clear);
      }
      check(
        row.v === 1 &&
          typeof row.salt === 'string' &&
          /^[0-9a-f]{32}$/.test(row.salt) &&
          typeof row.token === 'string' &&
          row.token === tag(w, session, row.salt)
      );
    } catch {
      throw Error(unknown);
    }
  }
  function forget(w) {
    volatile.delete(w);
    const dir = path.dirname(file(w)),
      name = path.basename(file(w));
    try {
      for (const child of fs.readdirSync(dir)) {
        if (
          child === name ||
          (child.startsWith(name + '.') && /^[0-9a-f]{16}\.tmp$/.test(child.slice(name.length + 1)))
        )
          fs.rmSync(path.join(dir, child), { force: true });
      }
    } catch (e) {
      if (e.code !== 'ENOENT') throw Error(provider + ' 대화의 계정 확인 기록을 지우지 못했습니다.');
    }
  }

  return { remember, checkResume, forget };
}
module.exports = { sessionOwner, secure };
