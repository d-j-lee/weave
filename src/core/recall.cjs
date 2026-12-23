// Local recall is opt-in. A restored run can be inspected, never executed or applied.
'use strict';
const fs = require('node:fs'),
  { check } = require('./policy.cjs'),
  { replaceSync } = require('./replace.cjs'),
  { view } = require('./flow.js');
function save(file, cipher, run) {
  check(cipher.isEncryptionAvailable(), 'Windows 암호화를 사용할 수 없습니다.');
  check(run?.status === 'ready', '검토가 끝난 작업만 저장할 수 있습니다.');
  const record = view(run);
  record.archived = true;
  record.saved = Date.now();
  const payload = JSON.stringify(record);
  check(Buffer.byteLength(payload) <= 3 * 1024 * 1024, '저장할 데이터가 3 MiB를 넘습니다.');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, cipher.encryptString(payload), { mode: 0o600 });
  replaceSync(tmp, file);
}
function load(file, cipher) {
  if (!fs.existsSync(file)) return null;
  check(
    cipher.isEncryptionAvailable() && fs.statSync(file).size < 4 * 1024 * 1024,
    '암호화된 작업을 읽을 수 없습니다.'
  );
  const record = JSON.parse(cipher.decryptString(fs.readFileSync(file)));
  check(
    record.archived &&
      record.status === 'ready' &&
      typeof record.goal === 'string' &&
      Array.isArray(record.diffs),
    '기록 형식이 올바르지 않습니다.'
  );
  return record;
}
function remove(file) {
  for (const p of [file, file + '.tmp']) fs.rmSync(p, { force: true });
}
module.exports = { save, load, remove };
