'use strict';
// Main process only. The host resolves and confirms each folder before opening it.
// This index never probes a workspace, starts a session or grants future trust.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { check, uuid } = require('./policy.cjs');
const limit = 8;
const maxBytes = 1024 * 1024;
const deviceName = /(?:^|\\)(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$) *(?:[.\\]|$)/i;
const pending = new Map();

// Serialize the entire read/modify/replace operation, including delayed OS encryption.
function queue(file, action) {
  const key = process.platform === 'win32' ? file.toLowerCase() : file;
  const previous = pending.get(key) || Promise.resolve();
  const next = previous.then(action, action);
  pending.set(key, next);
  return next.finally(() => {
    if (pending.get(key) === next) pending.delete(key);
  });
}

function localKey(cwd, paths) {
  const win = paths === path.win32;
  check(
    typeof cwd === 'string' &&
      cwd.length <= 32767 &&
      !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(cwd) &&
      (win
        ? /^[a-z]:\\/i.test(cwd) &&
          !/[<>:"|?*]|[. ](?:\\|$)/.test(cwd.slice(2)) &&
          !deviceName.test(cwd)
        : cwd.startsWith('/') && !cwd.startsWith('//')) &&
      paths.resolve(cwd) === cwd,
    '최근 프로젝트에는 로컬 절대 경로만 사용할 수 있습니다.'
  );
  return win ? cwd.toLowerCase() : cwd;
}

function validate(entries, paths) {
  check(Array.isArray(entries) && entries.length <= limit);
  const ids = new Set();
  const folders = new Set();
  for (const entry of entries) {
    check(entry && Object.keys(entry).length === 3);
    const { id, cwd, at } = entry;
    const key = localKey(cwd, paths);
    check(uuid(id) && !ids.has(id.toLowerCase()) && !folders.has(key));
    check(Number.isSafeInteger(at) && at >= 0 && at <= 8640000000000000);
    ids.add(id.toLowerCase());
    folders.add(key);
  }
  return entries;
}

class Recents {
  constructor(userDataPath, cipher, paths = path) {
    this.file = path.resolve(userDataPath, 'recents.enc');
    this.cipher = cipher;
    this.paths = paths;
  }
  async #crypt(input) {
    const cipher = this.cipher;
    const writing = typeof input === 'string';
    const modern = typeof cipher?.isAsyncEncryptionAvailable === 'function';
    const available = modern
      ? await cipher.isAsyncEncryptionAvailable()
      : cipher?.isEncryptionAvailable();
    check(available === true, '로컬 암호화를 사용할 수 없습니다.');
    if (process.platform === 'linux' && cipher.getSelectedStorageBackend)
      check(!['basic_text', 'unknown'].includes(cipher.getSelectedStorageBackend()));
    if (writing) return modern ? cipher.encryptStringAsync(input) : cipher.encryptString(input);
    return modern ? (await cipher.decryptStringAsync(input)).result : cipher.decryptString(input);
  }
  async #read() {
    try {
      const stat = await fs.lstat(this.file).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!stat) return [];
      check(stat.isFile() && stat.size > 0 && stat.size <= maxBytes);
      const bytes = await fs.readFile(this.file);
      const plain = await this.#crypt(bytes);
      check(typeof plain === 'string' && !bytes.equals(Buffer.from(plain)));
      return validate(JSON.parse(plain), this.paths);
    } catch {
      throw Error('암호화된 최근 프로젝트 목록을 읽을 수 없어 원본을 유지했습니다.');
    }
  }
  async #replace(entries) {
    const tmp = this.file + '.tmp';
    try {
      if (!entries.length) {
        await fs.rm(tmp, { force: true });
        await fs.rm(this.file, { force: true });
        return;
      }
      const plain = JSON.stringify(validate(entries, this.paths));
      const bytes = await this.#crypt(plain);
      check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= maxBytes);
      check(!bytes.equals(Buffer.from(plain)) && (await this.#crypt(bytes)) === plain);
      await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      await fs.rm(tmp, { force: true });
      try {
        await fs.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true });
        await fs.rename(tmp, this.file);
      } finally {
        await fs.rm(tmp, { force: true });
      }
    } catch {
      throw Error('최근 프로젝트 목록을 변경하지 못했습니다. 로컬 암호화와 폴더 권한을 확인하세요.');
    }
  }
  list() {
    return queue(this.file, () => this.#read());
  }
  remember(cwd) {
    return queue(this.file, async () => {
      const key = localKey(cwd, this.paths);
      const entries = await this.#read();
      const i = entries.findIndex((e) => localKey(e.cwd, this.paths) === key);
      const id = i < 0 ? randomUUID() : entries.splice(i, 1)[0].id;
      entries.unshift({ id, cwd, at: Date.now() });
      await this.#replace(entries.slice(0, limit));
    });
  }
  #drop(matches) {
    return queue(this.file, async () => {
      const entries = await this.#read();
      const rest = entries.filter((e) => !matches(e));
      if (rest.length !== entries.length) await this.#replace(rest);
    });
  }
  async remove(id) {
    check(uuid(id), '최근 프로젝트 식별자를 확인하세요.');
    await this.#drop((e) => e.id.toLowerCase() === id.toLowerCase());
  }
  async forget(cwd) {
    const key = localKey(cwd, this.paths);
    await this.#drop((e) => localKey(e.cwd, this.paths) === key);
  }
  clear() {
    return queue(this.file, () => this.#replace([]));
  }
}

module.exports = { Recents };
